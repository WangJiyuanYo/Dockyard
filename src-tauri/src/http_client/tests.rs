use super::*;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

fn input(url: &str) -> SendRequest {
    SendRequest {
        id: "local-test".into(),
        project_id: None,
        profile_id: None,
        environment: Environment::Local,
        method: "GET".into(),
        url: url.into(),
        headers: Vec::new(),
        body: None,
        timeout_ms: 5_000,
    }
}

pub(super) async fn local() -> (TcpListener, SendRequest) {
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let request = input(&format!(
        "http://{}/check?tag=a&tag=b",
        server.local_addr().unwrap()
    ));
    (server, request)
}

async fn receive(server: &TcpListener) -> (TcpStream, String) {
    timeout(Duration::from_secs(6), async {
        let (mut stream, _) = server.accept().await.unwrap();
        let mut data = Vec::new();
        let mut buffer = [0u8; 1024];
        loop {
            let read = stream.read(&mut buffer).await.unwrap();
            assert!(read > 0);
            data.extend_from_slice(&buffer[..read]);
            if let Some(end) = data.windows(4).position(|part| part == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&data[..end]).to_ascii_lowercase();
                let len = head
                    .lines()
                    .find_map(|line| {
                        line.strip_prefix("content-length:")?
                            .trim()
                            .parse::<usize>()
                            .ok()
                    })
                    .unwrap_or(0);
                if data.len() >= end + 4 + len {
                    return (stream, String::from_utf8(data).unwrap());
                }
            }
        }
    })
    .await
    .expect("expected a loopback request")
}

pub(super) async fn reply(server: TcpListener, bytes: &[u8]) -> String {
    let (mut stream, request) = receive(&server).await;
    let _ = stream.write_all(bytes).await;
    request
}

pub(super) async fn unexpected_dialog(_: String) -> bool {
    panic!("unexpected confirmation")
}

#[tokio::test]
async fn shared_request_removes_known_credentials_and_honors_body_permission() {
    let state = Requests::default();
    for include_body in [false, true] {
        let (server, mut request) = local().await;
        request.project_id = Some(Uuid::new_v4());
        let marker = Uuid::new_v4().to_string();
        request
            .headers
            .push(("Authorization".into(), format!("Bearer {marker}")));
        let bytes = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{{\"echo\":\"{marker}\",\"ok\":true}}");
        let (sent, response) = tokio::join!(
            reply(server, bytes.as_bytes()),
            state.run_shared(
                &request,
                std::env::temp_dir(),
                include_body,
                unexpected_dialog
            ),
        );
        assert!(sent.contains(&marker));
        let response = response.unwrap();
        assert_eq!(response["status"], 200);
        assert!(!response.to_string().contains(&marker));
        assert_eq!(response.get("body").is_some(), include_body);
        assert!(response.get("headers").is_none());
    }
    let (server, mut request) = local().await;
    request.project_id = Some(Uuid::new_v4());
    request.method = "POST".into();
    let cancelled = state
        .run_shared(&request, std::env::temp_dir(), false, |_| async { false })
        .await;
    assert_eq!(cancelled, Err("cancelled"));
    assert!(timeout(Duration::from_millis(25), server.accept())
        .await
        .is_err());
}

#[tokio::test]
async fn local_get_preserves_status_repeated_headers_and_text() {
    let state = Requests::default();
    let (server, mut request) = local().await;
    request.headers.push(("X-Check".into(), "local".into()));
    let response = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nX-Part: one\r\nX-Part: two\r\nSet-Cookie: session=hidden\r\nConnection: close\r\n\r\n{\"ok\":true}";
    let (received, result) = tokio::join!(
        reply(server, response),
        state.run(request, None, unexpected_dialog)
    );
    assert!(received.starts_with("GET /check?tag=a&tag=b HTTP/1.1\r\n"));
    assert!(received.to_lowercase().contains("x-check: local\r\n"));
    let result = result.unwrap();
    assert_eq!((result.status, result.reason, result.size), (200, "OK", 11));
    assert_eq!(result.body, r#"{"ok":true}"#);
    assert!(!result.lossy);
    assert_eq!(
        result
            .headers
            .iter()
            .filter(|(key, _)| key == "x-part")
            .count(),
        2
    );
    assert!(!serde_json::to_string(&result).unwrap().contains("hidden"));
    assert!(state.active.lock().unwrap().is_empty());
}

#[tokio::test]
async fn redirect_is_returned_without_following_location() {
    let (server, request) = local().await;
    let state = Requests::default();
    let response =
        b"HTTP/1.1 302 Found\r\nLocation: /next?token=hidden\r\nContent-Length: 0\r\n\r\n";
    let (_, result) = tokio::join!(
        reply(server, response),
        state.run(request, None, unexpected_dialog)
    );
    let result = result.unwrap();
    assert_eq!(result.status, 302);
    assert!(!result
        .headers
        .iter()
        .any(|(_, value)| value.contains("hidden")));
}

#[tokio::test]
async fn post_requires_consent_and_keeps_error_response() {
    let state = Requests::default();
    let (server, mut request) = local().await;
    request.method = "POST".into();
    request.body = Some("text to send".into());
    request
        .headers
        .push(("Authorization".into(), "Bearer hidden".into()));
    let check = |message: String| async move {
        assert!(message.contains("POST"));
        assert!(message.contains("http://127.0.0.1:"));
        assert!(!message.contains("check"));
        assert!(!message.contains("hidden"));
        assert!(!message.contains("text to send"));
        true
    };
    let response = b"HTTP/1.1 400 Bad Request\r\nContent-Length: 2\r\n\r\nx\xff";
    let (received, result) = tokio::join!(reply(server, response), state.run(request, None, check));
    assert!(received.ends_with("\r\n\r\ntext to send"));
    let result = result.unwrap();
    assert_eq!(result.status, 400);
    assert!(result.lossy);
    assert_eq!(result.body, "x�");
}

#[tokio::test]
async fn declined_production_get_and_cancelled_dialog_never_connect() {
    let state = Requests::default();
    let (server, mut request) = local().await;
    request.environment = Environment::Production;
    let mut other = input(&request.url);
    let result = state
        .run(request, None, |message| async move {
            assert!(message.contains("生产环境"));
            assert!(!message.contains("tag"));
            false
        })
        .await;
    assert_eq!(result.err(), Some("cancelled"));
    other.method = "DELETE".into();
    let result = state
        .run(other, None, |_| async {
            assert!(state.cancel("local-test"));
            true
        })
        .await;
    assert_eq!(result.err(), Some("cancelled"));
    assert!(timeout(Duration::from_millis(40), server.accept())
        .await
        .is_err());
}

#[tokio::test]
async fn cancellation_stops_stream_and_releases_only_that_id() {
    let state = Requests::default();
    let (server, request) = local().await;
    let interrupt = async {
        let (mut stream, _) = receive(&server).await;
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nx")
            .await
            .unwrap();
        assert_eq!(state.register("local-test").err(), Some("busy"));
        assert!(!state.cancel("another"));
        assert!(state.cancel("local-test"));
        assert!(!state.cancel("local-test"));
        stream
    };
    let (result, _stream) = tokio::join!(state.run(request, None, unexpected_dialog), interrupt);
    assert_eq!(result.err(), Some("cancelled"));
    assert!(state.register("local-test").is_ok());
}

#[tokio::test]
async fn timeout_during_body_does_not_expose_request_details() {
    let state = Requests::default();
    let (server, mut request) = local().await;
    request.url.push_str("&token=hidden");
    request.timeout_ms = 300;
    let stall = async {
        let (mut stream, _) = receive(&server).await;
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nx")
            .await
            .unwrap();
        stream
    };
    let (result, _stream) = tokio::join!(state.run(request, None, unexpected_dialog), stall);
    assert_eq!(result.err(), Some("timeout"));
    assert!(state.active.lock().unwrap().is_empty());
}

#[tokio::test]
async fn rejects_large_declared_and_chunked_responses() {
    let state = Requests::default();
    let oversized = MAX_RESPONSE + 1;
    let declared = format!("HTTP/1.1 200 OK\r\nContent-Length: {oversized}\r\n\r\n").into_bytes();
    let mut chunked =
        format!("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n{oversized:x}\r\n")
            .into_bytes();
    chunked.resize(chunked.len() + oversized, b'a');
    chunked.extend_from_slice(b"\r\n0\r\n\r\n");
    for response in [declared, chunked] {
        let (server, request) = local().await;
        let (_, result) = tokio::join!(
            reply(server, &response),
            state.run(request, None, unexpected_dialog)
        );
        assert_eq!(result.err(), Some("responseLimit"));
    }
}

#[test]
fn rejects_credentials_ambiguous_urls_and_other_schemes() {
    for raw in [
        "http://user:hidden@localhost/",
        "https://@localhost/",
        "http://:hidden@localhost/",
        "https://%61@localhost/",
        "file:///C:/windows",
        "data:text/plain,secret",
        "ftp://localhost/",
        "javascript:alert(1)",
        "http:/localhost",
        "http:///localhost",
        "http://localhost\\@evil/",
        "https://localhost/#fragment",
        "https://localhost/\nsecret",
        "http:localhost/a://path",
    ] {
        assert_eq!(address(raw).err(), Some("invalidUrl"));
    }
    assert!(address("HTTPS://[::1]:8080/a@b?a=b@c").is_ok());
    assert!(address(&format!("http://localhost/{}", "a".repeat(MAX_URL))).is_err());
}

#[test]
fn rejects_unsafe_methods_headers_and_large_inputs() {
    let mut request = input("http://localhost");
    request.method = "CONNECT".into();
    assert_eq!(prepare(&request).err(), Some("invalidMethod"));
    request.method = "PATCH".into();
    for key in [
        "Host",
        "Content-Length",
        "Proxy-Authorization",
        "Connection",
        "Transfer-Encoding",
    ] {
        request.headers = vec![(key.into(), "anything".into())];
        assert_eq!(prepare(&request).err(), Some("reservedHeader"));
    }
    request.headers = vec![("X-Test".into(), "a".into()), ("x-test".into(), "b".into())];
    assert_eq!(prepare(&request).err(), Some("reservedHeader"));
    request.headers = vec![("Authorization".into(), "hidden\r\nHost: elsewhere".into())];
    assert_eq!(prepare(&request).err(), Some("invalidHeader"));
    request.headers = vec![("X-Test".into(), "a".repeat(MAX_HEADER_BYTES))];
    assert_eq!(prepare(&request).err(), Some("headerLimit"));
    request.headers.clear();
    request.body = Some("a".repeat(MAX_BODY + 1));
    assert_eq!(prepare(&request).err(), Some("bodyLimit"));
    request.timeout_ms = 0;
    assert_eq!(prepare(&request).err(), Some("invalidTimeout"));
}
