mod command;
mod config;
mod confirm;
mod files;
mod process;
pub(crate) mod shared;
#[cfg(test)]
pub(crate) mod tests;
pub(crate) mod versions;

use command::Command;
use confirm::Prompt;
use files::Files;
use serde::Serialize;
use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex},
};
use tauri::{State, WebviewWindow};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

type Outcome<T> = Result<T, String>;
const BUSY: &str = "Kubernetes 操作繁忙或请求 ID 重复";
const DISCONNECTED: &str = "Kubernetes 会话已断开，请重新连接";

#[derive(Default)]
pub struct Kube {
    registry: Mutex<Registry>,
    dialog: Arc<tokio::sync::Mutex<()>>,
    downloads: tokio::sync::Mutex<()>,
}

#[derive(Default)]
struct Registry {
    sessions: HashMap<String, Session>,
    active: HashMap<String, CancellationToken>,
    lifetime: CancellationToken,
}

struct Session {
    files: Files,
    environment: String,
    version: String,
    source: &'static str,
    automatic: bool,
    binding: Option<versions::Binding>,
    matching: Option<CancellationToken>,
    contexts: Vec<Context>,
    lifetime: CancellationToken,
}

struct Pending<'a> {
    owner: &'a Kube,
    id: &'a str,
    session: &'a str,
    context: Context,
    namespace: String,
    files: Files,
    cancel: CancellationToken,
}

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        if let Ok(mut registry) = self.owner.registry.lock() {
            if registry.active.get(self.id) == Some(&self.cancel) {
                registry.active.remove(self.id);
            }
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    executable: String,
    config: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Context {
    name: String,
    cluster: String,
    namespace: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    session: String,
    version: String,
    executable: String,
    current: String,
    contexts: Vec<Context>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunResult {
    ok: bool,
    stdout: String,
    stderr: String,
    truncated: bool,
    duration_ms: u64,
    code: Option<i32>,
}

impl Kube {
    pub(crate) fn clear(&self) {
        let mut registry = self
            .registry
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        registry.lifetime.cancel();
        *registry = Registry::default();
    }

    async fn connect<F: Future<Output = Outcome<()>>>(
        &self,
        executable: String,
        config: String,
        environment: String,
        policy: versions::Policy,
        confirm: impl FnOnce(Prompt) -> F,
    ) -> Outcome<Connection> {
        if !matches!(
            environment.as_str(),
            "Local" | "Dev" | "Test" | "Staging" | "Production"
        ) {
            return Err("无效的 Kubernetes 项目环境".into());
        }
        let lifetime = self
            .registry
            .lock()
            .map_err(|_| BUSY)?
            .lifetime
            .child_token();
        let handshake = async {
            let files = Files::inspect(executable, config).await?;
            let expected = policy.expected_version(&files)?;
            confirm(Prompt::trust(&files, policy.automatic)).await?;
            let version = config::version(
                &process::inspect(&files, &["version", "--client", "-o", "json"]).await?,
            )?;
            if expected.is_some_and(|value| value != version) {
                return Err("所选 kubectl 报告的版本与缓存记录不符".into());
            }
            let (current, contexts) = config::summary(
                &process::inspect(&files, &["config", "view", "-o", "json"]).await?,
            )?;
            Ok::<_, String>((files, version, current, contexts))
        };
        let (files, version, current, contexts) = tokio::select! {
            biased;
            _ = lifetime.cancelled() => return Err(DISCONNECTED.into()),
            result = handshake => result?,
        };
        let session = Uuid::new_v4().to_string();
        let mut registry = self.registry.lock().map_err(|_| BUSY)?;
        if lifetime.is_cancelled() {
            return Err(DISCONNECTED.into());
        }
        if registry.sessions.len() >= 16 {
            return Err("Kubernetes 连接数已达上限，请先断开不用的连接".into());
        }
        let executable = files.executable.display().to_string();
        registry.sessions.insert(
            session.clone(),
            Session {
                files,
                environment,
                version: version.clone(),
                source: policy.source(),
                automatic: policy.automatic,
                binding: None,
                matching: None,
                contexts: contexts.clone(),
                lifetime,
            },
        );
        Ok(Connection {
            session,
            version,
            executable,
            current,
            contexts,
        })
    }

    fn register<'a>(
        &'a self,
        session: &'a str,
        context: &str,
        namespace: &str,
        id: &'a str,
    ) -> Outcome<Pending<'a>> {
        let mut registry = self.registry.lock().map_err(|_| BUSY)?;
        registry.check_id(id)?;
        let connection = registry.sessions.get(session).ok_or(DISCONNECTED)?;
        let context = connection
            .contexts
            .iter()
            .find(|entry| entry.name == context)
            .ok_or("请选择该连接中的有效上下文")?
            .clone();
        let namespace = if namespace.is_empty() {
            context.namespace.clone()
        } else if command::label(namespace) {
            namespace.to_owned()
        } else {
            return Err("Kubernetes 命名空间无效".into());
        };
        let (files, lifetime) = connection.selected(&context.name)?;
        let files = files.clone();
        let cancel = lifetime.child_token();
        registry.active.insert(id.into(), cancel.clone());
        Ok(Pending {
            owner: self,
            id,
            session,
            files,
            context,
            namespace,
            cancel,
        })
    }

    fn cancel(&self, id: &str) -> Outcome<()> {
        if let Some(active) = self.registry.lock().map_err(|_| BUSY)?.active.get(id) {
            active.cancel();
        }
        Ok(())
    }

    fn disconnect(&self, session: &str) -> Outcome<()> {
        if let Some(connection) = self
            .registry
            .lock()
            .map_err(|_| BUSY)?
            .sessions
            .remove(session)
        {
            connection.lifetime.cancel();
        }
        Ok(())
    }
}

impl Pending<'_> {
    async fn run<F: Future<Output = Outcome<()>>>(
        self,
        request: Command,
        confirm: impl FnOnce(Prompt) -> F,
    ) -> Outcome<RunResult> {
        let operation = async {
            if let Some(button) = request.change {
                confirm(Prompt::change(
                    &self.context,
                    &self.namespace,
                    button,
                    &request.args,
                ))
                .await?;
            }
            process::run(&self.files, &self.context.name, &self.namespace, &request).await
        };
        let result = tokio::select! {
            biased;
            _ = self.cancel.cancelled() => Err("Kubernetes 操作已取消或连接已断开".into()),
            result = operation => result,
        };
        if matches!(&result, Err(error) if error == files::CHANGED) {
            self.owner.disconnect(self.session)?;
        }
        result
    }
}

fn main_window(window: &WebviewWindow) -> Outcome<()> {
    if window.label() != "main" {
        return Err("仅主窗口可以操作 Kubernetes".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn kube_probe(window: WebviewWindow) -> Outcome<Probe> {
    main_window(&window)?;
    tokio::task::spawn_blocking(files::probe)
        .await
        .map_err(|_| "无法探测 Kubernetes 文件".into())
}

#[tauri::command]
pub async fn kube_run(
    window: WebviewWindow,
    kube: State<'_, Kube>,
    session: String,
    context: String,
    namespace: String,
    id: String,
    command: String,
) -> Outcome<RunResult> {
    main_window(&window)?;
    let request = Command::parse(&command)?;
    let pending = kube.register(&session, &context, &namespace, &id)?;
    let scope = pending.select_namespace()?;
    let verifies = request.args == ["get", "pods"];
    let result = pending
        .run(request, |prompt| prompt.show(&window, &kube.dialog))
        .await?;
    if verifies && result.ok {
        scope.verify()?;
    }
    Ok(result)
}

#[tauri::command]
pub async fn kube_cancel(window: WebviewWindow, kube: State<'_, Kube>, id: String) -> Outcome<()> {
    main_window(&window)?;
    kube.cancel(&id)
}

#[tauri::command]
pub async fn kube_disconnect(
    window: WebviewWindow,
    kube: State<'_, Kube>,
    session: String,
) -> Outcome<()> {
    main_window(&window)?;
    kube.disconnect(&session)
}
