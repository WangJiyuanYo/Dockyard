mod cache;
mod download;
pub(crate) mod matching;
mod release;
#[cfg(test)]
mod tests;

use super::{main_window, Connection, Files, Kube, Outcome, Registry, Session, BUSY, DISCONNECTED};
use cache::{Cache, Verified};
use release::Selection;
use serde::Serialize;
use tauri::{ipc::Channel, Manager, State, WebviewWindow};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Serialize)]
pub(crate) struct Installed {
    version: String,
    executable: String,
    size: u64,
}

#[derive(Clone, Serialize)]
pub(crate) struct Progress {
    stage: &'static str,
    version: String,
    received: u64,
    total: Option<u64>,
}

struct Reporter(Option<Channel<Progress>>);

impl Reporter {
    fn send(&self, stage: &'static str, version: &str, received: u64, total: Option<u64>) {
        if let Some(channel) = &self.0 {
            let _ = channel.send(Progress {
                stage,
                version: version.to_owned(),
                received,
                total,
            });
        }
    }
}

pub(super) struct Policy {
    pub(super) automatic: bool,
    cache: Cache,
    initial: Option<(Verified, &'static str)>,
}

impl Policy {
    pub(super) fn source(&self) -> &'static str {
        self.initial
            .as_ref()
            .map_or("selected", |(_, source)| source)
    }

    pub(super) fn expected_version(&self, files: &Files) -> Outcome<Option<String>> {
        let expected = self
            .cache
            .managed(&files.executable, files.binary_digest())?;
        if let Some((initial, _)) = &self.initial {
            if expected.as_ref() != Some(&initial.info.version)
                || files.binary_digest() != initial.digest
            {
                return Err(super::files::CHANGED.into());
            }
        }
        Ok(expected)
    }

    #[cfg(test)]
    pub(super) fn manual(directory: &tempfile::TempDir) -> Self {
        Self {
            automatic: false,
            cache: Cache::open(directory.path()).unwrap(),
            initial: None,
        }
    }
}

pub(super) struct Binding {
    context: String,
    files: Files,
    lifetime: CancellationToken,
    pub(super) client_version: String,
    pub(super) server_version: String,
    pub(super) namespace: Option<std::sync::Arc<super::shared::Namespace>>,
}

impl Drop for Binding {
    fn drop(&mut self) {
        self.lifetime.cancel();
    }
}

impl Session {
    pub(super) fn bind(
        &mut self,
        context: &str,
        files: Files,
        client_version: String,
        server_version: String,
    ) {
        self.binding = Some(Binding {
            context: context.to_owned(),
            files,
            lifetime: self.lifetime.child_token(),
            client_version,
            server_version,
            namespace: None,
        });
    }

    pub(super) fn selected(&self, context: &str) -> Outcome<(&Files, &CancellationToken)> {
        if self.matching.is_some() {
            return Err("正在为集群匹配 kubectl".into());
        }
        if let Some(target) = &self.binding {
            if target.context == context {
                return Ok((&target.files, &target.lifetime));
            }
        }
        Err("请先为当前上下文检测 kubectl 版本".into())
    }
}

impl Registry {
    pub(super) fn check_id(&self, id: &str) -> Outcome<()> {
        if id.is_empty()
            || id.len() > 128
            || !id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"-_.:".contains(&byte))
        {
            return Err("Kubernetes 请求 ID 无效".into());
        }
        if self.active.len() >= 8 || self.active.contains_key(id) {
            return Err(BUSY.into());
        }
        Ok(())
    }
}

struct Operation<'a> {
    kube: &'a Kube,
    id: &'a str,
    session: Option<&'a str>,
    cancel: CancellationToken,
}

impl Drop for Operation<'_> {
    fn drop(&mut self) {
        if let Ok(mut registry) = self.kube.registry.lock() {
            if registry.active.get(self.id) == Some(&self.cancel) {
                registry.active.remove(self.id);
            }
            if let Some(link) = self.session.and_then(|id| registry.sessions.get_mut(id)) {
                if link.matching.as_ref() == Some(&self.cancel) {
                    link.matching = None;
                }
            }
        }
    }
}

impl Kube {
    fn operation<'a>(&'a self, id: &'a str) -> Outcome<Operation<'a>> {
        let mut registry = self.registry.lock().map_err(|_| BUSY)?;
        registry.check_id(id)?;
        let cancel = registry.lifetime.child_token();
        registry.active.insert(id.into(), cancel.clone());
        Ok(Operation {
            kube: self,
            id,
            session: None,
            cancel,
        })
    }

    async fn obtain(
        &self,
        cache: &Cache,
        selection: Selection,
        prefer_cache: bool,
        report: &Reporter,
    ) -> Outcome<(Verified, &'static str)> {
        let selection = selection.supported()?;
        let _permit = self.downloads.lock().await;
        let local = match selection {
            Selection::Exact(release) => cache.find(release).await,
            Selection::Line(minor) if prefer_cache => cache.latest(Some(minor)).await,
            Selection::Stable if prefer_cache => cache.latest(None).await,
            _ => None,
        };
        if let Some(entry) = local {
            report.send("cache", &entry.info.version, 0, None);
            return Ok((entry, "cache"));
        }
        let requested = match selection {
            Selection::Stable => "stable".into(),
            Selection::Line(minor) => format!("1.{minor}"),
            Selection::Exact(version) => version.to_string(),
        };
        report.send("resolve", &requested, 0, None);
        let client = download::client()?;
        let release = download::resolve(&client, selection).await?;
        Selection::Exact(release).supported()?;
        if let Some(entry) = cache.find(release).await {
            report.send("cache", &entry.info.version, 0, None);
            return Ok((entry, "cache"));
        }
        let staged = cache.staging()?;
        let digest =
            download::fetch(&client, release, &staged.path().join("kubectl.exe"), report).await?;
        Ok((cache.commit(staged, release, digest).await?, "download"))
    }
}

fn cache(window: &WebviewWindow) -> Outcome<Cache> {
    main_window(window)?;
    let root = window
        .path()
        .app_local_data_dir()
        .map_err(|_| "无法定位本地应用目录")?;
    Cache::open(&root)
}

#[tauri::command]
pub(crate) async fn kube_versions(window: WebviewWindow) -> Outcome<Vec<Installed>> {
    let cache = cache(&window)?;
    tokio::task::spawn_blocking(move || cache.entries())
        .await
        .map_err(|_| "无法读取版本列表")?
}

#[tauri::command]
pub(crate) async fn kube_install(
    window: WebviewWindow,
    kube: State<'_, Kube>,
    version: String,
    id: String,
    progress: Channel<Progress>,
) -> Outcome<Installed> {
    let cache = cache(&window)?;
    let selection = Selection::parse(version.trim())?.supported()?;
    let operation = kube.operation(&id)?;
    let report = Reporter(Some(progress));
    tokio::select! {
        biased;
        _ = operation.cancel.cancelled() => Err("已取消下载".into()),
        result = kube.obtain(&cache, selection, false, &report) => result.map(|(entry, _)| entry.info),
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn kube_connect(
    window: WebviewWindow,
    kube: State<'_, Kube>,
    executable: String,
    config: String,
    automatic: bool,
    environment: String,
    id: String,
    progress: Channel<Progress>,
) -> Outcome<Connection> {
    let cache = cache(&window)?;
    let operation = kube.operation(&id)?;
    let report = Reporter(Some(progress));
    let connect = async {
        if !Files::config_available(&config) {
            return Err("请选择可读取的本机 kubeconfig 文件".into());
        }
        let initial = if executable.is_empty() && automatic {
            Some(
                kube.obtain(&cache, Selection::Stable, true, &report)
                    .await?,
            )
        } else {
            None
        };
        let executable = initial
            .as_ref()
            .map_or(executable, |(entry, _)| entry.info.executable.clone());
        let policy = Policy {
            cache,
            automatic,
            initial,
        };
        kube.connect(executable, config, environment, policy, |prompt| {
            prompt.show(&window, &kube.dialog)
        })
        .await
    };
    tokio::select! {
        biased;
        _ = operation.cancel.cancelled() => Err("已取消 Kubernetes 连接".into()),
        result = connect => result,
    }
}
