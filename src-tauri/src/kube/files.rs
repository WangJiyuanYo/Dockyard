use super::{Outcome, Probe};
use std::{
    env,
    ffi::OsStr,
    fs::File,
    io::Read,
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Security::Cryptography::{
        BCryptCreateHash, BCryptDestroyHash, BCryptFinishHash, BCryptHashData, BCRYPT_HASH_HANDLE,
        BCRYPT_SHA256_ALG_HANDLE,
    },
    Storage::FileSystem::{GetDriveTypeW, FILE_SHARE_READ},
    System::WindowsProgramming::{DRIVE_FIXED, DRIVE_RAMDISK, DRIVE_REMOVABLE},
};

const EXECUTABLE: &str = "kubectl.exe";
const FILE_ERROR: &str = "请选择可读取的本机 kubectl.exe 和单个 kubeconfig 绝对路径";
pub(super) const CHANGED: &str = "kubectl 或 kubeconfig 已更改或无法验证，请重新连接";

pub(super) fn unsafe_text(text: &str) -> bool {
    text.chars().any(|ch| {
        ch.is_control()
            || matches!(
                ch,
                '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
                    | '\u{2066}'..='\u{2069}' | '\u{feff}'
            )
    })
}

fn local(path: &Path) -> bool {
    let Some(text) = path.to_str() else {
        return false;
    };
    let [drive, b':', b'\\' | b'/', ..] = *text.as_bytes() else {
        return false;
    };
    if !drive.is_ascii_alphabetic()
        || text.len() > 4096
        || text[2..].contains([':', '"', '<', '>', '|', '*', '?'])
        || unsafe_text(text)
    {
        return false;
    }
    let root = [drive as u16, b':' as u16, b'\\' as u16, 0];
    matches!(
        unsafe { GetDriveTypeW(root.as_ptr()) },
        DRIVE_FIXED | DRIVE_REMOVABLE | DRIVE_RAMDISK
    )
}

fn named_kubectl(path: &Path) -> bool {
    path.file_name()
        .and_then(OsStr::to_str)
        .is_some_and(|name| name.eq_ignore_ascii_case(EXECUTABLE))
}

fn resolve(path: &Path, executable: bool) -> Option<PathBuf> {
    if !local(path) || (executable && !named_kubectl(path)) {
        return None;
    }
    let absolute = dunce::canonicalize(path).ok()?;
    (local(&absolute) && (!executable || named_kubectl(&absolute)) && absolute.is_file())
        .then_some(absolute)
}

fn default_config(config: Option<&OsStr>, profile: Option<&OsStr>) -> Option<PathBuf> {
    if let Some(value) = config.filter(|value| !value.is_empty()) {
        let mut paths = env::split_paths(value);
        let single = paths.next()?;
        return paths.next().is_none().then_some(single);
    }
    Some(Path::new(profile?).join(".kube").join("config"))
}

fn discover(
    search: &OsStr,
    directory: Option<&Path>,
    repository: Option<&Path>,
    config: Option<PathBuf>,
) -> Probe {
    let candidates = env::split_paths(search)
        .map(|dir| dir.join(EXECUTABLE))
        .chain(
            directory
                .into_iter()
                .flat_map(|dir| [dir.join(EXECUTABLE), dir.join("tools").join(EXECUTABLE)]),
        )
        .chain(repository.into_iter().flat_map(|root| {
            [
                root.join("tools").join(EXECUTABLE),
                root.join("release").join("tools").join(EXECUTABLE),
            ]
        }));
    let display = |path: PathBuf| path.display().to_string();
    Probe {
        executable: candidates
            .filter_map(|path| resolve(&path, true))
            .next()
            .map(display)
            .unwrap_or_default(),
        config: config
            .and_then(|path| resolve(&path, false))
            .map(display)
            .unwrap_or_default(),
    }
}

pub(super) fn probe() -> Probe {
    discover(
        &env::var_os("PATH").unwrap_or_default(),
        env::current_exe().ok().as_deref().and_then(Path::parent),
        if cfg!(debug_assertions) {
            Path::new(env!("CARGO_MANIFEST_DIR")).parent()
        } else {
            None
        },
        default_config(
            env::var_os("KUBECONFIG").as_deref(),
            env::var_os("USERPROFILE").as_deref(),
        ),
    )
}

struct Hash(BCRYPT_HASH_HANDLE);

impl Drop for Hash {
    fn drop(&mut self) {
        unsafe { BCryptDestroyHash(self.0) };
    }
}

pub(super) fn fingerprint(path: &Path, limit: u64) -> Option<([u8; 32], File)> {
    let mut file = File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > limit {
        return None;
    }
    let mut handle = null_mut();
    if unsafe {
        BCryptCreateHash(
            BCRYPT_SHA256_ALG_HANDLE,
            &mut handle,
            null_mut(),
            0,
            null(),
            0,
            0,
        )
    } < 0
    {
        return None;
    }
    let hash = Hash(handle);
    let mut buffer = vec![0; 64 * 1024];
    loop {
        let count = file.read(&mut buffer).ok()?;
        if count == 0 {
            break;
        }
        if unsafe { BCryptHashData(hash.0, buffer.as_ptr(), count as u32, 0) } < 0 {
            return None;
        }
    }
    let mut digest = [0; 32];
    if unsafe { BCryptFinishHash(hash.0, digest.as_mut_ptr(), digest.len() as u32, 0) } < 0 {
        return None;
    }
    Some((digest, file))
}

#[derive(Clone, PartialEq)]
pub(super) struct Files {
    pub executable: PathBuf,
    pub config: PathBuf,
    binary_hash: [u8; 32],
    config_hash: [u8; 32],
}

impl Files {
    pub(super) fn config_available(path: &str) -> bool {
        resolve(Path::new(path), false).is_some()
    }

    pub(super) fn binary_digest(&self) -> [u8; 32] {
        self.binary_hash
    }

    pub(super) async fn with_binary(&self, executable: String, digest: [u8; 32]) -> Outcome<Self> {
        let next = Self::inspect(executable, self.config.display().to_string()).await?;
        if next.config != self.config
            || next.config_hash != self.config_hash
            || next.binary_hash != digest
        {
            return Err(CHANGED.into());
        }
        Ok(next)
    }

    fn open(binary: &Path, config: &Path) -> Option<(Self, [File; 2])> {
        let executable = resolve(binary, true)?;
        let config = resolve(config, false)?;
        if executable == config {
            return None;
        }
        let (binary_hash, program) = fingerprint(&executable, 512 * 1024 * 1024)?;
        let (config_hash, settings) = fingerprint(&config, 16 * 1024 * 1024)?;
        Some((
            Self {
                executable,
                config,
                binary_hash,
                config_hash,
            },
            [program, settings],
        ))
    }

    pub async fn inspect(executable: String, config: String) -> Outcome<Self> {
        tokio::task::spawn_blocking(move || {
            Self::open(Path::new(&executable), Path::new(&config)).map(|(files, _)| files)
        })
        .await
        .ok()
        .flatten()
        .ok_or_else(|| FILE_ERROR.into())
    }

    pub async fn lock(&self) -> Outcome<[File; 2]> {
        let expected = self.clone();
        tokio::task::spawn_blocking(move || {
            let (current, locks) = Self::open(&expected.executable, &expected.config)?;
            (current == expected).then_some(locks)
        })
        .await
        .ok()
        .flatten()
        .ok_or_else(|| CHANGED.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kube::tests::Fixture;
    use std::fs;

    #[test]
    fn only_local_drive_paths_and_kubectl_exe_are_accepted() {
        for value in [
            r"kubectl.exe",
            r".\kubectl.exe",
            r"C:kubectl.exe",
            r"\\server\share\kubectl.exe",
            r"\\?\C:\tools\kubectl.exe",
            r"\\.\pipe\config",
            r"C:\config:secret",
            "C:\\path\u{202e}.exe",
            "C:\\path\nconfig",
        ] {
            assert!(!local(Path::new(value)), "{value:?}");
        }
        let fixture = Fixture::new();
        assert!(resolve(&fixture.binary, true).is_some());
        assert!(resolve(&fixture.config, true).is_none());
        assert!(resolve(fixture.directory.path(), false).is_none());
        let other = fixture.directory.path().join("kubectl.exe.cmd");
        fs::write(&other, b"test").unwrap();
        assert!(resolve(&other, true).is_none());
    }

    #[test]
    fn probe_only_discovers_files_and_never_needs_a_runnable_program() {
        let fixture = Fixture::new();
        let directory = fixture.directory.path();
        let empty = OsStr::new("");
        let absent = discover(empty, None, None, None);
        assert!(absent.executable.is_empty() && absent.config.is_empty());
        let binary = dunce::canonicalize(&fixture.binary).unwrap();
        let config = dunce::canonicalize(&fixture.config).unwrap();
        let found = discover(
            directory.as_os_str(),
            None,
            None,
            Some(fixture.config.clone()),
        );
        assert_eq!(Path::new(&found.executable), binary);
        assert_eq!(Path::new(&found.config), config);
        let nearby = discover(empty, Some(directory), None, None);
        assert_eq!(Path::new(&nearby.executable), binary);
        let tools = directory.join("tools");
        fs::create_dir(&tools).unwrap();
        let packaged = tools.join(EXECUTABLE);
        fs::write(&packaged, b"fixture").unwrap();
        let root = discover(empty, None, Some(directory), None);
        assert_eq!(
            Path::new(&root.executable),
            dunce::canonicalize(&packaged).unwrap()
        );
        let isolated = directory.join("release");
        fs::create_dir_all(isolated.join("tools")).unwrap();
        let bundled = isolated.join("tools").join(EXECUTABLE);
        fs::write(&bundled, b"fixture").unwrap();
        let found = discover(empty, Some(&isolated), None, None);
        assert_eq!(
            Path::new(&found.executable),
            dunce::canonicalize(&bundled).unwrap()
        );
    }

    #[test]
    fn kubeconfig_never_merges_paths_or_falls_back_from_a_list() {
        let profile = OsStr::new(r"C:\Users\test");
        let single = OsStr::new(r"C:\Kube files\config");
        let multiple = OsStr::new(r"C:\one;D:\two");
        assert_eq!(
            default_config(None, Some(profile)),
            Some(PathBuf::from(r"C:\Users\test\.kube\config"))
        );
        assert_eq!(
            default_config(Some(single), Some(profile)),
            Some(PathBuf::from(single))
        );
        assert!(default_config(Some(multiple), Some(profile)).is_none());
    }
}
