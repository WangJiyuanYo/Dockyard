use super::Outcome;
use serde::Deserialize;
use std::fmt::{Display, Formatter};

const INVALID: &str = "请输入 Kubernetes 版本，例如 1.23、v1.23.17 或 stable";
const UNKNOWN: &str = "无法识别 Kubernetes 服务端版本";
pub(super) const MINOR_FLOOR: u16 = 20;
pub(super) const BELOW_FLOOR: &str =
    "自动管理从 Kubernetes 1.20 开始，较早版本请手动选择本机客户端";

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(super) struct Release {
    pub minor: u16,
    pub patch: u16,
}

impl Display for Release {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "v1.{}.{}", self.minor, self.patch)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Selection {
    Stable,
    Line(u16),
    Exact(Release),
}

fn number(value: &str) -> Option<u16> {
    let parsed = value.parse::<u16>().ok()?;
    (value == parsed.to_string() && parsed <= 999).then_some(parsed)
}

impl Selection {
    pub fn supported(self) -> Outcome<Self> {
        match self {
            Self::Line(minor) | Self::Exact(Release { minor, .. }) if minor < MINOR_FLOOR => {
                Err(BELOW_FLOOR.into())
            }
            _ => Ok(self),
        }
    }
    pub fn parse(input: &str) -> Outcome<Self> {
        if input == "stable" {
            return Ok(Self::Stable);
        }
        if input.len() > 12 {
            return Err(INVALID.into());
        }
        let mut parts = input.strip_prefix('v').unwrap_or(input).split('.');
        if parts.next() != Some("1") {
            return Err(INVALID.into());
        }
        let minor = parts.next().and_then(number).ok_or(INVALID)?;
        match (parts.next(), parts.next()) {
            (None, None) => Ok(Self::Line(minor)),
            (Some(patch), None) => Ok(Self::Exact(Release {
                minor,
                patch: number(patch).ok_or(INVALID)?,
            })),
            _ => Err(INVALID.into()),
        }
    }

    pub fn manifest(self) -> Option<String> {
        match self {
            Self::Stable => Some("stable.txt".into()),
            Self::Line(minor) => Some(format!("stable-1.{minor}.txt")),
            Self::Exact(_) => None,
        }
    }

    pub fn resolve(self, text: &str) -> Outcome<Release> {
        let invalid = "官方版本清单无效或次版本不符，已停止下载";
        let release = Release::canonical(text.trim()).ok_or(invalid)?;
        if matches!(self, Self::Line(minor) if minor != release.minor) {
            return Err(invalid.into());
        }
        Ok(release)
    }
}

impl Release {
    pub fn canonical(text: &str) -> Option<Self> {
        match Selection::parse(text).ok()? {
            Selection::Exact(release) if release.to_string() == text => Some(release),
            _ => None,
        }
    }
}

pub(super) fn minor(version: &str) -> Option<u16> {
    if version.len() > 128
        || !version
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-+".contains(&byte))
    {
        return None;
    }
    let base = version.split(['+', '-']).next()?;
    match Selection::parse(base).ok()? {
        Selection::Line(minor) | Selection::Exact(Release { minor, .. }) => Some(minor),
        Selection::Stable => None,
    }
}

#[derive(Deserialize)]
struct Versions {
    #[serde(rename = "serverVersion")]
    server: Server,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Server {
    #[serde(default)]
    git_version: String,
    #[serde(default)]
    major: String,
    #[serde(default)]
    minor: String,
}

pub(super) fn server_version(bytes: &[u8]) -> Outcome<(String, u16)> {
    let Versions { server } = serde_json::from_slice(bytes).map_err(|_| UNKNOWN)?;
    if !server.major.is_empty() && server.major != "1" {
        return Err(UNKNOWN.into());
    }
    let declared = if server.minor.is_empty() {
        None
    } else {
        Some(number(server.minor.strip_suffix('+').unwrap_or(&server.minor)).ok_or(UNKNOWN)?)
    };
    if server.git_version.is_empty() && server.major == "1" {
        let line = declared.ok_or(UNKNOWN)?;
        return Ok((format!("v1.{line}"), line));
    }
    let line = minor(&server.git_version).ok_or(UNKNOWN)?;
    if declared.is_some_and(|value| value != line) {
        return Err(UNKNOWN.into());
    }
    Ok((server.git_version, line))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_input_never_accepts_paths_urls_or_prereleases() {
        for invalid in [
            "",
            "v1",
            "1.",
            "1.23.",
            "1.23.4.1",
            "v2.23.1",
            "1.023",
            "1.20.+1",
            "1.23.0-alpha.1",
            "1.23.8+k3s1",
            "1.9999.1",
            "v1.2/../",
            "stable?x",
            "https://x",
            r"1.23\bin",
            "1.23\n",
            "1.23.1:ads",
        ] {
            assert!(Selection::parse(invalid).is_err(), "{invalid:?}");
        }
        assert!(Release::canonical("1.23.17").is_none());
        for input in ["v1.23.17", "1.23.17"] {
            assert_eq!(
                Selection::parse(input),
                Ok(Selection::Exact(Release {
                    minor: 23,
                    patch: 17
                }))
            );
        }
    }

    #[test]
    fn stable_branch_is_checked_before_any_binary_request() {
        let selection = Selection::parse("1.23").unwrap();
        assert_eq!(selection.manifest().as_deref(), Some("stable-1.23.txt"));
        assert_eq!(
            selection.resolve("v1.23.17\r\n").unwrap().to_string(),
            "v1.23.17"
        );
        for value in [
            "v1.24.1",
            "v1.23.2-dev",
            "v1.23.17/v1.25.2",
            "v1.23.1\nv1.23.2",
        ] {
            assert!(selection.resolve(value).is_err());
        }
    }

    #[test]
    fn kubesphere_341_floor_and_newer_lines_are_supported() {
        for input in ["1.19", "v1.18.20"] {
            assert!(Selection::parse(input).unwrap().supported().is_err());
        }
        for line in 20..=30 {
            assert!(Selection::Line(line).supported().is_ok());
            assert!(Selection::parse(&format!("v1.{line}.1"))
                .unwrap()
                .supported()
                .is_ok());
        }
    }

    #[test]
    fn server_version_supports_distribution_suffixes_and_numeric_fallback() {
        for version in [
            "v1.23.8+k3s1",
            "v1.23.17-rke2r1",
            "v1.23.3-eks-3bc",
            "v1.23.0+custom.3",
        ] {
            let response = serde_json::json!({"serverVersion":{"major":"1","minor":"23+","gitVersion":version}});
            assert_eq!(
                server_version(response.to_string().as_bytes()).unwrap(),
                (version.into(), 23)
            );
        }
        assert_eq!(
            server_version(br#"{"serverVersion":{"major":"1","minor":"18+"}}"#).unwrap(),
            ("v1.18".into(), 18)
        );
        assert_eq!(minor("v1.9.10"), Some(9));
        assert_eq!(minor("v1.10.2"), Some(10));
    }

    #[test]
    fn untrusted_version_cannot_select_an_unrelated_branch() {
        for response in [
            r#"{"clientVersion":{"gitVersion":"v1.23.3"}}"#,
            r#"{"serverVersion":{"gitVersion":"v1.23.0","minor":"18"}}"#,
            r#"{"serverVersion":{"gitVersion":"v1.23.8/../../bin"}}"#,
            r#"{"serverVersion":{"major":"2","minor":"23"}}"#,
            r#"{"serverVersion":{"gitVersion":"v1.23.8\nsecret"}}"#,
        ] {
            assert_eq!(server_version(response.as_bytes()).unwrap_err(), UNKNOWN);
        }
    }
}
