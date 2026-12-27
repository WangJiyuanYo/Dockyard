use super::{
    cache, release, Cache, Files, Kube, Operation, Outcome, Progress, Reporter, Selection, BUSY,
    DISCONNECTED,
};
use crate::kube::{config, files, process};
use serde::Serialize;
use tauri::{ipc::Channel, State, WebviewWindow};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VersionMatch {
    pub(super) server_version: String,
    pub(super) client_version: String,
    pub(super) executable: String,
    pub(super) source: &'static str,
    pub(super) compatible: Option<bool>,
    pub(super) warning: String,
}

pub(super) struct Bootstrap {
    files: Files,
    version: String,
    source: &'static str,
    automatic: bool,
}

fn status(client: &str, server: u16) -> Option<bool> {
    release::minor(client).map(|value| value.abs_diff(server) <= 1)
}

fn warning(server: u16, compatible: Option<bool>) -> String {
    let mut messages = Vec::new();
    match compatible {
        Some(false) => messages.push("客户端与集群相差超过一个次版本，超出兼容范围。"),
        None => messages.push("无法确认当前客户端与服务端的兼容性。"),
        _ => {}
    }
    if server <= 34 {
        messages.push("此 Kubernetes 分支已停止上游安全更新，仅连接可信集群。");
    }
    messages.concat()
}

impl Bootstrap {
    fn selected(&self) -> VersionMatch {
        VersionMatch {
            client_version: self.version.clone(),
            executable: self.files.executable.display().to_string(),
            server_version: String::new(),
            source: self.source,
            compatible: None,
            warning: String::new(),
        }
    }

    async fn resolve(
        &self,
        kube: &Kube,
        cache: &Cache,
        context: &str,
        report: &Reporter,
    ) -> Outcome<(Files, VersionMatch)> {
        report.send("detect", &self.version, 0, None);
        let response = process::server_version(&self.files, context)
            .await
            .and_then(|bytes| release::server_version(&bytes));
        let mut result = self.selected();
        let (version, server) = match response {
            Ok(value) => value,
            Err(error) if error == files::CHANGED => return Err(error),
            Err(error) if !self.automatic => {
                result.warning = format!("{error}。手动模式继续使用已选客户端，兼容性未知。");
                return Ok((self.files.clone(), result));
            }
            Err(error) => {
                return Err(format!(
                    "检测集群版本失败。{error}。请重试或断开后手动选择客户端。"
                ))
            }
        };
        result.server_version = version;
        result.compatible = status(&self.version, server);
        result.warning = warning(server, result.compatible);
        if !self.automatic {
            return Ok((self.files.clone(), result));
        }
        let selection = Selection::Line(server).supported()?;
        if release::minor(&self.version) == Some(server) {
            return Ok((self.files.clone(), result));
        }
        let (verified, source) = match kube.obtain(cache, selection, true, report).await {
            Ok(value) => value,
            Err(error) if result.compatible == Some(true) => {
                result.warning = format!(
                    "{error}。已保留相差一个次版本的兼容客户端。{}",
                    result.warning
                );
                return Ok((self.files.clone(), result));
            }
            Err(error) => {
                return Err(format!(
                    "集群 {} 需要 kubectl 1.{server}.x。{error}。可重试或断开后手动选择。",
                    result.server_version
                ))
            }
        };
        let files = self
            .files
            .with_binary(verified.info.executable, verified.digest)
            .await?;
        report.send("verify", &verified.info.version, 0, None);
        let actual = config::version(
            &process::inspect(&files, &["version", "--client", "-o", "json"]).await?,
        )?;
        if actual != verified.info.version || release::minor(&actual) != Some(server) {
            return Err("kubectl 自报版本与所选发行版本不符，已停止切换".into());
        }
        result.source = source;
        result.client_version = actual;
        result.executable = files.executable.display().to_string();
        result.compatible = Some(true);
        result.warning = warning(server, result.compatible);
        Ok((files, result))
    }
}

impl Kube {
    pub(super) fn matching<'a>(
        &'a self,
        session: &'a str,
        context: &str,
        id: &'a str,
    ) -> Outcome<(Operation<'a>, Bootstrap)> {
        let mut registry = self.registry.lock().map_err(|_| BUSY)?;
        registry.check_id(id)?;
        let link = registry.sessions.get_mut(session).ok_or(DISCONNECTED)?;
        if !link.contexts.iter().any(|entry| entry.name == context) {
            return Err("所选集群上下文无效".into());
        }
        let cancel = link.lifetime.child_token();
        if let Some(previous) = link.matching.replace(cancel.clone()) {
            previous.cancel();
        }
        link.binding = None;
        let bootstrap = Bootstrap {
            files: link.files.clone(),
            version: link.version.clone(),
            source: link.source,
            automatic: link.automatic,
        };
        registry.active.insert(id.into(), cancel.clone());
        Ok((
            Operation {
                kube: self,
                session: Some(session),
                id,
                cancel,
            },
            bootstrap,
        ))
    }

    pub(super) async fn match_context(
        &self,
        session: &str,
        context: &str,
        id: &str,
        cache: &Cache,
        report: &Reporter,
    ) -> Outcome<VersionMatch> {
        let (operation, bootstrap) = self.matching(session, context, id)?;
        let result = tokio::select! {
            biased;
            _ = operation.cancel.cancelled() => return Err("已取消版本检测".into()),
            response = bootstrap.resolve(self, cache, context, report) => response,
        };
        if matches!(&result, Err(error) if error == files::CHANGED) {
            self.disconnect(session)?;
        }
        let (files, result) = result?;
        let mut registry = self.registry.lock().map_err(|_| BUSY)?;
        let link = registry.sessions.get_mut(session).ok_or(DISCONNECTED)?;
        if operation.cancel.is_cancelled() || link.matching.as_ref() != Some(&operation.cancel) {
            return Err("版本匹配已过期".into());
        }
        link.bind(
            context,
            files,
            result.client_version.clone(),
            result.server_version.clone(),
        );
        Ok(result)
    }
}

#[tauri::command]
pub(crate) async fn kube_match(
    window: WebviewWindow,
    kube: State<'_, Kube>,
    session: String,
    context: String,
    id: String,
    progress: Channel<Progress>,
) -> Outcome<VersionMatch> {
    let cache = cache(&window)?;
    kube.match_context(&session, &context, &id, &cache, &Reporter(Some(progress)))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compatibility_is_numeric_and_matches_kubernetes_skew_policy() {
        for line in 20..=30 {
            for client in line - 2..=line + 2 {
                assert_eq!(
                    status(&format!("v1.{client}.15"), line),
                    Some(client.abs_diff(line) <= 1)
                );
            }
        }
        assert!(status("unknown", 20).is_none());
        assert!(warning(23, Some(false)).contains("超出兼容范围"));
    }
}
