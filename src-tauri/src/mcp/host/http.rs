use super::{Gateway, Outcome, Running};
use axum::{
    extract::Request,
    http::{header, StatusCode},
    middleware::{self, Next},
    response::Response,
    Router,
};
use rmcp::transport::streamable_http_server::{
    session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
};
use std::{net::Ipv4Addr, sync::Arc, time::Duration};
use tokio::{net::TcpListener, time::timeout};
use uuid::Uuid;
use zeroize::Zeroizing;

struct Access {
    authority: String,
    bearer: Zeroizing<String>,
    cancel: tokio_util::sync::CancellationToken,
}

async fn authorize(access: Arc<Access>, req: Request, next: Next) -> Result<Response, StatusCode> {
    let headers = req.headers();
    if headers.contains_key(header::ORIGIN)
        || headers.get_all(header::HOST).iter().count() != 1
        || headers[header::HOST].as_bytes() != access.authority.as_bytes()
        || req.uri().query().is_some()
    {
        return Err(StatusCode::FORBIDDEN);
    }
    if headers.get_all(header::AUTHORIZATION).iter().count() != 1
        || headers[header::AUTHORIZATION].as_bytes() != access.bearer.as_bytes()
    {
        return Err(StatusCode::UNAUTHORIZED);
    }
    tokio::select! {
        biased;
        _ = access.cancel.cancelled() => Err(StatusCode::GONE),
        result = timeout(Duration::from_secs(155), next.run(req)) => {
            let mut response = result.map_err(|_| StatusCode::REQUEST_TIMEOUT)?;
            response.headers_mut().insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store"));
            Ok(response)
        }
    }
}

pub(super) fn new_token() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

pub(super) async fn listen(gateway: Gateway, port: u16) -> Outcome<Running> {
    let token = new_token();
    let url = serve(&gateway, port, &token).await?;
    Ok(Running {
        gateway,
        url,
        token,
    })
}

pub(super) async fn serve(gateway: &Gateway, port: u16, token: &str) -> Outcome<String> {
    let mut attempts = 0;
    let listener = loop {
        match TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await {
            Ok(listener) => break listener,
            Err(error) if error.kind() == std::io::ErrorKind::AddrInUse && attempts < 5 => {
                attempts += 1;
                tokio::time::sleep(Duration::from_millis(30)).await;
            }
            Err(_) => return Err("无法监听本机端口，请检查端口占用或更换端口".into()),
        }
    };
    let authority = listener
        .local_addr()
        .map_err(|_| "无法读取本机监听地址")?
        .to_string();
    let url = format!("http://{authority}/mcp");
    let cancel = gateway.cancel.clone();
    let access = Arc::new(Access {
        authority,
        bearer: Zeroizing::new(format!("Bearer {token}")),
        cancel: cancel.clone(),
    });
    let config = StreamableHttpServerConfig::default()
        .with_allowed_hosts(["127.0.0.1"])
        .enforce_origin_validation()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .with_sse_keep_alive(None)
        .with_max_request_body_bytes(128 * 1024)
        .with_cancellation_token(cancel.child_token());
    let handler = gateway.clone();
    let service: StreamableHttpService<Gateway, LocalSessionManager> =
        StreamableHttpService::new(move || Ok(handler.clone()), Default::default(), config);
    let router = Router::new()
        .route_service("/mcp", service)
        .layer(middleware::from_fn(move |req, next| {
            authorize(access.clone(), req, next)
        }));
    tokio::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(cancel.clone().cancelled_owned())
            .await;
        cancel.cancel();
    });
    Ok(url)
}
