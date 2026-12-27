use super::{Inventory, Outcome, Reply, BUSY, OFFLINE};
use std::{
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    pub(crate) data: Arc<Inventory>,
    pub(crate) collected_at: u64,
}

pub(crate) struct Session {
    pub(crate) address: String,
    pub(crate) user: String,
    pub(crate) lifetime: CancellationToken,
    sender: mpsc::Sender<Reply>,
    query: tokio::sync::Mutex<()>,
    snapshot: Mutex<Option<Snapshot>>,
}

impl Session {
    pub(super) fn new(
        address: String,
        user: String,
        lifetime: CancellationToken,
        sender: mpsc::Sender<Reply>,
    ) -> Self {
        Self {
            address,
            user,
            lifetime,
            sender,
            query: Default::default(),
            snapshot: Default::default(),
        }
    }

    pub(crate) fn active(&self) -> bool {
        !self.lifetime.is_cancelled() && !self.sender.is_closed()
    }

    pub(crate) fn latest(&self) -> Outcome<Snapshot> {
        if !self.active() {
            return Err(OFFLINE.into());
        }
        self.snapshot
            .lock()
            .map_err(|_| BUSY)?
            .clone()
            .ok_or_else(|| "请先在 SSH 页面成功读取一次服务清单".into())
    }

    pub(crate) async fn refresh(&self) -> Outcome<Snapshot> {
        let _query = self.query.try_lock().map_err(|_| BUSY)?;
        if !self.active() {
            return Err(OFFLINE.into());
        }
        let (reply, result) = oneshot::channel();
        self.sender.try_send(reply).map_err(|_| BUSY)?;
        let inventory = tokio::select! {
            biased;
            result = result => result.map_err(|_| OFFLINE)??,
            _ = self.lifetime.cancelled() => return Err(OFFLINE.into()),
        };
        if !self.active() {
            return Err(OFFLINE.into());
        }
        let mut latest = self.snapshot.lock().map_err(|_| BUSY)?;
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let snapshot = Snapshot {
            data: Arc::new(inventory),
            collected_at: latest
                .as_ref()
                .map_or(timestamp, |last| timestamp.max(last.collected_at + 1)),
        };
        *latest = Some(snapshot.clone());
        Ok(snapshot)
    }
}
