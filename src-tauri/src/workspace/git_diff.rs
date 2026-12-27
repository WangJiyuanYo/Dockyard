use super::{blocking, canonical, fs, is_link, prepare, Duration, Path, PathBuf, View};
use crate::workspace::{local, root};
use serde::Serialize;
use std::io::{ErrorKind, Read};

const LIMIT: u64 = 512 * 1024;
const INVALID: &str = "仅支持项目内的普通文件，不能包含链接或特殊路径";
const STALE: &str = "文件状态已变化，请刷新后重试";

#[derive(Serialize, Debug)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum Preview {
    Text { before: String, after: String },
    Binary,
    Empty,
}

fn check_target(directory: &Path, file: &str) -> Result<Option<PathBuf>, String> {
    if file.len() > 4096 || file.contains(['\\', ':']) || file.chars().any(char::is_control) {
        return Err(INVALID.into());
    }
    let mut target = directory.to_owned();
    let mut missing = false;
    let mut parts = file.split('/').peekable();
    while let Some(part) = parts.next() {
        if part.is_empty() || part.ends_with(['.', ' ']) || part.eq_ignore_ascii_case(".git") {
            return Err(INVALID.into());
        }
        target.push(part);
        if missing {
            continue;
        }
        let meta = match fs::symlink_metadata(&target) {
            Ok(meta) => meta,
            Err(error) if error.kind() == ErrorKind::NotFound => {
                missing = true;
                continue;
            }
            Err(_) => return Err(INVALID.into()),
        };
        let valid = if parts.peek().is_some() {
            meta.is_dir()
        } else {
            meta.is_file()
        };
        if is_link(&meta) || !valid {
            return Err(INVALID.into());
        }
    }
    if missing {
        return Ok(None);
    }
    let resolved = canonical(&target)?;
    if resolved != target || !resolved.starts_with(directory) {
        return Err(INVALID.into());
    }
    Ok(Some(resolved))
}

fn worktree(directory: PathBuf, file: String, tracked: bool) -> Result<Vec<u8>, String> {
    let Some(target) = check_target(&directory, &file)? else {
        return if tracked {
            Ok(Vec::new())
        } else {
            Err(STALE.into())
        };
    };
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x00200000;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let handle = options.open(&target).map_err(|_| STALE)?;
    let meta = handle.metadata().map_err(|_| STALE)?;
    if !meta.is_file()
        || is_link(&meta)
        || check_target(&directory, &file)?.as_ref() != Some(&target)
    {
        return Err(INVALID.into());
    }
    let mut bytes = Vec::new();
    if meta.len() <= LIMIT {
        handle
            .take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| STALE)?;
    }
    if meta.len() > LIMIT || bytes.len() as u64 > LIMIT {
        return Err("文件超过 512 KiB，无法预览".into());
    }
    Ok(bytes)
}

async fn blob(view: &View, file: &str, staged_base: bool) -> Result<Option<Vec<u8>>, String> {
    let entry = if staged_base {
        if view.data.commit.is_empty() {
            return Ok(None);
        }
        view.run(&["ls-tree", "-z", "HEAD", "--", file]).await
    } else {
        view.run(&["ls-files", "--stage", "-z", "--", file]).await
    }
    .ok_or(STALE)?;
    if entry.is_empty() {
        return Ok(None);
    }
    let record = std::str::from_utf8(&entry).map_err(|_| INVALID)?;
    let (header, path) = record
        .strip_suffix('\0')
        .and_then(|row| row.split_once('\t'))
        .ok_or(INVALID)?;
    if path != file {
        return Err(INVALID.into());
    }
    let fields: Vec<_> = header.split(' ').collect();
    let hash = match fields.as_slice() {
        ["100644" | "100755", "blob", hash] if staged_base => *hash,
        ["100644" | "100755", hash, "0"] if !staged_base => *hash,
        _ => return Err("暂不支持链接、子模块或冲突文件".into()),
    };
    if !super::oid(hash) {
        return Err(INVALID.into());
    }
    view.read_output(&["cat-file", "blob", hash], LIMIT)
        .await
        .map(Some)
}

async fn preview(path: String, file: String, staged: bool) -> Result<Preview, String> {
    let target = file.clone();
    let view = blocking(move || {
        local(Path::new(&path))?;
        let directory = root(&path)?;
        if directory != Path::new(&path)
            || directory.ancestors().any(|part| !super::plain_dir(part))
        {
            return Err(INVALID.into());
        }
        check_target(&directory, &target)?;
        prepare(directory).ok_or_else(|| "无法安全读取此仓库".into())
    })
    .await?;
    let index = blob(&view, &file, false).await?;
    let (before, after) = if staged {
        let base = blob(&view, &file, true).await?;
        if base.is_none() && index.is_none() {
            return Err(STALE.into());
        }
        (base.unwrap_or_default(), index.unwrap_or_default())
    } else {
        let tracked = index.is_some();
        if !tracked {
            let names = view
                .run(&[
                    "ls-files",
                    "--others",
                    "--exclude-standard",
                    "-z",
                    "--",
                    &file,
                ])
                .await
                .ok_or(STALE)?;
            if names.strip_suffix(&[0]) != Some(file.as_bytes()) {
                return Err(STALE.into());
            }
        }
        let directory = view.root.clone();
        let current = blocking(move || worktree(directory, file, tracked)).await?;
        (index.unwrap_or_default(), current)
    };
    if before == after {
        return Ok(Preview::Empty);
    }
    if before.contains(&0) || after.contains(&0) {
        return Ok(Preview::Binary);
    }
    match (String::from_utf8(before), String::from_utf8(after)) {
        (Ok(before), Ok(after)) => Ok(Preview::Text { before, after }),
        _ => Ok(Preview::Binary),
    }
}

#[tauri::command]
pub(crate) async fn git_diff(path: String, file: String, staged: bool) -> Result<Preview, String> {
    tokio::time::timeout(Duration::from_secs(6), preview(path, file, staged))
        .await
        .map_err(|_| "读取差异超时，请稍后重试")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(directory: &Path, args: &[&str]) {
        let mut command = Command::new(super::super::executable(directory).unwrap());
        command.env_clear();
        for name in ["SystemRoot", "WINDIR", "SystemDrive", "TEMP", "TMP"] {
            if let Some(value) = std::env::var_os(name) {
                command.env(name, value);
            }
        }
        let output = command
            .current_dir(directory)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", directory.join("absent"))
            .args(["-c", "user.name=Test", "-c", "user.email=test@example.org"])
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    async fn read(directory: &Path, file: &str, staged: bool) -> Result<Preview, String> {
        git_diff(directory.to_str().unwrap().into(), file.into(), staged).await
    }

    #[tokio::test]
    async fn separates_index_and_worktree_without_filters_or_index_writes() {
        let temp = tempfile::tempdir().unwrap();
        let directory = canonical(temp.path()).unwrap();
        let file = "中文 [1].txt";
        git(&directory, &["init", "-b", "main"]);
        fs::write(directory.join(file), "first").unwrap();
        git(&directory, &["add", file]);
        assert!(
            matches!(read(&directory, file, true).await.unwrap(), Preview::Text {before, after} if before.is_empty() && after == "first")
        );
        git(&directory, &["commit", "-m", "init"]);
        fs::write(directory.join(file), "index").unwrap();
        git(&directory, &["add", file]);
        fs::write(directory.join(file), "work").unwrap();
        fs::write(
            directory.join(".gitattributes"),
            "*.txt filter=local diff=local\n",
        )
        .unwrap();
        fs::write(directory.join(".git/config"), "[filter \"local\"]\n clean = false\n required = true\n[diff \"local\"]\n textconv = false\n[core]\n fsmonitor = echo bad > marker\n").unwrap();
        let index = fs::read(directory.join(".git/index")).unwrap();
        assert!(
            matches!(read(&directory, file, true).await.unwrap(), Preview::Text {before, after} if before == "first" && after == "index")
        );
        assert!(
            matches!(read(&directory, file, false).await.unwrap(), Preview::Text {before, after} if before == "index" && after == "work")
        );
        fs::remove_file(directory.join(file)).unwrap();
        assert!(
            matches!(read(&directory, file, false).await.unwrap(), Preview::Text {before, after} if before == "index" && after.is_empty())
        );
        assert_eq!(index, fs::read(directory.join(".git/index")).unwrap());
        assert!(!directory.join("marker").exists());
    }

    #[tokio::test]
    async fn untracked_files_are_literal_bounded_and_not_ignored() {
        let temp = tempfile::tempdir().unwrap();
        let directory = canonical(temp.path()).unwrap();
        git(&directory, &["init", "-b", "main"]);
        fs::create_dir(directory.join("资料")).unwrap();
        let file = "资料/未提交 笔记.md";
        fs::write(directory.join(file), "你好\n").unwrap();
        let info = super::super::inspect(directory.clone()).await.unwrap();
        assert!(info.changes.contains(&format!("?? {file}")));
        assert!(
            matches!(read(&directory, file, false).await.unwrap(), Preview::Text {before, after} if before.is_empty() && after == "你好\n")
        );
        assert!(read(&directory, file, true).await.is_err());
        fs::write(directory.join(file), [0, 42]).unwrap();
        assert!(matches!(
            read(&directory, file, false).await.unwrap(),
            Preview::Binary
        ));
        fs::write(directory.join(file), "").unwrap();
        assert!(matches!(
            read(&directory, file, false).await.unwrap(),
            Preview::Empty
        ));
        fs::write(directory.join(file), vec![b'x'; LIMIT as usize + 1]).unwrap();
        assert!(read(&directory, file, false)
            .await
            .unwrap_err()
            .contains("512"));
        fs::write(directory.join(".gitignore"), "*.md\n").unwrap();
        assert_eq!(read(&directory, file, false).await.unwrap_err(), STALE);
    }

    #[test]
    fn rejects_traversal_metadata_and_links() {
        let temp = tempfile::tempdir().unwrap();
        let directory = canonical(temp.path()).unwrap();
        for file in [
            "",
            "../outside",
            "/root",
            "C:/file",
            "dir\\file",
            ".GIT/config",
            "missing/../file",
            "name:ads",
            "a//b",
            "./file",
            "a\nb",
        ] {
            assert!(check_target(&directory, file).is_err(), "{file}");
        }
        let link = directory.join("link");
        #[cfg(windows)]
        if std::os::windows::fs::symlink_dir(&directory, &link).is_err() {
            return;
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&directory, &link).unwrap();
        assert!(check_target(&directory, "link/missing").is_err());
    }
}
