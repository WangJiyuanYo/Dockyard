use reqwest::{
    header::{HeaderName, HeaderValue},
    redirect, retry, Client, Method, Request, Url,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    future::Future,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::{sync::oneshot, time::timeout};
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

pub(crate) mod profiles;

const MAX_URL: usize = 16 * 1024;
const MAX_HEADERS: usize = 96;
const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY: usize = 1024 * 1024;
const MAX_RESPONSE: usize = 4 * 1024 * 1024;
type Outcome<T> = Result<T, &'static str>;

#[derive(Deserialize, Serialize, PartialEq, Clone, Copy)]
enum Environment {
    Local,
    Dev,
    Test,
    Staging,
    Production,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SendRequest {
    id: String,
    project_id: Option<Uuid>,
    profile_id: Option<Uuid>,
    environment: Environment,
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
    timeout_ms: u64,
}

impl Drop for SendRequest {
    fn drop(&mut self) {
        self.url.zeroize();
        if let Some(body) = &mut self.body {
            body.zeroize();
        }
        for (_, value) in &mut self.headers {
            value.zeroize();
        }
    }
}

impl SendRequest {
    pub(crate) fn share_scope(&self) -> Option<(Uuid, &'static str)> {
        let environment = match self.environment {
            Environment::Local => "Local",
            Environment::Dev => "Dev",
            Environment::Test => "Test",
            Environment::Staging => "Staging",
            Environment::Production => "Production",
        };
        Some((self.project_id?, environment))
    }

    pub(crate) fn share_label(&self) -> Outcome<(String, bool)> {
        let request = prepare(self)?;
        if self.project_id.is_none() || self.timeout_ms > 30_000 {
            return Err("共享请求必须属于项目且超时不能超过 30 秒");
        }
        let origin = request.url().origin().ascii_serialization();
        let path = request.url().path();
        let suffix = if self.profile_id.is_some() {
            " · 继承环境凭据"
        } else {
            ""
        };
        Ok((
            format!("{} {origin}{path}{suffix}", request.method()),
            confirmation(&request, &self.environment).is_some() || self.profile_id.is_some(),
        ))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponse {
    status: u16,
    reason: &'static str,
    elapsed_ms: u64,
    size: usize,
    headers: Vec<(String, String)>,
    body: String,
    lossy: bool,
}

#[derive(Default)]
pub struct Requests {
    active: Mutex<HashMap<String, Option<oneshot::Sender<()>>>>,
}

struct Pending<'a> {
    owner: &'a Requests,
    id: &'a str,
}

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.owner.active.lock() {
            active.remove(self.id);
        }
    }
}

impl Requests {
    fn register<'a>(&'a self, id: &'a str) -> Outcome<(Pending<'a>, oneshot::Receiver<()>)> {
        if id.is_empty()
            || id.len() > 64
            || !id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        {
            return Err("invalidId");
        }
        let mut active = self.active.lock().map_err(|_| "busy")?;
        if active.len() >= 4 || active.contains_key(id) {
            return Err("busy");
        }
        let (sender, receiver) = oneshot::channel();
        active.insert(id.to_owned(), Some(sender));
        Ok((Pending { owner: self, id }, receiver))
    }

    fn cancel(&self, id: &str) -> bool {
        self.active
            .lock()
            .ok()
            .and_then(|mut active| active.get_mut(id)?.take())
            .is_some_and(|sender| sender.send(()).is_ok())
    }

    async fn run<F>(
        &self,
        input: SendRequest,
        directory: Option<std::path::PathBuf>,
        confirm: impl FnOnce(String) -> F,
    ) -> Outcome<HttpResponse>
    where
        F: Future<Output = bool>,
    {
        let (_pending, mut cancelled) = self.register(&input.id)?;
        let mut request = prepare(&input)?;
        let profile = if let Some(id) = input.profile_id {
            let root = directory.ok_or("profileStorage")?;
            let project = input.project_id.ok_or("profileScope")?;
            let environment = input.environment;
            let profile =
                tokio::task::spawn_blocking(move || profiles::load(root, id, project, environment))
                    .await
                    .map_err(|_| "profileStorage")??;
            profile.apply(&mut request)?;
            Some(profile)
        } else {
            None
        };
        if let Some(message) = confirmation(&request, &input.environment) {
            tokio::select! {
                biased;
                _ = &mut cancelled => return Err("cancelled"),
                choice = timeout(Duration::from_secs(120), confirm(message)) => {
                    if !choice.map_err(|_| "expired")? {
                        return Err("cancelled");
                    }
                }
            }
        }
        let mut response = tokio::select! {
            biased;
            _ = cancelled => Err("cancelled"),
            result = execute(request) => result,
        }?;
        if let Some(profile) = profile {
            profile.redact(&mut response);
        }
        Ok(response)
    }

    pub(crate) async fn run_shared<F>(
        &self,
        saved: &SendRequest,
        directory: std::path::PathBuf,
        include_body: bool,
        confirm: impl FnOnce(String) -> F,
    ) -> Outcome<serde_json::Value>
    where
        F: Future<Output = bool>,
    {
        let mut input = saved.clone();
        input.id = Uuid::new_v4().to_string();
        let mut known = Zeroizing::new(Vec::new());
        if include_body {
            let url = address(&input.url)?;
            known.extend(url.query_pairs().filter_map(|(name, value)| {
                (value.len() >= 6 || sensitive_name(&name.to_ascii_lowercase()))
                    .then(|| value.into_owned())
            }));
            if let Some(body) = &input.body {
                known.push(body.clone());
            }
            for (name, value) in &input.headers {
                if matches!(
                    name.to_ascii_lowercase().as_str(),
                    "accept" | "accept-language" | "content-type"
                ) {
                    continue;
                }
                if value.len() >= 6 || sensitive_name(&name.to_ascii_lowercase()) {
                    known.push(value.clone());
                }
                if name.eq_ignore_ascii_case("authorization") {
                    if let Some((_, credential)) = value.split_once(' ') {
                        known.push(credential.into());
                    }
                }
            }
        }
        let response = self.run(input, Some(directory), confirm).await?;
        let mut result = serde_json::json!({
            "status": response.status, "reason": response.reason, "elapsedMs": response.elapsed_ms,
            "size": response.size,
        });
        if include_body {
            let content_type = response
                .headers
                .iter()
                .find(|(key, _)| key == "content-type")
                .map_or("", |(_, value)| {
                    value.split(';').next().unwrap_or_default().trim()
                });
            if response.lossy || response.body.len() > 128 * 1024 {
                result["bodyOmitted"] = serde_json::json!("响应包含非 UTF-8 数据或超过 128 KiB");
            } else {
                let text = crate::privacy::mask_for_share(&response.body, &known)?;
                result["body"] = serde_json::json!(text);
                if matches!(
                    content_type,
                    "application/json"
                        | "text/plain"
                        | "application/xml"
                        | "text/xml"
                        | "text/html"
                ) {
                    result["contentType"] = serde_json::json!(content_type);
                }
            }
        }
        Ok(result)
    }
}

fn address(raw: &str) -> Outcome<Url> {
    if raw.len() > MAX_URL
        || raw.contains(['\\', '#'])
        || raw.chars().any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err("invalidUrl");
    }
    let (scheme, rest) = raw.split_once("://").ok_or("invalidUrl")?;
    let authority = rest.split(['/', '?']).next().unwrap_or_default();
    let url = Url::parse(raw).map_err(|_| "invalidUrl")?;
    if !matches!(url.scheme(), "http" | "https")
        || !scheme.eq_ignore_ascii_case(url.scheme())
        || !url.has_host()
        || url.as_str().len() > MAX_URL
        || authority.is_empty()
        || authority.contains('@')
        || url.authority().contains('@')
    {
        return Err("invalidUrl");
    }
    Ok(url)
}

fn prepare(input: &SendRequest) -> Outcome<Request> {
    let method = match input.method.as_str() {
        "GET" => Method::GET,
        "HEAD" => Method::HEAD,
        "OPTIONS" => Method::OPTIONS,
        "POST" => Method::POST,
        "PUT" => Method::PUT,
        "PATCH" => Method::PATCH,
        "DELETE" => Method::DELETE,
        _ => return Err("invalidMethod"),
    };
    if !(100..=120_000).contains(&input.timeout_ms) {
        return Err("invalidTimeout");
    }
    if input.headers.len() > MAX_HEADERS {
        return Err("headerLimit");
    }
    if input.body.is_some() && matches!(method, Method::GET | Method::HEAD) {
        return Err("invalidBody");
    }
    if input
        .body
        .as_ref()
        .is_some_and(|body| body.len() > MAX_BODY)
    {
        return Err("bodyLimit");
    }
    let mut request = Request::new(method, address(&input.url)?);
    *request.timeout_mut() = Some(Duration::from_millis(input.timeout_ms));
    *request.body_mut() = input.body.clone().map(Into::into);
    append_headers(
        &mut request,
        input
            .headers
            .iter()
            .map(|(key, value)| (key.as_str(), value.as_str())),
    )?;
    Ok(request)
}

fn append_headers<'a>(
    request: &mut Request,
    headers: impl Iterator<Item = (&'a str, &'a str)>,
) -> Outcome<()> {
    let mut bytes: usize = request
        .headers()
        .iter()
        .map(|(key, value)| key.as_str().len() + value.as_bytes().len() + 4)
        .sum();
    for (key, value) in headers {
        bytes += key.len() + value.len() + 4;
        if bytes > MAX_HEADER_BYTES || request.headers().len() >= MAX_HEADERS {
            return Err("headerLimit");
        }
        let name = HeaderName::from_bytes(key.as_bytes()).map_err(|_| "invalidHeader")?;
        if name.as_str().starts_with("proxy-")
            || matches!(
                name.as_str(),
                "host"
                    | "connection"
                    | "content-length"
                    | "transfer-encoding"
                    | "upgrade"
                    | "keep-alive"
                    | "te"
                    | "trailer"
                    | "expect"
            )
            || request.headers().contains_key(&name)
        {
            return Err("reservedHeader");
        }
        let mut header = HeaderValue::from_str(value).map_err(|_| "invalidHeader")?;
        header.set_sensitive(true);
        request.headers_mut().insert(name, header);
    }
    Ok(())
}

fn confirmation(request: &Request, environment: &Environment) -> Option<String> {
    let production = *environment == Environment::Production;
    let changes = !matches!(
        *request.method(),
        Method::GET | Method::HEAD | Method::OPTIONS
    ) || [
        "x-http-method-override",
        "x-http-method",
        "x-method-override",
    ]
    .iter()
    .any(|key| request.headers().contains_key(*key));
    if !production && !changes {
        return None;
    }
    let target = request.url().origin().ascii_serialization();
    let scope = if production { "生产环境 · " } else { "" };
    Some(format!(
        "{scope}{}  {target}\n\n本次请求可能影响远端数据。请核对目标、参数与凭证，确定发送一次？",
        request.method()
    ))
}

fn transport_error(error: reqwest::Error) -> &'static str {
    if error.is_timeout() {
        "timeout"
    } else if error.is_connect() {
        use std::error::Error;
        let mut source = error.source();
        while let Some(cause) = source {
            let message = cause.to_string().to_ascii_lowercase();
            if [
                "certificate",
                "tls",
                "ssl",
                "证书",
                "0x800b01",
                "0x80090325",
            ]
            .iter()
            .any(|fragment| message.contains(fragment))
            {
                return "tls";
            }
            if [
                "dns error",
                "failed to lookup address",
                "os error 11001",
                "不知道这样的主机",
            ]
            .iter()
            .any(|fragment| message.contains(fragment))
            {
                return "dns";
            }
            source = cause.source();
        }
        "connect"
    } else if error.is_body() || error.is_decode() {
        "read"
    } else {
        "transport"
    }
}

fn sensitive_name(key: &str) -> bool {
    [
        "cookie",
        "auth",
        "token",
        "secret",
        "session",
        "key",
        "credential",
        "signature",
        "pass",
    ]
    .iter()
    .any(|field| key.contains(field))
}

fn response_header(key: &str, value: &HeaderValue) -> String {
    if sensitive_name(key)
        || matches!(key, "location" | "content-location" | "refresh" | "link")
            && value
                .as_bytes()
                .iter()
                .any(|byte| matches!(byte, b'?' | b'@' | b'#'))
    {
        return "••••••".into();
    }
    String::from_utf8_lossy(value.as_bytes()).into_owned()
}

async fn execute(request: Request) -> Outcome<HttpResponse> {
    let started = Instant::now();
    let client = Client::builder()
        .tls_backend_native()
        .redirect(redirect::Policy::none())
        .retry(retry::never())
        .referer(false)
        .no_proxy()
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| "client")?;
    let mut response = client.execute(request).await.map_err(transport_error)?;
    if response
        .content_length()
        .is_some_and(|len| len > MAX_RESPONSE as u64)
    {
        return Err("responseLimit");
    }
    let status = response.status();
    let mut headers = Vec::new();
    let mut bytes = 0;
    for (key, value) in response.headers() {
        bytes += key.as_str().len() + value.as_bytes().len() + 4;
        if bytes > MAX_HEADER_BYTES || headers.len() >= MAX_HEADERS {
            return Err("responseHeaders");
        }
        headers.push((key.to_string(), response_header(key.as_str(), value)));
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(transport_error)? {
        if chunk.len() > MAX_RESPONSE - data.len() {
            return Err("responseLimit");
        }
        data.extend_from_slice(&chunk);
    }
    let size = data.len();
    let (body, lossy) = match String::from_utf8(data) {
        Ok(text) => (text, false),
        Err(error) => (String::from_utf8_lossy(error.as_bytes()).into_owned(), true),
    };
    Ok(HttpResponse {
        status: status.as_u16(),
        reason: status.canonical_reason().unwrap_or(""),
        elapsed_ms: started.elapsed().as_millis() as u64,
        size,
        headers,
        body,
        lossy,
    })
}

#[tauri::command]
pub async fn http_send(
    app: AppHandle,
    state: State<'_, Requests>,
    request: SendRequest,
) -> Result<HttpResponse, &'static str> {
    let directory = request
        .profile_id
        .map(|_| {
            app.path()
                .app_local_data_dir()
                .map_err(|_| "profileStorage")
        })
        .transpose()?;
    state
        .run(request, directory, |message| async move {
            let (sender, receiver) = oneshot::channel();
            app.dialog()
                .message(message)
                .title("确认发送 HTTP 请求")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancel)
                .show(move |ok| {
                    let _ = sender.send(ok);
                });
            receiver.await.unwrap_or(false)
        })
        .await
}

#[tauri::command]
pub fn http_cancel(state: State<'_, Requests>, id: String) -> bool {
    state.cancel(&id)
}

#[cfg(test)]
mod tests;
