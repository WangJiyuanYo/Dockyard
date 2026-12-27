mod install;
mod transfer;

use semver::Version;
use serde::Serialize;
use serde_json::Value;
use std::{
    fs::File,
    io::{Seek, Write},
    sync::Mutex,
};
use tauri::{utils::config::BundleType, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex as AsyncMutex;
use tokio_util::sync::CancellationToken;

type Outcome<T> = Result<T, String>;
const RELEASES: &str = "https://github.com/WangJiyuanYo/Dockyard/releases";
const PORTABLE_KEY: &str = include_str!("portable.pub");
const INVALID: &str = "更新清单与 Dockyard 的正式发行版本不符";
const BUSY: &str = "另一个更新操作正在进行";
const MISSING: &str = "可用版本已改变，请重新检查更新";
const SIGNATURE: &str = "更新签名或版本校验失败，已阻止安装。请重新检查更新";
const DISK: &str = "无法暂存更新，请检查磁盘空间及写入权限";

#[derive(Default)]
pub(crate) struct Updates {
    release: AsyncMutex<Option<Pending>>,
    cancellation: Mutex<Option<CancellationToken>>,
}

struct Pending {
    update: Update,
    download: Option<File>,
}

#[derive(Serialize)]
pub(crate) struct Info {
    version: String,
    portable: bool,
    automatic: bool,
}

#[derive(Serialize)]
pub(crate) struct Available {
    version: String,
    notes: String,
    date: Option<String>,
}

#[derive(Serialize, Clone)]
struct Progress<'a> {
    version: &'a str,
    received: usize,
    total: Option<u64>,
}

fn stable(text: &str) -> Outcome<Version> {
    let version = Version::parse(text).map_err(|_| INVALID)?;
    if !version.pre.is_empty() || !version.build.is_empty() {
        return Err(INVALID.into());
    }
    Ok(version)
}

fn target(portable: bool) -> &'static str {
    if portable {
        "windows-x86_64-portable"
    } else {
        "windows-x86_64"
    }
}

fn validate(raw: &Value, current: &str, portable: bool) -> Outcome<Option<Available>> {
    let version = raw["version"].as_str().ok_or(INVALID)?;
    if stable(version)? <= stable(current)? {
        return Ok(None);
    }
    let asset = &raw["platforms"][target(portable)];
    let suffix = if portable { ".exe" } else { "_x64-setup.exe" };
    let url = format!("{RELEASES}/download/v{version}/Dockyard_{version}{suffix}");
    let signature = asset["signature"].as_str().ok_or(INVALID)?;
    if asset["url"] != url || !(100..=2048).contains(&signature.len()) {
        return Err(INVALID.into());
    }
    Ok(Some(Available {
        version: version.to_string(),
        notes: raw["notes"]
            .as_str()
            .unwrap_or_default()
            .chars()
            .take(8000)
            .collect(),
        date: raw["pub_date"].as_str().map(str::to_string),
    }))
}

fn info(window: &WebviewWindow) -> Outcome<Info> {
    if window.label() != "main" || !cfg!(all(windows, target_arch = "x86_64")) {
        return Err("应用内更新仅支持 Windows x64 主窗口".into());
    }
    let portable = match tauri::utils::platform::bundle_type() {
        Some(BundleType::Nsis) => false,
        None => true,
        _ => return Err("当前发行格式暂不支持自动更新".into()),
    };
    Ok(Info {
        version: window.package_info().version.to_string(),
        portable,
        automatic: !cfg!(debug_assertions)
            && window.config().identifier == "dev.dockyard.workbench",
    })
}

#[tauri::command]
pub(crate) fn updater_info(window: WebviewWindow) -> Outcome<Info> {
    info(&window)
}

#[tauri::command]
pub(crate) async fn updater_check(
    window: WebviewWindow,
    state: State<'_, Updates>,
    direct: bool,
) -> Outcome<Option<Available>> {
    let local = info(&window)?;
    let mut pending = state.release.try_lock().map_err(|_| BUSY)?;
    let raw = transfer::manifest(direct).await?;
    let Some(release) = validate(&raw, &local.version, local.portable)? else {
        *pending = None;
        return Ok(None);
    };
    let mut builder = window.updater_builder().target(target(local.portable));
    if local.portable {
        builder = builder.pubkey(PORTABLE_KEY.trim());
    }
    let update = builder
        .build()
        .and_then(|client| client.restore_update(raw))
        .map_err(|_| INVALID)?
        .ok_or(MISSING)?;
    *pending = Some(Pending {
        update,
        download: None,
    });
    Ok(Some(release))
}

fn selected<'a>(slot: &'a mut Option<Pending>, version: &str) -> Outcome<&'a mut Pending> {
    slot.as_mut()
        .filter(|item| item.update.version == version)
        .ok_or_else(|| MISSING.into())
}

fn stage(update: &Update, bytes: &[u8]) -> Outcome<File> {
    update.verify(bytes).map_err(|_| SIGNATURE)?;
    let mut file = tempfile::tempfile().map_err(|_| DISK)?;
    file.write_all(bytes).map_err(|_| DISK)?;
    file.rewind().map_err(|_| DISK)?;
    Ok(file)
}

#[tauri::command]
pub(crate) async fn updater_download(
    window: WebviewWindow,
    state: State<'_, Updates>,
    version: String,
    direct: bool,
) -> Outcome<()> {
    info(&window)?;
    let mut pending = state.release.try_lock().map_err(|_| BUSY)?;
    let selected = selected(&mut pending, &version)?;
    let cancel = CancellationToken::new();
    *state.cancellation.lock().map_err(|_| BUSY)? = Some(cancel.clone());
    let fetch = transfer::package(
        selected.update.download_url.clone(),
        direct,
        |received, total| {
            let _ = window.emit(
                "updater-progress",
                Progress {
                    version: &version,
                    received,
                    total,
                },
            );
        },
    );
    let result = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err("已取消下载".into()),
        bytes = fetch => bytes.and_then(|bytes| stage(&selected.update, &bytes)),
    };
    state.cancellation.lock().map_err(|_| BUSY)?.take();
    if cancel.is_cancelled() {
        return Err("已取消下载".into());
    }
    selected.download = Some(result?);
    Ok(())
}

#[tauri::command]
pub(crate) fn updater_cancel(window: WebviewWindow, state: State<'_, Updates>) -> Outcome<()> {
    info(&window)?;
    if let Some(token) = state.cancellation.lock().map_err(|_| BUSY)?.as_ref() {
        token.cancel();
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn updater_install(
    window: WebviewWindow,
    state: State<'_, Updates>,
    version: String,
) -> Outcome<bool> {
    let local = info(&window)?;
    if cfg!(debug_assertions) {
        return Err("开发模式不能安装更新，请使用正式构建".into());
    }
    let mut pending = state.release.try_lock().map_err(|_| BUSY)?;
    let selected = selected(&mut pending, &version)?;
    install::confirm_and_install(&window, selected, &local)
}

#[cfg(test)]
mod tests;
