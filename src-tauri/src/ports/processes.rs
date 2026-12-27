use crate::runner::Runner;
use serde::Serialize;
use std::collections::HashMap;
use std::mem::size_of;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::ptr::null_mut;
use windows_sys::Win32::{
    Foundation::{FILETIME, HANDLE, INVALID_HANDLE_VALUE, WAIT_TIMEOUT},
    Security::{GetTokenInformation, TokenStatistics, TOKEN_QUERY, TOKEN_STATISTICS},
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        },
        SystemInformation::GetSystemTimePreciseAsFileTime,
        Threading::{
            GetCurrentProcess, GetProcessTimes, IsProcessCritical, OpenProcess, OpenProcessToken,
            WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
        },
    },
};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Identity {
    pub(super) created: String,
    pub(super) task_id: Option<String>,
}

pub(super) type Logon = (i32, u32);

fn logon_id(process: HANDLE) -> Option<Logon> {
    let mut raw = null_mut();
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut raw) } == 0 {
        return None;
    }
    let token = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut stats = TOKEN_STATISTICS::default();
    let mut bytes = 0;
    let ok = unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenStatistics,
            std::ptr::from_mut(&mut stats).cast(),
            size_of::<TOKEN_STATISTICS>() as u32,
            &mut bytes,
        )
    };
    let id = stats.AuthenticationId;
    (ok != 0 && bytes as usize == size_of::<TOKEN_STATISTICS>())
        .then_some((id.HighPart, id.LowPart))
}

pub(super) fn current_logon() -> Option<Logon> {
    logon_id(unsafe { GetCurrentProcess() })
}

pub(super) fn external_allowed(handle: &OwnedHandle, name: &str, logon: Option<Logon>) -> bool {
    let Some(logon) = logon else { return false };
    if matches!(
        name.to_ascii_lowercase().as_str(),
        "dockyard.exe" | "dockyard-qa.exe" | "msedgewebview2.exe" | "explorer.exe" | "svchost.exe"
    ) {
        return false;
    }
    let mut critical = 1;
    let raw = handle.as_raw_handle();
    (unsafe { IsProcessCritical(raw, &mut critical) != 0 })
        && critical == 0
        && logon_id(raw) == Some(logon)
}

fn ticks(time: FILETIME) -> u64 {
    (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime)
}

pub(super) fn timestamp() -> u64 {
    let mut time = FILETIME::default();
    unsafe { GetSystemTimePreciseAsFileTime(&mut time) };
    ticks(time)
}

pub(super) fn open(pid: u32, extra_access: u32) -> Option<OwnedHandle> {
    if pid <= 4 || pid == std::process::id() {
        return None;
    }
    let access = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE | extra_access;
    let raw = unsafe { OpenProcess(access, 0, pid) };
    (!raw.is_null()).then(|| unsafe { OwnedHandle::from_raw_handle(raw) })
}

pub(super) fn creation_time(handle: &OwnedHandle) -> Option<u64> {
    let raw = handle.as_raw_handle();
    let mut created = FILETIME::default();
    let mut exit = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    if unsafe { GetProcessTimes(raw, &mut created, &mut exit, &mut kernel, &mut user) } == 0
        || unsafe { WaitForSingleObject(raw, 0) } != WAIT_TIMEOUT
    {
        return None;
    }
    Some(ticks(created))
}

pub(super) fn identity(
    runner: &Runner,
    pid: u32,
    name: &str,
    before: u64,
    logon: Option<Logon>,
) -> Option<Identity> {
    let handle = open(pid, 0)?;
    let creation = creation_time(&handle)?;
    if creation == 0 || creation > before {
        return None;
    }
    let task_id = runner.owner(pid);
    if task_id.is_none() && !external_allowed(&handle, name, logon) {
        return None;
    }
    Some(Identity {
        created: creation.to_string(),
        task_id,
    })
}

pub(super) fn names() -> HashMap<u32, String> {
    let mut names = HashMap::new();
    let raw = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if raw != INVALID_HANDLE_VALUE {
        let _snapshot = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut present = unsafe { Process32FirstW(raw, &mut entry) };
        while present != 0 {
            let units = &entry.szExeFile;
            let len = units
                .iter()
                .position(|unit| *unit == 0)
                .unwrap_or(units.len());
            if len != 0 {
                names.insert(entry.th32ProcessID, String::from_utf16_lossy(&units[..len]));
            }
            present = unsafe { Process32NextW(raw, &mut entry) };
        }
    }
    names
}
