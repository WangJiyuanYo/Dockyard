use tauri::{
    menu::MenuBuilder,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewWindow, WebviewWindowBuilder,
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

pub(crate) fn create_main(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?.build()
}

fn show_window(app: &AppHandle, window: WebviewWindow) {
    if window.show().is_err() {
        return;
    }
    #[cfg(windows)]
    set_background_mode(&window, false);
    let _ = window.unminimize();
    let _ = window.set_focus();
    let _ = app.emit("dockyard-tray", false);
    if let Some(tray) = app.tray_by_id(TRAY) {
        let _ = tray.set_visible(false);
    }
}

pub(crate) fn restore(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        show_window(app, window);
    } else if app.tray_by_id(TRAY).is_some() {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Ok(window) = create_main(&app) {
                show_window(&app, window);
            }
        });
    }
}

pub(crate) fn show_icon(app: &AppHandle) -> Result<(), String> {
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
                    if let Some(window) = app.get_webview_window("main") {
                        show_window(app, window.clone());
                        let _ = window.close();
                    } else {
                        app.state::<crate::mcp::host::agents::Agents>().shutdown();
                        app.exit(0);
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
    Ok(())
}

pub(crate) fn background(window: &WebviewWindow) -> Result<(), String> {
    show_icon(window.app_handle())?;
    window.hide().map_err(|_| "无法收起窗口")?;
    window.state::<crate::privacy::Sessions>().clear();
    let _ = window.app_handle().emit("dockyard-tray", true);
    #[cfg(windows)]
    set_background_mode(window, true);
    Ok(())
}
