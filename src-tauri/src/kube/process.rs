use super::{files::Files, Outcome, RunResult};
use std::{
    io::{self, Read},
    mem::size_of,
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::{ChildExt, CommandExt},
    },
    process::{Child, Command, ExitStatus, Stdio},
    ptr::null,
    time::{Duration, Instant},
};
use tokio::{task::spawn_blocking, time::timeout};
use windows_sys::Win32::System::{
    JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    },
    Threading::{ResumeThread, CREATE_NO_WINDOW, CREATE_SUSPENDED},
};

const MAX_STDOUT: usize = 1024 * 1024;
const MAX_STDERR: usize = 64 * 1024;
const FAILED: &str = "无法安全启动或读取 kubectl，请检查程序和系统权限";
const TIMED_OUT: &str = "kubectl 执行超时，已终止本地进程";

fn start(command: &mut Command) -> Outcome<(OwnedHandle, Child)> {
    let raw = unsafe { CreateJobObjectW(null(), null()) };
    if raw.is_null() {
        return Err(FAILED.into());
    }
    let job = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if unsafe {
        SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    } == 0
    {
        return Err(FAILED.into());
    }
    let mut child = command
        .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| FAILED)?;
    if unsafe {
        AssignProcessToJobObject(raw, child.as_raw_handle()) == 0
            || ResumeThread(child.main_thread_handle().as_raw_handle()) != 1
    } {
        let _ = child.kill();
        let _ = child.wait();
        return Err(FAILED.into());
    }
    Ok((job, child))
}

struct Capture {
    bytes: Vec<u8>,
    truncated: bool,
}

fn capture(mut reader: impl Read, limit: usize) -> io::Result<Capture> {
    let mut bytes = Vec::new();
    reader
        .by_ref()
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    let truncated = bytes.len() > limit;
    if truncated {
        bytes.truncate(limit);
        io::copy(&mut reader, &mut io::sink())?;
    }
    Ok(Capture { bytes, truncated })
}

struct Output {
    status: ExitStatus,
    stdout: Capture,
    stderr: Capture,
}

async fn execute(command: &mut Command, limit: usize, deadline: Duration) -> Outcome<Output> {
    timeout(deadline, async {
        let (job, mut child) = start(command)?;
        let stdout = child.stdout.take().ok_or(FAILED)?;
        let stderr = child.stderr.take().ok_or(FAILED)?;
        let read_out = spawn_blocking(move || capture(stdout, limit));
        let read_err = spawn_blocking(move || capture(stderr, MAX_STDERR));
        let status = spawn_blocking(move || child.wait())
            .await
            .map_err(|_| FAILED)?
            .map_err(|_| FAILED)?;
        drop(job);
        Ok(Output {
            status,
            stdout: read_out.await.map_err(|_| FAILED)?.map_err(|_| FAILED)?,
            stderr: read_err.await.map_err(|_| FAILED)?.map_err(|_| FAILED)?,
        })
    })
    .await
    .map_err(|_| TIMED_OUT)?
}

fn kubectl(files: &Files, context: &str, namespace: &str, write: bool) -> Command {
    let mut command = Command::new(&files.executable);
    command
        .arg("--kubeconfig")
        .arg(&files.config)
        .arg(format!("--context={context}"))
        .arg(format!("--namespace={namespace}"))
        .arg(if write {
            "--request-timeout=30s"
        } else {
            "--request-timeout=15s"
        })
        .env_remove("KUBECONFIG")
        .env_remove("KUBERNETES_MASTER")
        .env_remove("KUBERNETES_SERVICE_HOST")
        .env_remove("KUBERNETES_SERVICE_PORT")
        .env("KUBERC", "off")
        .env("KUBECTL_KUBERC", "false")
        .env("NO_COLOR", "1");
    command
}

pub(super) async fn inspect(files: &Files, args: &[&str]) -> Outcome<Vec<u8>> {
    inspect_in(files, "", args).await
}

pub(super) async fn server_version(files: &Files, context: &str) -> Outcome<Vec<u8>> {
    inspect_in(files, context, &["version", "-o", "json"]).await
}

async fn inspect_in(files: &Files, context: &str, args: &[&str]) -> Outcome<Vec<u8>> {
    let _locks = files.lock().await?;
    let mut command = kubectl(files, context, "default", false);
    let output = execute(command.args(args), 4 * 1024 * 1024, Duration::from_secs(20)).await?;
    if !output.status.success() {
        return Err(diagnostic(&output.stderr.bytes, false).into());
    }
    if output.stdout.truncated {
        return Err("kubectl 连接信息超过大小限制".into());
    }
    Ok(output.stdout.bytes)
}

pub(super) async fn run(
    files: &Files,
    context: &str,
    namespace: &str,
    request: &super::command::Command,
) -> Outcome<RunResult> {
    let _locks = files.lock().await?;
    let write = request.change.is_some();
    let mut command = kubectl(files, context, namespace, write);
    let start = Instant::now();
    let deadline = Duration::from_secs(if write { 45 } else { 25 });
    let output = execute(command.args(&request.args), MAX_STDOUT, deadline).await;
    let duration_ms = start.elapsed().as_millis() as u64;
    match output {
        Ok(output) => Ok(output.result(duration_ms)),
        Err(error) if error == TIMED_OUT => Ok(RunResult {
            ok: false,
            stdout: String::new(),
            stderr: error,
            truncated: false,
            duration_ms,
            code: None,
        }),
        Err(error) => Err(error),
    }
}

impl Output {
    fn result(self, duration_ms: u64) -> RunResult {
        let ok = self.status.success();
        RunResult {
            ok,
            stdout: if ok {
                plain_text(&self.stdout.bytes)
            } else {
                String::new()
            },
            stderr: diagnostic(&self.stderr.bytes, ok).into(),
            truncated: self.stdout.truncated || self.stderr.truncated,
            duration_ms,
            code: self.status.code(),
        }
    }
}

fn diagnostic(bytes: &[u8], success: bool) -> &'static str {
    let text = String::from_utf8_lossy(bytes).to_ascii_lowercase();
    if success {
        return if text.trim().is_empty() {
            ""
        } else if text.contains("no resources found") {
            "未找到资源"
        } else {
            "kubectl 返回了提示，详细内容已隐藏"
        };
    }
    if text.contains("forbidden") {
        "当前身份无权执行此 Kubernetes 操作"
    } else if text.contains("unauthorized") || text.contains("credentials") {
        "Kubernetes 身份验证失败，请检查登录状态"
    } else if text.contains("notfound") || text.contains("not found") {
        "未找到指定的 Kubernetes 资源"
    } else if text.contains("timeout") || text.contains("deadline exceeded") {
        "访问 Kubernetes API 超时"
    } else if text.contains("x509") || text.contains("tls") {
        "Kubernetes 安全连接或证书验证失败"
    } else if text.contains("unable to connect") || text.contains("connection refused") {
        "无法连接到 Kubernetes API，请检查网络和集群配置"
    } else {
        "kubectl 执行失败，请检查配置、参数及访问权限"
    }
}

fn plain_text(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let mut chars = text.chars().peekable();
    let mut output = String::with_capacity(text.len());
    while let Some(ch) = chars.next() {
        let control = match ch {
            '\x1b' => chars.next(),
            '\u{9b}' => Some('['),
            '\u{9d}' => Some(']'),
            '\u{90}' | '\u{98}' | '\u{9e}' | '\u{9f}' => Some('P'),
            '\r' if chars.peek() == Some(&'\n') => continue,
            '\r' => {
                output.push('\n');
                continue;
            }
            _ => {
                if !ch.is_control() || matches!(ch, '\t' | '\n') {
                    output.push(ch);
                }
                continue;
            }
        };
        match control {
            Some('[') => {
                chars.find(|value| ('@'..='~').contains(value));
            }
            Some(']' | 'P' | 'X' | '^' | '_') => {
                while let Some(value) = chars.next() {
                    if matches!(value, '\x07' | '\u{9c}')
                        || (value == '\x1b' && chars.next_if_eq(&'\\').is_some())
                    {
                        break;
                    }
                }
            }
            Some(' '..='/') => {
                chars.find(|value| ('0'..='~').contains(value));
            }
            _ => {}
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kube::tests::Fixture;
    use std::{
        env,
        io::{BufRead, BufReader, Write},
        os::windows::process::ExitStatusExt,
        thread,
    };
    use windows_sys::Win32::{
        Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
    };

    #[tokio::test]
    async fn process_is_direct_with_explicit_scope_and_timeout() {
        let fixture = Fixture::new();
        let files = fixture.files().await;
        for (write, seconds) in [(false, 15), (true, 30)] {
            let command = kubectl(&files, "west zone", "team", write);
            assert_eq!(command.get_program(), files.executable);
            let args: Vec<_> = command.get_args().collect();
            assert_eq!(args.len(), 5);
            assert_eq!(args[0], "--kubeconfig");
            assert_eq!(args[1], files.config);
            assert_eq!(args[2], "--context=west zone");
            assert_eq!(args[3], "--namespace=team");
            assert_eq!(
                args[4].to_str().unwrap(),
                format!("--request-timeout={seconds}s")
            );
            assert!(command.get_envs().any(|(key, value)| {
                key == "KUBERC" && value.is_some_and(|value| value == "off")
            }));
        }
    }

    #[test]
    fn strips_terminal_sequences_and_keeps_multilingual_text() {
        let input = "ab\x1b[31m运行中\x1b[0m\r\n\x1b]0;hidden\x07ok\t\u{9b}0m!\0";
        assert_eq!(plain_text(input.as_bytes()), "ab运行中\nok\t!");
        assert_eq!(plain_text(b"pre\x1bPsecret\x1b\\post"), "prepost");
        assert_eq!(plain_text(b"\x1b[36mhello\x1b["), "hello");
    }

    #[test]
    fn never_echoes_failure_bodies_headers_or_warnings() {
        let private = b"https://user:password@server/token Authorization: Bearer private";
        for code in [0, 1] {
            let result = Output {
                status: ExitStatus::from_raw(code),
                stdout: capture(&private[..], MAX_STDOUT).unwrap(),
                stderr: capture(&private[..], MAX_STDERR).unwrap(),
            }
            .result(12);
            assert_eq!(result.code, Some(code as i32));
            assert!(!result.stderr.contains("private"));
            assert!(!result.stderr.contains("password"));
            if code != 0 {
                assert!(result.stdout.is_empty());
            }
        }
    }

    fn fixture_process(mode: &str) -> Command {
        let mut command = Command::new(env::current_exe().unwrap());
        command
            .args(["--exact", "kube::process::tests::subprocess", "--nocapture"])
            .env("DOCKYARD_KUBE_TEST_CHILD", mode)
            .creation_flags(CREATE_NO_WINDOW);
        command
    }

    #[test]
    fn subprocess() {
        match env::var("DOCKYARD_KUBE_TEST_CHILD").as_deref() {
            Ok("noisy") => {
                io::stdout().write_all(&vec![b'x'; 160 * 1024]).unwrap();
                io::stderr().write_all(&vec![b'y'; 160 * 1024]).unwrap();
            }
            Ok("parent") => {
                let mut descendant = fixture_process("wait")
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .unwrap();
                println!("\nDESCENDANT={}", descendant.id());
                io::stdout().flush().unwrap();
                descendant.wait().unwrap();
            }
            Ok("wait") => thread::sleep(Duration::from_secs(10)),
            _ => {
                let exact = capture(&b"1234"[..], 4).unwrap();
                assert!(!exact.truncated);
                assert_eq!(exact.bytes, b"1234");
            }
        }
    }

    #[tokio::test]
    async fn drains_both_streams_with_independent_bounds_and_enforces_timeout() {
        let output = execute(&mut fixture_process("noisy"), 2048, Duration::from_secs(5))
            .await
            .unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout.bytes.len(), 2048);
        assert_eq!(output.stderr.bytes.len(), MAX_STDERR);
        assert!(output.stdout.truncated && output.stderr.truncated);
        let result = execute(&mut fixture_process("wait"), 32, Duration::from_millis(200)).await;
        assert_eq!(result.err().as_deref(), Some(TIMED_OUT));
    }

    #[test]
    fn closing_job_terminates_child_and_descendant() {
        let (job, mut child) = start(&mut fixture_process("parent")).unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        let pid = stdout
            .lines()
            .map_while(Result::ok)
            .find_map(|line| line.strip_prefix("DESCENDANT=")?.parse::<u32>().ok())
            .unwrap();
        let raw = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        assert!(!raw.is_null());
        let descendant = unsafe { OwnedHandle::from_raw_handle(raw) };
        assert_eq!(
            unsafe { WaitForSingleObject(descendant.as_raw_handle(), 0) },
            WAIT_TIMEOUT
        );
        drop(job);
        assert_eq!(
            unsafe { WaitForSingleObject(descendant.as_raw_handle(), 3000) },
            WAIT_OBJECT_0
        );
        assert_eq!(
            unsafe { WaitForSingleObject(child.as_raw_handle(), 3000) },
            WAIT_OBJECT_0
        );
        child.wait().unwrap();
    }
}
