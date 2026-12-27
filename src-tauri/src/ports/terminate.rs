use super::{address, processes, tables, Protocol, Runner};
use serde::Deserialize;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::path::Path;
use std::sync::Mutex;
use windows_sys::Win32::{
    Foundation::WAIT_OBJECT_0,
    System::Threading::{
        QueryFullProcessImageNameW, TerminateProcess, WaitForSingleObject, PROCESS_TERMINATE,
    },
};

const CHANGED: &str = "端口绑定或进程身份已变化，未结束进程。请刷新后重试";
const PROTECTED: &str = "该进程受保护、属于其他登录会话或由运行中心管理，未结束进程";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Target {
    protocol: Protocol,
    address: String,
    port: u16,
    pid: u32,
    process: String,
    created: String,
}

impl Target {
    fn check_binding(&self) -> Result<usize, String> {
        let bindings = tables::all_bindings()?;
        let mut owned = bindings.iter().filter(|item| item.pid == self.pid);
        let count = owned.clone().count();
        if self.port == 0
            || !owned.any(|item| {
                item.protocol == self.protocol
                    && item.socket.port() == self.port
                    && address(item.socket) == self.address
            })
        {
            return Err(CHANGED.into());
        }
        Ok(count)
    }

    fn verify(&self, runner: &Runner, handle: &OwnedHandle) -> Result<(), String> {
        if processes::creation_time(handle)
            .is_none_or(|time| time == 0 || time.to_string() != self.created)
        {
            return Err(CHANGED.into());
        }
        if runner.owner(self.pid).is_some()
            || !processes::external_allowed(handle, &self.process, processes::current_logon())
        {
            return Err(PROTECTED.into());
        }
        Ok(())
    }

    fn prompt(&self, handle: &OwnedHandle, count: usize) -> Result<String, String> {
        let mut buffer = vec![0u16; 32768];
        let mut len = buffer.len() as u32;
        let ok = unsafe {
            QueryFullProcessImageNameW(handle.as_raw_handle(), 0, buffer.as_mut_ptr(), &mut len)
        };
        if ok == 0 {
            return Err("无法核对程序路径，未结束进程".into());
        }
        let path = String::from_utf16(&buffer[..len as usize]).map_err(|_| CHANGED)?;
        let name = Path::new(&path).file_name().and_then(|part| part.to_str());
        if name.is_none_or(|name| !name.eq_ignore_ascii_case(&self.process))
            || path.chars().any(|ch| {
                ch.is_control()
                    || matches!(ch, '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
            })
        {
            return Err(CHANGED.into());
        }
        let host = if self.address.contains(':') {
            format!("[{}]", self.address)
        } else {
            self.address.clone()
        };
        let protocol = match self.protocol {
            Protocol::Tcp => "TCP",
            Protocol::Udp => "UDP",
        };
        Ok(format!(
            "强制结束 {}（PID {}）？\n\n端口  {protocol} {host}:{}\n程序  {path}\n\n此进程当前有 {count} 条端口绑定。结束后其所有连接都会中断，未保存的数据可能丢失。仅结束此进程。",
            self.process, self.pid, self.port
        ))
    }
}

pub(super) fn execute(
    runner: &Runner,
    target: Target,
    confirm: impl FnOnce(String) -> bool,
) -> Result<bool, String> {
    let count = target.check_binding()?;
    let handle = processes::open(target.pid, PROCESS_TERMINATE)
        .ok_or("进程已退出或 Windows 拒绝访问。请刷新列表，或从启动该服务的程序停止它")?;
    target.verify(runner, &handle)?;
    if !confirm(target.prompt(&handle, count)?) {
        return Ok(false);
    }
    target.check_binding()?;
    target.verify(runner, &handle)?;
    let raw = handle.as_raw_handle();
    if unsafe { TerminateProcess(raw, 1) } == 0 {
        return Err(format!(
            "结束进程失败 · {}",
            std::io::Error::last_os_error()
        ));
    }
    if unsafe { WaitForSingleObject(raw, 3000) } != WAIT_OBJECT_0 {
        return Err("已请求结束进程，暂未确认退出。请刷新列表核对".into());
    }
    Ok(true)
}

pub(super) static CONFIRMATION: Mutex<()> = Mutex::new(());

#[cfg(test)]
mod tests;
