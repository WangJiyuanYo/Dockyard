pub(crate) mod agents;
mod catalog;
mod http;
mod kubernetes;
mod requests;
mod service;
mod ssh;

use super::{Hub, Outcome};
use catalog::{Entry, Options, Summary};
use serde::Serialize;
use service::Gateway;
use std::sync::{Arc, Mutex, MutexGuard, RwLock};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Default)]
pub(crate) struct Host(Mutex<Option<Slot>>);

struct Slot {
    scope: Uuid,
    cancel: CancellationToken,
    running: Option<Running>,
}

struct Running {
    gateway: Gateway,
    url: String,
    token: String,
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    time: u64,
    tool: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    namespace: Option<String>,
    ok: bool,
    duration_ms: u64,
}

#[derive(Serialize)]
pub(crate) struct Published {
    url: String,
    token: String,
    tools: Vec<String>,
    calls: Vec<Record>,
}

impl Running {
    fn published(&self) -> Published {
        Published {
            url: self.url.clone(),
            token: self.token.clone(),
            tools: self
                .gateway
                .tools
                .iter()
                .map(|item| item.tool.name.to_string())
                .collect(),
            calls: self
                .gateway
                .calls
                .lock()
                .unwrap_or_else(|err| err.into_inner())
                .iter()
                .cloned()
                .collect(),
        }
    }
}

impl Host {
    fn slot(&self) -> MutexGuard<'_, Option<Slot>> {
        self.0.lock().unwrap_or_else(|err| err.into_inner())
    }

    pub(crate) fn clear(&self) {
        *self.slot() = None;
    }

    fn stop(&self, scope: Uuid) {
        let mut slot = self.slot();
        if slot.as_ref().is_some_and(|current| current.scope == scope) {
            *slot = None;
        }
    }

    fn reserve(&self, scope: Uuid) -> Outcome<CancellationToken> {
        let mut slot = self.slot();
        if slot
            .as_ref()
            .is_some_and(|current| !current.cancel.is_cancelled())
        {
            return Err("已有共享或正在等待授权，请先停止共享".into());
        }
        let cancel = CancellationToken::new();
        *slot = Some(Slot {
            scope,
            cancel: cancel.clone(),
            running: None,
        });
        Ok(cancel)
    }
}

fn check(window: &WebviewWindow, scope: &str) -> Outcome<Uuid> {
    if window.label() != "main" {
        return Err("仅主窗口可以配置共享".into());
    }
    Uuid::parse_str(scope).map_err(|_| "共享标识无效".into())
}

fn revoke_on_close(lifetime: CancellationToken, revoked: CancellationToken) {
    tokio::spawn(async move {
        tokio::select! {
            _ = lifetime.cancelled() => revoked.cancel(),
            _ = revoked.cancelled() => {}
        }
    });
}

async fn prepare(
    app: &AppHandle,
    options: &Options,
    cancel: &CancellationToken,
) -> Outcome<Vec<Entry>> {
    let hub = app.state::<Hub>();
    let tools = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        catalog::prepare(
            &hub,
            options,
            &app.state::<crate::kube::Kube>(),
            &app.state::<crate::ssh::Ssh>(),
        ),
    )
    .await
    .map_err(|_| "准备共享超时，请检查上游连接")??;
    for entry in &tools {
        let revoked = cancel.clone();
        match &entry.source {
            catalog::Source::Kubernetes(route) => {
                for target in route.catalog() {
                    revoke_on_close(target.scope.lifetime.clone(), cancel.clone());
                }
            }
            catalog::Source::Ssh(route) => {
                for lifetime in route.lifetimes()? {
                    revoke_on_close(lifetime, cancel.clone());
                }
            }
            catalog::Source::Http(route) => route.check_scope(app)?,
            catalog::Source::Upstream { session, .. } => {
                let mut stopped = session.stopped.subscribe();
                if *stopped.borrow() {
                    return Err("上游连接已关闭".into());
                }
                tokio::spawn(async move {
                    tokio::select! {
                        _ = stopped.changed() => revoked.cancel(),
                        _ = revoked.cancelled() => {}
                    }
                });
            }
            _ => {}
        }
    }
    Ok(tools)
}

async fn start(app: &AppHandle, options: Options, cancel: CancellationToken) -> Outcome<Running> {
    let tools = prepare(app, &options, &cancel).await?;
    let prompt = options.prompt(&tools)?;
    app.state::<Hub>()
        .confirm(app, "Dockyard · 确认开启 MCP 共享", prompt)
        .await?;
    let gateway = Gateway {
        agent: None,
        app: Some(app.clone()),
        tools: Arc::new(tools),
        workspace: Arc::new(RwLock::new(options.workspace)),
        cancel,
        calls: Default::default(),
        gate: Arc::new(tokio::sync::Semaphore::new(4)),
    };
    http::listen(gateway, options.port).await
}

#[tauri::command]
pub(crate) async fn share_start(
    window: WebviewWindow,
    state: State<'_, Host>,
    scope: String,
    options: Options,
) -> Outcome<Published> {
    let scope = check(&window, &scope)?;
    let cancel = state.reserve(scope)?;
    let result = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err("已取消共享".into()),
        value = start(window.app_handle(), options, cancel.clone()) => value,
    };
    let mut slot = state.slot();
    let current = slot
        .as_mut()
        .filter(|item| item.scope == scope && !cancel.is_cancelled())
        .ok_or("共享范围已变化，请重新开启")?;
    match result {
        Ok(running) => {
            let info = running.published();
            current.running = Some(running);
            Ok(info)
        }
        Err(message) => {
            cancel.cancel();
            *slot = None;
            Err(message)
        }
    }
}

#[tauri::command]
pub(crate) fn share_status(
    window: WebviewWindow,
    state: State<'_, Host>,
    scope: String,
) -> Outcome<Option<Published>> {
    let scope = check(&window, &scope)?;
    let slot = state.slot();
    Ok(slot
        .as_ref()
        .filter(|item| item.scope == scope && !item.cancel.is_cancelled())
        .and_then(|current| current.running.as_ref())
        .map(Running::published))
}

#[tauri::command]
pub(crate) fn share_summary(
    window: WebviewWindow,
    state: State<'_, Host>,
    scope: String,
    summary: Summary,
) -> Outcome<()> {
    let scope = check(&window, &scope)?;
    let slot = state.slot();
    let running = slot
        .as_ref()
        .filter(|item| item.scope == scope)
        .and_then(|current| current.running.as_ref())
        .ok_or("共享已停止")?;
    let mut workspace = running
        .gateway
        .workspace
        .write()
        .map_err(|_| "无法更新共享摘要")?;
    let previous = workspace.as_ref().ok_or("未授权工作区摘要")?;
    if summary.name != previous.name || summary.env != previous.env || !summary.valid() {
        return Err("工作区已变化，请重新开启共享".into());
    }
    *workspace = Some(summary);
    Ok(())
}

#[tauri::command]
pub(crate) fn share_stop(
    window: WebviewWindow,
    state: State<'_, Host>,
    scope: String,
) -> Outcome<()> {
    state.stop(check(&window, &scope)?);
    Ok(())
}

#[cfg(test)]
mod tests;
