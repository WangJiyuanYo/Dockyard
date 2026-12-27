mod log;
mod process;
pub mod services;

use log::{capture, Log, Page};
use process::Job;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use std::path::{Component, Path, Prefix};
use std::process::Child;
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

const MAX_ACTIVE: usize = 12;
const MAX_TASKS: usize = 24;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Shell {
    Powershell,
    Cmd,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    shell: Shell,
    command: String,
    cwd: String,
    environment: String,
    variables: BTreeMap<String, String>,
}

fn invisible(character: char) -> bool {
    character.is_control()
        || matches!(character,
        '\u{00ad}' | '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
        | '\u{2060}'..='\u{206f}' | '\u{feff}')
}

impl Request {
    fn preview(&self) -> Result<String, String> {
        if self.command.trim().is_empty()
            || self.command.encode_utf16().count() > 4096
            || self.command.lines().count() > 32
            || self
                .command
                .chars()
                .any(|value| value != '\n' && invisible(value))
            || (matches!(self.shell, Shell::Cmd) && self.command.contains('\n'))
        {
            return Err("请输入可见命令，最多 4096 字符、32 行。CMD 仅支持单行".into());
        }
        let path = Path::new(&self.cwd);
        if self.cwd.chars().any(invisible)
            || self.cwd.len() > 1024
            || self.cwd.trim() != self.cwd
            || !path.is_absolute()
            || !matches!(path.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_)))
        {
            return Err("工作目录必须是本机盘符开头的绝对路径".into());
        }
        if self.environment.len() > 96
            || self.environment.chars().any(invisible)
            || self.variables.len() > 64
        {
            return Err("环境名称无效或变量超过 64 个".into());
        }
        let mut names = Vec::new();
        for (name, value) in &self.variables {
            if name.len() > 80
                || !name.starts_with("DOCKYARD_")
                || name.len() == 9
                || !name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
                || value.contains('\0')
                || value.len() > 8192
                || names
                    .iter()
                    .any(|existing: &&str| existing.eq_ignore_ascii_case(name))
            {
                return Err("变量名不合法、重复或值过长".into());
            }
            if matches!(self.shell, Shell::Cmd)
                && value.contains(['&', '|', '!', '%', '<', '>', '^', '"', '(', ')', '\r', '\n'])
            {
                return Err("变量含有 CMD 元字符，请使用 PowerShell".into());
            }
            names.push(name.as_str());
        }
        let shell = match self.shell {
            Shell::Powershell => "Windows PowerShell",
            Shell::Cmd => "CMD",
        };
        let variables = if names.is_empty() {
            "无".to_string()
        } else {
            format!("{}（值已隐藏）", names.join("、"))
        };
        Ok(format!(
            "将以当前用户权限在本机执行。命令可以读写文件和访问网络，仅运行可信内容。\n\n解释器  {shell}\n工作目录  {}\n环境  {}\n注入变量  {variables}\n\n执行内容 ↓\n{}\n↑ 命令结束",
            self.cwd, self.environment, self.command
        ))
    }
}

#[derive(Clone, Serialize)]
pub struct Info {
    id: String,
    pid: u32,
    started: u64,
    ended: Option<u64>,
    code: Option<i32>,
    status: &'static str,
    processes: u32,
    stopping: bool,
}

struct Live {
    info: Info,
    job: Option<Job>,
}

struct Task {
    live: Mutex<Live>,
    log: Arc<Mutex<Log>>,
}

impl Task {
    fn stop(&self) -> Result<(), String> {
        let mut live = lock(&self.live);
        if let Some(job) = &live.job {
            if !live.info.stopping && job.count().map_err(|error| error.to_string())? != 0 {
                job.terminate()
                    .map_err(|error| format!("停止进程树失败 · {error}"))?;
                live.info.stopping = true;
            }
        }
        Ok(())
    }

    fn supervise(&self, mut child: Child, readers: [thread::JoinHandle<()>; 2]) {
        let result = child.wait();
        let mut code = result.as_ref().ok().and_then(|status| status.code());
        if let Err(error) = result {
            lock(&self.log).push("system", format!("等待进程失败 · {error}"));
        }
        loop {
            let mut live = lock(&self.live);
            let Some(job) = &live.job else { break };
            match job.count() {
                Ok(0) => break,
                Ok(count) if code.is_some() => live.info.processes = count,
                other => {
                    lock(&self.log).push("system", format!("进程树监控异常 · {other:?}"));
                    code = None;
                    break;
                }
            }
            drop(live);
            thread::sleep(Duration::from_millis(200));
        }
        lock(&self.live).job.take();
        for reader in readers {
            let _ = reader.join();
        }
        lock(&self.log).finish();
        let mut live = lock(&self.live);
        let stopped = live.info.stopping;
        live.info.ended = Some(now());
        live.info.processes = 0;
        live.info.code = code;
        live.info.stopping = false;
        live.info.status = match (stopped, code) {
            (true, _) => "stopped",
            (_, Some(0)) => "ok",
            _ => "failed",
        };
    }
}

#[derive(Default)]
struct Registry {
    gate: Mutex<()>,
    tasks: Mutex<VecDeque<Arc<Task>>>,
    plans: Mutex<BTreeMap<String, Arc<std::sync::atomic::AtomicBool>>>,
}

#[derive(Default, Clone)]
pub struct Runner(Arc<Registry>);

impl Runner {
    pub(crate) fn idle_for_update(&self) -> Result<MutexGuard<'_, ()>, String> {
        let busy = "请先停止运行中的任务和编排，再安装更新";
        let gate = self.0.gate.try_lock().map_err(|_| busy)?;
        if !lock(&self.0.plans).is_empty()
            || lock(&self.0.tasks)
                .iter()
                .any(|task| lock(&task.live).info.ended.is_none())
        {
            return Err(busy.into());
        }
        Ok(gate)
    }

    pub(crate) fn owner(&self, pid: u32) -> Option<String> {
        lock(&self.0.tasks).iter().find_map(|task| {
            let live = lock(&task.live);
            live.job
                .as_ref()
                .is_some_and(|job| job.contains(pid))
                .then(|| live.info.id.clone())
        })
    }

    fn task(&self, id: &str) -> Result<Arc<Task>, String> {
        lock(&self.0.tasks)
            .iter()
            .find(|task| lock(&task.live).info.id == id)
            .cloned()
            .ok_or_else(|| "该次运行的日志已释放".into())
    }

    fn start(
        &self,
        request: Request,
        confirm: impl FnOnce(String) -> bool,
    ) -> Result<Option<Info>, String> {
        let _gate = self.0.gate.try_lock().map_err(|_| "请先处理当前执行确认")?;
        let preview = request.preview()?;
        if lock(&self.0.tasks)
            .iter()
            .filter(|task| lock(&task.live).info.ended.is_none())
            .count()
            >= MAX_ACTIVE
        {
            return Err("已有 12 个任务运行中，请先停止部分任务".into());
        }
        if !confirm(preview) {
            return Ok(None);
        }
        let cwd = Path::new(&request.cwd);
        if !cwd.is_dir() {
            return Err("工作目录不存在或不可访问".into());
        }
        let (job, mut child) = Job::start(request.shell, cwd, &request.command, &request.variables)
            .map_err(|error| format!("启动进程树失败 · {error}"))?;
        let started = now();
        let info = Info {
            id: format!("{started}-{}", child.id()),
            pid: child.id(),
            started,
            ended: None,
            code: None,
            status: "running",
            processes: 1,
            stopping: false,
        };
        let log = Arc::new(Mutex::new(Log::new(&request.variables)));
        let stdout = child.stdout.take().ok_or("标准输出未连接")?;
        let stderr = child.stderr.take().ok_or("错误输出未连接")?;
        let readers = [
            capture(stdout, 0, log.clone()).map_err(|error| error.to_string())?,
            capture(stderr, 1, log.clone()).map_err(|error| error.to_string())?,
        ];
        let task = Arc::new(Task {
            live: Mutex::new(Live {
                info: info.clone(),
                job: Some(job),
            }),
            log,
        });
        let worker = task.clone();
        thread::Builder::new()
            .spawn(move || worker.supervise(child, readers))
            .map_err(|error| error.to_string())?;
        let mut tasks = lock(&self.0.tasks);
        if tasks.len() >= MAX_TASKS {
            if let Some(index) = tasks
                .iter()
                .position(|task| lock(&task.live).info.ended.is_some())
            {
                tasks.remove(index);
            }
        }
        tasks.push_back(task);
        Ok(Some(info))
    }
}

#[tauri::command]
pub async fn runner_start(
    window: WebviewWindow,
    state: State<'_, Runner>,
    request: Request,
) -> Result<Option<Info>, String> {
    if window.label() != "main" {
        return Err("仅主窗口可以请求执行".into());
    }
    let runner = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        runner.start(request, |preview| {
            window
                .dialog()
                .message(preview)
                .parent(&window)
                .title("Dockyard · 确认执行本机命令")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "确认执行".into(),
                    "取消".into(),
                ))
                .blocking_show()
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn runner_list(state: State<'_, Runner>) -> Vec<Info> {
    lock(&state.0.tasks)
        .iter()
        .map(|task| {
            let live = lock(&task.live);
            let mut info = live.info.clone();
            if let Some(job) = &live.job {
                info.processes = job.count().unwrap_or(info.processes);
            }
            info
        })
        .collect()
}

#[tauri::command]
pub fn runner_output(state: State<'_, Runner>, id: String, after: u64) -> Result<Page, String> {
    let task = state.task(&id)?;
    let page = lock(&task.log).page(after);
    Ok(page)
}

#[tauri::command]
pub fn runner_stop(state: State<'_, Runner>, id: String) -> Result<(), String> {
    state.task(&id)?.stop()
}

#[tauri::command]
pub fn runner_clear(state: State<'_, Runner>, ids: Vec<String>) -> Result<(), String> {
    let mut tasks = lock(&state.0.tasks);
    let ids: std::collections::HashSet<_> = ids.into_iter().collect();
    if tasks.iter().any(|task| {
        let live = lock(&task.live);
        ids.contains(&live.info.id) && live.info.ended.is_none()
    }) {
        return Err("不能清理运行中的任务".into());
    }
    tasks.retain(|task| !ids.contains(&lock(&task.live).info.id));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Request {
        Request {
            command: "echo 123".into(),
            cwd: r"C:\Dockyard".into(),
            environment: "测试".into(),
            variables: BTreeMap::new(),
            shell: Shell::Cmd,
        }
    }

    #[test]
    fn no_execution_without_consent() {
        let runner = Runner::default();
        let reply = runner.start(sample(), |prompt| {
            assert!(prompt.contains("echo 123"));
            assert!(prompt.contains(r"C:\Dockyard"));
            false
        });
        assert!(matches!(reply, Ok(None)));
        assert!(lock(&runner.0.tasks).is_empty());
        assert!(runner.task("1234").is_err());
    }

    #[test]
    fn rejects_spoofed_prompts_and_untrusted_overrides() {
        for command in ["", "echo ok\0malicious", "abc\u{202e}xyz", "echo ok\nexit"] {
            assert!(Request {
                command: command.into(),
                ..sample()
            }
            .preview()
            .is_err());
        }
        for cwd in [
            r"\\host\share",
            r"\\?\C:\project",
            "C:relative",
            "C:\\dir\n",
        ] {
            assert!(Request {
                cwd: cwd.into(),
                ..sample()
            }
            .preview()
            .is_err());
        }
        let mut request = sample();
        request
            .variables
            .insert("DOCKYARD_TOKEN".into(), "hidden-value".into());
        assert!(!request.preview().unwrap().contains("hidden-value"));
        request
            .variables
            .insert("DOCKYARD_TOKEN".into(), "ok & echo bad".into());
        assert!(request.preview().is_err());
        request.variables.clear();
        request.variables.insert("PATH".into(), "fake".into());
        assert!(request.preview().is_err());
    }

    #[test]
    fn native_process_reports_exit_code_and_separate_streams() {
        let runner = Runner::default();
        let request = Request {
            cwd: std::env::temp_dir().to_string_lossy().into_owned(),
            command: "echo ok & echo err 1>&2 & exit /b 7".into(),
            ..sample()
        };
        let info = runner.start(request, |_| true).unwrap().unwrap();
        let task = runner.task(&info.id).unwrap();
        for _ in 0..200 {
            if lock(&task.live).info.ended.is_some() {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        let live = lock(&task.live);
        assert_eq!(live.info.code, Some(7));
        assert_eq!(live.info.status, "failed");
        let page = serde_json::to_value(lock(&task.log).page(0)).unwrap();
        let lines = page["lines"].as_array().unwrap();
        assert!(lines
            .iter()
            .any(|line| line["channel"] == "stdout"
                && line["text"].as_str().unwrap().starts_with("ok")));
        assert!(lines
            .iter()
            .any(|line| line["channel"] == "stderr"
                && line["text"].as_str().unwrap().starts_with("err")));
    }
}
