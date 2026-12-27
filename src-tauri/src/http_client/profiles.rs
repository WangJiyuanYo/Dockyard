use super::{
    address, append_headers, Environment, HttpResponse, Method, Outcome, Request, MAX_HEADERS,
    MAX_HEADER_BYTES, MAX_RESPONSE,
};
use crate::storage::{protect, read_http_profile, Vault};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{Manager, WebviewWindow};
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct ProfileInput {
    project_id: Uuid,
    environment: Environment,
    previous_id: Option<Uuid>,
    base_url: String,
    headers: Vec<HeaderInput>,
    token: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HeaderInput {
    name: String,
    enabled: bool,
    value: Option<String>,
}

#[derive(Serialize)]
struct Header {
    name: String,
    enabled: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileInfo {
    id: Uuid,
    base_url: String,
    headers: Vec<Header>,
    has_token: bool,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Profile {
    id: Uuid,
    project: Uuid,
    environment: Environment,
    origin: String,
    headers: Vec<(String, bool, String)>,
    token: String,
}

impl Drop for Profile {
    fn drop(&mut self) {
        self.token.zeroize();
        for (_, _, value) in &mut self.headers {
            value.zeroize();
        }
    }
}

pub(super) fn load(
    directory: PathBuf,
    id: Uuid,
    project: Uuid,
    environment: Environment,
) -> Outcome<Profile> {
    let encrypted = read_http_profile(directory, id)?;
    let bytes = Zeroizing::new(protect(&encrypted, false).map_err(|_| "profileMissing")?);
    let saved: Profile = serde_json::from_slice(&bytes).map_err(|_| "profileMissing")?;
    if saved.id != id || saved.project != project || saved.environment != environment {
        return Err("profileScope");
    }
    Ok(saved)
}

impl Profile {
    fn entries(&self, include_disabled: bool) -> impl Iterator<Item = (&str, &str)> {
        self.headers
            .iter()
            .filter(move |(_, enabled, _)| include_disabled || *enabled)
            .map(|(name, _, value)| (name.as_str(), value.as_str()))
            .chain((!self.token.is_empty()).then_some(("Authorization", self.token.as_str())))
    }

    pub(super) fn apply(&self, request: &mut Request) -> Outcome<()> {
        if request.url().origin().ascii_serialization() != self.origin {
            return Err("profileScope");
        }
        let inherited: Vec<_> = self
            .entries(false)
            .filter(|(key, _)| !request.headers().contains_key(*key))
            .collect();
        append_headers(request, inherited.into_iter())
    }

    pub(super) fn redact(&self, response: &mut HttpResponse) {
        for (name, value) in self.entries(false) {
            let key = name.to_ascii_lowercase();
            let secret = if key == "authorization" {
                value.split_once(' ').map_or(value, |(_, token)| token)
            } else {
                value
            };
            let secret = secret.trim();
            if secret.is_empty() {
                continue;
            }
            let sensitive = [
                "token",
                "auth",
                "key",
                "secret",
                "cookie",
                "credential",
                "session",
                "pass",
                "signature",
            ]
            .iter()
            .any(|part| key.contains(part));
            if !sensitive && matches!(key.as_str(), "content-type" | "accept" | "accept-language") {
                continue;
            }
            for (_, text) in &mut response.headers {
                if text.contains(secret) {
                    *text = "••••••".into();
                }
            }
            let quoted = Zeroizing::new(serde_json::to_string(secret).unwrap_or_default());
            if !quoted.is_empty() {
                mask(&mut response.body, &quoted, "\"••••••\"");
            }
            if response.body == secret
                || ((sensitive || secret.len() >= 6) && response.body.contains(secret))
            {
                if secret.len() < 4 {
                    response.body = "••••••".into();
                } else {
                    mask(&mut response.body, secret, "••••••");
                }
            }
        }
    }
}

fn mask(text: &mut String, value: &str, replacement: &str) {
    if !text.contains(value) {
        return;
    }
    let extra = replacement.len().saturating_sub(value.len());
    if extra > 0 && text.matches(value).count() * extra > MAX_RESPONSE.saturating_sub(text.len()) {
        *text = "••••••".into();
        return;
    }
    *text = text.replace(value, replacement);
}

fn stage(directory: PathBuf, vault: &Vault, input: ProfileInput) -> Outcome<ProfileInfo> {
    let url = address(&input.base_url)?;
    if input.project_id.is_nil() || url.query().is_some() || input.base_url.contains(['{', '}']) {
        return Err("profileInvalid");
    }
    if input.headers.len() > MAX_HEADERS
        || input
            .token
            .as_ref()
            .is_some_and(|token| token.len() > MAX_HEADER_BYTES)
    {
        return Err("headerLimit");
    }
    let origin = url.origin().ascii_serialization();
    let previous = input
        .previous_id
        .map(|id| load(directory, id, input.project_id, input.environment))
        .transpose()?;
    if previous.as_ref().is_some_and(|old| old.origin != origin) {
        return Err("profileScope");
    }
    let token = match input.token {
        None => previous
            .as_ref()
            .map(|old| old.token.clone())
            .unwrap_or_default(),
        Some(token) if token.is_empty() => String::new(),
        Some(token) if token.bytes().all(|byte| byte.is_ascii_graphic()) => {
            format!("Bearer {}", Zeroizing::new(token).as_str())
        }
        Some(_) => return Err("invalidHeader"),
    };
    let mut saved = Profile {
        id: Uuid::new_v4(),
        project: input.project_id,
        environment: input.environment,
        origin,
        headers: Vec::new(),
        token,
    };
    for header in input.headers {
        let value = match header.value {
            Some(value) => value,
            None => previous
                .as_ref()
                .and_then(|old| {
                    old.headers
                        .iter()
                        .find(|(name, _, _)| name.eq_ignore_ascii_case(&header.name))
                })
                .map(|(_, _, value)| value.clone())
                .ok_or("profileMissing")?,
        };
        saved.headers.push((header.name, header.enabled, value));
    }
    append_headers(&mut Request::new(Method::GET, url), saved.entries(true))?;
    let bytes = Zeroizing::new(serde_json::to_vec(&saved).map_err(|_| "profileStorage")?);
    let sealed = protect(&bytes, true).map_err(|_| "profileStorage")?;
    vault
        .stage_http(saved.id, sealed)
        .map_err(|_| "profileStorage")?;
    Ok(ProfileInfo {
        id: saved.id,
        base_url: input.base_url,
        headers: saved
            .headers
            .iter()
            .map(|(name, enabled, _)| Header {
                name: name.clone(),
                enabled: *enabled,
            })
            .collect(),
        has_token: !saved.token.is_empty(),
    })
}

#[tauri::command]
pub(crate) async fn http_save_profile(
    window: WebviewWindow,
    input: ProfileInput,
) -> Outcome<ProfileInfo> {
    if window.label() != "main" {
        return Err("profileScope");
    }
    let root = window
        .path()
        .app_local_data_dir()
        .map_err(|_| "profileStorage")?;
    tauri::async_runtime::spawn_blocking(move || stage(root, &window.state::<Vault>(), input))
        .await
        .map_err(|_| "profileStorage")?
}

#[cfg(all(test, windows))]
mod tests;
