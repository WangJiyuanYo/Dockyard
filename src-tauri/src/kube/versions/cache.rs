use super::{download::LIMIT, release::Release, Installed};
use crate::{
    kube::{files::fingerprint, Outcome},
    storage::protect,
};
use std::{
    fs::{self, File},
    io::Read,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};
use tempfile::TempDir;
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

const INVALID: &str = "kubectl 缓存文件已变化或校验失败，请重新下载";
const DENIED: &str = "kubectl 版本目录不可写或包含重定向路径";
const RECEIPT: &str = "verified.bin";
const EXE: &str = "kubectl.exe";

#[derive(Clone)]
pub(super) struct Cache(PathBuf);

#[derive(Clone)]
pub(super) struct Verified {
    pub info: Installed,
    pub digest: [u8; 32],
}

fn plain(path: &Path, directory: bool) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| {
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
            && if directory {
                meta.is_dir()
            } else {
                meta.is_file()
            }
    })
}

fn read_receipt(directory: &Path, release: Release) -> Option<[u8; 32]> {
    let path = directory.join(RECEIPT);
    if !plain(directory, true) || !plain(&path, false) || !plain(&directory.join(EXE), false) {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(path)
        .ok()?
        .take(4096)
        .read_to_end(&mut bytes)
        .ok()?;
    let verified = protect(&bytes, false).ok()?;
    verified
        .strip_prefix(release.to_string().as_bytes())?
        .try_into()
        .ok()
}

fn seal(directory: &Path, release: Release, digest: [u8; 32]) -> Outcome<()> {
    let mut proof = release.to_string().into_bytes();
    proof.extend_from_slice(&digest);
    fs::write(directory.join(RECEIPT), protect(&proof, true)?).map_err(|_| DENIED.into())
}

impl Cache {
    pub fn open(app_data: &Path) -> Outcome<Self> {
        fs::create_dir_all(app_data).map_err(|_| DENIED)?;
        let root = dunce::canonicalize(app_data)
            .map_err(|_| DENIED)?
            .join("kubectl");
        if !root.exists() {
            match fs::create_dir(&root) {
                Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => {
                    return Err(DENIED.into())
                }
                _ => {}
            }
        }
        if !plain(&root, true) {
            return Err(DENIED.into());
        }
        Ok(Self(dunce::canonicalize(root).map_err(|_| DENIED)?))
    }

    pub fn staging(&self) -> Outcome<TempDir> {
        if !plain(&self.0, true) {
            return Err(DENIED.into());
        }
        tempfile::Builder::new()
            .prefix(".download-")
            .tempdir_in(&self.0)
            .map_err(|_| DENIED.into())
    }

    fn directory(&self, release: Release) -> PathBuf {
        self.0.join(release.to_string())
    }

    fn entry(&self, release: Release) -> Option<Verified> {
        if !plain(&self.0, true) {
            return None;
        }
        let directory = self.directory(release);
        let digest = read_receipt(&directory, release)?;
        let path = directory.join(EXE);
        let size = fs::metadata(&path).ok()?.len();
        if size == 0 || size > LIMIT {
            return None;
        }
        Some(Verified {
            info: Installed {
                version: release.to_string(),
                executable: path.display().to_string(),
                size,
            },
            digest,
        })
    }

    pub fn entries(&self) -> Outcome<Vec<Installed>> {
        if !plain(&self.0, true) {
            return Err(DENIED.into());
        }
        let mut versions: Vec<_> = fs::read_dir(&self.0)
            .map_err(|_| DENIED)?
            .filter_map(|item| Release::canonical(item.ok()?.file_name().to_str()?))
            .collect();
        versions.sort_unstable_by(|left, right| right.cmp(left));
        Ok(versions
            .into_iter()
            .filter_map(|version| self.entry(version).map(|entry| entry.info))
            .collect())
    }

    pub fn managed(&self, path: &Path, digest: [u8; 32]) -> Outcome<Option<String>> {
        if !path
            .ancestors()
            .any(|parent| parent.as_os_str().eq_ignore_ascii_case(self.0.as_os_str()))
        {
            return Ok(None);
        }
        let release = path
            .parent()
            .and_then(Path::file_name)
            .and_then(|name| Release::canonical(name.to_str()?))
            .ok_or(INVALID)?;
        let entry = self.entry(release).ok_or(INVALID)?;
        if Path::new(&entry.info.executable) != path || entry.digest != digest {
            return Err(INVALID.into());
        }
        Ok(Some(entry.info.version))
    }

    pub async fn find(&self, release: Release) -> Option<Verified> {
        let entry = self.entry(release)?;
        let path = PathBuf::from(&entry.info.executable);
        let digest =
            tokio::task::spawn_blocking(move || fingerprint(&path, LIMIT).map(|value| value.0))
                .await
                .ok()??;
        (digest == entry.digest).then_some(entry)
    }

    pub async fn latest(&self, minor: Option<u16>) -> Option<Verified> {
        for info in self.entries().ok()? {
            let release = Release::canonical(&info.version)?;
            if minor.is_none_or(|line| release.minor == line) {
                if let Some(verified) = self.find(release).await {
                    return Some(verified);
                }
            }
        }
        None
    }

    pub async fn commit(
        &self,
        staged: TempDir,
        release: Release,
        digest: [u8; 32],
    ) -> Outcome<Verified> {
        let path = staged.path().join(EXE);
        let computed =
            tokio::task::spawn_blocking(move || fingerprint(&path, LIMIT).map(|value| value.0))
                .await
                .map_err(|_| INVALID)?
                .ok_or(INVALID)?;
        if digest != computed {
            return Err("kubectl SHA-256 校验失败，已丢弃本次下载".into());
        }
        if !plain(&self.0, true) || staged.path().parent() != Some(self.0.as_path()) {
            return Err(DENIED.into());
        }
        seal(staged.path(), release, digest)?;
        let directory = self.directory(release);
        if directory.exists() {
            let previous = read_receipt(&directory, release)
                .ok_or("该版本目录包含未识别的文件，请手动检查 kubectl 缓存目录")?;
            if previous != digest {
                return Err("该版本的官方摘要与原记录不一致，已停止替换".into());
            }
            let backup = self.0.join(format!(".damaged-{}", uuid::Uuid::new_v4()));
            fs::rename(&directory, &backup).map_err(|_| DENIED)?;
            if fs::rename(staged.path(), &directory).is_err() {
                let _ = fs::rename(&backup, &directory);
                return Err(DENIED.into());
            }
        } else {
            fs::rename(staged.path(), &directory).map_err(|_| DENIED)?;
        }
        self.entry(release)
            .filter(|value| value.digest == digest)
            .ok_or_else(|| INVALID.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const LEGACY: Release = Release {
        minor: 23,
        patch: 17,
    };

    fn sample(cache: &Cache) -> (TempDir, [u8; 32]) {
        let staged = cache.staging().unwrap();
        let path = staged.path().join(EXE);
        fs::write(&path, b"test data").unwrap();
        let (digest, _) = fingerprint(&path, LIMIT).unwrap();
        (staged, digest)
    }

    #[tokio::test]
    async fn failed_verification_and_cancel_leave_no_executable() {
        let directory = tempfile::tempdir().unwrap();
        let cache = Cache::open(directory.path()).unwrap();
        let (staged, _) = sample(&cache);
        assert!(cache.commit(staged, LEGACY, [0; 32]).await.is_err());
        drop(sample(&cache));
        assert!(cache.entries().unwrap().is_empty());
        assert_eq!(fs::read_dir(cache.0).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn cached_install_is_verified_before_reuse_and_recovers_from_tampering() {
        let directory = tempfile::tempdir().unwrap();
        let cache = Cache::open(directory.path()).unwrap();
        let (staged, digest) = sample(&cache);
        let original = cache.commit(staged, LEGACY, digest).await.unwrap();
        assert!(cache.latest(Some(24)).await.is_none());
        assert_eq!(
            cache.latest(Some(23)).await.unwrap().info.version,
            "v1.23.17"
        );
        let path = Path::new(&original.info.executable);
        assert!(cache.managed(path, [0; 32]).is_err());
        let upper = PathBuf::from(original.info.executable.to_ascii_uppercase());
        assert!(cache.managed(&upper, [0; 32]).is_err());
        fs::write(path, b"").unwrap();
        assert!(cache.latest(None).await.is_none());
        let (staged, digest) = sample(&cache);
        cache.commit(staged, LEGACY, digest).await.unwrap();
        assert_eq!(fs::read(path).unwrap(), b"test data");
        assert_eq!(cache.entries().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn cache_selects_numerically_and_does_not_trust_unknown_directories() {
        let directory = tempfile::tempdir().unwrap();
        let cache = Cache::open(directory.path()).unwrap();
        for patch in [9, 11, 3] {
            let (staged, digest) = sample(&cache);
            cache
                .commit(staged, Release { minor: 23, patch }, digest)
                .await
                .unwrap();
        }
        assert_eq!(
            cache.latest(Some(23)).await.unwrap().info.version,
            "v1.23.11"
        );
        let unknown = cache.directory(LEGACY);
        fs::create_dir(&unknown).unwrap();
        fs::write(unknown.join(EXE), b"other").unwrap();
        let (staged, digest) = sample(&cache);
        assert!(cache.commit(staged, LEGACY, digest).await.is_err());
        assert_eq!(fs::read(unknown.join(EXE)).unwrap(), b"other");
        assert_eq!(cache.entries().unwrap().len(), 3);
    }
}
