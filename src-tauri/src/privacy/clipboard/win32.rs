use super::guard::{
    cleanup, encode_text, retry, text_size, ClipboardSession, Marker, MarkerStatus, Pending,
};
use std::ptr::null_mut;
use std::sync::Mutex;
use std::thread;
use std::time::Instant;
use windows_sys::Win32::{
    Foundation::{GetLastError, GlobalFree, SetLastError, ERROR_SUCCESS, HGLOBAL, HWND},
    System::{
        DataExchange::{
            CloseClipboard, EmptyClipboard, GetClipboardData, GetClipboardOwner,
            GetClipboardSequenceNumber, IsClipboardFormatAvailable, OpenClipboard,
            RegisterClipboardFormatW, SetClipboardData,
        },
        Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT},
        Ole::CF_UNICODETEXT,
    },
};
use windows_sys::{core::PCWSTR, w};
use zeroize::Zeroize;

const MEMORY_ERROR: &str = "无法分配安全复制所需的内存";
const UNCONFIRMED: &str = "内容已复制，但无法确认自动清除，请留意剪贴板";

struct Buffer {
    handle: HGLOBAL,
    size: usize,
}

impl Buffer {
    fn new(size: usize, write: impl FnOnce(&mut [u8])) -> Result<Self, &'static str> {
        let handle = unsafe { GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, size) };
        if handle.is_null() {
            return Err(MEMORY_ERROR);
        }
        let mut buffer = Self { handle, size };
        buffer.fill(write)?;
        Ok(buffer)
    }

    fn bytes(data: &[u8]) -> Result<Self, &'static str> {
        Self::new(data.len(), |buffer| buffer.copy_from_slice(data))
    }

    fn fill(&mut self, write: impl FnOnce(&mut [u8])) -> Result<(), &'static str> {
        unsafe {
            let pointer = GlobalLock(self.handle);
            if pointer.is_null() {
                return Err(MEMORY_ERROR);
            }
            write(std::slice::from_raw_parts_mut(pointer.cast(), self.size));
            SetLastError(ERROR_SUCCESS);
            if GlobalUnlock(self.handle) != 0 || GetLastError() != ERROR_SUCCESS {
                return Err(MEMORY_ERROR);
            }
        }
        Ok(())
    }
}

impl Drop for Buffer {
    fn drop(&mut self) {
        let _ = self.fill(|bytes| bytes.zeroize());
        unsafe {
            GlobalFree(self.handle);
        }
    }
}

struct Clipboard;

impl Clipboard {
    fn open(owner: HWND) -> Option<Self> {
        if unsafe { OpenClipboard(owner) } == 0 {
            return None;
        }
        Some(Self)
    }

    fn reopen() -> Option<Self> {
        Self::open(null_mut())
    }
}

impl Drop for Clipboard {
    fn drop(&mut self) {
        unsafe {
            CloseClipboard();
        }
    }
}

fn marker_data_status(
    marker: &Marker,
    size: usize,
    read: impl FnOnce() -> Option<[u8; 16]>,
) -> MarkerStatus {
    if size == 0 {
        return MarkerStatus::Unavailable;
    }
    if size < marker.token.len() {
        return MarkerStatus::Changed;
    }
    match read() {
        Some(token) if token == marker.token => MarkerStatus::Original,
        Some(_) => MarkerStatus::Changed,
        None => MarkerStatus::Unavailable,
    }
}

impl ClipboardSession for Clipboard {
    type Data = (u32, Buffer);

    fn empty(&mut self) -> bool {
        unsafe { EmptyClipboard() != 0 }
    }

    fn put(&mut self, (format, buffer): Self::Data) -> bool {
        if unsafe { SetClipboardData(format, buffer.handle) }.is_null() {
            return false;
        }
        std::mem::forget(buffer);
        true
    }

    fn sequence(&self) -> u32 {
        unsafe { GetClipboardSequenceNumber() }
    }

    fn marker_status(&self, marker: &Marker) -> MarkerStatus {
        unsafe {
            let owner = GetClipboardOwner();
            if owner.is_null() {
                return MarkerStatus::Unavailable;
            }
            if owner as usize != marker.owner || IsClipboardFormatAvailable(marker.format) == 0 {
                return MarkerStatus::Changed;
            }
            let data = GetClipboardData(marker.format);
            if data.is_null() {
                return MarkerStatus::Unavailable;
            }
            marker_data_status(marker, GlobalSize(data), || {
                let token = GlobalLock(data).cast::<[u8; 16]>();
                if token.is_null() {
                    return None;
                }
                let bytes = token.read();
                SetLastError(ERROR_SUCCESS);
                if GlobalUnlock(data) == 0 && GetLastError() != ERROR_SUCCESS {
                    return None;
                }
                Some(bytes)
            })
        }
    }
}

struct State {
    pending: Option<Pending>,
    running: bool,
}

static STATE: Mutex<State> = Mutex::new(State {
    pending: None,
    running: false,
});

fn worker() {
    loop {
        let mut state = STATE.lock().unwrap_or_else(|error| error.into_inner());
        let Some(delay) = cleanup(&mut state.pending, Some(Instant::now()), Clipboard::reopen)
        else {
            state.running = false;
            return;
        };
        drop(state);
        thread::sleep(delay);
    }
}

fn register(name: PCWSTR) -> Result<u32, &'static str> {
    match unsafe { RegisterClipboardFormatW(name) } {
        0 => Err("无法启用剪贴板隐私保护"),
        format => Ok(format),
    }
}

pub(super) fn copy(owner: HWND, value: &str) -> Result<(), &'static str> {
    let size = text_size(value)?;
    let marker = Marker {
        owner: owner as usize,
        format: register(w!("ExcludeClipboardContentFromMonitorProcessing"))?,
        token: uuid::Uuid::new_v4().into_bytes(),
    };
    let history = register(w!("CanIncludeInClipboardHistory"))?;
    let cloud = register(w!("CanUploadToCloudClipboard"))?;
    let protections = [
        (marker.format, Buffer::bytes(&marker.token)?),
        (history, Buffer::bytes(&0u32.to_le_bytes())?),
        (cloud, Buffer::bytes(&0u32.to_le_bytes())?),
    ];
    let text = Buffer::new(size, |buffer| encode_text(value, buffer))?;
    let (mut state, mut clipboard) = retry(
        || Some((STATE.try_lock().ok()?, Clipboard::open(owner)?)),
        thread::sleep,
    )
    .ok_or("剪贴板正忙，请稍后重试")?;
    if !state.running {
        thread::Builder::new()
            .name("clipboard-clear".into())
            .spawn(worker)
            .map_err(|_| "无法启动剪贴板自动清除")?;
        state.running = true;
    }
    let pending = Pending::publish(
        &mut clipboard,
        marker,
        protections,
        (CF_UNICODETEXT.into(), text),
    )?;
    let pending = state.pending.insert(pending);
    drop(clipboard);
    let confirmed = retry(
        || pending.confirm_after_close(&Clipboard::reopen()?),
        thread::sleep,
    )
    .ok_or(UNCONFIRMED)?;
    if !confirmed {
        state.pending = None;
        return Err(UNCONFIRMED);
    }
    Ok(())
}

pub(super) fn clear_pending() {
    let _ = retry(
        || {
            let mut state = STATE.try_lock().ok()?;
            cleanup(&mut state.pending, None, Clipboard::reopen)
                .is_none()
                .then_some(())
        },
        thread::sleep,
    );
}

#[cfg(test)]
mod tests;
