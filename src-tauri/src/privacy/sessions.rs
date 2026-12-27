use super::{
    mask::{Masked, MAX_HITS, PLACEHOLDER},
    Outcome, Scope,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;
use zeroize::Zeroizing;

const TTL: Duration = Duration::from_secs(900);
const EXPIRED: &str = "脱敏映射已清除、已过期或不属于此环境，请重新脱敏";
const UNKNOWN: &str = "包含非本次生成的占位符，未还原或复制";
const LIMIT: usize = 1024 * 1024;
const MAX_SESSIONS: usize = 4;

#[derive(Serialize)]
pub(crate) struct Preview {
    pub(super) text: String,
    pub(super) hits: usize,
    pub(super) distinct: usize,
    pub(super) session: Option<Uuid>,
}

struct Session {
    scope: Scope,
    expires: Instant,
    mapping: HashMap<String, Zeroizing<String>>,
    hits: usize,
    size: usize,
}

#[derive(Default)]
struct SessionState {
    generation: u64,
    active: HashMap<Uuid, Session>,
}

#[derive(Default)]
pub(crate) struct Sessions {
    state: Arc<Mutex<SessionState>>,
    pub(super) busy: tokio::sync::Mutex<()>,
}

impl Sessions {
    pub(crate) fn clear(&self) {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        state.generation = state.generation.wrapping_add(1);
        state.active.clear();
    }

    pub(super) fn generation(&self) -> Outcome<u64> {
        Ok(self.state.lock().map_err(|_| EXPIRED)?.generation)
    }

    pub(super) fn forget(&self, id: Uuid) {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        state.active.remove(&id);
    }

    #[cfg(test)]
    pub(super) fn put(
        &self,
        scope: Scope,
        result: Masked,
        previous: Option<Uuid>,
    ) -> Outcome<Preview> {
        self.put_if_current(self.generation()?, scope, result, previous)
    }

    pub(super) fn put_if_current(
        &self,
        generation: u64,
        scope: Scope,
        result: Masked,
        previous: Option<Uuid>,
    ) -> Outcome<Preview> {
        let mut state = self.state.lock().map_err(|_| EXPIRED)?;
        if state.generation != generation {
            return Err(EXPIRED.into());
        }
        let active = &mut state.active;
        let now = Instant::now();
        active.retain(|_, session| session.expires > now);
        let size = result
            .replacements
            .iter()
            .map(|(_, value)| value.len())
            .sum::<usize>();
        let mut preview = Preview {
            text: result.text,
            hits: result.hits,
            distinct: result.replacements.len(),
            session: previous,
        };
        if let Some(id) = previous {
            let item = active
                .get_mut(&id)
                .filter(|item| item.scope == scope)
                .ok_or(EXPIRED)?;
            if item.size + size > LIMIT || item.hits + result.hits > MAX_HITS {
                return Err("本次脱敏的内容过多，请分段处理".into());
            }
            item.size += size;
            item.hits += result.hits;
            item.mapping.extend(result.replacements);
            preview.hits = item.hits;
            preview.distinct = item.mapping.len();
        } else if !result.replacements.is_empty() {
            if active.len() >= MAX_SESSIONS {
                return Err("打开的脱敏预览过多，请先清空其他预览".into());
            }
            let id = Uuid::new_v4();
            preview.session = Some(id);
            active.insert(
                id,
                Session {
                    scope,
                    expires: now + TTL,
                    mapping: result.replacements.into_iter().collect(),
                    hits: result.hits,
                    size,
                },
            );
            let owner = Arc::downgrade(&self.state);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(TTL).await;
                if let Some(owner) = owner.upgrade() {
                    owner
                        .lock()
                        .unwrap_or_else(|error| error.into_inner())
                        .active
                        .remove(&id);
                }
            });
        }
        Ok(preview)
    }

    fn process(
        &self,
        scope: &Scope,
        id: Uuid,
        text: &str,
        output: Option<&mut String>,
    ) -> Outcome<usize> {
        if text.is_empty() || text.len() > LIMIT || text.contains('\0') {
            return Err("待还原文本须为 1 MiB 以内的非空文本".into());
        }
        let mut state = self.state.lock().map_err(|_| EXPIRED)?;
        let active = &mut state.active;
        active.retain(|_, session| session.expires > Instant::now());
        let session = active
            .get(&id)
            .filter(|item| item.scope == *scope)
            .ok_or(EXPIRED)?;
        let mut size = text.len() as u64;
        let mut hits = 0;
        let mut cursor = 0;
        let mut parts = Vec::new();
        for token in PLACEHOLDER.find_iter(text) {
            let value = session.mapping.get(token.as_str()).ok_or(UNKNOWN)?;
            size = size - token.len() as u64 + value.len() as u64;
            if output.is_some() {
                parts.push((&text[cursor..token.start()], value.as_str()));
            }
            hits += 1;
            cursor = token.end();
        }
        if hits == 0 {
            return Err("没有本次可还原的占位符".into());
        }
        if size > LIMIT as u64 {
            return Err("还原后的内容超过 1 MiB，请分段处理".into());
        }
        if let Some(dest) = output {
            dest.reserve_exact(size as usize);
            for (prefix, value) in parts {
                dest.push_str(prefix);
                dest.push_str(value);
            }
            dest.push_str(&text[cursor..]);
        }
        Ok(hits)
    }

    pub(super) fn inspect(&self, scope: &Scope, id: Uuid, text: &str) -> Outcome<usize> {
        self.process(scope, id, text, None)
    }

    pub(super) fn restore(
        &self,
        scope: &Scope,
        id: Uuid,
        text: &str,
    ) -> Outcome<Zeroizing<String>> {
        let mut output = Zeroizing::new(String::new());
        self.process(scope, id, text, Some(&mut output))?;
        Ok(output)
    }
}

#[cfg(test)]
mod tests;
