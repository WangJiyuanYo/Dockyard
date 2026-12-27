use std::num::NonZeroU32;
use std::time::{Duration, Instant};

const LIFETIME: Duration = Duration::from_secs(30);
const RETRY: Duration = Duration::from_millis(250);
const MAX_RETRIES: usize = 10;
const WRITE_FAILED: &str = "无法安全写入剪贴板";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Marker {
    pub owner: usize,
    pub format: u32,
    pub token: [u8; 16],
}

pub(super) enum MarkerStatus {
    Original,
    Changed,
    Unavailable,
}

pub(super) trait ClipboardSession {
    type Data;

    fn empty(&mut self) -> bool;
    fn put(&mut self, data: Self::Data) -> bool;
    fn sequence(&self) -> u32;
    fn marker_status(&self, marker: &Marker) -> MarkerStatus;
}

pub(super) fn retry<Output>(
    mut attempt: impl FnMut() -> Option<Output>,
    mut wait: impl FnMut(Duration),
) -> Option<Output> {
    for _ in 0..MAX_RETRIES {
        if let Some(result) = attempt() {
            return Some(result);
        }
        wait(Duration::from_millis(20));
    }
    attempt()
}

pub(super) fn text_size(value: &str) -> Result<usize, &'static str> {
    if value.contains('\0') {
        return Err("复制内容包含无效字符");
    }
    std::alloc::Layout::array::<u16>(value.encode_utf16().count() + 1)
        .map(|layout| layout.size())
        .map_err(|_| "复制内容过大")
}

pub(super) fn encode_text(value: &str, output: &mut [u8]) {
    let (units, _) = output.as_chunks_mut::<2>();
    for (bytes, unit) in units.iter_mut().zip(value.encode_utf16().chain([0])) {
        *bytes = unit.to_le_bytes();
    }
}

pub(super) struct Pending {
    marker: Marker,
    sequence: NonZeroU32,
    expires: Instant,
    marker_retries_left: usize,
}

impl Pending {
    pub(super) fn publish<Clipboard: ClipboardSession>(
        clipboard: &mut Clipboard,
        marker: Marker,
        protections: [Clipboard::Data; 3],
        text: Clipboard::Data,
    ) -> Result<Self, &'static str> {
        if !clipboard.empty() {
            return Err(WRITE_FAILED);
        }
        for data in protections.into_iter().chain([text]) {
            if !clipboard.put(data) {
                clipboard.empty();
                return Err(WRITE_FAILED);
            }
        }
        let Some(sequence) = NonZeroU32::new(clipboard.sequence()) else {
            clipboard.empty();
            return Err(WRITE_FAILED);
        };
        Ok(Self {
            marker,
            sequence,
            expires: Instant::now() + LIFETIME,
            marker_retries_left: MAX_RETRIES,
        })
    }

    fn check_marker(
        &self,
        clipboard: &impl ClipboardSession,
        sequence: NonZeroU32,
    ) -> MarkerStatus {
        let status = clipboard.marker_status(&self.marker);
        if clipboard.sequence() != sequence.get() {
            return MarkerStatus::Changed;
        }
        status
    }

    pub(super) fn confirm_after_close(
        &mut self,
        clipboard: &impl ClipboardSession,
    ) -> Option<bool> {
        let sequence = NonZeroU32::new(clipboard.sequence())?;
        match self.check_marker(clipboard, sequence) {
            MarkerStatus::Original => {
                self.sequence = sequence;
                Some(true)
            }
            MarkerStatus::Changed => Some(false),
            MarkerStatus::Unavailable => None,
        }
    }
}

pub(super) fn cleanup<Clipboard: ClipboardSession>(
    pending: &mut Option<Pending>,
    now: Option<Instant>,
    open: impl FnOnce() -> Option<Clipboard>,
) -> Option<Duration> {
    let item = pending.as_mut()?;
    if let Some(now) = now {
        if now < item.expires {
            return Some(item.expires - now);
        }
    }
    let Some(mut clipboard) = open() else {
        return Some(RETRY);
    };
    if clipboard.sequence() == item.sequence.get() {
        match item.check_marker(&clipboard, item.sequence) {
            MarkerStatus::Original => {
                if !clipboard.empty() {
                    return Some(RETRY);
                }
            }
            MarkerStatus::Unavailable if item.marker_retries_left > 0 => {
                item.marker_retries_left -= 1;
                return Some(RETRY);
            }
            MarkerStatus::Changed | MarkerStatus::Unavailable => {}
        }
    }
    *pending = None;
    None
}

#[cfg(test)]
mod tests;
