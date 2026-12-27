use super::{stable, Outcome, RELEASES};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{redirect::Policy, Client, Response, Url};
use serde_json::Value;
use std::time::{Duration, Instant};

pub(super) const PACKAGE_LIMIT: usize = 64 * 1024 * 1024;
const MANIFEST_LIMIT: usize = 64 * 1024;
const CDN: &str = "release-assets.githubusercontent.com";
const API: &str = "https://api.github.com/repos/WangJiyuanYo/Dockyard/releases/latest";
const NETWORK: &str = "无法连接 GitHub，请检查网络及系统代理后重试";
const ASSET_NETWORK: &str = "无法连接 GitHub 下载站，请检查网络，或尝试切换「GitHub 下载站直连」";
const REDIRECT: &str = "GitHub 返回了非预期的下载地址，已停止更新";
const LIMIT: &str = "更新文件超出大小限制";

fn asset_host(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some(CDN)
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && url.path().starts_with("/github-production-release-asset/")
}

fn allowed(url: &Url, manifest: bool) -> bool {
    if asset_host(url) {
        return true;
    }
    manifest
        && url
            .as_str()
            .strip_prefix(&format!("{RELEASES}/download/v"))
            .and_then(|path| path.strip_suffix("/latest.json"))
            .is_some_and(|version| stable(version).is_ok())
}

fn client(direct: bool) -> Outcome<Client> {
    let builder = Client::builder()
        .user_agent("Dockyard-Updater")
        .https_only(true)
        .connect_timeout(Duration::from_secs(12))
        .read_timeout(Duration::from_secs(35))
        .redirect(Policy::none());
    let builder = if direct { builder.no_proxy() } else { builder };
    builder.build().map_err(|_| NETWORK.to_owned())
}

async fn open(mut url: Url, direct: bool, manifest: bool) -> Outcome<Response> {
    let github = client(false)?;
    for _ in 0..4 {
        let asset = asset_host(&url);
        let http = if asset && direct {
            client(true)?
        } else {
            github.clone()
        };
        let response = http.get(url.clone()).send().await.map_err(|error| {
            if error.is_timeout() {
                "连接 GitHub 超时，请检查网络及代理"
            } else if asset {
                ASSET_NETWORK
            } else {
                NETWORK
            }
        })?;
        match response.status().as_u16() {
            200 => return Ok(response),
            301 | 302 | 303 | 307 | 308 if !asset => {
                url = response
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|value| value.to_str().ok())
                    .and_then(|value| url.join(value).ok())
                    .filter(|next| allowed(next, manifest))
                    .ok_or(REDIRECT)?;
            }
            404 => return Err("未找到此版本的更新文件，请稍后重新检查".into()),
            403 | 429 => return Err("GitHub 暂时限制访问，请稍后重试".into()),
            code => return Err(format!("GitHub 下载失败（HTTP {code}），请稍后重试")),
        }
    }
    Err(REDIRECT.into())
}

async fn read(
    mut response: Response,
    limit: usize,
    mut progress: impl FnMut(usize, Option<u64>),
) -> Outcome<Vec<u8>> {
    let total = response.content_length();
    if total.is_some_and(|size| size > limit as u64) {
        return Err(LIMIT.into());
    }
    let mut bytes = Vec::with_capacity(total.unwrap_or(0) as usize);
    let mut last = Instant::now();
    progress(0, total);
    while let Some(chunk) = response.chunk().await.map_err(|_| ASSET_NETWORK)? {
        if bytes.len() + chunk.len() > limit {
            return Err(LIMIT.into());
        }
        bytes.extend_from_slice(&chunk);
        if last.elapsed() >= Duration::from_millis(120) {
            progress(bytes.len(), total);
            last = Instant::now();
        }
    }
    if bytes.is_empty() || total.is_some_and(|size| size != bytes.len() as u64) {
        return Err("下载内容不完整，请重试".into());
    }
    progress(bytes.len(), total);
    Ok(bytes)
}

fn embedded_metadata(bytes: &[u8]) -> Option<Value> {
    let release: Value = serde_json::from_slice(bytes).ok()?;
    if release["draft"] != false || release["prerelease"] != false {
        return None;
    }
    let version = release["tag_name"].as_str()?.strip_prefix('v')?;
    let data = release["body"]
        .as_str()?
        .lines()
        .last()?
        .strip_prefix("<!-- dockyard-update:")?
        .strip_suffix(" -->")?;
    let decoded = STANDARD.decode(data).ok()?;
    if decoded.len() > MANIFEST_LIMIT {
        return None;
    }
    let raw: Value = serde_json::from_slice(&decoded).ok()?;
    (raw["version"] == version).then_some(raw)
}

async fn metadata() -> Option<Value> {
    let response = client(false).ok()?.get(API).send().await.ok()?;
    if response.status() != 200 {
        return None;
    }
    let bytes = read(response, 256 * 1024, |_, _| {}).await.ok()?;
    embedded_metadata(&bytes)
}

pub(super) async fn manifest(direct: bool) -> Outcome<Value> {
    tokio::time::timeout(Duration::from_secs(35), async {
        if !direct {
            if let Ok(Some(raw)) = tokio::time::timeout(Duration::from_secs(9), metadata()).await {
                return Ok(raw);
            }
        }
        let url = format!("{RELEASES}/latest/download/latest.json")
            .parse()
            .map_err(|_| REDIRECT)?;
        let bytes = read(open(url, direct, true).await?, MANIFEST_LIMIT, |_, _| {}).await?;
        serde_json::from_slice(&bytes).map_err(|_| "更新清单无法解析，请稍后重试".into())
    })
    .await
    .map_err(|_| "检查更新超时，请检查网络或切换下载站直连")?
}

pub(super) async fn package(
    url: Url,
    direct: bool,
    progress: impl FnMut(usize, Option<u64>),
) -> Outcome<Vec<u8>> {
    tokio::time::timeout(Duration::from_secs(1200), async {
        read(open(url, direct, false).await?, PACKAGE_LIMIT, progress).await
    })
    .await
    .map_err(|_| "下载超过 20 分钟，请检查网络并重试")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn api_metadata_must_match_the_latest_stable_tag() {
        let data = STANDARD.encode(br#"{"version":"0.11.0"}"#);
        let mut release = serde_json::json!({
            "tag_name":"v0.11.0", "draft":false, "prerelease":false,
            "body":format!("Release notes\r\n<!-- dockyard-update:{data} -->\r\n")
        });
        let parse = |release: &Value| embedded_metadata(release.to_string().as_bytes());
        assert_eq!(parse(&release).unwrap()["version"], "0.11.0");
        release["prerelease"] = true.into();
        assert!(parse(&release).is_none());
        release["prerelease"] = false.into();
        release["tag_name"] = "v0.12.0".into();
        assert!(parse(&release).is_none());
        release["body"] = "<!-- dockyard-update:bad -->".into();
        assert!(parse(&release).is_none());
    }

    #[test]
    fn redirect_scope_is_limited_to_our_manifest_and_github_assets() {
        let release = format!("{RELEASES}/download/v0.11.0/latest.json");
        assert!(allowed(&release.parse().unwrap(), true));
        assert!(!allowed(&release.parse().unwrap(), false));
        let cdn = format!("https://{CDN}/github-production-release-asset/123/file?sig=test");
        assert!(allowed(&cdn.parse().unwrap(), false));
        for address in [
            cdn.replace("https:", "http:"),
            cdn.replace(CDN, &format!("{CDN}.example.com")),
            cdn.replace(CDN, &format!("{CDN}:8123")),
            cdn.replace(CDN, &format!("user@{CDN}")),
            cdn.replace("/github-", "/other-"),
            release.replace("Dockyard", "OtherRepo"),
            release.replace("v0.11.0", "v0.11.0-beta"),
            format!("{release}?redirect=x"),
            "https://127.0.0.1/".to_string(),
        ] {
            assert!(!allowed(&address.parse().unwrap(), true));
        }
    }
}
