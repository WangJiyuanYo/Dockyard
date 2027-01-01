use super::{
    super::printable,
    catalog::{Entry, Source},
    Outcome,
};
use crate::kube::{
    shared::{Destination, Request, Scope, BASIC, EXTENDED},
    Kube,
};
use rmcp::model::{CallToolResult, Tool, ToolAnnotations};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{collections::HashSet, sync::Arc};
use tauri::{AppHandle, Manager};

mod schema;
#[cfg(test)]
mod tests;

type Args = Map<String, Value>;
const DENIED: &str = "请用 dockyard_kube_targets 查询目标，并指定具有此权限的 target";
const INVALID: &str = "不支持该 Kubernetes 参数、值或类型，请核对工具定义";

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Grant {
    session: String,
    context: String,
    namespace: String,
    label: String,
    diagnostics: bool,
    cluster_read: bool,
    changes: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Permissions {
    diagnostics: bool,
    cluster_read: bool,
    changes: bool,
}

#[derive(Serialize)]
pub(super) struct Target {
    id: String,
    label: String,
    #[serde(flatten)]
    pub scope: Scope,
    permissions: Permissions,
}

impl Target {
    pub(super) fn description(&self) -> String {
        let scope = &self.scope;
        let mut rights = vec!["Pods、Deployments、Services 宽表，包括地址"];
        if self.permissions.diagnostics {
            rights.push("命名空间诊断、日志、事件、详情、镜像及发布状态，可能含敏感数据");
        }
        if self.permissions.cluster_read {
            rights.push("集群全部命名空间及节点");
        }
        if self.permissions.changes {
            rights.push(if scope.production {
                "重启及扩缩容，生产变更每次确认两次"
            } else {
                "重启及扩缩容，每次确认"
            });
        }
        format!(
            "Kubernetes  {} · {} · {} · 集群 {} · {} / {}（{}）",
            self.id,
            self.label,
            scope.environment,
            scope.cluster,
            scope.context,
            scope.namespace,
            rights.join("；")
        )
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Action {
    Get,
    Targets,
    Overview,
    Describe,
    Logs,
    Events,
    Images,
    Rollout,
    Namespaces,
    Nodes,
    Restart,
    Scale,
}

impl Action {
    fn writes(self) -> bool {
        matches!(self, Self::Restart | Self::Scale)
    }

    fn allowed(self, target: &Target) -> bool {
        match self {
            Self::Get | Self::Targets | Self::Overview => true,
            Self::Namespaces | Self::Nodes => target.permissions.cluster_read,
            Self::Restart | Self::Scale => target.permissions.changes,
            _ => target.permissions.diagnostics,
        }
    }
}

pub(super) struct Route {
    action: Action,
    targets: Arc<Vec<Target>>,
}

pub(super) fn entries(kube: &Kube, grants: &[Grant]) -> Outcome<Vec<Entry>> {
    if grants.len() > 16 {
        return Err("每次最多共享 16 个 Kubernetes 连接".into());
    }
    let mut targets = Vec::new();
    let mut seen = HashSet::new();
    for grant in grants {
        if !seen.insert(&grant.session)
            || grant.label.trim().is_empty()
            || grant.label.chars().count() > 48
            || grant.label.contains(['/', '\\'])
            || grant.label.as_bytes().get(1) == Some(&b':')
            || !printable(&grant.label)
        {
            return Err("Kubernetes 连接重复或名称无效".into());
        }
        let scope = kube.shared_scope(&grant.session, &grant.context, &grant.namespace)?;
        targets.push(Target {
            id: format!("k{}", targets.len() + 1),
            label: grant.label.clone(),
            scope,
            permissions: Permissions {
                diagnostics: grant.diagnostics,
                cluster_read: grant.cluster_read,
                changes: grant.changes,
            },
        });
    }
    Ok(schema::catalog(Arc::new(targets)))
}

impl Route {
    pub(super) fn catalog(&self) -> &[Target] {
        if self.action == Action::Targets {
            &self.targets
        } else {
            &[]
        }
    }

    fn select(&self, args: &Args) -> Outcome<&Target> {
        let selected = match args.get("target") {
            Some(Value::String(id)) => self.targets.iter().find(|item| item.id == *id),
            None if self.targets.len() == 1 && !self.action.writes() => self.targets.first(),
            _ => None,
        };
        selected
            .filter(|item| self.action.allowed(item) && !item.scope.lifetime.is_cancelled())
            .ok_or_else(|| DENIED.into())
    }

    pub(super) fn audit(&self, args: &Args) -> (Option<String>, Option<String>) {
        if self.action != Action::Targets {
            if let Ok(target) = self.select(args) {
                let namespace = (!matches!(self.action, Action::Nodes | Action::Namespaces))
                    .then(|| target.scope.namespace.clone());
                return (Some(target.id.clone()), namespace);
            }
        }
        (None, None)
    }

    fn parse<'a>(&self, target: &Target, args: &'a Args) -> Outcome<Request<'a>> {
        let mut values = args
            .iter()
            .filter(|(key, _)| *key != "target")
            .map(|(key, value)| (key.as_str(), value))
            .collect::<std::collections::HashMap<_, _>>();
        let text = |field: &str| args.get(field).and_then(Value::as_str).ok_or(INVALID);
        let mut take = |field: &str| values.remove(field).and_then(Value::as_str).ok_or(INVALID);
        let request = match self.action {
            Action::Get => {
                let resource = take("resource")?;
                if !BASIC.contains(&resource)
                    && !(target.permissions.diagnostics && EXTENDED.contains(&resource))
                {
                    return Err(INVALID.into());
                }
                Request::Get(resource)
            }
            Action::Overview => Request::Overview,
            Action::Describe => Request::Describe(take("resource")?, take("name")?),
            Action::Logs => {
                let pod = take("pod")?;
                let container = values
                    .remove("container")
                    .map(|_| text("container"))
                    .transpose()?;
                let filter = values
                    .remove("filter")
                    .map(|_| text("filter"))
                    .transpose()?;
                let tail = values
                    .remove("tail")
                    .map_or(Ok(200), |value| value.as_u64().ok_or(INVALID))?;
                let mut flag = |key: &str| {
                    values
                        .remove(key)
                        .map_or(Ok(false), |value| value.as_bool().ok_or(INVALID))
                };
                Request::Logs {
                    pod,
                    container,
                    filter,
                    tail,
                    previous: flag("previous")?,
                    timestamps: flag("timestamps")?,
                }
            }
            Action::Images => Request::Images(take("resource")?, take("name")?),
            Action::Rollout => Request::Rollout(take("deployment")?),
            Action::Restart => Request::Restart(take("deployment")?),
            Action::Scale => Request::Scale(
                take("deployment")?,
                values
                    .remove("replicas")
                    .and_then(Value::as_u64)
                    .ok_or(INVALID)?,
            ),
            Action::Namespaces => Request::Namespaces,
            Action::Nodes => Request::Nodes,
            Action::Events => Request::Events,
            Action::Targets => return Err(INVALID.into()),
        };
        if !values.is_empty() {
            return Err(INVALID.into());
        }
        Ok(request)
    }

    pub(super) async fn execute(
        &self,
        app: Option<&AppHandle>,
        args: &Args,
    ) -> Outcome<CallToolResult> {
        if self
            .targets
            .iter()
            .any(|item| item.scope.lifetime.is_cancelled())
        {
            return Err("共享目标已变化，请重新授权".into());
        }
        if self.action == Action::Targets {
            if !args.is_empty() {
                return Err(INVALID.into());
            }
            return Ok(CallToolResult::structured(
                json!({"targets": self.targets.as_ref()}),
            ));
        }
        let target = self.select(args)?;
        let request = self.parse(target, args)?;
        let app = app.ok_or("工作台不可用")?;
        let window = app.get_webview_window("main").ok_or("工作台窗口不可用")?;
        let scope = &target.scope;
        let destination = Destination {
            scope,
            id: &target.id,
            label: &target.label,
        };
        let output = app
            .state::<Kube>()
            .shared_run(&window, destination, request)
            .await?;
        let mut response = json!({
            "target": target.id, "cluster": scope.cluster, "context": scope.context,
            "environment": scope.environment, "output": output,
        });
        if !matches!(self.action, Action::Namespaces | Action::Nodes) {
            response["namespace"] = json!(scope.namespace);
        }
        if let Some(resource) = args.get("resource") {
            response["resource"] = resource.clone();
        }
        Ok(CallToolResult::structured(response))
    }
}
