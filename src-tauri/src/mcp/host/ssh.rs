use super::super::printable;
use super::catalog::{Entry, Source};
use super::Outcome;
use crate::ssh::{
    inventory::shared::{page, Filter, Kind},
    Session, Ssh,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::sync::{Arc, Weak};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const TARGET: &str = "s1";
const EXPIRED: &str = "SSH 授权已失效，请在工作台重新连接并授权";
const INVALID: &str = "SSH 查询参数无效，请检查目标、搜索词、端口及分页范围";

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Grant {
    session: Uuid,
    java: bool,
    paths: bool,
    docker: bool,
}

pub(super) struct Route {
    session: Weak<Session>,
    grant: Grant,
    kind: Option<Kind>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, default)]
struct Query {
    target: String,
    query: String,
    port: Option<u16>,
    offset: usize,
    limit: usize,
    refresh: bool,
}

impl Default for Query {
    fn default() -> Self {
        Self {
            target: TARGET.into(),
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
        if parsed.target != TARGET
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

fn schema() -> Value {
    json!({
        "type":"object", "additionalProperties":false,
        "properties":{
            "target":{"type":"string","enum":[TARGET],"default":TARGET},
            "query":{"type":"string","maxLength":128,"description":"仅检索已授权字段，空格分隔的词需同时匹配"},
            "port":{"type":"integer","minimum":1,"maximum":65535,"description":"精确匹配 TCP 监听端口或 Docker 主机侧、容器侧端口"},
            "offset":{"type":"integer","minimum":0,"maximum":4096,"default":0},
            "limit":{"type":"integer","minimum":1,"maximum":100,"default":30},
            "refresh":{"type":"boolean","default":false,"description":"默认读取最近一次成功清单，collectedAt 为 Unix 毫秒。设为 true 重新执行固定只读采集，翻页时请保持 false"}
        }
    })
}

pub(super) fn entries(ssh: &Ssh, grant: Grant) -> Outcome<Vec<Entry>> {
    if !grant.java && (grant.paths || !grant.docker) {
        return Err("请至少选择 Java 或 Docker，完整路径仅随 Java 清单授权".into());
    }
    let session = ssh.shared(grant.session)?;
    let route = |kind| {
        Source::Ssh(Route {
            session: Arc::downgrade(&session),
            grant,
            kind,
        })
    };
    let mut tools = vec![Entry::read_only(
        "dockyard_ssh_targets",
        "列出本次共享的 SSH 临时目标和 Java、完整路径、Docker 读取权限",
        json!({"type":"object","properties":{},"additionalProperties":false}),
        route(None),
    )];
    if grant.java {
        tools.push(Entry::read_only(
            "dockyard_ssh_java",
            if grant.paths {
                "查询 Java 名称、PID、TCP 监听端口、应用路径、工作目录和 Java 可执行文件"
            } else {
                "查询 Java 名称、PID 和 TCP 监听端口，不含完整路径"
            },
            schema(),
            route(Some(Kind::Java)),
        ));
    }
    if grant.docker {
        tools.push(Entry::read_only(
            "dockyard_ssh_docker",
            "查询 Docker 容器、镜像、状态、端口映射、网络、Compose 服务和版本",
            schema(),
            route(Some(Kind::Docker)),
        ));
    }
    Ok(tools)
}

impl Route {
    fn live(&self) -> Outcome<Arc<Session>> {
        self.session
            .upgrade()
            .filter(|session| session.active())
            .ok_or_else(|| EXPIRED.into())
    }

    pub(super) fn lifetime(&self) -> Outcome<Option<CancellationToken>> {
        Ok(self.kind.is_none().then_some(self.live()?.lifetime.clone()))
    }

    pub(super) fn description(&self) -> Outcome<Option<String>> {
        if self.kind.is_some() {
            return Ok(None);
        }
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
        Ok(Some(format!(
            "SSH  {TARGET} · 主机 {} · 用户 {}（只读查询与刷新：{}）",
            session.address,
            session.user,
            permissions.join("，")
        )))
    }

    pub(super) fn audit(&self) -> Option<String> {
        self.kind.map(|_| TARGET.into())
    }

    pub(super) async fn execute(&self, args: Map<String, Value>) -> Outcome<Value> {
        let session = self.live()?;
        let Some(kind) = self.kind else {
            if !args.is_empty() {
                return Err(INVALID.into());
            }
            return Ok(json!({"targets":[{
                "target": TARGET, "java":self.grant.java, "paths":self.grant.paths, "docker":self.grant.docker
            }]}));
        };
        let query = Query::parse(args)?;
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
            paths: self.grant.paths,
        };
        let mut result = page(&snapshot.data, kind, &filter)?;
        if !session.active() {
            return Err(EXPIRED.into());
        }
        result["target"] = json!(TARGET);
        result["collectedAt"] = json!(snapshot.collected_at);
        Ok(result)
    }
}

#[cfg(test)]
mod tests;
