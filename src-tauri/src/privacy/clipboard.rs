#[cfg(any(windows, test))]
mod guard;
#[cfg(windows)]
mod win32;

#[cfg(windows)]
pub(super) fn copy(window: &tauri::WebviewWindow, value: &str) -> Result<(), String> {
    let owner = window.hwnd().map_err(|_| "无法获取复制窗口")?.0;
    if owner.is_null() {
        return Err("无法获取复制窗口".into());
    }
    win32::copy(owner, value).map_err(String::from)
}

#[cfg(not(windows))]
pub(super) fn copy(_: &tauri::WebviewWindow, _: &str) -> Result<(), String> {
    Err("当前平台不支持安全复制".into())
}

pub(crate) fn clear_pending() {
    #[cfg(windows)]
    win32::clear_pending();
}
