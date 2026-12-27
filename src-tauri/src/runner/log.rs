use super::{lock, now};
use serde::Serialize;
use std::collections::{BTreeMap, VecDeque};
use std::io::{self, Read};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use windows_sys::Win32::Globalization::{GetOEMCP, MultiByteToWideChar};

const MAX_LINES: usize = 20_000;
const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_LINE: usize = 16 * 1024;
const MASK: &str = "[敏感内容已隐藏]";

#[derive(Clone, Serialize)]
pub(super) struct Line {
    seq: u64,
    time: u64,
    channel: &'static str,
    text: String,
}

#[derive(Serialize)]
pub struct Page {
    first: u64,
    lines: Vec<Line>,
    pending: Vec<Line>,
    more: bool,
}

#[derive(Default)]
pub(super) struct Log {
    lines: VecDeque<Line>,
    next: u64,
    size: usize,
    pending: [Vec<u8>; 2],
    cr: [bool; 2],
    discard: [bool; 2],
    secrets: Vec<String>,
}

fn decode(bytes: &[u8]) -> String {
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_owned();
    }
    let mut output = vec![0u16; bytes.len()];
    let length = unsafe {
        MultiByteToWideChar(
            GetOEMCP(),
            0,
            bytes.as_ptr(),
            bytes.len() as i32,
            output.as_mut_ptr(),
            output.len() as i32,
        )
    };
    if length == 0 {
        return String::from_utf8_lossy(bytes).into_owned();
    }
    String::from_utf16_lossy(&output[..length as usize])
}

impl Log {
    pub(super) fn new(variables: &BTreeMap<String, String>) -> Self {
        let secrets = variables
            .iter()
            .filter(|(name, _)| name.to_ascii_uppercase().starts_with("DOCKYARD_VAR_"))
            .flat_map(|(_, value)| value.split(['\r', '\n']))
            .filter(|part| !part.is_empty())
            .map(str::to_owned)
            .collect();
        Self {
            secrets,
            ..Self::default()
        }
    }

    pub(super) fn finish(&mut self) {
        self.secrets.clear();
        self.pending = Default::default();
    }

    fn protected(&self, text: String) -> String {
        let lower = text.to_ascii_lowercase();
        let markers = [
            "token",
            "passw",
            "pwd=",
            "pwd:",
            "secret",
            "authorization",
            "bearer ",
            "basic ",
            "api_key",
            "api-key",
            "apikey",
            "access_key",
            "accesskey",
            "private key",
            "cookie",
            "sk-",
            "ghp_",
            "github_pat_",
            "xoxb-",
            "eyj",
            "密码",
            "密钥",
            "口令",
        ];
        if markers.iter().any(|item| lower.contains(item))
            || (lower.contains("://") && lower.contains('@'))
            || self.secrets.iter().any(|secret| text.contains(secret))
            || (!self.secrets.is_empty() && text.contains('\x1b'))
        {
            MASK.to_owned()
        } else {
            text
        }
    }

    pub(super) fn push(&mut self, channel: &'static str, text: String) {
        let text = self.protected(text);
        self.next += 1;
        self.size += text.len();
        self.lines.push_back(Line {
            seq: self.next,
            time: now(),
            channel,
            text,
        });
        while self.size > MAX_BYTES || self.lines.len() > MAX_LINES {
            if let Some(old) = self.lines.pop_front() {
                self.size -= old.text.len();
            }
        }
    }

    fn flush(&mut self, stream: usize) {
        let text = decode(&self.pending[stream]);
        self.pending[stream].clear();
        self.push(["stdout", "stderr"][stream], text);
    }

    fn feed(&mut self, stream: usize, data: &[u8]) {
        for &byte in data {
            let skip = byte == b'\n' && self.cr[stream];
            self.cr[stream] = byte == b'\r';
            if skip {
                continue;
            }
            if matches!(byte, b'\r' | b'\n') {
                if !std::mem::take(&mut self.discard[stream]) {
                    self.flush(stream);
                }
            } else if !self.discard[stream] {
                if self.pending[stream].len() == MAX_LINE {
                    self.pending[stream].clear();
                    self.discard[stream] = true;
                    self.push(["stdout", "stderr"][stream], "[超长行已隐藏]".into());
                } else {
                    self.pending[stream].push(byte);
                }
            }
        }
    }

    pub(super) fn page(&self, after: u64) -> Page {
        let first = self.lines.front().map_or(self.next + 1, |line| line.seq);
        let start = after.saturating_add(1).saturating_sub(first) as usize;
        let mut size = 0;
        let mut lines = Vec::new();
        for line in self.lines.iter().skip(start) {
            if size >= 256 * 1024 || lines.len() == 2000 {
                break;
            }
            size += line.text.len();
            lines.push(line.clone());
        }
        let more = lines.last().is_some_and(|line| line.seq < self.next);
        let pending = self
            .pending
            .iter()
            .enumerate()
            .filter(|(_, bytes)| !bytes.is_empty())
            .map(|(index, bytes)| Line {
                seq: 0,
                time: now(),
                channel: ["stdout", "stderr"][index],
                text: if self.secrets.is_empty() {
                    self.protected(decode(bytes))
                } else {
                    "[等待完整行]".into()
                },
            })
            .collect();
        Page {
            first,
            lines,
            pending,
            more,
        }
    }
}

pub(super) fn capture(
    mut pipe: impl Read + Send + 'static,
    stream: usize,
    log: Arc<Mutex<Log>>,
) -> io::Result<JoinHandle<()>> {
    thread::Builder::new().spawn(move || {
        let mut buffer = [0; 8192];
        loop {
            match pipe.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => lock(&log).feed(stream, &buffer[..count]),
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => {
                    lock(&log).push("system", format!("读取输出失败 · {error}"));
                    break;
                }
            }
        }
        let mut log = lock(&log);
        if !log.pending[stream].is_empty() {
            log.flush(stream);
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streams_are_independent_and_keep_split_utf8() {
        let mut log = Log::default();
        let bytes = "中文\r".as_bytes();
        log.feed(0, &bytes[..2]);
        log.feed(1, b"error\n");
        log.feed(0, &bytes[2..]);
        log.feed(0, b"\npartial");
        let page = log.page(0);
        assert_eq!(page.lines.len(), 2);
        assert_eq!(page.lines[0].channel, "stderr");
        assert_eq!(page.lines[1].text, "中文");
        assert_eq!(page.pending[0].text, "partial");
        assert!(log.page(2).lines.is_empty());
    }

    #[test]
    fn masks_split_values_pending_lines_and_oversized_input() {
        let mut log = Log::new(&BTreeMap::from([
            ("DOCKYARD_VAR_KEY".into(), "半截隐藏".into()),
            ("DOCKYARD_VAR_SHORT".into(), "xy".into()),
        ]));
        log.feed(0, "前缀半截".as_bytes());
        assert!(!log.page(0).pending[0].text.contains("半截"));
        log.feed(0, "隐藏尾部\r\n普通输出\n".as_bytes());
        log.feed(1, b"xy\n");
        log.feed(1, &vec![b'a'; MAX_LINE - 1]);
        log.feed(1, b"xy");
        log.feed(1, b"never-publish-the-rest\nsafe\n");
        assert_eq!(log.lines[0].text, MASK);
        assert_eq!(log.lines[1].text, "普通输出");
        assert_eq!(log.lines[2].text, MASK);
        assert_eq!(log.lines[3].text, "[超长行已隐藏]");
        assert_eq!(log.lines[4].text, "safe");
        assert!(log.page(0).pending.is_empty());
    }

    #[test]
    fn masks_credentials_without_injected_variables() {
        let mut log = Log::default();
        log.feed(0, b"pass");
        log.feed(0, b"word=hidden");
        assert_eq!(log.page(0).pending[0].text, MASK);
        log.feed(0, b"\nAPI_TOKEN=hidden\nAuthorization: Bearer hidden\n");
        log.feed(1, b"{\"apiKey\":\"hidden\"}\nCookie: session=hidden\n");
        assert_eq!(log.lines.len(), 5);
        assert!(log.lines.iter().all(|line| line.text == MASK));
    }

    #[test]
    fn bounds_memory_and_handles_lagging_cursor() {
        let mut log = Log::default();
        for _ in 0..MAX_LINES + 7 {
            log.push("stdout", String::new());
        }
        let page = log.page(2);
        assert_eq!(page.first, 8);
        assert_eq!(page.lines[0].seq, 8);
        assert!(page.more);
        log.feed(1, &vec![0x80; MAX_BYTES + MAX_LINE]);
        assert!(log.size <= MAX_BYTES);
        assert!(log.pending[1].len() < MAX_LINE + 4);
    }
}
