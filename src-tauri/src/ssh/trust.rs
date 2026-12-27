use super::{unsafe_char, Auth, Outcome, Request, BUSY};
use crate::storage::protect;
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tauri::WebviewWindow;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::sync::{oneshot, Mutex};
use zeroize::Zeroizing;

const RECORDS: &str = "ssh-hosts.bin";
const STORAGE_ERROR: &str = "无法访问本机加密的 SSH 指纹记录，已停止连接";
const KEY_ERROR: &str = "请选择可读取的本机私钥文件（最大 128 KiB）";
const KEY_LIMIT: usize = 128 * 1024;
const INLINE_ERROR: &str = "请粘贴一份完整的 OpenSSH 或 PEM 私钥，包含 BEGIN 和 END 行";

fn key_text(content: &str) -> &str {
    content.trim_matches(|value: char| value.is_whitespace() || value == '\u{feff}')
}

pub(super) fn validate_inline_key(content: &str) -> Outcome<()> {
    if content.len() > KEY_LIMIT {
        return Err("私钥内容不能超过 128 KiB".into());
    }
    let mut lines = key_text(content).lines();
    let kind = lines
        .next()
        .and_then(|line| line.strip_prefix("-----BEGIN "))
        .and_then(|label| label.strip_suffix("-----"))
        .ok_or(INLINE_ERROR)?;
    if !matches!(
        kind,
        "OPENSSH PRIVATE KEY"
            | "RSA PRIVATE KEY"
            | "EC PRIVATE KEY"
            | "PRIVATE KEY"
            | "ENCRYPTED PRIVATE KEY"
    ) || lines.next_back() != Some(format!("-----END {kind}-----").as_str())
        || content.contains('\0')
        || lines.clone().any(|line| line.contains("-----"))
        || !lines.any(|line| !line.trim().is_empty())
    {
        return Err(INLINE_ERROR.into());
    }
    Ok(())
}

pub(super) fn validate_key_path(path: &str) -> Outcome<()> {
    if path.len() > 1024 || path.contains(unsafe_char) || !Path::new(path).is_absolute() {
        return Err(KEY_ERROR.into());
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        let Some(Component::Prefix(prefix)) = Path::new(path).components().next() else {
            return Err(KEY_ERROR.into());
        };
        if !matches!(prefix.kind(), Prefix::Disk(_)) || path[2..].contains(':') {
            return Err(KEY_ERROR.into());
        }
    }
    Ok(())
}

pub(super) fn read_key(path: &str, secret: Zeroizing<String>) -> Outcome<russh::keys::PrivateKey> {
    validate_key_path(path)?;
    let path = dunce::canonicalize(path).map_err(|_| KEY_ERROR)?;
    validate_key_path(path.to_str().ok_or(KEY_ERROR)?)?;
    let file = File::open(&path).map_err(|_| KEY_ERROR)?;
    let meta = file.metadata().map_err(|_| KEY_ERROR)?;
    if !meta.is_file() || meta.len() > KEY_LIMIT as u64 {
        return Err(KEY_ERROR.into());
    }
    let mut content = Zeroizing::new(String::new());
    file.take(KEY_LIMIT as u64 + 1)
        .read_to_string(&mut content)
        .map_err(|_| KEY_ERROR)?;
    if content.len() > KEY_LIMIT {
        return Err(KEY_ERROR.into());
    }
    decode_key(content, secret)
}

pub(super) fn decode_key(
    content: Zeroizing<String>,
    secret: Zeroizing<String>,
) -> Outcome<russh::keys::PrivateKey> {
    let passphrase = (!secret.is_empty()).then_some(secret.as_str());
    russh::keys::decode_secret_key(key_text(&content), passphrase)
        .map_err(|_| String::from("无法解锁私钥，请检查私钥格式和私钥口令"))
}

pub(super) struct Pins {
    directory: PathBuf,
    entries: BTreeMap<String, String>,
}

impl Pins {
    pub(super) fn load(directory: PathBuf) -> Outcome<Self> {
        let entries = match File::open(directory.join(RECORDS)) {
            Ok(file) => {
                let mut bytes = Vec::new();
                file.take(1_048_576)
                    .read_to_end(&mut bytes)
                    .map_err(|_| STORAGE_ERROR)?;
                let data = protect(&bytes, false).map_err(|_| STORAGE_ERROR)?;
                serde_json::from_slice(&data).map_err(|_| STORAGE_ERROR)?
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => BTreeMap::new(),
            _ => return Err(STORAGE_ERROR.into()),
        };
        Ok(Self { directory, entries })
    }

    fn save(&self) -> Outcome<()> {
        if self.entries.len() > 1024 {
            return Err("已记录 1024 个 SSH 主机，请先移除不再使用的指纹".into());
        }
        let data = serde_json::to_vec(&self.entries).map_err(|_| STORAGE_ERROR)?;
        let encrypted = protect(&data, true).map_err(|_| STORAGE_ERROR)?;
        fs::create_dir_all(&self.directory).map_err(|_| STORAGE_ERROR)?;
        let mut file =
            tempfile::NamedTempFile::new_in(&self.directory).map_err(|_| STORAGE_ERROR)?;
        file.write_all(&encrypted).map_err(|_| STORAGE_ERROR)?;
        file.as_file().sync_all().map_err(|_| STORAGE_ERROR)?;
        file.persist(self.directory.join(RECORDS))
            .map_err(|_| STORAGE_ERROR)?;
        Ok(())
    }

    pub(super) fn known(&self, label: &str, fingerprint: &str) -> Outcome<bool> {
        match self.entries.get(label) {
            None => Ok(false),
            Some(saved) if saved == fingerprint => Ok(true),
            Some(saved) => Err(format!(
                "主机指纹已变化，已阻止登录。原指纹 {saved}，当前 {fingerprint}。请先联系管理员核实，确认更换后再移除旧指纹。"
            )),
        }
    }

    pub(super) fn remember(&mut self, label: String, fingerprint: String) -> Outcome<()> {
        if !self.known(&label, &fingerprint)? {
            self.entries.insert(label, fingerprint);
            self.save()?;
        }
        Ok(())
    }
}

async fn confirm(
    window: &WebviewWindow,
    dialog: &Arc<Mutex<()>>,
    message: String,
    action: &str,
) -> Outcome<bool> {
    let guard = dialog.clone().try_lock_owned().map_err(|_| BUSY)?;
    let (send, answer) = oneshot::channel();
    window
        .dialog()
        .message(message)
        .parent(window)
        .title("Dockyard · SSH")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            action.into(),
            "取消".into(),
        ))
        .show(move |approved| {
            drop(guard);
            let _ = send.send(approved);
        });
    tokio::time::timeout(Duration::from_secs(90), answer)
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or_else(|| "等待 SSH 确认超时，操作已取消".into())
}

pub(super) async fn authorize(
    window: &WebviewWindow,
    dialog: &Arc<Mutex<()>>,
    request: &Request,
    label: &str,
    fingerprint: &str,
    known: bool,
) -> Outcome<()> {
    if known && request.auth == Auth::Password {
        return Ok(());
    }
    let title = if known {
        "确认本次使用私钥登录"
    } else {
        "首次连接，请先向管理员核对主机指纹"
    };
    let reuse = request
        .credential
        .as_ref()
        .is_some_and(|access| access.reuse.is_some());
    let method = match request.auth {
        Auth::Password => String::from("认证　密码"),
        Auth::Key => format!("认证　私钥文件（仅在本机读取）\n{}", request.key_path),
        Auth::Inline if reuse => String::from("认证　已保存的私钥"),
        Auth::Inline if request.credential.is_some() => String::from("认证　粘贴私钥"),
        Auth::Inline => String::from("认证　粘贴私钥（仅本次使用）"),
    };
    let retention = if reuse {
        "本次使用当前 Windows 账户加密保存的凭据。"
    } else if request.credential.is_some() {
        "登录成功后，将使用当前 Windows 账户加密保存凭据。"
    } else {
        "不保存本次输入的登录凭据。"
    };
    let message = format!(
        "{title}\n\n主机　{label}\n用户　{}\n指纹　{fingerprint}\n{method}\n\n\
        将记住主机指纹，并在此主机只读查询 Java 应用、TCP 监听端口和 Docker 容器。{retention}",
        request.user
    );
    if confirm(
        window,
        dialog,
        message,
        if known {
            "使用私钥登录"
        } else {
            "信任并连接"
        },
    )
    .await?
    {
        Ok(())
    } else {
        Err("已取消 SSH 连接".into())
    }
}

pub(super) async fn forget(
    window: &WebviewWindow,
    dialog: &Arc<Mutex<()>>,
    directory: PathBuf,
    label: String,
) -> Outcome<bool> {
    let mut pins = Pins::load(directory)?;
    let Some(fingerprint) = pins.entries.remove(&label) else {
        return Ok(false);
    };
    let message = format!(
        "移除已信任的 SSH 主机指纹？\n\n主机　{label}\n指纹　{fingerprint}\n\n\
        将影响本机所有项目。下一次连接需重新核对指纹。仅在已确认服务器更换密钥或不再使用时移除。"
    );
    if !confirm(window, dialog, message, "移除指纹").await? {
        return Ok(false);
    }
    pins.save()?;
    Ok(true)
}
