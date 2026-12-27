use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[tauri::command]
pub async fn pick_path(app: AppHandle, folder: bool) -> Result<Option<String>, String> {
    let dialog = app.dialog().file();
    let selected = if folder {
        dialog.blocking_pick_folder()
    } else {
        dialog.blocking_pick_file()
    };
    selected
        .map(|file| {
            file.into_path()
                .map(|path| path.to_string_lossy().into_owned())
                .map_err(|error| error.to_string())
        })
        .transpose()
}

#[tauri::command]
pub async fn confirm_action(app: AppHandle, message: String) -> bool {
    app.dialog()
        .message(message)
        .title("Dockyard")
        .buttons(MessageDialogButtons::OkCancel)
        .blocking_show()
}

#[tauri::command]
pub async fn import_json(app: AppHandle) -> Result<Option<String>, String> {
    let Some(file) = app
        .dialog()
        .file()
        .add_filter("JSON", &["json"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|error| error.to_string())?;
    if !path.is_file() || path.metadata().map_err(|error| error.to_string())?.len() > 4_194_304 {
        return Err("请选择小于 4 MB 的 JSON 文件".into());
    }
    std::fs::read_to_string(path)
        .map(|value| Some(value.trim_start_matches('\u{feff}').to_owned()))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn export_text(app: AppHandle, filename: String, text: String) -> Result<bool, String> {
    let name = filename.replace(['/', '\\', ':', '\n', '\r', '\0'], "_");
    let Some(file) = app.dialog().file().set_file_name(name).blocking_save_file() else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|error| error.to_string())?;
    let extension = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    if !matches!(
        extension.as_str(),
        "txt" | "md" | "json" | "csv" | "log" | "yaml" | "yml" | "xml" | "jsonl" | "diff"
    ) {
        return Err("请选择安全的文本文件扩展名，如 .txt 或 .json".into());
    }
    std::fs::write(path, text).map_err(|error| error.to_string())?;
    Ok(true)
}
