use tauri::{
    menu::MenuBuilder,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WebviewWindow,
};

const TRAY: &str = "dockyard-agents";

#[cfg(windows)]
fn set_background_mode(window: &WebviewWindow, background: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows_core::Interface;

    let _ = window.with_webview(move |view| {
        let controller = view.controller();
        let level = if background {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        } else {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        };
        unsafe {
            let _ = controller.SetIsVisible(!background);
            if let Ok(webview) = controller
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_19>())
            {
                let _ = webview.SetMemoryUsageTargetLevel(level);
            }
        }
    });
}

pub(crate) fn restore(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.show().is_err() {
            return;
        }
        #[cfg(windows)]
        set_background_mode(&window, false);
        let _ = window.unminimize();
        let _ = window.set_focus();
        if let Some(tray) = app.tray_by_id(TRAY) {
            let _ = tray.set_visible(false);
        }
    }
}

pub(crate) fn background(window: &WebviewWindow) -> Result<(), String> {
    let app = window.app_handle();
    if let Some(tray) = app.tray_by_id(TRAY) {
        tray.set_visible(true).map_err(|_| "无法显示托盘图标")?;
    } else {
        let menu = MenuBuilder::new(app)
            .text("dockyard-show", "打开 Dockyard")
            .separator()
            .text("dockyard-exit", "退出并停止 MCP")
            .build()
            .map_err(|_| "无法创建托盘菜单")?;
        let icon = app.default_window_icon().ok_or("应用图标不可用")?;
        TrayIconBuilder::with_id(TRAY)
            .icon(icon.clone())
            .tooltip("Dockyard · MCP 常驻中")
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, event| match event.id.as_ref() {
                "dockyard-show" => restore(app),
                "dockyard-exit" => {
                    restore(app);
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.close();
                    }
                }
                _ => {}
            })
            .on_tray_icon_event(|tray, event| {
                if matches!(
                    event,
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                ) {
                    restore(tray.app_handle());
                }
            })
            .build(app)
            .map_err(|_| "无法创建托盘图标，窗口将保持打开")?;
    }
    window.hide().map_err(|_| "无法收起窗口")?;
    #[cfg(windows)]
    set_background_mode(window, true);
    Ok(())
}
