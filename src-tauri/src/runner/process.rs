use super::Shell;
use std::ffi::OsString;
use std::io;
use std::mem::size_of;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::ptr::{null, null_mut};
use windows_sys::Win32::{
    Foundation::INVALID_HANDLE_VALUE,
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
        },
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob,
            JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation,
            QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
            JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        },
        SystemInformation::GetSystemDirectoryW,
        Threading::{
            GetProcessIdOfThread, OpenProcess, OpenThread, ResumeThread, CREATE_NO_WINDOW,
            CREATE_SUSPENDED, PROCESS_QUERY_LIMITED_INFORMATION, THREAD_QUERY_LIMITED_INFORMATION,
            THREAD_SUSPEND_RESUME,
        },
    },
};

pub(super) struct Job(OwnedHandle);

fn check(result: i32) -> io::Result<()> {
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn interpreter(shell: Shell) -> io::Result<PathBuf> {
    let mut buffer = [0u16; 512];
    let count = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if count == 0 || count >= buffer.len() {
        return Err(io::Error::other("无法定位 Windows 系统目录"));
    }
    let system = PathBuf::from(OsString::from_wide(&buffer[..count]));
    Ok(system.join(match shell {
        Shell::Cmd => "cmd.exe",
        Shell::Powershell => r"WindowsPowerShell\v1.0\powershell.exe",
    }))
}

impl Job {
    fn new() -> io::Result<Self> {
        unsafe {
            let handle = CreateJobObjectW(null(), null());
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = Self(OwnedHandle::from_raw_handle(handle));
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            check(SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ))?;
            Ok(job)
        }
    }

    pub(super) fn start(
        shell: Shell,
        cwd: &Path,
        command: &str,
        variables: &std::collections::BTreeMap<String, String>,
    ) -> io::Result<(Self, Child)> {
        let job = Self::new()?;
        let mut builder = Command::new(interpreter(shell)?);
        match shell {
            Shell::Cmd => {
                builder
                    .args(["/d", "/s", "/c"])
                    .raw_arg(format!("\"{command}\""));
            }
            Shell::Powershell => {
                builder.args([
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    command,
                ]);
            }
        }
        let mut child = builder
            .current_dir(cwd)
            .envs(variables)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW)
            .spawn()?;
        let attach = unsafe {
            check(AssignProcessToJobObject(
                job.0.as_raw_handle(),
                child.as_raw_handle(),
            ))
        };
        if let Err(error) = attach.and_then(|_| resume(child.id())) {
            let _ = child.kill();
            return Err(error);
        }
        Ok((job, child))
    }

    pub(super) fn count(&self) -> io::Result<u32> {
        let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        unsafe {
            check(QueryInformationJobObject(
                self.0.as_raw_handle(),
                JobObjectBasicAccountingInformation,
                (&mut info as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                null_mut(),
            ))?;
        }
        Ok(info.ActiveProcesses)
    }

    pub(super) fn contains(&self, pid: u32) -> bool {
        unsafe {
            let raw = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if raw.is_null() {
                return false;
            }
            let process = OwnedHandle::from_raw_handle(raw);
            let mut included = 0;
            IsProcessInJob(
                process.as_raw_handle(),
                self.0.as_raw_handle(),
                &mut included,
            ) != 0
                && included != 0
        }
    }

    pub(super) fn terminate(&self) -> io::Result<()> {
        unsafe { check(TerminateJobObject(self.0.as_raw_handle(), 1)) }
    }
}

fn resume(pid: u32) -> io::Result<()> {
    unsafe {
        let raw = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        if raw == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let snapshot = OwnedHandle::from_raw_handle(raw);
        let mut entry = THREADENTRY32 {
            dwSize: size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        check(Thread32First(snapshot.as_raw_handle(), &mut entry))?;
        loop {
            if entry.th32OwnerProcessID == pid {
                let handle = OpenThread(
                    THREAD_QUERY_LIMITED_INFORMATION | THREAD_SUSPEND_RESUME,
                    0,
                    entry.th32ThreadID,
                );
                if handle.is_null() {
                    return Err(io::Error::last_os_error());
                }
                let thread = OwnedHandle::from_raw_handle(handle);
                if GetProcessIdOfThread(thread.as_raw_handle()) != pid {
                    return Err(io::Error::other("线程所属进程已变更"));
                }
                if ResumeThread(thread.as_raw_handle()) != 1 {
                    return Err(io::Error::other("主线程恢复失败"));
                }
                return Ok(());
            }
            check(Thread32Next(snapshot.as_raw_handle(), &mut entry))?;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{thread, time::Duration};

    #[test]
    fn descendants_are_owned_even_after_the_shell_exits() {
        let script = format!(
            r#"start "" /b "{}" -NoProfile -NonInteractive -Command "Start-Sleep -Seconds 15""#,
            interpreter(Shell::Powershell).unwrap().display()
        );
        let (job, mut root) = Job::start(
            Shell::Cmd,
            &std::env::temp_dir(),
            &script,
            &Default::default(),
        )
        .unwrap();
        for _ in 0..200 {
            if root.try_wait().unwrap().is_some() {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        assert!(root.try_wait().unwrap().unwrap().success());
        assert!(job.count().unwrap() >= 1);
        job.terminate().unwrap();
        for _ in 0..200 {
            if job.count().unwrap() == 0 {
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
        panic!("停止后仍有子进程");
    }
}
