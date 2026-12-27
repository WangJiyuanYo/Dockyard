use super::{
    release::{Release, Selection},
    Reporter,
};
use crate::kube::Outcome;
use reqwest::{redirect::Policy, Client, Response, Url};
use std::{
    path::Path,
    time::{Duration, Instant},
};
use tokio::{fs::OpenOptions, io::AsyncWriteExt};

const BASE: &str = "https://dl.k8s.io/release";
pub(super) const LIMIT: u64 = 160 * 1024 * 1024;
const NETWORK: &str = "无法访问 Kubernetes 官方下载站 dl.k8s.io，请检查网络、代理或改用本地客户端";
const WRITE: &str = "无法写入 kubectl 临时文件，请检查磁盘空间和权限";

fn allowed(url: &Url, first: &Url) -> bool {
    url.scheme() == "https"
        && matches!(url.host_str(), Some("dl.k8s.io" | "cdn.dl.k8s.io"))
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url.path() == first.path()
}

pub(super) fn client() -> Outcome<Client> {
    Client::builder()
        .https_only(true)
        .redirect(Policy::custom(|attempt| {
            if attempt.previous().len() <= 3
                && attempt
                    .previous()
                    .first()
                    .is_some_and(|first| allowed(attempt.url(), first))
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .connect_timeout(Duration::from_secs(12))
        .read_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|_| NETWORK.into())
}

async fn get(client: &Client, path: &str, limit: u64) -> Outcome<Response> {
    let response = client
        .get(format!("{BASE}/{path}"))
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err("官方站点未提供该 Windows x64 版本，请检查版本号或手动选择客户端".into());
    }
    if response.status() != reqwest::StatusCode::OK {
        return Err(format!(
            "官方下载请求失败（HTTP {}）",
            response.status().as_u16()
        ));
    }
    if response
        .content_length()
        .is_some_and(|size| size == 0 || size > limit)
    {
        return Err("官方下载文件大小异常".into());
    }
    Ok(response)
}

async fn metadata(client: &Client, path: &str) -> Outcome<String> {
    let mut response = get(client, path, 256).await?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if bytes.len() + chunk.len() > 256 {
            return Err("官方下载元数据过长".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| "官方下载元数据无效".into())
}

pub(super) async fn resolve(client: &Client, selection: Selection) -> Outcome<Release> {
    if let Selection::Exact(release) = selection {
        return Ok(release);
    }
    let path = selection.manifest().ok_or("无效的 kubectl 版本")?;
    selection.resolve(&metadata(client, &path).await?)
}

fn checksum(value: &str) -> Outcome<[u8; 32]> {
    let invalid = "kubectl 官方 SHA-256 校验值无效";
    let text = value.trim();
    if text.len() != 64 || !text.bytes().all(|digit| digit.is_ascii_hexdigit()) {
        return Err(invalid.into());
    }
    let mut bytes = [0; 32];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[2 * index..2 * index + 2], 16).map_err(|_| invalid)?;
    }
    Ok(bytes)
}

pub(super) async fn fetch(
    client: &Client,
    release: Release,
    target: &Path,
    report: &Reporter,
) -> Outcome<[u8; 32]> {
    let version = release.to_string();
    let path = format!("{version}/bin/windows/amd64/kubectl.exe");
    let digest = checksum(&metadata(client, &format!("{path}.sha256")).await?)?;
    report.send("download", &version, 0, None);
    let mut response = get(client, &path, LIMIT).await?;
    let total = response.content_length();
    let mut received = 0;
    let mut last = Instant::now();
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(target)
        .await
        .map_err(|_| WRITE)?;
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        received += chunk.len() as u64;
        if received > LIMIT {
            return Err("下载超过 160 MiB 上限".into());
        }
        file.write_all(&chunk).await.map_err(|_| WRITE)?;
        if last.elapsed() >= Duration::from_millis(120) {
            report.send("download", &version, received, total);
            last = Instant::now();
        }
    }
    if received == 0 || total.is_some_and(|expected| expected != received) {
        return Err("kubectl 下载不完整，请重新下载".into());
    }
    file.flush().await.map_err(|_| WRITE)?;
    file.sync_all().await.map_err(|_| WRITE)?;
    report.send("verify", &version, received, total);
    Ok(digest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checksum_is_exact_and_ascii_only() {
        assert_eq!(
            checksum(&format!("{}\r\n", "F0".repeat(32))).unwrap(),
            [240; 32]
        );
        for value in [
            "0".repeat(63),
            "a".repeat(65),
            "gg".repeat(32),
            "哈".repeat(22),
            format!("{} other", "a".repeat(64)),
        ] {
            assert!(checksum(&value).is_err());
        }
    }

    #[test]
    fn redirect_may_only_preserve_release_on_official_https() {
        let first = Url::parse("https://dl.k8s.io/release/stable-1.23.txt").unwrap();
        assert!(allowed(&first, &first));
        assert!(allowed(
            &Url::parse("https://cdn.dl.k8s.io/release/stable-1.23.txt").unwrap(),
            &first
        ));
        for target in [
            "http://dl.k8s.io/release/stable-1.23.txt",
            "https://dl.k8s.io.example.org/release/stable-1.23.txt",
            "https://example.org@dl.k8s.io/release/stable-1.23.txt",
            "https://dl.k8s.io:8080/release/stable-1.23.txt",
            "https://dl.k8s.io/release/stable-1.23.txt?url=bad",
            "https://dl.k8s.io/release/stable-1.25.txt",
        ] {
            assert!(!allowed(&Url::parse(target).unwrap(), &first));
        }
    }

    #[tokio::test]
    #[ignore = "checks the official Windows release manifests and checksums over HTTPS"]
    async fn official_release_matrix() {
        let client = client().unwrap();
        for line in 20..=30 {
            let version = resolve(&client, Selection::Line(line)).await.unwrap();
            assert_eq!(version.minor, line);
            let path = format!("{version}/bin/windows/amd64/kubectl.exe.sha256");
            let text = metadata(&client, &path).await.unwrap();
            assert!(checksum(&text).is_ok());
            println!("{version} Windows amd64 {text}");
        }
    }
}
