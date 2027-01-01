#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod dialogs;
mod http_client;
mod kube;
mod mcp;
mod ports;
mod privacy;
mod runner;
mod ssh;
mod storage;
mod tray;
mod updater;
mod workspace;
use mcp::host::agents;
use tauri::Manager;

fn main() {
    let tray_only = std::env::args_os().skip(1).any(|arg| arg == "--tray");
    let mut context = tauri::generate_context!();
    if tray_only {
        context.config_mut().app.windows[0].create = false;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().any(|arg| arg == "--tray") {
                tray::restore(app);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updater::Updates::default())
        .manage(workspace::Watcher::default())
        .manage(mcp::Hub::default())
        .manage(mcp::host::Host::default())
        .manage(agents::Agents::default())
        .manage(kube::Kube::default())
        .manage(ssh::Ssh::default())
        .manage(storage::Vault::default())
        .manage(privacy::Sessions::default())
        .setup(move |app| {
            if tray_only {
                let handle = app.handle();
                let agents = handle.state::<agents::Agents>();
                if !matches!(
                    tauri::async_runtime::block_on(agents.start_in_tray(handle)),
                    Ok(true)
                ) || tray::show_icon(handle).is_err()
                {
                    tray::create_main(handle)?;
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main"
                && matches!(event, tauri::WindowEvent::CloseRequested { .. })
            {
                privacy::clipboard::clear_pending();
            }
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<privacy::Sessions>().clear();
                privacy::clipboard::clear_pending();
                window.state::<mcp::host::Host>().clear();
                window.state::<agents::Agents>().shutdown();
                window.state::<kube::Kube>().clear();
                window.state::<ssh::Ssh>().clear();
            }
        })
        .on_page_load(|webview, payload| {
            if webview.label() == "main"
                && payload.event() == tauri::webview::PageLoadEvent::Started
            {
                #[cfg(windows)]
                privacy::disable_autofill(webview);
                webview.state::<privacy::Sessions>().clear();
                webview.state::<mcp::host::Host>().clear();
                webview.state::<kube::Kube>().clear();
                webview.state::<ssh::Ssh>().clear();
            }
        })
        .manage(runner::Runner::default())
        .manage(http_client::Requests::default())
        .invoke_handler(tauri::generate_handler![
            storage::load_state,
            storage::save_state,
            privacy::private_list,
            privacy::private_save,
            privacy::private_delete,
            privacy::private_copy,
            privacy::private_mask,
            privacy::private_restore,
            privacy::private_forget,
            updater::updater_info,
            updater::updater_check,
            updater::updater_download,
            updater::updater_cancel,
            updater::updater_install,
            dialogs::pick_path,
            dialogs::confirm_action,
            dialogs::export_text,
            dialogs::import_json,
            workspace::inspect,
            workspace::git::diff::git_diff,
            workspace::watch,
            workspace::scan,
            workspace::launch,
            runner::runner_start,
            runner::runner_list,
            runner::runner_output,
            runner::runner_stop,
            runner::runner_clear,
            runner::services::start_services,
            runner::services::cancel_services,
            ports::list_ports,
            ports::terminate_port_process,
            ssh::ssh_connect,
            ssh::ssh_inventory,
            ssh::ssh_status,
            ssh::ssh_disconnect,
            ssh::ssh_forget,
            kube::kube_probe,
            kube::versions::kube_connect,
            kube::versions::kube_versions,
            kube::versions::kube_install,
            kube::versions::matching::kube_match,
            kube::kube_run,
            kube::kube_cancel,
            kube::kube_disconnect,
            mcp::host::share_start,
            mcp::host::share_stop,
            mcp::host::share_status,
            mcp::host::share_summary,
            agents::agent_sync,
            agents::agent_list,
            agents::agent_token,
            agents::agent_save,
            agents::agent_action,
            agents::agent_authorize,
            agents::agent_revoke,
            agents::agent_background,
            http_client::profiles::http_save_profile,
            http_client::http_send,
            http_client::http_cancel,
            mcp::mcp_connect,
            mcp::mcp_disconnect,
            mcp::mcp_status,
            mcp::mcp_request
        ])
        .run(context)
        .expect("Dockyard 无法启动");
}
