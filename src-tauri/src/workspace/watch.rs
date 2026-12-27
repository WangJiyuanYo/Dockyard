use super::{discovery::ignored, root};
use notify::{
    Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher as NotifyWatcher,
};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;

const QUIET: Duration = Duration::from_millis(350);

#[derive(Clone, Default)]
pub struct Watcher(Arc<Mutex<Option<Subscription>>>);

struct Subscription {
    _monitor: RecommendedWatcher,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Subscription {
    fn drop(&mut self) {
        self.task.abort();
    }
}

pub(super) fn relevant(root: &Path, path: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    let mut parts = relative.iter().filter_map(|part| part.to_str());
    if parts.clone().next() == Some(".git") {
        parts.next();
        return matches!(
            parts.next(),
            None | Some("HEAD" | "index" | "refs" | "packed-refs" | "config")
        );
    }
    !parts.any(ignored)
}

pub(super) async fn settled(receiver: &mut watch::Receiver<()>) -> bool {
    if receiver.changed().await.is_err() {
        return false;
    }
    loop {
        match tokio::time::timeout(QUIET, receiver.changed()).await {
            Ok(Ok(())) => continue,
            Ok(Err(_)) => return false,
            Err(_) => return true,
        }
    }
}

impl Watcher {
    pub(super) fn replace(&self, app: AppHandle, path: &str) -> Result<(), String> {
        let mut active = self.0.lock().map_err(|_| "监听器状态不可用")?;
        if path.is_empty() {
            *active = None;
            return Ok(());
        }
        let directory = root(path)?;
        let base = directory.clone();
        let (sender, mut receiver) = watch::channel(());
        let mut monitor = RecommendedWatcher::new(
            move |result: notify::Result<Event>| {
                let refresh = match result {
                    Ok(event) => {
                        !matches!(event.kind, EventKind::Access(_))
                            && (event.paths.is_empty()
                                || event.paths.iter().any(|path| relevant(&base, path)))
                    }
                    Err(_) => true,
                };
                if refresh {
                    let _ = sender.send(());
                }
            },
            Config::default().with_follow_symlinks(false),
        )
        .map_err(|error| format!("无法创建监听器：{error}"))?;
        monitor
            .watch(&directory, RecursiveMode::Recursive)
            .map_err(|error| format!("无法监听项目：{error}"))?;
        let task = tokio::spawn(async move {
            while settled(&mut receiver).await {
                let _ = app.emit("workspace-changed", directory.to_string_lossy().as_ref());
            }
        });
        *active = Some(Subscription {
            _monitor: monitor,
            task,
        });
        Ok(())
    }
}
