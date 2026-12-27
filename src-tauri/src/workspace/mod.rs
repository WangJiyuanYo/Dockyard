mod discovery;
pub(crate) mod git;
mod launch;
mod watch;

use serde::Serialize;
use std::fs::{self, File, Metadata};
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};
pub use watch::Watcher;

#[derive(Serialize)]
pub struct Inspection {
    path: String,
    name: String,
    stack: Vec<String>,
    git: Option<git::Git>,
    scripts: Vec<String>,
}

async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|error| format!("工作区任务中断：{error}"))?
}

fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.is_symlink()
    }
}

fn read_small(path: &Path, limit: u64) -> Option<String> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || is_link(&metadata) || metadata.len() > limit {
        return None;
    }
    let mut text = String::new();
    File::open(path)
        .ok()?
        .take(limit + 1)
        .read_to_string(&mut text)
        .ok()?;
    (text.len() as u64 <= limit).then_some(text)
}

fn local(path: &Path) -> Result<(), String> {
    let text = path.to_str().ok_or("路径不是有效的 Unicode")?;
    if text.is_empty() || text.chars().any(char::is_control) {
        return Err("路径为空或含控制字符".into());
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !matches!(
            path.components().next(),
            Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_))
        ) || !path.is_absolute()
            || text[2..].contains(':')
        {
            return Err("仅支持本机盘符下的绝对路径".into());
        }
    }
    #[cfg(not(windows))]
    if !path.is_absolute() {
        return Err("需要绝对路径".into());
    }
    Ok(())
}

fn canonical(path: &Path) -> Result<PathBuf, String> {
    local(path)?;
    let resolved = dunce::canonicalize(path).map_err(|error| format!("无法访问路径：{error}"))?;
    local(&resolved)?;
    Ok(resolved)
}

fn root(path: &str) -> Result<PathBuf, String> {
    let resolved = canonical(Path::new(path))?;
    if !resolved.is_dir() {
        return Err("请选择项目目录".into());
    }
    Ok(resolved)
}

#[tauri::command]
pub async fn inspect(path: String) -> Result<Inspection, String> {
    let (directory, mut data) = blocking(move || {
        let directory = root(&path)?;
        let data = discovery::inspect(&directory)?;
        Ok((directory, data))
    })
    .await?;
    data.git = git::inspect(directory).await;
    Ok(data)
}

pub(crate) async fn git_summary(path: String) -> Result<(String, String, u32), String> {
    let directory = blocking(move || {
        let resolved = root(&path)?;
        if resolved != Path::new(&path) {
            return Err("项目目录已变更".into());
        }
        Ok(resolved)
    })
    .await?;
    Ok(git::inspect(directory)
        .await
        .map(|git| (git.branch, git.commit, git.changes.len() as u32))
        .unwrap_or_default())
}

#[tauri::command]
pub async fn scan(path: String) -> Result<Vec<String>, String> {
    blocking(move || discovery::scan(root(&path)?)).await
}

#[tauri::command]
pub async fn watch(path: String, app: AppHandle, state: State<'_, Watcher>) -> Result<(), String> {
    let watcher = state.inner().clone();
    blocking(move || watcher.replace(app, &path)).await
}

#[tauri::command]
pub async fn launch(
    path: String,
    kind: String,
    target: Option<String>,
    line: Option<u32>,
    idea: Option<String>,
    app: AppHandle,
) -> Result<(), String> {
    blocking(move || {
        launch::open(
            &app,
            &root(&path)?,
            &kind,
            target.as_deref(),
            line,
            idea.as_deref(),
        )
    })
    .await
}

#[cfg(test)]
mod tests;
