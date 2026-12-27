use super::{blocking, canonical, is_link, read_small};
use serde::Serialize;
use std::collections::hash_map::RandomState;
use std::env;
use std::fs;
use std::hash::BuildHasher;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use url::Url;

#[path = "git_diff.rs"]
pub(crate) mod diff;

#[derive(Serialize)]
pub(super) struct Git {
    pub(super) branch: String,
    pub(super) commit: String,
    pub(super) changes: Vec<String>,
    pub(super) recent: Vec<Commit>,
    pub(super) remote: String,
}

#[derive(Serialize)]
pub(super) struct Commit {
    pub(super) hash: String,
    pub(super) message: String,
}

struct PrivateDir(PathBuf);

impl Drop for PrivateDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct View {
    program: PathBuf,
    root: PathBuf,
    private: PrivateDir,
    index: PathBuf,
    objects: PathBuf,
    data: Git,
}

fn plain_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir() && !is_link(&meta))
}

fn metadata_dirs(root: &Path) -> Option<(PathBuf, PathBuf)> {
    let dot = root.join(".git");
    if plain_dir(&dot) {
        return Some((dot.clone(), dot));
    }
    let link = read_small(&dot, 4096)?;
    let admin = canonical(&root.join(link.trim().strip_prefix("gitdir: ")?)).ok()?;
    let worktrees = admin.parent()?;
    if worktrees.file_name()? != "worktrees" || worktrees.parent()?.file_name()? != ".git" {
        return None;
    }
    let back = read_small(&admin.join("gitdir"), 4096)?;
    if canonical(&admin.join(back.trim())).ok()? != dot {
        return None;
    }
    Some((admin.clone(), worktrees.parent()?.to_owned()))
}

fn oid(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn head(admin: &Path, common: &Path) -> Option<(String, String)> {
    let text = read_small(&admin.join("HEAD"), 1024)?;
    let value = text.trim();
    if oid(value) {
        return Some(("HEAD".into(), value.into()));
    }
    let reference = value.strip_prefix("ref: ")?;
    let branch = reference.strip_prefix("refs/heads/")?;
    if branch.contains(['\\', ':']) || branch.chars().any(char::is_control) {
        return None;
    }
    let mut file = common.to_owned();
    for part in reference.split('/') {
        if part.is_empty() || part.starts_with('.') || part.ends_with(['.', ' ']) {
            return None;
        }
        file.push(part);
        if fs::symlink_metadata(&file).is_ok_and(|meta| is_link(&meta)) {
            return None;
        }
    }
    let commit = if file.exists() {
        read_small(&file, 128)?.trim().to_owned()
    } else if common.join("packed-refs").exists() {
        read_small(&common.join("packed-refs"), 8 * 1024 * 1024)?
            .lines()
            .filter_map(|line| line.split_once(' '))
            .find_map(|(hash, name)| (name == reference).then(|| hash.to_owned()))
            .unwrap_or_default()
    } else {
        String::new()
    };
    (commit.is_empty() || oid(&commit)).then(|| (branch.to_owned(), commit))
}

fn remote_link(value: &str) -> Option<String> {
    if value.len() > 2048 || value.chars().any(char::is_control) || value.contains('\\') {
        return None;
    }
    let mut url = if value.contains("://") {
        Url::parse(value).ok()?
    } else {
        let (host, path) = value.strip_prefix("git@")?.split_once(':')?;
        if host.contains(['/', '@', '?', '#']) || host.is_empty() {
            return None;
        }
        Url::parse(&format!("https://{host}/{path}")).ok()?
    };
    if !url.has_host() {
        return None;
    }
    url.set_query(None);
    url.set_fragment(None);
    let host = match url.scheme() {
        "http" | "https" => &url[url::Position::BeforeHost..url::Position::AfterPort],
        "ssh" | "git" => &url[url::Position::BeforeHost..url::Position::AfterHost],
        _ => return None,
    };
    let scheme = if url.scheme() == "http" {
        "http"
    } else {
        "https"
    };
    let path = url.path().trim_end_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    super::launch::web(&format!("{scheme}://{host}{path}")).ok()?
}

pub(super) fn origin(config: &str) -> String {
    let mut selected = false;
    for line in config.lines().map(str::trim) {
        if line.starts_with('[') {
            selected = line.eq_ignore_ascii_case("[remote \"origin\"]");
        } else if selected {
            let Some((key, value)) = line.split_once('=') else {
                continue;
            };
            if !key.trim().eq_ignore_ascii_case("url") {
                continue;
            }
            return remote_link(value.trim().trim_matches('"')).unwrap_or_default();
        }
    }
    String::new()
}

pub(super) fn executable(root: &Path) -> Option<PathBuf> {
    let filename = if cfg!(windows) { "git.exe" } else { "git" };
    env::split_paths(&env::var_os("PATH")?)
        .filter(|path| path.is_absolute())
        .filter_map(|path| canonical(&path.join(filename)).ok())
        .find(|path| path.is_file() && !path.starts_with(root))
}

fn prepare(root: PathBuf) -> Option<View> {
    let (admin, common) = metadata_dirs(&root)?;
    let (branch, commit) = head(&admin, &common)?;
    let objects = common.join("objects");
    let index = admin.join("index");
    if !plain_dir(&objects)
        || ["info", "pack"].iter().any(|name| {
            let path = objects.join(name);
            path.exists() && !plain_dir(&path)
        })
        || objects.join("info/alternates").try_exists().ok()?
        || (index.try_exists().ok()?
            && !fs::symlink_metadata(&index).is_ok_and(|meta| meta.is_file() && !is_link(&meta)))
    {
        return None;
    }
    let program = executable(&root)?;
    let nonce = RandomState::new().hash_one(std::process::id());
    let temp = env::temp_dir().join(format!(".dockyard-git-{nonce:016x}"));
    fs::create_dir(&temp).ok()?;
    let private = PrivateDir(temp);
    fs::create_dir(private.0.join("refs")).ok()?;
    fs::create_dir(private.0.join("objects")).ok()?;
    let head = if commit.is_empty() {
        "ref: refs/heads/unborn"
    } else {
        &commit
    };
    fs::write(private.0.join("HEAD"), format!("{head}\n")).ok()?;
    if common.join("shallow").try_exists().ok()? {
        let shallow = read_small(&common.join("shallow"), 1024 * 1024)?;
        if !shallow.lines().all(oid) {
            return None;
        }
        fs::write(private.0.join("shallow"), shallow).ok()?;
    }
    if commit.len() == 64 {
        fs::write(
            private.0.join("config"),
            "[core]\nrepositoryformatversion = 1\n[extensions]\nobjectformat = sha256\n",
        )
        .ok()?;
    }
    let remote = read_small(&common.join("config"), 1024 * 1024)
        .map(|text| origin(&text))
        .unwrap_or_default();
    Some(View {
        program,
        root,
        private,
        index,
        objects,
        data: Git {
            branch,
            commit,
            changes: Vec::new(),
            recent: Vec::new(),
            remote,
        },
    })
}

impl View {
    async fn run(&self, args: &[&str]) -> Option<Vec<u8>> {
        self.read_output(args, 1024 * 1024).await.ok()
    }

    async fn read_output(&self, args: &[&str], limit: u64) -> Result<Vec<u8>, String> {
        let failed = "无法读取 Git 数据，请刷新后重试";
        let mut command = Command::new(&self.program);
        command.env_clear();
        for name in ["SystemRoot", "WINDIR", "SystemDrive", "TEMP", "TMP"] {
            if let Some(value) = env::var_os(name) {
                command.env(name, value);
            }
        }
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        command
            .current_dir(&self.private.0)
            .env("GIT_DIR", &self.private.0)
            .env("GIT_WORK_TREE", &self.root)
            .env("GIT_INDEX_FILE", &self.index)
            .env("GIT_OBJECT_DIRECTORY", &self.objects)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", self.private.0.join("no-global"))
            .env("GIT_ATTR_NOSYSTEM", "1")
            .env("GIT_ALLOW_PROTOCOL", "")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_CONFIG_COUNT", "1")
            .env("GIT_CONFIG_KEY_0", "core.hooksPath")
            .env("GIT_CONFIG_VALUE_0", self.private.0.join("no-hooks"))
            .args(["--no-pager", "--no-replace-objects", "--literal-pathspecs"])
            .args(["-c", "core.fsmonitor=false"])
            .args(["-c", "core.untrackedCache=false"]);
        #[cfg(windows)]
        command
            .args(["-c", "core.fileMode=false", "-c", "core.symlinks=false"])
            .args(["-c", "core.ignoreCase=true", "-c", "core.autocrlf=true"]);
        command
            .args(args)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .stdout(Stdio::piped())
            .kill_on_drop(true);
        let mut child = command.spawn().map_err(|_| failed)?;
        let mut bytes = Vec::new();
        child
            .stdout
            .take()
            .ok_or(failed)?
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| failed)?;
        if bytes.len() as u64 > limit {
            return Err("内容过大，无法预览".into());
        }
        if !child.wait().await.map_err(|_| failed)?.success() {
            return Err(failed.into());
        }
        Ok(bytes)
    }
}

pub(super) async fn inspect(root: PathBuf) -> Option<Git> {
    let mut view = blocking(move || Ok(prepare(root))).await.ok()??;
    let (status, log) = tokio::time::timeout(Duration::from_secs(6), async {
        tokio::join!(
            view.run(&[
                "status",
                "--porcelain=v1",
                "-z",
                "--no-renames",
                "--ignore-submodules=all",
                "--untracked-files=all",
                "--"
            ]),
            view.run(&[
                "log",
                "-8",
                "-z",
                "--no-show-signature",
                "--no-ext-diff",
                "--no-textconv",
                "--format=%H%x00%s",
                "HEAD",
                "--"
            ])
        )
    })
    .await
    .ok()?;
    view.data.changes = String::from_utf8_lossy(&status?)
        .split_terminator('\0')
        .take(500)
        .map(str::to_owned)
        .collect();
    if !view.data.commit.is_empty() {
        let log = log?;
        let text = String::from_utf8_lossy(&log);
        let mut fields = text.split_terminator('\0');
        while let (Some(hash), Some(message)) = (fields.next(), fields.next()) {
            view.data.recent.push(Commit {
                hash: hash.to_owned(),
                message: message.chars().take(512).collect(),
            });
        }
    }
    Some(view.data)
}
