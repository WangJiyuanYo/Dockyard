pub(crate) mod host;

use reqwest::header::{HeaderName, HeaderValue};
use rmcp::{
    model::{CallToolRequestParams, GetPromptRequestParams, ReadResourceRequestParams},
    service::RunningService,
    transport::{
        streamable_http_client::StreamableHttpClientTransportConfig, StreamableHttpClientTransport,
        TokioChildProcess,
    },
    Peer, RoleClient, ServiceError, ServiceExt,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::{
    collections::{BTreeMap, HashMap},
    env,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::{
    process::Command,
    sync::{oneshot, watch, Mutex},
    time::timeout,
};

const MAX_RESPONSE: usize = 8 * 1024 * 1024;
const MAX_PAGES: usize = 32;
type Client = RunningService<RoleClient, ()>;
type Outcome<T> = Result<T, String>;

#[derive(Default)]
pub struct Hub {
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    dialog: Arc<Mutex<()>>,
}

struct Session {
    service: Mutex<Option<Client>>,
    stopped: watch::Sender<bool>,
    deadline: Duration,
    destination: String,
}

impl Hub {
    async fn remove(&self, id: &str, expected: &Arc<Session>) {
        {
            let mut sessions = self.sessions.lock().await;
            if !sessions
                .get(id)
                .is_some_and(|entry| Arc::ptr_eq(entry, expected))
            {
                return;
            }
            sessions.remove(id);
            expected.stopped.send_replace(true);
        }
        let service = expected.service.lock().await.take();
        if let Some(mut service) = service {
            let _ = service.close_with_timeout(Duration::from_secs(5)).await;
        }
    }

    async fn confirm(&self, app: &AppHandle, title: &str, message: String) -> Outcome<()> {
        let guard = self
            .dialog
            .clone()
            .try_lock_owned()
            .map_err(|_| "请先处理已打开的授权窗口")?;
        let (sender, receiver) = oneshot::channel();
        app.dialog()
            .message(message)
            .title(title)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancel)
            .show(move |ok| {
                drop(guard);
                let _ = sender.send(ok);
            });
        match timeout(Duration::from_secs(120), receiver).await {
            Ok(Ok(true)) => Ok(()),
            Ok(_) => Err("已取消授权".into()),
            Err(_) => Err("授权已过期，请重试".into()),
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "transport", rename_all = "lowercase", deny_unknown_fields)]
pub enum Endpoint {
    Stdio {
        command: String,
        args: Vec<String>,
        cwd: String,
        env: BTreeMap<String, String>,
    },
    Http {
        url: String,
        headers: BTreeMap<String, String>,
    },
}

enum Prepared {
    Local(Command),
    Remote(StreamableHttpClientTransportConfig),
}

fn printable(text: &str) -> bool {
    !text.chars().any(|ch| {
        ch.is_control() || matches!(ch, '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
    })
}

fn executable(command: &str) -> Outcome<PathBuf> {
    let path = Path::new(command);
    let resolved = if path.is_absolute() {
        path.to_owned()
    } else {
        if command.is_empty() || command.contains(['/', '\\', ':']) {
            return Err("请填写可执行文件的绝对路径或 PATH 中的程序名".into());
        }
        let mut name = path.to_owned();
        if cfg!(windows) && path.extension().is_none() {
            name.set_extension("exe");
        }
        env::split_paths(&env::var_os("PATH").unwrap_or_default())
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join(&name))
            .find(|file| file.is_file())
            .ok_or("PATH 中找不到程序，请改用绝对路径")?
    };
    if !resolved.is_file()
        || (cfg!(windows)
            && !resolved
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe")))
    {
        return Err("请指定存在的可执行文件，Windows 仅支持 .exe".into());
    }
    Ok(resolved)
}

fn prepare(endpoint: Endpoint) -> Outcome<(Prepared, String, String)> {
    match endpoint {
        Endpoint::Stdio {
            command,
            args,
            cwd,
            env,
        } => {
            if !printable(&command)
                || !printable(&cwd)
                || args.iter().any(|arg| !printable(arg))
                || env.iter().any(|(key, value)| {
                    key.is_empty() || key.contains('=') || !printable(key) || value.contains('\0')
                })
            {
                return Err("启动配置含非法字符或无效环境变量名".into());
            }
            let program = executable(&command)?;
            let mut process = Command::new(&program);
            process.env_clear().kill_on_drop(true);
            for key in [
                "PATH",
                "SystemRoot",
                "WINDIR",
                "TEMP",
                "TMP",
                "USERPROFILE",
                "HOME",
                "APPDATA",
                "LOCALAPPDATA",
                "LANG",
                "PATHEXT",
                "COMSPEC",
            ] {
                if let Some(value) = env::var_os(key) {
                    process.env(key, value);
                }
            }
            if !cwd.is_empty() {
                if !Path::new(&cwd).is_absolute() || !Path::new(&cwd).is_dir() {
                    return Err("工作目录必须是存在的绝对路径".into());
                }
                process.current_dir(&cwd);
            }
            process.args(&args).envs(&env);
            #[cfg(windows)]
            process.creation_flags(0x08000000);
            let destination = program.display().to_string();
            let directory = if cwd.is_empty() {
                "应用当前目录"
            } else {
                &cwd
            };
            let keys = env.keys().cloned().collect::<Vec<_>>().join(", ");
            let message = format!(
                "将以当前用户权限运行本地程序，可访问文件和网络。请检查全部参数及变量来源，仅信任本次连接。\n\n程序  {destination}\n参数  {}\n目录  {directory}\n自定义环境变量（值已隐藏）  {keys}",
                json!(args)
            );
            Ok((Prepared::Local(process), destination, message))
        }
        Endpoint::Http { url, headers } => {
            let address = reqwest::Url::parse(&url).map_err(|_| "无效的 MCP 地址")?;
            let local = matches!(
                address.host_str(),
                Some("localhost" | "127.0.0.1" | "[::1]")
            );
            if !(address.scheme() == "https" || (local && address.scheme() == "http"))
                || !address.username().is_empty()
                || address.password().is_some()
                || address.fragment().is_some()
                || address.query().is_some()
                || !printable(&url)
            {
                return Err("仅支持 HTTPS 或本机回环 HTTP，请移除用户信息、查询串和片段，凭证通过请求头传递".into());
            }
            let mut custom = HashMap::new();
            for (key, value) in &headers {
                let name = HeaderName::from_bytes(key.as_bytes()).map_err(|_| "请求头名称无效")?;
                if matches!(
                    name.as_str(),
                    "host"
                        | "content-length"
                        | "transfer-encoding"
                        | "connection"
                        | "upgrade"
                        | "origin"
                        | "accept"
                        | "content-type"
                        | "te"
                        | "trailer"
                        | "expect"
                ) || name.as_str().starts_with("mcp-")
                    || name.as_str().starts_with("proxy-")
                    || custom.contains_key(&name)
                {
                    return Err("请移除重复或由传输层管理的请求头".into());
                }
                let mut header = HeaderValue::from_str(value).map_err(|_| "请求头值无效")?;
                header.set_sensitive(true);
                custom.insert(name, header);
            }
            let destination = address.to_string();
            let config = StreamableHttpClientTransportConfig::with_uri(destination.clone())
                .custom_headers(custom)
                .max_json_response_size(MAX_RESPONSE)
                .max_sse_event_size(MAX_RESPONSE)
                .control_request_timeout(Duration::from_secs(4))
                .reinit_on_expired_session(false);
            let keys = headers.keys().cloned().collect::<Vec<_>>().join(", ");
            let message = format!(
                "将向此地址发送请求头及后续操作的数据。请核对域名和端口，仅信任本次连接。\n\n地址  {destination}\n自定义请求头（值已隐藏）  {keys}"
            );
            Ok((Prepared::Remote(config), destination, message))
        }
    }
}

async fn start(prepared: Prepared) -> Outcome<Client> {
    let result = match prepared {
        Prepared::Local(command) => {
            let (transport, _) = TokioChildProcess::builder(command)
                .stderr(Stdio::null())
                .process_tree_cleanup(true)
                .max_line_length(MAX_RESPONSE)
                .spawn()
                .map_err(|_| "启动程序失败，请检查权限和目录")?;
            ().serve(transport).await
        }
        Prepared::Remote(config) => {
            let client = reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .no_proxy()
                .connect_timeout(Duration::from_secs(10))
                .build()
                .map_err(|_| "无法初始化 HTTP 客户端")?;
            ().serve(StreamableHttpClientTransport::with_client(client, config))
                .await
        }
    };
    result.map_err(|error| {
        if error.is_authorization_required() {
            "服务器要求身份验证，请检查请求头".into()
        } else {
            "MCP 初始化失败，请检查启动参数、地址、证书、认证和协议版本".into()
        }
    })
}

#[tauri::command]
pub async fn mcp_connect(
    app: AppHandle,
    hub: State<'_, Hub>,
    id: String,
    endpoint: Endpoint,
    seconds: u64,
) -> Outcome<Value> {
    if !(1..=300).contains(&seconds) || id.is_empty() || id.len() > 128 {
        return Err("连接标识无效或超时不在 1–300 秒范围内".into());
    }
    let (prepared, destination, message) = prepare(endpoint)?;
    if !printable(&destination) || message.chars().count() > 1600 {
        return Err("配置过长或包含不可见字符，无法安全展示授权信息".into());
    }
    let (stopped, mut cancel) = watch::channel(false);
    let session = Arc::new(Session {
        service: Mutex::new(None),
        stopped,
        deadline: Duration::from_secs(seconds),
        destination,
    });
    {
        let mut sessions = hub.sessions.lock().await;
        if sessions.len() >= 32 || sessions.contains_key(&id) {
            return Err("会话已存在或已达 32 个连接上限".into());
        }
        sessions.insert(id.clone(), session.clone());
    }
    let connect = async {
        hub.confirm(&app, "Dockyard · 信任此 MCP 服务？", message)
            .await?;
        let service = timeout(session.deadline, start(prepared))
            .await
            .map_err(|_| "MCP 初始化超时，连接已关闭")??;
        let info = service.peer_info().ok_or("服务未提供握手信息")?;
        let mut slot = session.service.lock().await;
        if *session.stopped.borrow() {
            return Err("连接已取消".to_string());
        }
        *slot = Some(service);
        Ok(json!(info.as_ref()))
    };
    let result = tokio::select! {
        biased;
        _ = cancel.changed() => Err("连接已取消".into()),
        result = connect => result,
    };
    if result.is_err() {
        hub.remove(&id, &session).await;
    }
    result
}

#[tauri::command]
pub async fn mcp_disconnect(hub: State<'_, Hub>, id: String) -> Result<(), String> {
    let session = hub.sessions.lock().await.get(&id).cloned();
    if let Some(session) = session {
        hub.remove(&id, &session).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn mcp_status(hub: State<'_, Hub>, id: String) -> Result<bool, String> {
    let session = hub.sessions.lock().await.get(&id).cloned();
    let Some(session) = session else {
        return Ok(false);
    };
    let closed = session
        .service
        .lock()
        .await
        .as_ref()
        .is_some_and(|service| service.is_closed() || service.peer().is_transport_closed());
    if closed {
        hub.remove(&id, &session).await;
    }
    let stopped = *session.stopped.borrow();
    Ok(!closed && !stopped)
}

#[derive(Deserialize)]
#[serde(tag = "method", deny_unknown_fields)]
pub enum Request {
    #[serde(rename = "tools/list")]
    Tools,
    #[serde(rename = "resources/list")]
    Resources,
    #[serde(rename = "resources/templates/list")]
    Templates,
    #[serde(rename = "prompts/list")]
    Prompts,
    #[serde(rename = "tools/call")]
    Call {
        name: String,
        arguments: Map<String, Value>,
    },
    #[serde(rename = "resources/read")]
    Read { uri: String },
    #[serde(rename = "prompts/get")]
    Prompt {
        name: String,
        arguments: Map<String, Value>,
    },
}

async fn dispatch(peer: &Peer<RoleClient>, request: Request) -> Result<Value, ServiceError> {
    Ok(match request {
        Request::Tools => json!(peer.list_all_tools_with_max_pages(MAX_PAGES).await?.items),
        Request::Resources => json!(
            peer.list_all_resources_with_max_pages(MAX_PAGES)
                .await?
                .items
        ),
        Request::Templates => json!(
            peer.list_all_resource_templates_with_max_pages(MAX_PAGES)
                .await?
                .items
        ),
        Request::Prompts => json!(peer.list_all_prompts_with_max_pages(MAX_PAGES).await?.items),
        Request::Read { uri } => json!(
            peer.read_resource(ReadResourceRequestParams::new(uri))
                .await?
        ),
        Request::Call { name, arguments } => json!(
            peer.call_tool(CallToolRequestParams::new(name).with_arguments(arguments))
                .await?
        ),
        Request::Prompt { name, arguments } => json!(
            peer.get_prompt(GetPromptRequestParams::new(name).with_arguments(arguments))
                .await?
        ),
    })
}

#[tauri::command]
pub async fn mcp_request(
    app: AppHandle,
    hub: State<'_, Hub>,
    id: String,
    request: Request,
) -> Outcome<Value> {
    let session = hub
        .sessions
        .lock()
        .await
        .get(&id)
        .cloned()
        .ok_or("会话已断开")?;
    let mut cancel = session.stopped.subscribe();
    let peer = session
        .service
        .lock()
        .await
        .as_ref()
        .ok_or("会话尚未就绪")?
        .peer()
        .clone();
    if let Request::Call { name, arguments } = &request {
        if name.is_empty() || !printable(name) || name.len() > 256 {
            return Err("工具名称无效".into());
        }
        let keys = json!(arguments.keys().collect::<Vec<_>>()).to_string();
        if !printable(&keys) || keys.len() > 1024 {
            return Err("请简化参数名后重试".into());
        }
        let message = format!(
            "工具可能修改文件、执行命令或发送数据。请核对应用内的参数，确认仅调用一次。\n\n服务  {}\n工具  {name}\n参数名  {keys}",
            session.destination
        );
        hub.confirm(&app, "Dockyard · 允许调用 MCP 工具？", message)
            .await?;
    }
    if *cancel.borrow() {
        return Err("会话已断开".into());
    }
    let result = tokio::select! {
        biased;
        _ = cancel.changed() => return Err("已断开连接，操作已取消".into()),
        result = timeout(session.deadline, dispatch(&peer, request)) => result,
    };
    match result {
        Ok(Ok(value)) if value.to_string().len() <= MAX_RESPONSE => Ok(value),
        Ok(Ok(_)) => Err("响应超过 8 MiB，请缩小请求范围".into()),
        Ok(Err(ServiceError::McpError(error))) => Err(format!("MCP 请求失败（{}）", error.code.0)),
        Ok(Err(ServiceError::TransportClosed)) | Err(_) => {
            hub.remove(&id, &session).await;
            Err("请求超时或传输中断，已关闭会话。请核对执行结果后再重试".into())
        }
        Ok(Err(_)) => Err("协议或传输错误，请检查服务状态、能力与分页限制".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, BufReader};

    fn remote(url: &str) -> Endpoint {
        Endpoint::Http {
            url: url.into(),
            headers: BTreeMap::new(),
        }
    }

    #[test]
    fn rejects_unsafe_endpoints() {
        for url in [
            "http://example.com",
            "file:///tmp/server",
            "https://name@example.org",
            "https://example.org/?token=test",
        ] {
            assert!(prepare(remote(url)).is_err());
        }
        assert!(prepare(remote("http://127.0.0.1:8787/mcp")).is_ok());
        assert!(prepare(Endpoint::Http {
            url: "https://example.org".into(),
            headers: BTreeMap::from([("Host".into(), "other.example".into())]),
        })
        .is_err());
        assert!(serde_json::from_value::<Request>(json!({"method": "shutdown"})).is_err());
    }

    fn example() -> String {
        format!("{}/../examples/mcp/server.mjs", env!("CARGO_MANIFEST_DIR"))
    }

    async fn exercise(endpoint: Endpoint) {
        let (prepared, _, _) = prepare(endpoint).unwrap();
        let mut client = start(prepared).await.unwrap();
        let peer = client.peer();
        let tools = dispatch(peer, Request::Tools).await.unwrap();
        assert_eq!(tools.as_array().unwrap().len(), 3);
        let call = Request::Call {
            name: "echo".into(),
            arguments: Map::from_iter([("message".into(), json!("测试"))]),
        };
        assert_eq!(
            dispatch(peer, call).await.unwrap()["structuredContent"]["value"],
            "测试"
        );
        assert_eq!(
            dispatch(peer, Request::Resources).await.unwrap()[0]["uri"],
            "demo://notes/start"
        );
        assert_eq!(
            dispatch(peer, Request::Templates).await.unwrap()[0]["name"],
            "按主题读取"
        );
        assert_eq!(
            dispatch(peer, Request::Prompts).await.unwrap()[0]["name"],
            "review"
        );
        let slow = Request::Call {
            name: "delay".into(),
            arguments: Map::from_iter([("ms".into(), json!(300))]),
        };
        assert!(timeout(Duration::from_millis(50), dispatch(peer, slow))
            .await
            .is_err());
        assert!(client
            .close_with_timeout(Duration::from_secs(5))
            .await
            .unwrap()
            .is_some());
    }

    #[tokio::test]
    async fn real_stdio() {
        let endpoint = Endpoint::Stdio {
            command: "node".into(),
            args: vec![example()],
            cwd: String::new(),
            env: BTreeMap::new(),
        };
        timeout(Duration::from_secs(15), exercise(endpoint))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn real_http() {
        let mut server = Command::new("node")
            .args([&example(), "--http", "0"])
            .env_remove("DOCKYARD_DEMO_TOKEN")
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(server.stdout.take().unwrap()).lines();
        let url = timeout(Duration::from_secs(5), lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        timeout(Duration::from_secs(15), exercise(remote(&url)))
            .await
            .unwrap();
        server.kill().await.unwrap();
    }
}
