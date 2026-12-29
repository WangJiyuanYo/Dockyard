pub(crate) mod clipboard;
mod entries;
mod mask;

pub(crate) fn mask_for_share(text: &str, values: &[String]) -> Result<String, &'static str> {
    if values
        .iter()
        .any(|value| !value.is_empty() && value.len() < 4 && text.contains(value))
    {
        return Ok("••••••".into());
    }
    let known: Vec<_> = values.iter().map(|value| (value.as_str(), "KEY")).collect();
    mask::mask(text, &known, true)
        .map(|result| result.text)
        .map_err(|_| "响应脱敏失败，未共享正文")
}
mod sessions;
#[cfg(all(test, windows))]
mod tests;

pub(crate) use entries::prune;
pub(crate) use sessions::Sessions;

use crate::storage;
use entries::{Change, Entry, Field, Summary};
use rusqlite::{Connection, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sessions::Preview;
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use uuid::Uuid;
use zeroize::Zeroizing;

type Outcome<T> = Result<T, String>;
const INVALID: &str = "凭据参数无效，请检查后重试";
const STORAGE: &str = "无法安全读写凭据库，请检查 Windows 用户、磁盘及数据完整性";
const CONTEXT: &str = "项目或环境已切换，请在当前页面重试";
const DENIED: &str = "请在 Dockyard 的 Windows 主窗口中操作";

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Scope {
    project_id: Option<Uuid>,
    environment: String,
}

#[derive(Deserialize)]
struct Workspace {
    current: String,
    projects: Vec<Project>,
}

#[derive(Deserialize)]
struct Project {
    id: Uuid,
    env: String,
}

impl Scope {
    fn project(&self) -> Option<String> {
        self.project_id.map(|id| id.to_string())
    }

    fn check(&self, db: &Connection) -> Outcome<()> {
        if !matches!(
            self.environment.as_str(),
            "Local" | "Dev" | "Test" | "Staging" | "Production"
        ) || self.project_id.is_some_and(|id| id.is_nil())
            || (self.project_id.is_none() && self.environment != "Local")
        {
            return Err(INVALID.into());
        }
        let Some(payload) = storage::load(db).map_err(|_| STORAGE)?.map(Zeroizing::new) else {
            return self
                .project_id
                .is_none()
                .then_some(())
                .ok_or(CONTEXT.into());
        };
        let Workspace { current, projects } =
            serde_json::from_str(&payload).map_err(|_| STORAGE)?;
        if current != self.project().unwrap_or_default()
            || self.project_id.is_some_and(|id| {
                !projects
                    .iter()
                    .any(|item| item.id == id && item.env == self.environment)
            })
        {
            return Err(CONTEXT.into());
        }
        Ok(())
    }
}

fn check_window(window: &WebviewWindow) -> Outcome<()> {
    if !cfg!(windows) || window.label() != "main" || !window.is_visible().unwrap_or(false) {
        return Err(DENIED.into());
    }
    Ok(())
}

#[cfg(windows)]
pub(crate) fn disable_autofill(webview: &tauri::Webview) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings4;
    use windows_core::Interface;

    let _ = webview.with_webview(|view| unsafe {
        if let Ok(settings) = view
            .controller()
            .CoreWebView2()
            .and_then(|core| core.Settings())
            .and_then(|settings| settings.cast::<ICoreWebView2Settings4>())
        {
            let _ = settings.SetIsPasswordAutosaveEnabled(false);
            let _ = settings.SetIsGeneralAutofillEnabled(false);
        }
    });
}

async fn access<Output: Send + 'static>(
    window: &WebviewWindow,
    scope: Scope,
    write: bool,
    action: impl FnOnce(&Transaction<'_>, &Scope) -> Outcome<Output> + Send + 'static,
) -> Outcome<Output> {
    check_window(window)?;
    let path = window.path().app_local_data_dir().map_err(|_| STORAGE)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut connection = storage::open(path).map_err(|_| STORAGE)?;
        let mode = if write {
            TransactionBehavior::Immediate
        } else {
            TransactionBehavior::Deferred
        };
        let transaction = connection
            .transaction_with_behavior(mode)
            .map_err(|_| STORAGE)?;
        scope.check(&transaction)?;
        let output = action(&transaction, &scope)?;
        transaction.commit().map_err(|_| STORAGE)?;
        Ok(output)
    })
    .await
    .map_err(|_| STORAGE)?
}

#[tauri::command]
pub(crate) async fn private_list(window: WebviewWindow, scope: Scope) -> Outcome<Vec<Summary>> {
    access(&window, scope, false, |db, scope| {
        entries::summaries(db, scope)
    })
    .await
}

#[tauri::command]
pub(crate) async fn private_save(
    window: WebviewWindow,
    scope: Scope,
    change: Change,
) -> Outcome<Summary> {
    let item = access(&window, scope, true, move |db, scope| {
        entries::save(db, scope, change)
    })
    .await?;
    window.state::<Sessions>().clear();
    Ok(item)
}

#[tauri::command]
pub(crate) async fn private_delete(window: WebviewWindow, scope: Scope, id: Uuid) -> Outcome<()> {
    access(&window, scope, true, move |db, scope| {
        entries::delete(db, scope, id)
    })
    .await?;
    window.state::<Sessions>().clear();
    Ok(())
}

fn confirm(window: &WebviewWindow, message: &str) -> bool {
    window
        .dialog()
        .message(format!(
            "{message}\n\n其他应用可能读取剪贴板。30 秒后将尝试清除，期间请勿粘贴到不受信任的位置。"
        ))
        .title("Dockyard · 私密空间")
        .buttons(MessageDialogButtons::OkCancel)
        .blocking_show()
}

#[tauri::command]
pub(crate) async fn private_copy(
    window: WebviewWindow,
    scope: Scope,
    id: Uuid,
    field: Field,
) -> Outcome<bool> {
    let (prompt, value) = access(&window, scope.clone(), false, move |db, scope| {
        let entry = entries::get(db, scope, id)?;
        let value = Zeroizing::new(entry.field(field)?.to_owned());
        Ok((entry.copy_prompt(field), value))
    })
    .await?;
    if !confirm(&window, &prompt) {
        return Ok(false);
    }
    let entry = access(&window, scope, false, move |db, scope| {
        entries::get(db, scope, id)
    })
    .await?;
    check_window(&window)?;
    if entry.field(field).ok() != Some(value.as_str()) || entry.copy_prompt(field) != prompt {
        return Err("凭据已更改，请重试并重新确认复制".into());
    }
    clipboard::copy(&window, &value)?;
    Ok(true)
}

#[tauri::command]
pub(crate) async fn private_mask(
    window: WebviewWindow,
    scope: Scope,
    text: String,
    detect: bool,
    selected: Option<String>,
    session: Option<Uuid>,
    echoes: Option<Vec<String>>,
) -> Outcome<Preview> {
    let text = Zeroizing::new(text);
    let selected = selected.map(Zeroizing::new);
    let echoes = Zeroizing::new(echoes.unwrap_or_default());
    let sessions = window.state::<Sessions>();
    let generation = sessions.generation()?;
    if text.is_empty() || text.len() > 256 * 1024 || text.contains('\0') {
        return Err("请输入 256 KiB 以内的非空文本，不支持空字符".into());
    }
    if session.is_some() && selected.is_none()
        || !echoes.is_empty() && (selected.is_some() || !detect)
        || echoes.len() > 512
        || echoes.iter().map(String::len).sum::<usize>() > 256 * 1024
    {
        return Err(INVALID.into());
    }
    let _busy = sessions.busy.try_lock().map_err(|_| "正在脱敏，请稍候")?;
    let result = access(&window, scope.clone(), false, move |db, scope| {
        if let Some(selected) = selected {
            return mask::selection(&text, &selected);
        }
        let entries = entries::list(db, scope)?;
        let mut known: Vec<_> = entries.iter().flat_map(Entry::values).collect();
        known.extend(echoes.iter().map(|value| (value.as_str(), "KEY")));
        mask::mask(&text, &known, detect)
    })
    .await?;
    check_window(&window)?;
    sessions.put_if_current(generation, scope, result, session)
}

#[tauri::command]
pub(crate) async fn private_restore(
    window: WebviewWindow,
    scope: Scope,
    session: Uuid,
    text: String,
) -> Outcome<bool> {
    let text = Zeroizing::new(text);
    check_window(&window)?;
    let sessions = window.state::<Sessions>();
    let hits = sessions.inspect(&scope, session, &text)?;
    if !confirm(
        &window,
        &format!("还原本次脱敏的 {hits} 处占位符并复制全文？"),
    ) {
        return Ok(false);
    }
    access(&window, scope.clone(), false, |_, _| Ok(())).await?;
    let output = sessions.restore(&scope, session, &text)?;
    check_window(&window)?;
    clipboard::copy(&window, &output)?;
    Ok(true)
}

#[tauri::command]
pub(crate) fn private_forget(window: WebviewWindow, session: Uuid) -> Outcome<()> {
    if window.label() != "main" {
        return Err(DENIED.into());
    }
    window.state::<Sessions>().forget(session);
    Ok(())
}
