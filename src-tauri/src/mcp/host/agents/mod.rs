mod projects;
mod runtime;
mod store;

use super::{catalog, http, prepare, Host, Hub, Outcome};
pub(super) use projects::{Access, Link};
use projects::{Directory, Project};
use runtime::{Registry, Status};
use serde::Deserialize;
use store::{Config, Saved};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tokio::sync::{Mutex, MutexGuard, OnceCell};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Default)]
pub(crate) struct Agents {
    directory: Directory,
    registry: OnceCell<Mutex<Registry>>,
    changes: Mutex<()>,
    shutdown: CancellationToken,
}

impl Agents {
    pub(super) fn current_scope(&self, id: Uuid, environment: &str) -> bool {
        self.directory.current_scope(id, environment)
    }

    pub(crate) fn shutdown(&self) {
        self.shutdown.cancel();
    }

    async fn registry(&self, window: &WebviewWindow) -> Outcome<MutexGuard<'_, Registry>> {
        self.open_registry(main_window(window)?).await
    }

    pub(crate) async fn start_in_tray(&self, app: &AppHandle) -> Outcome<bool> {
        let payload = zeroize::Zeroizing::new(
            crate::storage::load_state(app.clone())
                .await?
                .ok_or("尚未添加项目")?,
        );
        self.directory.restore(&payload)?;
        drop(payload);
        let registry = self.open_registry(app).await?;
        let mut running = false;
        for item in registry.items.iter().filter(|item| item.saved.enabled) {
            item.access()?;
            running = true;
        }
        Ok(running)
    }

    async fn open_registry(&self, app: &AppHandle) -> Outcome<MutexGuard<'_, Registry>> {
        let registry = self
            .registry
            .get_or_try_init(|| async {
                let root = app
                    .path()
                    .app_local_data_dir()
                    .map_err(|_| "无法定位应用目录")?;
                Registry::restore(
                    root,
                    self.directory.clone(),
                    self.shutdown.clone(),
                    Some(app),
                )
                .await
                .map(Mutex::new)
            })
            .await?;
        Ok(registry.lock().await)
    }

    fn change(&self) -> Outcome<MutexGuard<'_, ()>> {
        self.changes
            .try_lock()
            .map_err(|_| "请先完成正在处理的 Agent 操作".into())
    }
}

fn main_window(window: &WebviewWindow) -> Outcome<&AppHandle> {
    if window.label() != "main" {
        return Err("仅主窗口可以管理常驻 Agent".into());
    }
    Ok(window.app_handle())
}

async fn confirm(app: &AppHandle, title: &str, message: String) -> Outcome<()> {
    if message.chars().count() > 3200 {
        return Err("授权内容过长，请减少授权项目或工具数量".into());
    }
    app.state::<Hub>().confirm(app, title, message).await
}

#[tauri::command]
pub(crate) fn agent_sync(
    window: WebviewWindow,
    state: State<'_, Agents>,
    current: Option<Uuid>,
    projects: Vec<Project>,
) -> Outcome<()> {
    let app = main_window(&window)?;
    let changed = state.directory.replace(current, projects);
    if changed.as_ref().map_or(true, |changed| *changed) {
        app.state::<Host>().clear();
    }
    changed.map(|_| ())
}

#[tauri::command]
pub(crate) async fn agent_list(
    window: WebviewWindow,
    state: State<'_, Agents>,
) -> Outcome<Vec<Status>> {
    let registry = state.registry(&window).await?;
    Ok(registry.items.iter().map(|item| item.status()).collect())
}

#[tauri::command]
pub(crate) async fn agent_background(
    window: WebviewWindow,
    state: State<'_, Agents>,
) -> Outcome<()> {
    let _change = state.change()?;
    if !state
        .registry(&window)
        .await?
        .items
        .iter()
        .any(|item| item.access().is_ok())
    {
        return Err("请先启动一个常驻 Agent".into());
    }
    crate::tray::background(&window)
}

#[tauri::command]
pub(crate) async fn agent_token(
    window: WebviewWindow,
    state: State<'_, Agents>,
    id: Uuid,
) -> Outcome<String> {
    let registry = state.registry(&window).await?;
    Ok(registry.find(id)?.saved.token.clone())
}

#[tauri::command]
pub(crate) async fn agent_save(
    window: WebviewWindow,
    state: State<'_, Agents>,
    config: Config,
) -> Outcome<Status> {
    let app = main_window(&window)?;
    let _change = state.change()?;
    let saved = {
        let registry = state.registry(&window).await?;
        let previous = config.id.map(|id| registry.find(id)).transpose()?;
        let saved = Saved::prepare(config, &state.directory, previous.map(|item| &item.saved))?;
        registry.candidate(saved.id, Some(&saved))?;
        saved
    };
    let prompt = saved.prompt(&state.directory)?;
    confirm(app, "Dockyard · 保存常驻 Agent", prompt.clone()).await?;
    if prompt != saved.prompt(&state.directory)? {
        return Err("项目已变化，请重新确认授权".into());
    }
    let id = saved.id;
    let mut registry = state.registry(&window).await?;
    registry.apply(id, Some(saved), Some(app)).await?;
    Ok(registry.find(id)?.status())
}

#[tauri::command]
pub(crate) async fn agent_authorize(
    window: WebviewWindow,
    state: State<'_, Agents>,
    id: Uuid,
    scope: Uuid,
    project: Uuid,
    environment: String,
    options: catalog::Options,
) -> Outcome<()> {
    let app = main_window(&window)?;
    let _change = state.change()?;
    if !options.agent_only() {
        return Err("项目和端口权限请在 Agent 配置中管理".into());
    }
    let (access, heading) = {
        let registry = state.registry(&window).await?;
        let agent = registry.find(id)?;
        (agent.access()?, agent.saved.heading())
    };
    let cancel = access.reserve(scope, project, &environment)?;
    let result = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err("授权范围已变化，请重新选择".into()),
        result = async {
            let tools = prepare(app, &options, &cancel).await?;
            let details = catalog::linked_details(&tools)?.join("\n");
            let message = format!("{heading}\n\n允许持有该令牌的客户端使用以下工具\n{details}\n\n切换项目或环境、断开连接时撤销。变更和上游调用仍需逐次确认。");
            confirm(app, "Dockyard · 授权 Agent 工具", message).await?;
            access.authorize(scope, tools)
        } => result,
    };
    if result.is_err() {
        access.revoke(scope);
    } else {
        let access = std::sync::Arc::downgrade(&access);
        tokio::spawn(async move {
            cancel.cancelled().await;
            if let Some(access) = access.upgrade() {
                access.revoke(scope);
            }
        });
    }
    result
}

#[tauri::command]
pub(crate) async fn agent_revoke(
    window: WebviewWindow,
    state: State<'_, Agents>,
    id: Uuid,
    scope: Uuid,
) -> Outcome<()> {
    let registry = state.registry(&window).await?;
    if let Ok(access) = registry.find(id).and_then(runtime::Instance::access) {
        access.revoke(scope);
    }
    Ok(())
}

fn shared(app: &AppHandle) -> Outcome<Link> {
    let host = app.state::<Host>();
    let slot = host.slot();
    let running = slot
        .as_ref()
        .filter(|slot| !slot.cancel.is_cancelled())
        .and_then(|slot| slot.running.as_ref())
        .ok_or("请先开启当前项目的临时共享")?;
    if !running.gateway.tools.iter().any(catalog::Entry::linkable) {
        return Err("本次共享没有 SSH、Kubernetes、HTTP 或上游工具".into());
    }
    Ok(Link {
        tools: running.gateway.tools.clone(),
        cancel: running.gateway.cancel.child_token(),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Action {
    Start,
    Stop,
    Rotate,
    Remove,
    Link,
    Unlink,
}

#[tauri::command]
pub(crate) async fn agent_action(
    window: WebviewWindow,
    state: State<'_, Agents>,
    id: Uuid,
    action: Action,
) -> Outcome<()> {
    let app = main_window(&window)?;
    let _change = state.change()?;
    let mut saved = state.registry(&window).await?.find(id)?.saved.clone();
    match action {
        Action::Link | Action::Unlink => {
            let access = state.registry(&window).await?.find(id)?.access()?;
            if matches!(action, Action::Unlink) {
                access.bind(None);
                return Ok(());
            }
            let project = access.current()?;
            let live = shared(app)?;
            let details = catalog::linked_details(&live.tools)?.join("\n");
            let message = format!("{}\n\n允许持有该 Agent 令牌的客户端临时使用以下工具\n{details}\n\n停止共享、切换项目或环境、断开连接时撤销。上游调用和集群变更仍需逐次确认。", saved.heading());
            confirm(app, "Dockyard · 临时接入共享工具", message).await?;
            if live.cancel.is_cancelled() || access.current()? != project {
                return Err("共享范围已变化，请重新接入".into());
            }
            access.bind(Some(live));
            return Ok(());
        }
        Action::Start => saved.enabled = true,
        Action::Stop => saved.enabled = false,
        Action::Rotate => {
            confirm(
                app,
                "Dockyard · 重置 Agent 令牌",
                format!(
                    "{}\n\n旧令牌将立即失效，并撤销临时工具。请同步更新客户端配置。",
                    saved.heading()
                ),
            )
            .await?;
            saved.token = http::new_token();
        }
        Action::Remove => {
            confirm(
                app,
                "Dockyard · 删除常驻 Agent",
                format!(
                    "{}\n\n将停止此服务并删除配置和令牌。此操作无法撤销。",
                    saved.heading()
                ),
            )
            .await?;
        }
    }
    let next = (!matches!(action, Action::Remove)).then_some(saved);
    let mut registry = state.registry(&window).await?;
    registry.apply(id, next, Some(app)).await
}

#[cfg(test)]
mod tests;
