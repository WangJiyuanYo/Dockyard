use super::*;
use crate::runner::Shell;
use std::net::TcpListener;

fn step(command: &str) -> Step {
    Step {
        wait: Wait::Exit,
        port: None,
        timeout: 10,
        request: Request {
            shell: Shell::Cmd,
            command: command.to_owned(),
            cwd: std::env::temp_dir().to_string_lossy().into_owned(),
            environment: "Local".into(),
            variables: Default::default(),
        },
    }
}

fn server(port: u16) -> Step {
    let mut listener = step(&format!(
        "$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, {port}); $listener.Start(); Start-Sleep -Seconds 30"
    ));
    listener.request.shell = Shell::Powershell;
    listener.wait = Wait::Port;
    listener.port = Some(port);
    listener.timeout = 20;
    listener
}

fn available_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

#[test]
fn validates_every_step_before_authorization_and_masks_values() {
    let mut first = step("echo %DOCKYARD_VALUE%");
    first
        .request
        .variables
        .insert("DOCKYARD_VALUE".into(), "fixture-secret".into());
    let prompt = preview(&[first, step("echo second")]).unwrap();
    assert!(prompt.contains("DOCKYARD_VALUE") && !prompt.contains("fixture-secret"));
    assert!(preview(&[step("echo ok"), step("bad\ncommand")]).is_err());
    assert!(preview(&[]).is_err());
    let port = available_port();
    assert!(preview(&[server(port), server(port)]).is_err());
    let runner = Runner::default();
    let result = execute(
        &runner,
        vec![step("echo test")],
        &AtomicBool::new(false),
        |_| false,
        |_| panic!(),
    );
    assert!(result.unwrap_err().contains("未执行"));
    assert!(lock(&runner.0.tasks).is_empty());
}

#[test]
fn occupied_port_never_starts_a_process_or_stops_its_owner() {
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = socket.local_addr().unwrap().port();
    let runner = Runner::default();
    let result = execute(
        &runner,
        vec![step("echo ok"), server(port)],
        &AtomicBool::new(false),
        |_| panic!(),
        |_| panic!(),
    );
    assert!(result.unwrap_err().contains("占用"));
    assert!(lock(&runner.0.tasks).is_empty());
    assert!(tcp_owners(port).unwrap().contains(&std::process::id()));
}

#[test]
fn successful_steps_wait_for_exit_and_start_real_services_in_order() {
    let runner = Runner::default();
    let port = available_port();
    let mut launched = Vec::new();
    let result = execute(
        &runner,
        vec![step("echo init"), server(port), step("echo ready")],
        &AtomicBool::new(false),
        |_| true,
        |progress| {
            if progress.index == 2 {
                let owners = tcp_owners(port).unwrap();
                assert!(!owners.is_empty());
                for pid in owners {
                    assert_eq!(runner.owner(pid).as_ref(), launched.get(1));
                }
            }
            launched.push(progress.task.id);
            Ok(())
        },
    );
    for id in &launched {
        runner.task(id).unwrap().stop().unwrap();
    }
    result.unwrap();
    assert_eq!(launched.len(), 3);
    assert_eq!(
        lock(&runner.task(&launched[0]).unwrap().live).info.status,
        "ok"
    );
}

#[test]
fn two_independent_listeners_survive_startup_and_can_stop_separately() {
    let first = TcpListener::bind("127.0.0.1:0").unwrap();
    let second = TcpListener::bind("127.0.0.1:0").unwrap();
    let port_a = first.local_addr().unwrap().port();
    let port_b = second.local_addr().unwrap().port();
    drop((first, second));
    let runner = Runner::default();
    let mut tasks = Vec::new();
    let mut consumer = step("Start-Sleep -Seconds 30");
    consumer.request.shell = Shell::Powershell;
    consumer.wait = Wait::Started;
    let outcome = execute(
        &runner,
        vec![server(port_a), server(port_b), consumer],
        &AtomicBool::new(false),
        |_| true,
        |progress| {
            tasks.push(runner.task(&progress.task.id)?);
            Ok(())
        },
    );
    outcome.unwrap();
    assert_eq!(tasks.len(), 3);
    let pid_a = lock(&tasks[0].live).info.pid;
    let pid_b = lock(&tasks[1].live).info.pid;
    assert!(tcp_owners(port_a).unwrap().contains(&pid_a));
    assert!(tcp_owners(port_b).unwrap().contains(&pid_b));
    tasks[0].stop().unwrap();
    for _ in 0..80 {
        if !tcp_owners(port_a).unwrap().contains(&pid_a) {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    let first_stopped = !tcp_owners(port_a).unwrap().contains(&pid_a);
    let second_live = tcp_owners(port_b).unwrap().contains(&pid_b);
    let consumer_live = lock(&tasks[2].live).info.status == "running";
    for task in tasks.iter().rev() {
        task.stop().unwrap();
    }
    assert!(first_stopped && second_live && consumer_live);
}

#[test]
fn failure_rolls_back_only_new_services_and_skips_remaining_steps() {
    let runner = Runner::default();
    let port = available_port();
    let result = execute(
        &runner,
        vec![server(port), step("exit /b 9"), step("echo skipped")],
        &AtomicBool::new(false),
        |_| true,
        |_| Ok(()),
    );
    assert!(result.unwrap_err().contains("退出码 9"));
    assert_eq!(lock(&runner.0.tasks).len(), 2);
    for _ in 0..60 {
        if tcp_owners(port).unwrap().is_empty() {
            return;
        }
        thread::sleep(Duration::from_millis(50));
    }
    panic!("本次启动的监听进程尚未退出");
}

#[test]
fn cancellation_and_timeout_prevent_later_steps() {
    for cancel in [false, true] {
        let runner = Runner::default();
        let flag = AtomicBool::new(false);
        let mut slow = step("Start-Sleep -Seconds 15");
        slow.request.shell = Shell::Powershell;
        slow.timeout = 1;
        let result = execute(
            &runner,
            vec![slow, step("echo skipped")],
            &flag,
            |_| true,
            |_| {
                flag.store(cancel, Ordering::Release);
                Ok(())
            },
        );
        assert!(result
            .unwrap_err()
            .contains(if cancel { "取消" } else { "超过" }));
        assert_eq!(lock(&runner.0.tasks).len(), 1);
    }
}
