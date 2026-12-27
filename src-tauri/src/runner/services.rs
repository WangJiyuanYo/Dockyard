use super::{lock, Info, Request, Runner, Task, MAX_ACTIVE};
use crate::ports::tcp_owners;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Wait {
    Started,
    Exit,
    Port,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Step {
    wait: Wait,
    port: Option<u16>,
    timeout: u32,
    request: Request,
}

#[derive(Serialize, Clone)]
pub struct Progress {
    index: usize,
    task: Info,
}

fn check_port(port: u16) -> Result<(), String> {
    if let Some(pid) = tcp_owners(port)?.first() {
        return Err(format!(
            "TCP 端口 {port} 已被 PID {pid} 占用，请先检查端口管理"
        ));
    }
    Ok(())
}

fn preview(steps: &[Step]) -> Result<String, String> {
    if !(1..=MAX_ACTIVE).contains(&steps.len()) {
        return Err("每个编排需包含 1–12 步".into());
    }
    let mut ports = HashSet::new();
    let mut result = format!(
        "将按顺序执行以下 {} 条本机命令。命令可读写文件和访问网络。失败或取消将停止本次启动的进程，已产生的更改无法撤销。\n",
        steps.len()
    );
    for (index, step) in steps.iter().enumerate() {
        let request = &step.request;
        request.preview()?;
        if request.environment != steps[0].request.environment {
            return Err("同一编排不能混用不同环境".into());
        }
        if !(1..=600).contains(&step.timeout) || !Path::new(&request.cwd).is_dir() {
            return Err(format!("第 {} 步的超时或工作目录无效", index + 1));
        }
        let wait = match (step.wait, step.port) {
            (Wait::Port, Some(port)) if port != 0 && ports.insert(port) => {
                check_port(port)?;
                format!("监听 TCP {port}，最多 {} 秒", step.timeout)
            }
            (Wait::Started, None) => "进程启动".into(),
            (Wait::Exit, None) => format!("成功退出，最多 {} 秒", step.timeout),
            _ => return Err("请检查就绪条件和端口，端口不能重复或为零".into()),
        };
        let shell = match request.shell {
            super::Shell::Cmd => "CMD",
            super::Shell::Powershell => "PowerShell",
        };
        let names = request
            .variables
            .keys()
            .cloned()
            .collect::<Vec<_>>()
            .join(", ");
        result.push_str(&format!(
            "\n【{} / {}】{} · {} · {}\n目录  {}\n变量名  {}\n{}\n",
            index + 1,
            steps.len(),
            shell,
            request.environment,
            wait,
            request.cwd,
            if names.is_empty() { "无" } else { &names },
            request.command
        ));
    }
    if result.encode_utf16().count() > 4096 {
        return Err("编排确认内容过长，请将长命令拆成较短的脚本或分组".into());
    }
    Ok(result)
}

fn ensure_active(cancel: &AtomicBool, services: &[Arc<Task>]) -> Result<(), String> {
    if cancel.load(Ordering::Acquire) {
        return Err("已取消启动".into());
    }
    for service in services {
        let live = lock(&service.live);
        if live.info.status != "running" || live.info.stopping || live.job.is_none() {
            return Err(format!("先前启动的服务 PID {} 已停止", live.info.pid));
        }
    }
    Ok(())
}

fn wait_for(
    task: &Task,
    condition: (Wait, Option<u16>, u32),
    cancel: &AtomicBool,
    services: &[Arc<Task>],
) -> Result<(), String> {
    let (wait, port, seconds) = condition;
    let started = Instant::now();
    loop {
        ensure_active(cancel, services)?;
        let info = lock(&task.live).info.clone();
        if info.status == "ok" && wait == Wait::Exit {
            return Ok(());
        }
        if info.status != "running" || info.stopping {
            let code = info
                .code
                .map_or_else(|| "未知".to_string(), |value| value.to_string());
            return Err(format!("进程已结束，退出码 {code}，未满足就绪条件"));
        }
        if let Some(port) = port {
            let owners = tcp_owners(port)?;
            if !owners.is_empty() {
                let live = lock(&task.live);
                if live
                    .job
                    .as_ref()
                    .is_some_and(|job| owners.iter().all(|pid| job.contains(*pid)))
                {
                    return Ok(());
                }
                return Err(format!("端口 {port} 由其他进程监听"));
            }
        } else if wait == Wait::Started && started.elapsed() >= Duration::from_millis(400) {
            return Ok(());
        }
        if started.elapsed() >= Duration::from_secs(seconds.into()) {
            return Err(format!("等待就绪超过 {seconds} 秒"));
        }
        thread::sleep(Duration::from_millis(150));
    }
}

fn execute(
    runner: &Runner,
    steps: Vec<Step>,
    cancel: &AtomicBool,
    confirm: impl FnOnce(String) -> bool,
    mut progress: impl FnMut(Progress) -> Result<(), String>,
) -> Result<(), String> {
    let prompt = preview(&steps)?;
    {
        let _guard = runner
            .0
            .gate
            .try_lock()
            .map_err(|_| "请先处理当前执行确认")?;
        if !confirm(prompt) {
            return Err("已取消启动，未执行任何命令".into());
        }
    }
    let mut services = Vec::new();
    let mut launched: Vec<Arc<Task>> = Vec::new();
    for (index, step) in steps.into_iter().enumerate() {
        let result = (|| {
            ensure_active(cancel, &services)?;
            if let Some(port) = step.port {
                check_port(port)?;
            }
            let info = runner
                .start(step.request, |_| !cancel.load(Ordering::Acquire))?
                .ok_or("已取消启动")?;
            let task = runner.task(&info.id)?;
            launched.push(task.clone());
            progress(Progress { index, task: info })?;
            wait_for(
                &task,
                (step.wait, step.port, step.timeout),
                cancel,
                &services,
            )?;
            if step.wait != Wait::Exit {
                services.push(task);
            }
            ensure_active(cancel, &services)
        })();
        if let Err(error) = result {
            let failed = launched
                .iter()
                .rev()
                .filter(|task| task.stop().is_err())
                .count();
            let note = if failed > 0 {
                format!("有 {failed} 个任务未能停止，请在运行中心检查")
            } else {
                "已停止后续步骤并清理本次启动的进程".to_string()
            };
            return Err(format!("第 {} 步 · {error}。{note}", index + 1));
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn start_services(
    window: WebviewWindow,
    state: State<'_, Runner>,
    id: String,
    steps: Vec<Step>,
    channel: Channel<Progress>,
) -> Result<(), String> {
    if window.label() != "main" || id.is_empty() || id.len() > 100 {
        return Err("无效的编排请求".into());
    }
    let runner = state.inner().clone();
    let flag = Arc::new(AtomicBool::new(false));
    {
        let mut active = lock(&runner.0.plans);
        if active.len() >= MAX_ACTIVE || active.contains_key(&id) {
            return Err("编排已在启动或超出并发上限".into());
        }
        active.insert(id.clone(), flag.clone());
    }
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        execute(
            &runner,
            steps,
            &flag,
            |message| {
                window
                    .dialog()
                    .message(message)
                    .parent(&window)
                    .title("Dockyard · 确认启动服务组")
                    .kind(MessageDialogKind::Warning)
                    .buttons(MessageDialogButtons::OkCancelCustom(
                        "启动服务组".into(),
                        "取消".into(),
                    ))
                    .blocking_show()
            },
            |progress| channel.send(progress).map_err(|_| "窗口连接中断".into()),
        )
    })
    .await;
    lock(&state.0.plans).remove(&id);
    outcome.map_err(|_| "编排执行异常")?
}

#[tauri::command]
pub fn cancel_services(state: State<'_, Runner>, id: String) -> Result<(), String> {
    let plans = lock(&state.0.plans);
    let cancel = plans.get(&id).ok_or("启动已结束，请查看运行状态")?;
    cancel.store(true, Ordering::Release);
    Ok(())
}

#[cfg(test)]
mod tests;
