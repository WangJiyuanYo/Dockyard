use super::projects::{Directory, Grant};
use super::{http, Outcome};
use crate::{mcp::printable, storage::protect};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::File,
    io::{ErrorKind, Read, Write},
    path::Path,
};
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

const READ_ERROR: &str = "无法读取常驻 Agent 加密配置，请检查当前 Windows 账户或恢复备份";
const WRITE_ERROR: &str = "无法保存常驻 Agent 加密配置，原配置保持不变";
const LIMIT: u64 = 1024 * 1024;
const FILENAME: &str = "mcp-agents.bin";

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Config {
    pub id: Option<Uuid>,
    name: String,
    port: u16,
    project_ids: Vec<Uuid>,
    ports: bool,
    enabled: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Saved {
    pub id: Uuid,
    pub name: String,
    pub port: u16,
    pub projects: Vec<Grant>,
    pub ports: bool,
    pub enabled: bool,
    pub token: String,
}

impl Drop for Saved {
    fn drop(&mut self) {
        self.token.zeroize();
    }
}

impl Saved {
    pub fn prepare(
        config: Config,
        directory: &Directory,
        previous: Option<&Self>,
    ) -> Outcome<Self> {
        let settings = Self {
            id: config.id.unwrap_or_else(Uuid::new_v4),
            name: config.name.trim().to_owned(),
            port: config.port,
            projects: config
                .project_ids
                .into_iter()
                .map(|id| directory.grant(id))
                .collect::<Outcome<_>>()?,
            ports: config.ports,
            enabled: config.enabled,
            token: previous
                .map(|item| item.token.clone())
                .unwrap_or_else(http::new_token),
        };
        settings.validate()?;
        Ok(settings)
    }

    fn validate(&self) -> Outcome<()> {
        if self.name.trim().is_empty() || self.name.chars().count() > 48 || !printable(&self.name) {
            return Err("Agent 名称需要 1–48 个可见字符".into());
        }
        if self.port < 1024 {
            return Err("常驻端口必须在 1024–65535 之间".into());
        }
        let ids: HashSet<_> = self.projects.iter().map(|project| project.id).collect();
        if !(1..=24).contains(&self.projects.len()) || ids.len() != self.projects.len() {
            return Err("请授权 1–24 个不同的项目".into());
        }
        if self.token.len() != 64 || !self.token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(READ_ERROR.into());
        }
        Ok(())
    }

    pub fn heading(&self) -> String {
        format!("Agent  {}\n仅本机  127.0.0.1:{}", self.name, self.port)
    }

    pub fn prompt(&self, directory: &Directory) -> Outcome<String> {
        let projects = self
            .projects
            .iter()
            .map(|grant| directory.describe(grant))
            .collect::<Outcome<Vec<_>>>()?;
        let startup = if self.enabled {
            "立即启动，此后随 Dockyard 启动"
        } else {
            "保存但不启动"
        };
        let ports = if self.ports {
            "允许查询整台电脑的监听地址、进程名及 PID"
        } else {
            "禁止查询本机端口"
        };
        Ok(format!("{}\n{startup}\n{ports}\n\n授权以下项目的名称、环境、技术栈和 Git 摘要（含后续环境切换）\n{}\n\n持有该令牌的客户端可读取授权信息并转交第三方。编辑保留令牌并撤销临时工具。请仅授权可信客户端。",
            self.heading(), projects.join("\n")))
    }
}

pub(super) fn validate(items: &[Saved]) -> Outcome<()> {
    if items.len() > 16 {
        return Err("最多可创建 16 个常驻 Agent".into());
    }
    let mut ports = HashSet::new();
    let mut ids = HashSet::new();
    let mut tokens = HashSet::new();
    for item in items {
        item.validate()?;
        if !ports.insert(item.port) {
            return Err("此端口已分配给其他 Agent".into());
        }
        if !ids.insert(item.id) || !tokens.insert(&item.token) {
            return Err(READ_ERROR.into());
        }
    }
    Ok(())
}

pub(super) fn load(root: &Path) -> Outcome<Vec<Saved>> {
    let file = match File::open(root.join(FILENAME)) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err(READ_ERROR.into()),
    };
    let mut encrypted = Vec::new();
    file.take(LIMIT + 1)
        .read_to_end(&mut encrypted)
        .map_err(|_| READ_ERROR)?;
    if encrypted.len() as u64 > LIMIT || encrypted.is_empty() {
        return Err(READ_ERROR.into());
    }
    let plaintext = Zeroizing::new(protect(&encrypted, false).map_err(|_| READ_ERROR)?);
    let items: Vec<Saved> = serde_json::from_slice(&plaintext).map_err(|_| READ_ERROR)?;
    validate(&items)?;
    Ok(items)
}

pub(super) fn save(root: &Path, items: &[Saved]) -> Outcome<()> {
    validate(items)?;
    let plaintext = Zeroizing::new(serde_json::to_vec(items).map_err(|_| WRITE_ERROR)?);
    let encrypted = protect(&plaintext, true).map_err(|_| WRITE_ERROR)?;
    if encrypted.len() as u64 > LIMIT {
        return Err(WRITE_ERROR.into());
    }
    std::fs::create_dir_all(root).map_err(|_| WRITE_ERROR)?;
    let mut file = tempfile::NamedTempFile::new_in(root).map_err(|_| WRITE_ERROR)?;
    file.write_all(&encrypted).map_err(|_| WRITE_ERROR)?;
    file.as_file().sync_all().map_err(|_| WRITE_ERROR)?;
    file.persist(root.join(FILENAME)).map_err(|_| WRITE_ERROR)?;
    Ok(())
}
