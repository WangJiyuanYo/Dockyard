#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod dialogs;
mod http_client;
mod kube;
mod mcp;
mod ports;
mod runner;
mod ssh;
mod storage;
mod tray;
mod workspace;
use mcp::host::agents;
use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            tray::restore(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(workspace::Watcher::default())
        .manage(mcp::Hub::default())
        .manage(mcp::host::Host::default())
        .manage(agents::Agents::default())
        .manage(kube::Kube::default())
        .manage(ssh::Ssh::default())
        .manage(storage::Vault::default())
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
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
            agents::agent_background,
            http_client::http_send,
            http_client::http_cancel,
            mcp::mcp_connect,
            mcp::mcp_disconnect,
            mcp::mcp_status,
            mcp::mcp_request
        ])
        .run(tauri::generate_context!())
        .expect("Dockyard 无法启动");
}
