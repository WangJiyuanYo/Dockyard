mod credentials;
pub(crate) mod inventory;
mod session;
mod transport;
mod trust;

use inventory::Inventory;
use serde::{Deserialize, Serialize};
pub(crate) use session::Session;
use std::{
    collections::HashMap,
    net::IpAddr,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Manager, State, WebviewWindow};
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use zeroize::Zeroize;

type Outcome<T> = Result<T, String>;
type Reply = oneshot::Sender<Outcome<Inventory>>;
const OFFLINE: &str = "SSH 会话已断开，请重新连接";
const BUSY: &str = "已有 SSH 操作进行中，请稍后重试";
const IDLE: Duration = Duration::from_secs(15 * 60);
const MAX_SESSIONS: usize = 12;

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Auth {
    Password,
    Key,
    Inline,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Request {
    id: Uuid,
    host: String,
    port: u16,
    user: String,
    auth: Auth,
    key_path: String,
    #[serde(default)]
    key_content: String,
    secret: String,
    credential: Option<credentials::Access>,
}

impl Drop for Request {
    fn drop(&mut self) {
        self.secret.zeroize();
        self.key_content.zeroize();
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Connected {
    fingerprint: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    credential_id: Option<Uuid>,
}

fn endpoint(host: &str, port: u16) -> Outcome<(String, String)> {
    if port == 0 {
        return Err("SSH 端口应在 1–65535 之间".into());
    }
    let address = host
        .strip_prefix('[')
        .and_then(|name| name.strip_suffix(']'))
        .unwrap_or(host);
    if let Ok(ip) = address.parse::<IpAddr>() {
        return Ok((
            ip.to_string(),
            std::net::SocketAddr::new(ip, port).to_string(),
        ));
    }
    let name = host.strip_suffix('.').unwrap_or(host).to_ascii_lowercase();
    if name.len() > 253
        || !name.split('.').all(|part| {
            !part.is_empty()
                && part.len() <= 63
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        })
    {
        return Err("请输入服务器 IP 或主机名，端口请单独填写".into());
    }
    Ok((name.clone(), format!("{name}:{port}")))
}

fn unsafe_char(value: char) -> bool {
    value.is_control()
        || matches!(value, '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
}

impl Request {
    fn validate(&mut self) -> Outcome<String> {
        let (host, label) = endpoint(&self.host, self.port)?;
        self.host = host;
        if self.id.is_nil()
            || self.user.is_empty()
            || self.user.len() > 128
            || self
                .user
                .contains(|value: char| unsafe_char(value) || value.is_whitespace())
        {
            return Err("请检查 SSH 用户名和连接标识".into());
        }
        match self.auth {
            Auth::Password => self.key_path.clear(),
            Auth::Key => trust::validate_key_path(&self.key_path)?,
            Auth::Inline if !self.key_path.is_empty() => {
                return Err("粘贴私钥时不能同时指定私钥文件".into());
            }
            Auth::Inline => {}
        }
        if let Some(access) = &self.credential {
            access.validate()?;
            if access.reuse.is_some() {
                if !self.secret.is_empty() || !self.key_content.is_empty() {
                    return Err("使用已保存凭据时请勿同时提交新凭据".into());
                }
                return Ok(label);
            }
        }
        self.validate_input()?;
        Ok(label)
    }

    fn validate_input(&self) -> Outcome<()> {
        if self.secret.len() > 4096 || self.secret.contains('\0') {
            return Err("SSH 凭据格式无效或过长".into());
        }
        if self.secret.contains("PRIVATE KEY-----") || self.secret.contains("PuTTY-User-Key-File-")
        {
            return Err("请将私钥填入「粘贴私钥」的私钥内容框".into());
        }
        if self.auth != Auth::Inline && !self.key_content.is_empty() {
            return Err("当前认证方式不接受私钥正文".into());
        }
        if self.auth == Auth::Password && self.secret.is_empty() {
            return Err(String::from("请输入登录密码"));
        }
        if self.auth == Auth::Inline {
            trust::validate_inline_key(&self.key_content)?;
        }
        Ok(())
    }
}

#[derive(Default)]
pub(crate) struct Ssh {
    sessions: Mutex<HashMap<Uuid, Slot>>,
    trust: tokio::sync::Mutex<()>,
    dialog: Arc<tokio::sync::Mutex<()>>,
}

struct Slot {
    label: String,
    stop: CancellationToken,
    session: Option<Arc<Session>>,
}

impl Slot {
    fn active(&self) -> bool {
        !self.stop.is_cancelled() && self.session.as_ref().is_none_or(|session| session.active())
    }
}

impl Ssh {
    fn reserve(&self, id: Uuid, label: String) -> Outcome<CancellationToken> {
        let mut sessions = self.sessions.lock().map_err(|_| BUSY)?;
        sessions.retain(|_, slot| slot.active());
        if sessions.contains_key(&id) {
            return Err(BUSY.into());
        }
        if sessions.len() >= MAX_SESSIONS {
            return Err(format!(
                "最多同时连接 {MAX_SESSIONS} 台 SSH 服务器，请先断开一台"
            ));
        }
        let stop = CancellationToken::new();
        sessions.insert(
            id,
            Slot {
                label,
                stop: stop.clone(),
                session: None,
            },
        );
        Ok(stop)
    }

    fn live(&self, id: Uuid) -> Option<Arc<Session>> {
        let sessions = self.sessions.lock().ok()?;
        sessions
            .get(&id)
            .filter(|slot| slot.active())?
            .session
            .clone()
    }

    pub(crate) fn shared(&self, id: Uuid) -> Outcome<Arc<Session>> {
        let session = self.live(id).ok_or(OFFLINE)?;
        session.latest()?;
        Ok(session)
    }

    fn disconnect(&self, id: Uuid) {
        let mut sessions = self
            .sessions
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(slot) = sessions.remove(&id) {
            slot.stop.cancel();
        }
    }

    pub(crate) fn clear(&self) {
        let mut sessions = self
            .sessions
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        for (_, slot) in sessions.drain() {
            slot.stop.cancel();
        }
    }

    fn uses_endpoint(&self, label: &str) -> Outcome<bool> {
        let sessions = self.sessions.lock().map_err(|_| BUSY)?;
        Ok(sessions
            .values()
            .any(|slot| slot.label == label && slot.active()))
    }
}

fn main_window(window: &WebviewWindow) -> Outcome<()> {
    if window.label() != "main" {
        return Err("仅主窗口可以访问 SSH".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn ssh_connect(
    window: WebviewWindow,
    ssh: State<'_, Ssh>,
    vault: State<'_, crate::storage::Vault>,
    mut request: Request,
) -> Outcome<Connected> {
    main_window(&window)?;
    let label = request.validate()?;
    let stop = ssh.reserve(request.id, label.clone())?;
    let guard = stop.clone().drop_guard();
    let directory = window
        .path()
        .app_local_data_dir()
        .map_err(|_| "无法访问 SSH 信任记录")?;
    let (client, fingerprint, sealed) = tokio::select! {
        biased;
        _ = stop.cancelled() => return Err(OFFLINE.into()),
        result = transport::connect(&window, &ssh, directory, label.clone(), &mut request) => result?,
    };
    let (sender, receiver) = mpsc::channel(1);
    let mut sessions = ssh.sessions.lock().map_err(|_| BUSY)?;
    let slot = sessions
        .get_mut(&request.id)
        .filter(|slot| slot.stop == stop && slot.active())
        .ok_or(OFFLINE)?;
    let credential_id = if let Some((id, encrypted)) = sealed {
        vault.stage(id, encrypted)?;
        Some(id)
    } else {
        None
    };
    slot.session = Some(Arc::new(Session::new(
        label,
        request.user.clone(),
        stop.clone(),
        sender,
    )));
    tokio::spawn(async move {
        let _guard = guard;
        transport::serve(client, receiver, stop).await;
    });
    Ok(Connected {
        fingerprint,
        credential_id,
    })
}

#[tauri::command]
pub(crate) async fn ssh_inventory(
    window: WebviewWindow,
    ssh: State<'_, Ssh>,
    id: Uuid,
) -> Outcome<session::Snapshot> {
    main_window(&window)?;
    ssh.live(id).ok_or(OFFLINE)?.refresh().await
}

#[derive(Serialize)]
pub(crate) struct Status {
    live: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    snapshot: Option<session::Snapshot>,
}

#[tauri::command]
pub(crate) fn ssh_status(
    window: WebviewWindow,
    ssh: State<'_, Ssh>,
    id: Uuid,
    checked_at: u64,
) -> Outcome<Status> {
    main_window(&window)?;
    let session = ssh.live(id);
    let snapshot = session
        .as_ref()
        .and_then(|session| session.latest().ok())
        .filter(|snapshot| snapshot.collected_at != checked_at);
    Ok(Status {
        live: session.is_some(),
        snapshot,
    })
}

#[tauri::command]
pub(crate) fn ssh_disconnect(window: WebviewWindow, ssh: State<'_, Ssh>, id: Uuid) -> Outcome<()> {
    main_window(&window)?;
    ssh.disconnect(id);
    Ok(())
}

#[tauri::command]
pub(crate) async fn ssh_forget(
    window: WebviewWindow,
    ssh: State<'_, Ssh>,
    host: String,
    port: u16,
) -> Outcome<bool> {
    main_window(&window)?;
    let (_, label) = endpoint(&host, port)?;
    let _trust = ssh.trust.try_lock().map_err(|_| BUSY)?;
    if ssh.uses_endpoint(&label)? {
        return Err("请先断开该主机的 SSH 连接，再移除主机指纹".into());
    }
    let directory = window
        .path()
        .app_local_data_dir()
        .map_err(|_| "无法访问 SSH 信任记录")?;
    trust::forget(&window, &ssh.dialog, directory, label).await
}

#[cfg(test)]
mod tests;
