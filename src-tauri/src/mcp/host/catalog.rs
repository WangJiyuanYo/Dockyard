use super::super::{printable, Session, MAX_PAGES, MAX_RESPONSE};
use super::{kubernetes, requests, ssh, Hub, Outcome};
use crate::kube::Kube;
use crate::ssh::Ssh;
use rmcp::model::{Tool, ToolAnnotations};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::time::timeout;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Summary {
    pub(super) name: String,
    pub(super) env: String,
    pub(super) stack: Vec<String>,
    pub(super) branch: String,
    pub(super) commit: String,
    pub(super) changes: u32,
}

impl Summary {
    pub(super) fn valid(&self) -> bool {
        !self.name.is_empty()
            && !self.env.is_empty()
            && self.stack.len() <= 64
            && [&self.name, &self.env, &self.branch, &self.commit]
                .into_iter()
                .chain(&self.stack)
                .all(|item| item.len() <= 512 && printable(item))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Choice {
    session: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Options {
    pub(super) port: u16,
    pub(super) workspace: Option<Summary>,
    ports: bool,
    #[serde(default)]
    kube: Vec<kubernetes::Grant>,
    ssh: Option<ssh::Grant>,
    #[serde(default)]
    ssh_servers: Vec<ssh::Grant>,
    #[serde(default)]
    http: Vec<requests::Grant>,
    tools: Vec<Choice>,
}

pub(super) enum Source {
    Workspace,
    Projects,
    Context,
    Project,
    Port,
    Kubernetes(kubernetes::Route),
    Ssh(ssh::Route),
    Http(requests::Route),
    Upstream { session: Arc<Session>, name: String },
}

pub(super) struct Entry {
    pub tool: Tool,
    pub source: Source,
}

impl Entry {
    pub(super) fn port() -> Self {
        Self::read_only(
            "dockyard_port",
            "按端口号查询本机 TCP 监听及 UDP 绑定的地址、进程名和 PID",
            json!({"type":"object","properties":{"port":{"type":"integer","minimum":1,"maximum":65535}},"required":["port"],"additionalProperties":false}),
            Source::Port,
        )
    }

    pub(super) fn linkable(&self) -> bool {
        matches!(
            self.source,
            Source::Kubernetes(_) | Source::Ssh(_) | Source::Http(_) | Source::Upstream { .. }
        )
    }

    pub(super) fn read_only(
        name: &'static str,
        description: &'static str,
        schema: Value,
        source: Source,
    ) -> Self {
        let tool = Tool::new(
            name,
            description,
            schema.as_object().cloned().unwrap_or_default(),
        )
        .with_annotations(ToolAnnotations::new().read_only(true).destructive(false));
        Self { tool, source }
    }
}

pub(super) fn linked_details(entries: &[Entry]) -> Outcome<Vec<String>> {
    let mut details = Vec::new();
    for entry in entries {
        if let Source::Kubernetes(route) = &entry.source {
            details.extend(route.catalog().iter().map(kubernetes::Target::description));
        }
        if let Source::Ssh(route) = &entry.source {
            details.extend(route.description()?);
        }
        if let Source::Http(route) = &entry.source {
            details.extend(route.description());
        }
        if let Source::Upstream { session, name } = &entry.source {
            details.push(format!("逐次确认  {name} · {}", session.destination));
        }
    }
    Ok(details)
}

impl Options {
    pub(super) fn agent_only(&self) -> bool {
        self.port == 0 && self.workspace.is_none() && !self.ports
    }

    pub(super) fn prompt(&self, entries: &[Entry]) -> Outcome<String> {
        let mut details = Vec::new();
        if let Some(summary) = &self.workspace {
            details.push(format!(
                "项目摘要  {} · {}（名称、环境、技术栈、Git 分支、提交及改动数）",
                summary.name, summary.env
            ));
        }
        if self.ports {
            details.push("本机端口查询  地址、协议、进程名及 PID".into());
        }
        details.extend(linked_details(entries)?);
        let address = if self.port == 0 {
            "自动分配".into()
        } else {
            self.port.to_string()
        };
        let message = format!(
            "仅本机  127.0.0.1 · 端口 {address}\n\n{}\n\n持有本次令牌的本机客户端可读取所选信息，并可能将结果发送给第三方。外部工具会逐次确认入参并返回工具结果。请仅把令牌交给可信客户端。",
            details.join("\n")
        );
        if message.chars().count() > 1800 {
            return Err("授权内容过长，请减少共享工具数量".into());
        }
        Ok(message)
    }
}

async fn discover(session: &Session) -> Outcome<Vec<Tool>> {
    let peer = session
        .service
        .lock()
        .await
        .as_ref()
        .ok_or("上游服务未就绪")?
        .peer()
        .clone();
    let tools = timeout(
        session.deadline.min(Duration::from_secs(10)),
        peer.list_all_tools_with_max_pages(MAX_PAGES),
    )
    .await
    .map_err(|_| "重新发现工具超时")?
    .map_err(|_| "上游服务未能提供工具列表")?
    .items;
    if *session.stopped.borrow()
        || serde_json::to_vec(&tools)
            .map_err(|_| "工具清单无效")?
            .len()
            > MAX_RESPONSE
    {
        return Err("服务已断开或工具清单过大".into());
    }
    Ok(tools)
}

pub(super) async fn prepare(
    hub: &Hub,
    options: &Options,
    kube: &Kube,
    ssh: &Ssh,
) -> Outcome<Vec<Entry>> {
    if options.port != 0 && options.port < 1024 {
        return Err("请使用 1024–65535 的端口，或填 0 自动分配".into());
    }
    let mut entries = Vec::new();
    if let Some(summary) = &options.workspace {
        if !summary.valid() {
            return Err("项目摘要包含异常字符或超过长度限制".into());
        }
        entries.push(Entry::read_only(
            "dockyard_workspace",
            "查询已授权项目的名称、环境、技术栈及 Git 状态摘要",
            json!({"type":"object","properties":{},"additionalProperties":false}),
            Source::Workspace,
        ));
    }
    if options.ports {
        entries.push(Entry::port());
    }
    entries.extend(kubernetes::entries(kube, &options.kube)?);
    let ssh_grants: Vec<_> = options
        .ssh
        .iter()
        .chain(&options.ssh_servers)
        .copied()
        .collect();
    entries.extend(ssh::entries(ssh, &ssh_grants)?);
    entries.extend(requests::entries(&options.http)?);
    if options.tools.len() > 24 {
        return Err("每次最多共享 24 个上游工具".into());
    }
    let mut discovered = HashMap::new();
    for choice in &options.tools {
        if choice.name.is_empty() || choice.name.len() > 256 || !printable(&choice.name) {
            return Err("工具名无效".into());
        }
        if !discovered.contains_key(&choice.session) {
            let session = hub
                .sessions
                .lock()
                .await
                .get(&choice.session)
                .cloned()
                .ok_or("请先连接所选上游服务")?;
            let tools = discover(&session).await?;
            discovered.insert(choice.session.clone(), (session, tools));
        }
        let (session, tools) = &discovered[&choice.session];
        let mut matches = tools.iter().filter(|item| item.name == choice.name);
        let selected = matches.next().ok_or("所选工具已变化，请刷新上游服务")?;
        if matches.next().is_some() || entries.iter().any(|entry| matches!(&entry.source,Source::Upstream {session: other, name} if Arc::ptr_eq(session, other) && name == &choice.name)) {
            return Err("上游工具重复，请重新选择".into());
        }
        let suffix: String = choice
            .name
            .chars()
            .take(48)
            .map(|ch| {
                if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-') {
                    ch
                } else {
                    '_'
                }
            })
            .collect();
        let alias = format!("upstream_{}_{suffix}", entries.len() + 1);
        let tool = Tool::new(
            alias,
            format!("转发至上游工具 {}，由 Dockyard 用户逐次确认。", choice.name),
            selected.input_schema.clone(),
        );
        entries.push(Entry {
            tool,
            source: Source::Upstream {
                session: session.clone(),
                name: choice.name.clone(),
            },
        });
    }
    if entries.is_empty() {
        return Err("请至少选择一项共享能力".into());
    }
    Ok(entries)
}
