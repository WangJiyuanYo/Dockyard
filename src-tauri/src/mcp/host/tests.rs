use super::*;
use crate::kube::Kube;
use crate::mcp::{prepare, start as connect, Endpoint};
use crate::ssh::Ssh;
use reqwest::{Client, StatusCode};
use rmcp::model::CallToolRequestParams;
use serde_json::{json, Value};
use std::{collections::BTreeMap, net::UdpSocket, time::Duration};

fn workspace() -> Value {
    json!({"name":"private-demo","env":"Dev","stack":["Rust"],"branch":"main","commit":"123","changes":2})
}

async fn launch() -> Running {
    let options = serde_json::from_value::<Options>(json!({
        "port":0, "workspace":workspace(), "ports":true, "tools":[]
    }))
    .unwrap();
    let gateway = Gateway {
        agent: None,
        app: None,
        tools: Arc::new(
            catalog::prepare(&Hub::default(), &options, &Kube::default(), &Ssh::default())
                .await
                .unwrap(),
        ),
        workspace: Arc::new(RwLock::new(options.workspace)),
        cancel: CancellationToken::new(),
        calls: Default::default(),
        gate: Arc::new(tokio::sync::Semaphore::new(4)),
    };
    http::listen(gateway, 0).await.unwrap()
}

#[test]
fn summary_cannot_include_secrets_paths_notes_or_variables() {
    let mut value = workspace();
    for field in [
        "variables",
        "token",
        "notes",
        "path",
        "command",
        "files",
        "logs",
    ] {
        value[field] = json!("must not cross the boundary");
        assert!(serde_json::from_value::<Summary>(value.clone()).is_err());
        value.as_object_mut().unwrap().remove(field);
    }
    let parsed: Summary = serde_json::from_value(value.clone()).unwrap();
    assert!(parsed.valid());
    assert_eq!(json!(parsed), value);
}

#[test]
fn obsolete_scope_never_stops_a_new_session() {
    let host = Host::default();
    let first = Uuid::new_v4();
    let cancel = host.reserve(first).unwrap();
    assert!(host.reserve(Uuid::new_v4()).is_err());
    host.stop(first);
    assert!(cancel.is_cancelled());
    let second = host.reserve(Uuid::new_v4()).unwrap();
    host.stop(first);
    assert!(!second.is_cancelled());
    host.clear();
    assert!(second.is_cancelled());
}

#[tokio::test]
async fn refuses_untrusted_upstreams_empty_scopes_and_reserved_ports() {
    for input in [
        json!({"port":0,"ports":false,"tools":[]}),
        json!({"port":80,"ports":true,"tools":[]}),
        json!({"port":0,"ports":false,"tools":[{"session":"made-up","name":"echo"}]}),
        json!({"port":0,"ports":false,"tools":[],"kube":[{"session":"id","context":"c","namespace":"\n","label":"test","diagnostics":false,"clusterRead":false,"changes":false}]}),
    ] {
        let options = serde_json::from_value(input).unwrap();
        assert!(
            catalog::prepare(&Hub::default(), &options, &Kube::default(), &Ssh::default())
                .await
                .is_err()
        );
    }
    assert!(serde_json::from_value::<Options>(
        json!({"port":0,"host":"0.0.0.0","ports":true,"tools":[]})
    )
    .is_err());
}

#[tokio::test]
async fn rejects_missing_or_wrong_token_origin_and_unknown_host() {
    let running = launch().await;
    let client = Client::builder().no_proxy().build().unwrap();
    let send = || {
        client
            .post(&running.url)
            .header("accept", "application/json, text/event-stream")
            .header("content-type", "application/json")
            .body(r#"{"jsonrpc":"2.0","method":"tools/list","id":1}"#)
    };
    for (request, code) in [
        (send(), StatusCode::UNAUTHORIZED),
        (send().bearer_auth("invalid"), StatusCode::UNAUTHORIZED),
        (
            send()
                .bearer_auth(&running.token)
                .header("origin", "https://example.invalid"),
            StatusCode::FORBIDDEN,
        ),
        (
            send()
                .bearer_auth(&running.token)
                .header("host", "untrusted.invalid"),
            StatusCode::FORBIDDEN,
        ),
        (
            client
                .post(format!("{}?key=test", running.url))
                .bearer_auth(&running.token),
            StatusCode::FORBIDDEN,
        ),
    ] {
        assert_eq!(request.send().await.unwrap().status(), code);
    }
    assert!(running.published().calls.is_empty());
    running.gateway.cancel.cancel();
}

#[tokio::test]
async fn sdk_over_loopback_lists_only_granted_tools_and_queries_real_udp_binding() {
    let running = launch().await;
    let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
    let port = socket.local_addr().unwrap().port();
    let (endpoint, _, _) = prepare(Endpoint::Http {
        url: running.url.clone(),
        headers: BTreeMap::from([("Authorization".into(), format!("Bearer {}", running.token))]),
    })
    .unwrap();
    let mut service = tokio::time::timeout(Duration::from_secs(8), connect(endpoint))
        .await
        .unwrap()
        .unwrap();
    let peer = service.peer();
    let tools = peer.list_all_tools_with_max_pages(1).await.unwrap().items;
    assert_eq!(
        tools
            .iter()
            .map(|item| item.name.as_ref())
            .collect::<Vec<_>>(),
        ["dockyard_workspace", "dockyard_port"]
    );
    let result = peer
        .call_tool(CallToolRequestParams::new("dockyard_workspace"))
        .await
        .unwrap();
    assert_eq!(result.structured_content.unwrap(), workspace());
    let lookup = |arguments: Value| {
        CallToolRequestParams::new("dockyard_port")
            .with_arguments(arguments.as_object().unwrap().clone())
    };
    let response = peer.call_tool(lookup(json!({"port":port}))).await.unwrap();
    let result = response.structured_content.unwrap();
    assert!(result["owners"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["protocol"] == "UDP" && row["pid"] == std::process::id()));
    for invalid in [
        json!({"port":0}),
        json!({"port":port,"kill":true}),
        json!({"port":"80"}),
    ] {
        let response = peer.call_tool(lookup(invalid)).await.unwrap();
        assert_eq!(response.is_error, Some(true));
    }
    assert!(peer
        .call_tool(CallToolRequestParams::new("dockyard_kube_get"))
        .await
        .is_err());
    assert!(peer
        .call_tool(CallToolRequestParams::new("runner_start"))
        .await
        .is_err());
    let records = json!(running.published().calls);
    assert_eq!(records.as_array().unwrap().len(), 5);
    assert!(!records.to_string().contains("private-demo"));
    assert!(!records.to_string().contains(&running.token));
    running.gateway.cancel.cancel();
    let _ = service.close_with_timeout(Duration::from_secs(2)).await;
}
