use super::*;
use crate::ports::snapshot;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::os::windows::process::CommandExt;
use std::process::{Child, Command, Stdio};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

struct Server(Child);

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

impl Server {
    fn start() -> Self {
        let child = Command::new("node.exe")
            .args([
                "-e",
                r#"
                const server = require('node:net').createServer()
                const udp = require('node:dgram').createSocket('udp4')
                server.listen(0, '127.0.0.1', () => udp.bind(0, '127.0.0.1', () => console.log('ready')))
                process.stdin.once('data', () => server.close(() => console.log('closed')))
                setTimeout(() => process.exit(), 30000)
                "#,
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut server = Self(child);
        server.wait_for("ready");
        server
    }

    fn wait_for(&mut self, expected: &str) {
        let mut line = String::new();
        BufReader::new(self.0.stdout.as_mut().unwrap())
            .read_line(&mut line)
            .unwrap();
        assert_eq!(line.trim(), expected);
    }

    fn target(&self, runner: &Runner, protocol: Protocol) -> Target {
        let row = snapshot(runner)
            .unwrap()
            .into_iter()
            .find(|row| {
                row.pid == self.0.id() && row.protocol == protocol && row.address == "127.0.0.1"
            })
            .unwrap();
        let identity = row.identity.unwrap();
        assert!(identity.task_id.is_none());
        Target {
            protocol,
            address: row.address,
            port: row.port,
            pid: row.pid,
            process: row.process.unwrap(),
            created: identity.created,
        }
    }
}

#[test]
fn cancellation_and_forged_identity_leave_listener_alive() {
    let runner = Runner::default();
    let mut server = Server::start();
    let target = server.target(&runner, Protocol::Tcp);
    let port = target.port;
    let stopped = execute(&runner, target, |message| {
        assert!(message.contains(&format!("TCP 127.0.0.1:{port}")));
        assert!(message.contains(&format!("PID {}", server.0.id())));
        assert!(message.to_lowercase().contains("node.exe"));
        assert!(message.contains("2 条端口绑定"));
        false
    })
    .unwrap();
    assert!(!stopped);
    for field in ["process", "created", "address", "protocol"] {
        let mut target = server.target(&runner, Protocol::Tcp);
        match field {
            "process" => target.process = "java.exe".into(),
            "created" => target.created = "1".into(),
            "address" => target.address = "127.0.0.2".into(),
            _ => {
                target.protocol = Protocol::Udp;
                target.port = 0;
            }
        }
        assert!(execute(&runner, target, |_| panic!("unexpected dialog")).is_err());
    }
    assert!(server.0.try_wait().unwrap().is_none());
    assert!(crate::ports::tcp_owners(port)
        .unwrap()
        .contains(&server.0.id()));
}

#[test]
fn ipc_requires_a_specific_binding_and_rejects_extra_options() {
    let mut request = serde_json::json!({
        "protocol": "TCP", "address": "127.0.0.1", "port": 8080, "pid": 42,
        "process": "java.exe", "created": "134112255011234567"
    });
    let parsed = serde_json::from_value::<Target>(request.clone()).unwrap();
    assert_eq!(parsed.created, "134112255011234567");
    assert!(serde_json::from_value::<Target>(serde_json::json!({"pid": 42})).is_err());
    request["skipConfirmation"] = true.into();
    assert!(serde_json::from_value::<Target>(request).is_err());
}

#[test]
fn binding_changes_owner_while_confirming() {
    let runner = Runner::default();
    let mut server = Server::start();
    let target = server.target(&runner, Protocol::Tcp);
    let port = target.port;
    let mut replacement = None;
    let result = execute(&runner, target, |_| {
        server
            .0
            .stdin
            .as_mut()
            .unwrap()
            .write_all(b"close")
            .unwrap();
        server.wait_for("closed");
        replacement = Some(TcpListener::bind(("127.0.0.1", port)).unwrap());
        true
    });
    assert_eq!(result.unwrap_err(), CHANGED);
    assert!(server.0.try_wait().unwrap().is_none());
    assert!(crate::ports::tcp_owners(port)
        .unwrap()
        .contains(&std::process::id()));
    drop(replacement);
}

#[test]
fn only_the_confirmed_external_owner_exits() {
    let runner = Runner::default();
    let mut other = Server::start();
    for protocol in [Protocol::Tcp, Protocol::Udp] {
        let mut selected = Server::start();
        let target = selected.target(&runner, protocol);
        let pid = selected.0.id();
        assert!(execute(&runner, target, |message| {
            assert!(message.contains(&format!("PID {pid}")));
            true
        })
        .unwrap());
        assert_eq!(selected.0.wait().unwrap().code(), Some(1));
        assert!(other.0.try_wait().unwrap().is_none());
        assert!(!snapshot(&runner).unwrap().iter().any(|row| row.pid == pid));
    }
}

#[test]
fn own_and_unverified_processes_are_read_only() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let target = Target {
        protocol: Protocol::Tcp,
        address: "127.0.0.1".into(),
        pid: std::process::id(),
        port: listener.local_addr().unwrap().port(),
        created: "1".into(),
        process: "dockyard.exe".into(),
    };
    assert!(execute(&Runner::default(), target, |_| panic!("unexpected dialog")).is_err());
    let server = Server::start();
    let handle = processes::open(server.0.id(), 0).unwrap();
    let logon = processes::current_logon();
    assert!(processes::external_allowed(&handle, "java.exe", logon));
    assert!(!processes::external_allowed(&handle, "java.exe", None));
    assert!(!processes::external_allowed(&handle, "explorer.exe", logon));
}
