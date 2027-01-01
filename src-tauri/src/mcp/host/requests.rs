use super::super::printable;
use super::catalog::{Entry, Source};
use super::{Hub, Outcome};
use crate::http_client::{Requests, SendRequest};
use rmcp::model::{Tool, ToolAnnotations};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::sync::Arc;
use tauri::{AppHandle, Manager};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Grant {
    name: String,
    method: String,
    request: SendRequest,
    include_body: bool,
}

struct Target {
    id: String,
    grant: Grant,
    destination: String,
}

pub(super) struct Route {
    targets: Arc<Vec<Target>>,
    list: bool,
}

const INVALID: &str = "请从 dockyard_http_requests 返回的请求中指定 target，不支持覆盖请求参数";

pub(super) fn entries(grants: &[Grant]) -> Outcome<Vec<Entry>> {
    if grants.is_empty() {
        return Ok(Vec::new());
    }
    if grants.len() > 12 {
        return Err("每次最多共享 12 个 HTTP 请求".into());
    }
    let mut read_only = true;
    let targets = grants
        .iter()
        .enumerate()
        .map(|(index, grant)| {
            if grant.name.trim().is_empty()
                || grant.name.chars().count() > 100
                || !printable(&grant.name)
            {
                return Err("HTTP 请求名称无效");
            }
            let (destination, changes) = grant.request.share_label()?;
            if !destination.starts_with(&format!("{} ", grant.method)) || !printable(&destination) {
                return Err("HTTP 请求方法或目标无效");
            }
            read_only &= !changes;
            Ok(Target {
                id: format!("h{}", index + 1),
                grant: grant.clone(),
                destination,
            })
        })
        .collect::<Result<Vec<_>, &str>>()?;
    let schema = json!({ "type":"object", "additionalProperties":false, "required":["target"],
        "properties":{ "target":{ "type":"string", "enum": targets.iter().map(|target| &target.id).collect::<Vec<_>>() } }
    });
    let targets = Arc::new(targets);
    Ok(vec![
        Entry::read_only(
            "dockyard_http_requests",
            "列出本次授权的项目 HTTP 请求和允许返回的内容",
            json!({"type":"object","properties":{},"additionalProperties":false}),
            Source::Http(Route {
                list: true,
                targets: targets.clone(),
            }),
        ),
        Entry {
            tool: Tool::new(
                "dockyard_http_call",
                "发送已授权的固定 HTTP 请求。写操作和生产环境请求需要在 Dockyard 确认。",
                schema.as_object().cloned().unwrap_or_default(),
            )
            .with_annotations(
                ToolAnnotations::new()
                    .read_only(read_only)
                    .destructive(!read_only)
                    .open_world(true),
            ),
            source: Source::Http(Route {
                list: false,
                targets,
            }),
        },
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_lists_approved_request_metadata_and_rejects_overrides() {
        let grant: Grant = serde_json::from_value(json!({
            "name":"QA 请求", "method":"GET", "includeBody":false,
            "request":{
                "id":"request-a", "projectId":uuid::Uuid::new_v4(), "environment":"Test",
                "method":"GET", "url":"https://example.test/health?token=hidden-value",
                "headers":[], "body":null, "timeoutMs":5000
            }
        }))
        .unwrap();
        let tools = entries(&[grant.clone()]).unwrap();
        assert!(tools.iter().all(Entry::linkable));
        let Source::Http(list) = &tools[0].source else {
            panic!("missing HTTP catalog")
        };
        assert_eq!(
            list.execute(None, &Map::new()).await.unwrap(),
            json!({"requests":[{
                "name":"QA 请求", "method":"GET", "includeBody":false, "target":"h1"
            }]})
        );
        assert!(!list.description().join(" ").contains("hidden-value"));
        let Source::Http(call) = &tools[1].source else {
            panic!("missing HTTP call")
        };
        for arguments in [
            json!({}),
            json!({"target":"h2"}),
            json!({"target":"h1","method":"DELETE"}),
        ] {
            assert_eq!(
                call.execute(None, arguments.as_object().unwrap())
                    .await
                    .unwrap_err(),
                INVALID
            );
        }
        let mut wrong = grant;
        wrong.method = "POST".into();
        assert!(entries(&[wrong]).is_err());
    }
}

impl Route {
    pub(super) fn catalog(&self) -> Option<Value> {
        self.list.then(|| json!(self.targets.iter().map(|item| json!({
            "target": item.id, "method": item.grant.method, "name": item.grant.name, "includeBody": item.grant.include_body,
        })).collect::<Vec<_>>()))
    }

    pub(super) fn check_scope(&self, app: &AppHandle) -> Outcome<()> {
        let directory = app.state::<super::agents::Agents>();
        if !self.targets.iter().all(|item| {
            item.grant
                .request
                .share_scope()
                .is_some_and(|(project, environment)| directory.current_scope(project, environment))
        }) {
            return Err("HTTP 请求不属于当前项目环境，请重新授权".into());
        }
        Ok(())
    }

    fn target(&self, args: &Map<String, Value>) -> Outcome<&Target> {
        let id = args
            .get("target")
            .and_then(Value::as_str)
            .filter(|_| args.len() == 1)
            .ok_or(INVALID)?;
        self.targets
            .iter()
            .find(|item| item.id == id)
            .ok_or_else(|| INVALID.into())
    }

    pub(super) fn audit(&self, args: &Map<String, Value>) -> Option<String> {
        if self.list {
            return None;
        }
        self.target(args).ok().map(|item| item.id.clone())
    }

    pub(super) fn description(&self) -> Vec<String> {
        if !self.list {
            return Vec::new();
        }
        self.targets
            .iter()
            .map(|item| {
                format!(
                    "HTTP {} · {} · {}（{}）",
                    item.id,
                    item.grant.name,
                    item.destination,
                    if item.grant.include_body {
                        "状态与脱敏正文"
                    } else {
                        "仅状态和耗时"
                    }
                )
            })
            .collect()
    }

    pub(super) async fn execute(
        &self,
        app: Option<&AppHandle>,
        args: &Map<String, Value>,
    ) -> Outcome<Value> {
        if let Some(requests) = self.catalog() {
            if !args.is_empty() {
                return Err(INVALID.into());
            }
            return Ok(json!({"requests": requests}));
        }
        let target = self.target(args)?;
        let app = app.ok_or("工作台不可用")?;
        self.check_scope(app)?;
        let directory = app
            .path()
            .app_local_data_dir()
            .map_err(|_| "无法读取 HTTP 请求环境配置")?;
        let hub = app.state::<Hub>();
        let mut response = app
            .state::<Requests>()
            .run_shared(
                &target.grant.request,
                directory,
                target.grant.include_body,
                |message| async move {
                    hub.confirm(
                        app,
                        "Dockyard · 确认 MCP HTTP 调用",
                        format!(
                    "本机 MCP 客户端请求发送已授权的 HTTP 请求。\n\n{} · {}\n{}\n\n{message}",
                    target.id, target.grant.name, target.destination,
                ),
                    )
                    .await
                    .is_ok()
                },
            )
            .await?;
        response["target"] = json!(target.id);
        Ok(response)
    }
}
