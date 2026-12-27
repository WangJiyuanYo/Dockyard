mod processes;
mod tables;
mod terminate;

use crate::runner::Runner;
use processes::Identity;
use serde::Serialize;
use std::collections::HashMap;
use std::net::SocketAddr;
use tables::Protocol;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Port {
    protocol: Protocol,
    address: String,
    port: u16,
    pid: u32,
    process: Option<String>,
    identity: Option<Identity>,
}

pub(crate) fn tcp_owners(port: u16) -> Result<Vec<u32>, String> {
    if port == 0 {
        return Err("TCP 端口应为 1–65535".into());
    }
    let mut owners: Vec<_> = tables::tcp_listeners()?
        .into_iter()
        .filter(|binding| binding.socket.port() == port)
        .map(|binding| binding.pid)
        .collect();
    owners.sort_unstable();
    owners.dedup();
    Ok(owners)
}

pub(crate) fn lookup(port: u16) -> Result<serde_json::Value, String> {
    let bindings = tables::all_bindings()?;
    let names = processes::names();
    let owners = bindings
        .into_iter()
        .filter(|binding| binding.socket.port() == port)
        .map(|binding| {
            serde_json::json!({
                "protocol":binding.protocol, "address":address(binding.socket),
                "pid":binding.pid, "process":names.get(&binding.pid)
            })
        })
        .collect::<Vec<_>>();
    Ok(serde_json::json!({ "port":port, "owners":owners }))
}

fn address(socket: SocketAddr) -> String {
    match socket {
        SocketAddr::V6(ip) if ip.scope_id() != 0 => format!("{}%{}", ip.ip(), ip.scope_id()),
        _ => socket.ip().to_string(),
    }
}

fn snapshot(runner: &Runner) -> Result<Vec<Port>, String> {
    let before = processes::timestamp();
    let bindings = tables::all_bindings()?;
    let names = processes::names();
    let logon = processes::current_logon();
    let mut identities = HashMap::new();
    Ok(bindings
        .into_iter()
        .map(|binding| {
            let pid = binding.pid;
            let process = names.get(&pid);
            let identity = identities.entry(pid).or_insert_with(|| {
                process.and_then(|name| processes::identity(runner, pid, name, before, logon))
            });
            Port {
                protocol: binding.protocol,
                address: address(binding.socket),
                port: binding.socket.port(),
                pid,
                process: process.cloned(),
                identity: identity.clone(),
            }
        })
        .collect())
}

#[tauri::command]
pub async fn terminate_port_process(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Runner>,
    target: terminate::Target,
) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("仅主窗口可以结束端口进程".into());
    }
    let runner = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = terminate::CONFIRMATION
            .try_lock()
            .map_err(|_| "请先处理当前结束进程的确认")?;
        terminate::execute(&runner, target, |message| {
            window
                .dialog()
                .message(message)
                .parent(&window)
                .title("Dockyard · 确认结束进程")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "结束进程".into(),
                    "取消".into(),
                ))
                .blocking_show()
        })
    })
    .await
    .map_err(|_| "结束进程时发生异常，请刷新端口列表")?
}

#[tauri::command]
pub async fn list_ports(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Runner>,
) -> Result<Vec<Port>, String> {
    if window.label() != "main" {
        return Err("仅主窗口可以查看本机端口".into());
    }
    let runner = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || snapshot(&runner))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, TcpListener, TcpStream, UdpSocket};

    #[test]
    fn zero_is_not_a_fixed_tcp_port() {
        assert!(tcp_owners(0).is_err());
    }

    #[test]
    fn keeps_ipv6_zone_in_display_address() {
        let scoped = "[fe80::1%9]:8080".parse().unwrap();
        assert_eq!(address(scoped), "fe80::1%9");
    }

    fn check_loopback(ip: IpAddr) {
        let tcp = TcpListener::bind((ip, 0)).unwrap();
        let listener = tcp.local_addr().unwrap();
        let udp = UdpSocket::bind((ip, 0)).unwrap();
        let datagram = udp.local_addr().unwrap();
        let pid = std::process::id();
        let image = std::env::current_exe().unwrap();
        let name = image.file_name().unwrap().to_string_lossy();
        let runner = Runner::default();
        let rows = snapshot(&runner).unwrap();
        let matching = |protocol, socket: SocketAddr| {
            rows.iter().find(|row| {
                row.pid == pid
                    && row.protocol == protocol
                    && row.port == socket.port()
                    && row.address == ip.to_string()
            })
        };
        for (protocol, socket) in [(Protocol::Tcp, listener), (Protocol::Udp, datagram)] {
            let row = matching(protocol, socket).unwrap();
            assert_eq!(row.process.as_deref(), Some(name.as_ref()));
            assert!(row.identity.is_none());
        }
        let owners = tcp_owners(listener.port()).unwrap();
        assert!(owners.contains(&pid));
        assert!(owners.windows(2).all(|pair| pair[0] < pair[1]));
        drop((tcp, udp));
        assert!(!snapshot(&runner).unwrap().iter().any(|row| {
            row.pid == pid
                && row.address == ip.to_string()
                && ((row.port == listener.port() && row.protocol == Protocol::Tcp)
                    || (row.port == datagram.port() && row.protocol == Protocol::Udp))
        }));
    }

    #[test]
    fn established_loopback_client_is_not_a_listener() {
        let tcp = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let client = TcpStream::connect(tcp.local_addr().unwrap()).unwrap();
        let (_server, _) = tcp.accept().unwrap();
        let local = client.local_addr().unwrap();
        assert!(!tables::tcp_listeners()
            .unwrap()
            .iter()
            .any(|row| row.socket == local && row.pid == std::process::id()));
    }

    #[test]
    fn tcp_owners_deduplicates_families_and_ignores_udp() {
        let tcp4 = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = tcp4.local_addr().unwrap().port();
        let tcp6 = TcpListener::bind((Ipv6Addr::LOCALHOST, port)).unwrap();
        let _udp = UdpSocket::bind((Ipv4Addr::LOCALHOST, port)).unwrap();
        let pid = std::process::id();
        let count = || {
            tcp_owners(port)
                .unwrap()
                .into_iter()
                .filter(|owner| *owner == pid)
                .count()
        };
        assert_eq!(count(), 1);
        drop(tcp4);
        assert_eq!(count(), 1);
        drop(tcp6);
        assert_eq!(count(), 0);
    }

    #[test]
    fn ipv4_tcp_listener_and_udp_binding_on_loopback() {
        check_loopback(Ipv4Addr::LOCALHOST.into());
    }

    #[test]
    fn ipv6_tcp_listener_and_udp_binding_on_loopback() {
        check_loopback(Ipv6Addr::LOCALHOST.into());
    }
}
