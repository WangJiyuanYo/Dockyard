use super::{command, Command, Kube, Outcome, Pending, Prompt, BUSY, DISCONNECTED};
use serde::Serialize;
use std::{
    future::Future,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tauri::WebviewWindow;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

mod output;

const STALE: &str = "请先在工作台连接目标集群，并成功查询该命名空间的 Pod";
const INVALID: &str = "Kubernetes 资源名称、类型或参数无效";
pub(crate) const BASIC: [&str; 3] = ["pods", "deployments", "services"];
pub(crate) const EXTENDED: [&str; 6] = [
    "statefulsets",
    "daemonsets",
    "replicasets",
    "jobs",
    "ingresses",
    "events",
];

pub(super) struct Namespace {
    name: String,
    lifetime: CancellationToken,
    verified: AtomicBool,
}

impl Namespace {
    pub(super) fn verify(&self) -> Outcome<()> {
        if self.lifetime.is_cancelled() {
            return Err(STALE.into());
        }
        self.verified.store(true, Ordering::Release);
        Ok(())
    }
}

impl Pending<'_> {
    pub(super) fn select_namespace(&self) -> Outcome<Arc<Namespace>> {
        let mut registry = self.owner.registry.lock().map_err(|_| BUSY)?;
        let connection = registry
            .sessions
            .get_mut(self.session)
            .ok_or(DISCONNECTED)?;
        let lifetime = connection.selected(&self.context.name)?.1.clone();
        if self.cancel.is_cancelled() {
            return Err(STALE.into());
        }
        let binding = connection.binding.as_mut().ok_or(STALE)?;
        if let Some(scope) = &binding.namespace {
            if scope.name == self.namespace {
                return Ok(scope.clone());
            }
            scope.lifetime.cancel();
        }
        let scope = Arc::new(Namespace {
            name: self.namespace.clone(),
            lifetime: lifetime.child_token(),
            verified: AtomicBool::new(false),
        });
        binding.namespace = Some(scope.clone());
        Ok(scope)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Scope {
    #[serde(skip)]
    session: String,
    #[serde(skip)]
    pub lifetime: CancellationToken,
    pub cluster: String,
    pub context: String,
    pub namespace: String,
    pub environment: String,
    pub client_version: String,
    pub server_version: String,
    pub production: bool,
}

fn production(value: &str) -> bool {
    value.contains("生产")
        || value
            .split(|ch: char| !ch.is_ascii_alphabetic())
            .any(|part| {
                ["prod", "production"]
                    .iter()
                    .any(|marker| part.eq_ignore_ascii_case(marker))
            })
}

pub(crate) enum Request<'a> {
    Get(&'a str),
    Overview,
    Describe(&'a str, &'a str),
    Logs {
        pod: &'a str,
        container: Option<&'a str>,
        tail: u64,
        previous: bool,
        timestamps: bool,
        filter: Option<&'a str>,
    },
    Events,
    Namespaces,
    Nodes,
    Images(&'a str, &'a str),
    Rollout(&'a str),
    Restart(&'a str),
    Scale(&'a str, u64),
}

impl Request<'_> {
    fn command(&self) -> Outcome<Command> {
        let supported = |kind| BASIC.contains(&kind) || EXTENDED.contains(&kind);
        let input = match self {
            Self::Get(kind) if BASIC.contains(kind) => return Command::shared(kind),
            Self::Get(kind) if EXTENDED.contains(kind) => format!("get {kind} -o wide"),
            Self::Overview => {
                return Ok(Command {
                    args: ["get", "pods,deployments,services", "-o", "wide"]
                        .map(str::to_owned)
                        .into(),
                    change: None,
                })
            }
            Self::Describe(kind, name) if supported(kind) && command::name(name) => {
                format!("describe {kind} {name}")
            }
            Self::Logs {
                pod,
                container,
                tail,
                previous,
                timestamps,
                filter,
            } if command::name(pod)
                && container.is_none_or(command::label)
                && (1..=2000).contains(tail)
                && filter.is_none_or(|value| {
                    !value.is_empty()
                        && value.chars().count() <= 128
                        && !super::files::unsafe_text(value)
                }) =>
            {
                let mut input = format!("logs {pod} --tail={tail}");
                if let Some(name) = container {
                    input.push_str(&format!(" -c {name}"));
                }
                if *previous {
                    input.push_str(" --previous");
                }
                if *timestamps {
                    input.push_str(" --timestamps");
                }
                input
            }
            Self::Events => "get events -o wide".into(),
            Self::Namespaces => "get namespaces -o wide".into(),
            Self::Nodes => "get nodes -o wide".into(),
            Self::Images(kind, name) if command::name(name) => {
                let path = match *kind {
                    "pods" => "jsonpath={.spec.containers[*].image}",
                    "deployments" => "jsonpath={.spec.template.spec.containers[*].image}",
                    _ => return Err(INVALID.into()),
                };
                return Ok(Command {
                    args: ["get", kind, name, "-o", path].map(str::to_owned).into(),
                    change: None,
                });
            }
            Self::Rollout(name) if command::name(name) => {
                format!("rollout status deployment/{name} --watch=false")
            }
            Self::Restart(name) if command::name(name) => {
                format!("rollout restart deployment/{name}")
            }
            Self::Scale(name, count) if command::name(name) && *count <= 1000 => {
                format!("scale deployment/{name} --replicas={count}")
            }
            _ => return Err(INVALID.into()),
        };
        Command::parse(&input)
    }
}

pub(crate) struct Destination<'a> {
    pub scope: &'a Scope,
    pub id: &'a str,
    pub label: &'a str,
}

impl Destination<'_> {
    async fn approve<F: Future<Output = Outcome<()>>>(
        &self,
        mut prompt: Prompt,
        stop_all: bool,
        confirm: impl Fn(Prompt) -> F,
    ) -> Outcome<()> {
        let scope = self.scope;
        let warning = if stop_all {
            "警告：缩容至 0 将停止该部署的所有副本。\n"
        } else {
            ""
        };
        let message = format!(
            "本机 MCP 客户端请求变更。结果将返回给该客户端。\n目标　{} · {}\n环境　{}\n{warning}\n{}",
            self.id, self.label, scope.environment, prompt.message
        );
        if message.chars().count() > 1800 || scope.lifetime.is_cancelled() {
            return Err("目标已失效或确认信息过长".into());
        }
        prompt.title = "Dockyard · 确认 MCP 集群变更";
        prompt.message = message.clone();
        confirm(prompt).await?;
        if scope.production && !scope.lifetime.is_cancelled() {
            confirm(Prompt {
                title: "Dockyard · 再次确认生产变更",
                button: "确认生产变更",
                message: format!("生产环境风险。请再次核对集群、命名空间及服务影响。\n\n{message}"),
            })
            .await?;
        }
        if scope.lifetime.is_cancelled() {
            return Err(STALE.into());
        }
        Ok(())
    }
}

impl Kube {
    pub(crate) fn shared_scope(
        &self,
        session: &str,
        context: &str,
        namespace: &str,
    ) -> Outcome<Scope> {
        let registry = self.registry.lock().map_err(|_| BUSY)?;
        let connection = registry.sessions.get(session).ok_or(DISCONNECTED)?;
        connection.selected(context)?;
        let selected = connection
            .contexts
            .iter()
            .find(|item| item.name == context)
            .ok_or(STALE)?;
        let binding = connection.binding.as_ref().ok_or(STALE)?;
        let scope = binding
            .namespace
            .as_ref()
            .filter(|scope| {
                scope.name == namespace
                    && scope.verified.load(Ordering::Acquire)
                    && !scope.lifetime.is_cancelled()
            })
            .ok_or(STALE)?;
        let production = [
            &connection.environment[..],
            &selected.cluster,
            context,
            namespace,
        ]
        .into_iter()
        .any(production);
        Ok(Scope {
            session: session.to_owned(),
            lifetime: scope.lifetime.child_token(),
            context: context.into(),
            cluster: selected.cluster.clone(),
            namespace: namespace.into(),
            client_version: binding.client_version.clone(),
            server_version: binding.server_version.clone(),
            environment: connection.environment.clone(),
            production,
        })
    }

    pub(crate) async fn shared_run(
        &self,
        window: &WebviewWindow,
        target: Destination<'_>,
        request: Request<'_>,
    ) -> Outcome<String> {
        self.execute_shared(target, request, |prompt| prompt.show(window, &self.dialog))
            .await
    }

    pub(super) async fn execute_shared<F: Future<Output = Outcome<()>>>(
        &self,
        target: Destination<'_>,
        request: Request<'_>,
        confirm: impl Fn(Prompt) -> F,
    ) -> Outcome<String> {
        let scope = target.scope;
        let command = request.command()?;
        let stop_all = matches!(request, Request::Scale(_, 0));
        let id = Uuid::new_v4().to_string();
        let pending = self.register(&scope.session, &scope.context, &scope.namespace, &id)?;
        let result = tokio::select! {
            biased;
            _ = scope.lifetime.cancelled() => return Err(STALE.into()),
            value = pending.run(command, |prompt| async {
                tokio::time::timeout(
                    std::time::Duration::from_secs(100),
                    target.approve(prompt, stop_all, confirm),
                ).await.map_err(|_| "MCP 变更确认超时，未执行命令")?
            }) => value?,
        };
        if !result.ok {
            return Err(result.stderr);
        }
        let filter = match request {
            Request::Logs { filter, .. } => filter,
            _ => None,
        };
        let text = if result.stdout.is_empty() {
            &result.stderr
        } else {
            &result.stdout
        };
        Ok(output::clean(
            text,
            matches!(request, Request::Describe(..)),
            filter,
            result.truncated,
        ))
    }
}

#[cfg(test)]
mod tests;
