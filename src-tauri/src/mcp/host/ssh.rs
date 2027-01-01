use super::super::printable;
use super::catalog::{Entry, Source};
use super::Outcome;
use crate::ssh::{
    inventory::shared::{page, Filter, Kind},
    Session, Ssh,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::{
    collections::HashSet,
    sync::{Arc, Weak},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const EXPIRED: &str = "SSH 授权已失效，请在工作台重新连接并授权";
const INVALID: &str = "SSH 查询参数无效，请检查目标、搜索词、端口及分页范围";
const INVENTORY_LIMIT: usize = 10;

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Grant {
    session: Uuid,
    java: bool,
    paths: bool,
    docker: bool,
}

struct Target {
    id: String,
    session: Weak<Session>,
    grant: Grant,
}

pub(super) struct Route {
    targets: Arc<Vec<Target>>,
    action: Action,
}

#[derive(Clone, Copy)]
enum Action {
    Targets,
    Inventory,
    List(Kind),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, default)]
struct Query {
    target: Option<String>,
    query: String,
    port: Option<u16>,
    offset: usize,
    limit: usize,
    refresh: bool,
}

impl Default for Query {
    fn default() -> Self {
        Self {
            target: None,
            query: String::new(),
            port: None,
            offset: 0,
            limit: 30,
            refresh: false,
        }
    }
}

impl Query {
    fn parse(args: Map<String, Value>) -> Outcome<Self> {
        if args.values().any(Value::is_null) {
            return Err(INVALID.into());
        }
        let parsed: Self = serde_json::from_value(Value::Object(args)).map_err(|_| INVALID)?;
        if parsed.target.as_ref().is_some_and(|value| value.len() > 3)
            || parsed.query.chars().count() > 128
            || !printable(&parsed.query)
            || parsed.port == Some(0)
            || parsed.offset > 4096
            || !(1..=100).contains(&parsed.limit)
        {
            return Err(INVALID.into());
        }
        Ok(parsed)
    }
}

fn schema(targets: &[Target], kind: Option<Kind>) -> Value {
    let ids: Vec<_> = targets
        .iter()
        .filter(|target| kind.is_none_or(|kind| target.allows(kind)))
        .map(|target| &target.id)
        .collect();
    let mut schema = json!({
        "type":"object", "additionalProperties":false,
        "properties":{
            "target":{"type":"string","enum":ids,"description":"本次授权的 SSH 目标 ID，见 dockyard_ssh_targets"},
            "query":{"type":"string","maxLength":128,"description":"仅检索已授权字段，空格分隔的词需同时匹配"},
            "port":{"type":"integer","minimum":1,"maximum":65535,"description":"精确匹配 TCP 监听端口或 Docker 主机侧、容器侧端口"},
            "offset":{"type":"integer","minimum":0,"maximum":4096,"default":0},
            "limit":{"type":"integer","minimum":1,"maximum":100,"default":if kind.is_none() { INVENTORY_LIMIT } else { Query::default().limit }},
            "refresh":{"type":"boolean","default":false,"description":"默认读取最近一次成功清单，collectedAt 为 Unix 毫秒。设为 true 重新执行固定只读采集，翻页时请保持 false"}
        }
    });
    if targets.len() > 1 {
        schema["required"] = json!(["target"]);
    } else {
        schema["properties"]["target"]["default"] = json!(targets[0].id);
    }
    schema
}

pub(super) fn entries(ssh: &Ssh, grants: &[Grant]) -> Outcome<Vec<Entry>> {
    if grants.is_empty() {
        return Ok(Vec::new());
    }
    if grants.len() > 12 {
        return Err("每次最多授权 12 台 SSH 服务器".into());
    }
    let mut seen = HashSet::new();
    let targets = Arc::new(
        grants
            .iter()
            .enumerate()
            .map(|(index, &grant)| {
                if !grant.java && (grant.paths || !grant.docker) {
                    return Err("请至少选择 Java 或 Docker，完整路径仅随 Java 清单授权".into());
                }
                if !seen.insert(grant.session) {
                    return Err("SSH 服务器重复，请重新选择".into());
                }
                let session = ssh.shared(grant.session)?;
                Ok(Target {
                    id: format!("s{}", index + 1),
                    session: Arc::downgrade(&session),
                    grant,
                })
            })
            .collect::<Outcome<Vec<_>>>()?,
    );
    let route = |action| {
        Source::Ssh(Route {
            targets: targets.clone(),
            action,
        })
    };
    let mut tools = vec![Entry::read_only(
        "dockyard_ssh_targets",
        "列出本次共享的 SSH 临时目标和 Java、完整路径、Docker 读取权限",
        json!({"type":"object","properties":{},"additionalProperties":false}),
        route(Action::Targets),
    )];
    if grants.iter().any(|grant| grant.java) {
        tools.push(Entry::read_only(
            "dockyard_ssh_java",
            "查询已授权目标的 Java 名称、PID、TCP 监听端口及可选的完整路径",
            schema(&targets, Some(Kind::Java)),
            route(Action::List(Kind::Java)),
        ));
    }
    if grants.iter().any(|grant| grant.docker) {
        tools.push(Entry::read_only(
            "dockyard_ssh_docker",
            "查询 Docker 容器、镜像、状态、端口映射、网络、Compose 服务和版本",
            schema(&targets, Some(Kind::Docker)),
            route(Action::List(Kind::Docker)),
        ));
    }
    tools.push(Entry::read_only(
        "dockyard_ssh_inventory",
        "一次查询同一 SSH 目标的已授权 Java 和 Docker 清单。分页参数分别应用于两类清单。",
        schema(&targets, None),
        route(Action::Inventory),
    ));
    Ok(tools)
}

impl Target {
    fn live(&self) -> Outcome<Arc<Session>> {
        self.session
            .upgrade()
            .filter(|session| session.active())
            .ok_or_else(|| EXPIRED.into())
    }

    fn allows(&self, kind: Kind) -> bool {
        match kind {
            Kind::Java => self.grant.java,
            Kind::Docker => self.grant.docker,
        }
    }

    fn description(&self) -> Outcome<String> {
        let session = self.live()?;
        let mut permissions = Vec::new();
        if self.grant.java {
            permissions.push("Java 名称、PID 和端口");
        }
        if self.grant.paths {
            permissions.push("应用、工作目录和 Java 完整路径");
        }
        if self.grant.docker {
            permissions.push("Docker 容器、镜像、状态、端口、网络、Compose 和版本");
        }
        Ok(format!(
            "SSH  {} · 主机 {} · 用户 {}（只读查询与刷新：{}）",
            self.id,
            session.address,
            session.user,
            permissions.join("，")
        ))
    }
}

impl Route {
    pub(super) fn catalog(&self) -> Option<Value> {
        matches!(self.action, Action::Targets).then(|| json!(self.targets.iter().map(|item| json!({
            "target": item.id, "java": item.grant.java, "paths": item.grant.paths, "docker": item.grant.docker,
        })).collect::<Vec<_>>()))
    }

    pub(super) fn lifetimes(&self) -> Outcome<Vec<CancellationToken>> {
        if !matches!(self.action, Action::Targets) {
            return Ok(Vec::new());
        }
        self.targets
            .iter()
            .map(|target| Ok(target.live()?.lifetime.clone()))
            .collect()
    }

    pub(super) fn description(&self) -> Outcome<Vec<String>> {
        if !matches!(self.action, Action::Targets) {
            return Ok(Vec::new());
        }
        self.targets.iter().map(Target::description).collect()
    }

    fn target(&self, query: &Query) -> Outcome<&Target> {
        let target = match &query.target {
            Some(id) => self.targets.iter().find(|target| target.id == *id),
            None if self.targets.len() == 1 => self.targets.first(),
            None => None,
        };
        target
            .filter(|target| match self.action {
                Action::List(kind) => target.allows(kind),
                _ => true,
            })
            .ok_or_else(|| "请指定具有此权限的 SSH target，见 dockyard_ssh_targets".into())
    }

    pub(super) fn audit(&self, args: &Map<String, Value>) -> Option<String> {
        let query = Query::parse(args.clone()).ok()?;
        Some(self.target(&query).ok()?.id.clone())
    }

    pub(super) async fn execute(&self, mut args: Map<String, Value>) -> Outcome<Value> {
        if let Some(targets) = self.catalog() {
            if !args.is_empty() {
                return Err(INVALID.into());
            }
            return Ok(json!({"targets": targets}));
        }
        if matches!(self.action, Action::Inventory) {
            args.entry("limit")
                .or_insert_with(|| json!(INVENTORY_LIMIT));
        }
        let query = Query::parse(args)?;
        let target = self.target(&query)?;
        let session = target.live()?;
        let snapshot = if query.refresh {
            session.refresh().await?
        } else {
            session.latest()?
        };
        let filter = Filter {
            query: query.query,
            port: query.port,
            offset: query.offset,
            limit: query.limit,
            paths: target.grant.paths,
        };
        let mut result = match self.action {
            Action::List(kind) => page(&snapshot.data, kind, &filter)?,
            _ => {
                let mut result = json!({});
                for (key, kind) in [("java", Kind::Java), ("docker", Kind::Docker)] {
                    if target.allows(kind) {
                        result[key] = page(&snapshot.data, kind, &filter)?;
                    }
                }
                result
            }
        };
        if !session.active() {
            return Err(EXPIRED.into());
        }
        result["target"] = json!(target.id);
        result["collectedAt"] = json!(snapshot.collected_at);
        Ok(result)
    }
}

#[cfg(test)]
mod tests;
