use super::super::{http, Gateway, Outcome, Record};
use super::{projects, store, Access, Directory, Saved};
use serde::Serialize;
use std::{path::PathBuf, sync::Arc};
use tauri::AppHandle;
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    id: Uuid,
    name: String,
    port: u16,
    project_ids: Vec<Uuid>,
    ports: bool,
    enabled: bool,
    running: bool,
    url: String,
    error: String,
    tools: Vec<String>,
    linked: bool,
    calls: Vec<Record>,
}

pub(super) struct Instance {
    pub saved: Saved,
    gateway: Option<Gateway>,
    error: String,
}

impl Drop for Instance {
    fn drop(&mut self) {
        if let Some(gateway) = self.gateway.take() {
            gateway.cancel.cancel();
            if let Some(access) = gateway.agent {
                access.bind(None);
            }
        }
    }
}

impl Instance {
    fn active(&self) -> Option<&Gateway> {
        self.gateway
            .as_ref()
            .filter(|gateway| !gateway.cancel.is_cancelled())
    }

    pub fn access(&self) -> Outcome<Arc<Access>> {
        self.active()
            .and_then(|gateway| gateway.agent.clone())
            .ok_or_else(|| "请先启动此 Agent".into())
    }

    pub fn status(&self) -> Status {
        let active = self.active();
        let settings = &self.saved;
        Status {
            id: settings.id,
            name: settings.name.clone(),
            port: settings.port,
            project_ids: settings.projects.iter().map(|grant| grant.id).collect(),
            ports: settings.ports,
            enabled: settings.enabled,
            running: active.is_some(),
            url: format!("http://127.0.0.1:{}/mcp", settings.port),
            error: if self.error.is_empty() && settings.enabled && active.is_none() {
                "监听已中断，请重新启动".into()
            } else {
                self.error.clone()
            },
            tools: active.map(Gateway::names).unwrap_or_default(),
            linked: active.and_then(Gateway::linked).is_some(),
            calls: active
                .map(|gateway| {
                    gateway
                        .calls
                        .lock()
                        .unwrap_or_else(|err| err.into_inner())
                        .iter()
                        .cloned()
                        .collect()
                })
                .unwrap_or_default(),
        }
    }
}

pub(super) struct Registry {
    root: PathBuf,
    directory: Directory,
    shutdown: CancellationToken,
    pub items: Vec<Instance>,
}

impl Registry {
    pub async fn restore(
        root: PathBuf,
        directory: Directory,
        shutdown: CancellationToken,
        app: Option<&AppHandle>,
    ) -> Outcome<Self> {
        let path = root.clone();
        let saved = tokio::task::spawn_blocking(move || store::load(&path))
            .await
            .map_err(|_| "读取 Agent 配置失败")??;
        let mut registry = Self {
            root,
            directory,
            shutdown,
            items: Vec::new(),
        };
        for item in saved {
            registry.install(item, app).await;
        }
        Ok(registry)
    }

    async fn install(&mut self, saved: Saved, app: Option<&AppHandle>) {
        let index = self
            .items
            .iter()
            .position(|item| item.saved.id == saved.id)
            .unwrap_or(self.items.len());
        if index < self.items.len() {
            self.items.remove(index);
        }
        let mut instance = Instance {
            saved,
            gateway: None,
            error: String::new(),
        };
        let settings = &instance.saved;
        if settings.enabled && !self.shutdown.is_cancelled() {
            let gateway = Gateway {
                agent: Some(Arc::new(Access::new(
                    settings.projects.clone(),
                    self.directory.clone(),
                ))),
                app: app.cloned(),
                tools: Arc::new(projects::tools(settings.ports)),
                workspace: Default::default(),
                cancel: self.shutdown.child_token(),
                calls: Default::default(),
                gate: Arc::new(Semaphore::new(4)),
            };
            match http::serve(&gateway, settings.port, &settings.token).await {
                Ok(_) => instance.gateway = Some(gateway),
                Err(error) => instance.error = error,
            }
        }
        self.items.insert(index, instance);
    }

    pub fn find(&self, id: Uuid) -> Outcome<&Instance> {
        self.items
            .iter()
            .find(|item| item.saved.id == id)
            .ok_or_else(|| "Agent 不存在或已删除".into())
    }

    pub fn candidate(&self, id: Uuid, replacement: Option<&Saved>) -> Outcome<Vec<Saved>> {
        let mut items: Vec<_> = self.items.iter().map(|item| item.saved.clone()).collect();
        let index = items
            .iter()
            .position(|item| item.id == id)
            .unwrap_or(items.len());
        if index < items.len() {
            items.remove(index);
        }
        if let Some(saved) = replacement {
            items.insert(index, saved.clone());
        }
        store::validate(&items)?;
        Ok(items)
    }

    pub async fn apply(
        &mut self,
        id: Uuid,
        replacement: Option<Saved>,
        app: Option<&AppHandle>,
    ) -> Outcome<()> {
        let items = self.candidate(id, replacement.as_ref())?;
        let root = self.root.clone();
        tokio::task::spawn_blocking(move || store::save(&root, &items))
            .await
            .map_err(|_| "保存 Agent 配置失败")??;
        match replacement {
            Some(saved) => self.install(saved, app).await,
            None => self.items.retain(|item| item.saved.id != id),
        }
        Ok(())
    }
}
