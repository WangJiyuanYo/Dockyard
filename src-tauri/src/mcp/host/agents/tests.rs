use super::*;
use crate::mcp::host::{kubernetes, requests};
use reqwest::{Client, StatusCode};
use serde_json::{json, Value};
use std::{fs, net::TcpListener, path::Path, sync::Arc, time::Duration};

fn project(id: Uuid, path: &Path) -> Project {
    serde_json::from_value(json!({
        "id":id,"name":"Example","path":dunce::canonicalize(path).unwrap(),
        "env":"Test","stack":["Rust"]
    }))
    .unwrap()
}

fn config(id: Uuid, port: u16) -> Value {
    json!({"id":null,"name":"Local","port":port,"projectIds":[id],"ports":false,"enabled":true})
}

#[test]
fn tray_reads_only_project_metadata_and_honors_path_grants() {
    let root = tempfile::tempdir().unwrap();
    let (directory, saved) = setup(root.path(), 18643);
    let grant = saved.projects[0].clone();
    let access = Access::new(saved.projects.clone(), directory.clone());
    let mut data = json!({
        "version":1, "current":grant.id,
        "projects":[{"id":grant.id,"name":"Dockyard","path":grant.path,"env":"Test",
            "stack":["Rust"],"variables":{"Test":{"PRIVATE":"fixture"}},"httpProfiles":{},
            "work":{"task":"private task"}}]
    });
    directory.restore(&data.to_string()).unwrap();
    assert_eq!(access.current().unwrap(), grant.id);
    let visible = access.list().unwrap().structured_content.unwrap();
    assert_eq!(visible["projects"][0]["name"], "Dockyard");
    assert!(!visible.to_string().contains("private"));
    data["projects"][0]["path"] = json!("another");
    directory.restore(&data.to_string()).unwrap();
    assert!(access.current().is_err());
    data["version"] = json!(2);
    assert!(directory.restore(&data.to_string()).is_err());
}

fn setup(path: &Path, port: u16) -> (Directory, Saved) {
    let id = Uuid::new_v4();
    let directory = Directory::default();
    directory
        .replace(Some(id), vec![project(id, path)])
        .unwrap();
    let settings = Saved::prepare(
        serde_json::from_value(config(id, port)).unwrap(),
        &directory,
        None,
    )
    .unwrap();
    (directory, settings)
}

#[test]
fn direct_grants_are_isolated_and_revoked_on_scope_change() {
    let root = tempfile::tempdir().unwrap();
    let (directory, saved) = setup(root.path(), 18643);
    let id = saved.projects[0].id;
    let first = Access::new(saved.projects.clone(), directory.clone());
    let second = Access::new(saved.projects.clone(), directory.clone());
    let scope = Uuid::new_v4();
    let tools = || vec![catalog::Entry::port()];
    assert!(first.reserve(scope, Uuid::new_v4(), "Test").is_err());
    assert!(first.reserve(scope, id, "Production").is_err());
    let pending = first.reserve(scope, id, "Test").unwrap();
    assert!(first.linked().is_none());
    assert!(first.reserve(Uuid::new_v4(), id, "Test").is_err());
    first.revoke(Uuid::new_v4());
    assert!(!pending.is_cancelled());
    first.authorize(scope, tools()).unwrap();
    assert!(first.linked().is_some());
    assert!(second.linked().is_none());
    directory
        .replace(Some(id), vec![project(id, root.path())])
        .unwrap();
    assert!(!pending.is_cancelled());
    directory
        .replace(None, vec![project(id, root.path())])
        .unwrap();
    assert!(pending.is_cancelled());
    assert!(first.linked().is_none());
    assert!(first.authorize(scope, tools()).is_err());
    directory
        .replace(Some(id), vec![project(id, root.path())])
        .unwrap();
    let replacement = Uuid::new_v4();
    let pending = first.reserve(replacement, id, "Test").unwrap();
    first.revoke(scope);
    assert!(!pending.is_cancelled());
    first.revoke(replacement);
    assert!(pending.is_cancelled());
    assert!(first.authorize(replacement, tools()).is_err());
}

#[test]
fn rejects_unscoped_spoofed_and_duplicate_grants() {
    let root = tempfile::tempdir().unwrap();
    let (directory, saved) = setup(root.path(), 18643);
    let id = saved.projects[0].id;
    for (key, value) in [
        ("name", json!("a\u{202e}b")),
        ("name", json!(" ")),
        ("port", json!(0)),
        ("port", json!(1023)),
        ("projectIds", json!([])),
        ("projectIds", json!([id, id])),
        ("projectIds", json!([Uuid::new_v4()])),
        ("token", json!("wrong")),
        ("host", json!("0.0.0.0")),
    ] {
        let mut input = config(id, 18643);
        input[key] = value;
        if let Ok(parsed) = serde_json::from_value(input) {
            assert!(Saved::prepare(parsed, &directory, None).is_err());
        }
    }
    assert!(store::validate(&[saved.clone(), saved.clone()]).is_err());
    let prompt = saved.prompt(&directory).unwrap();
    assert!(prompt.contains("Agent  Local\n仅本机  127.0.0.1:18643\n"));
    assert!(!prompt.contains(&saved.token));
}

#[tokio::test]
async fn project_list_and_summary_respect_switches_removal_and_path_identity() {
    let root = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let (directory, saved) = setup(root.path(), 18643);
    let id = saved.projects[0].id;
    let denied = Uuid::new_v4();
    let access = Access::new(saved.projects.clone(), directory.clone());
    let query = |value: Value| access.summary(value.as_object().unwrap().clone());
    let response = query(json!({})).await.unwrap().structured_content.unwrap();
    assert_eq!(
        response,
        json!({"name":"Example","env":"Test","stack":["Rust"],"branch":"","commit":"","changes":0})
    );
    directory
        .replace(
            Some(denied),
            vec![project(id, root.path()), project(denied, other.path())],
        )
        .unwrap();
    assert!(access.current().is_err());
    let response = access.list().unwrap().structured_content.unwrap();
    assert_eq!(
        response,
        json!({"projects":[{"id":id,"name":"Example","env":"Test","active":false}]})
    );
    assert!(query(json!({"projectId":id})).await.is_ok());
    for invalid in [
        json!({}),
        json!({"projectId":null}),
        json!({"projectId":denied}),
        json!({"projectId":id,"path":"."}),
        json!({"projectId":"string"}),
    ] {
        assert!(query(invalid).await.is_err());
    }
    directory.replace(None, vec![]).unwrap();
    assert!(query(json!({"projectId":id})).await.is_err());
    directory
        .replace(Some(id), vec![project(id, other.path())])
        .unwrap();
    assert!(query(json!({})).await.is_err());
    assert_eq!(
        access.list().unwrap().structured_content.unwrap()["projects"],
        json!([])
    );
}

#[cfg(windows)]
#[test]
fn protected_store_hides_name_path_token_and_fails_closed_on_corruption() {
    let root = tempfile::tempdir().unwrap();
    let (_, saved) = setup(root.path(), 18643);
    assert!(store::load(root.path()).unwrap().is_empty());
    store::save(root.path(), std::slice::from_ref(&saved)).unwrap();
    let file = root.path().join("mcp-agents.bin");
    let mut bytes = fs::read(&file).unwrap();
    for needle in [&saved.token, &saved.projects[0].path, &saved.name] {
        assert!(!bytes
            .windows(needle.len())
            .any(|chunk| chunk == needle.as_bytes()));
    }
    assert!(store::load(root.path()).unwrap()[0].token == saved.token);
    bytes.truncate(bytes.len() / 2);
    fs::write(&file, &bytes).unwrap();
    assert!(store::load(root.path()).is_err());
    assert_eq!(fs::read(file).unwrap(), bytes);
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

async fn tools(port: u16, token: &str) -> (StatusCode, Value) {
    rpc(port, token, "tools/list", json!({})).await
}

async fn rpc(port: u16, token: &str, method: &str, params: Value) -> (StatusCode, Value) {
    let response = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap()
        .post(format!("http://127.0.0.1:{port}/mcp"))
        .header("accept", "application/json, text/event-stream")
        .bearer_auth(token)
        .json(&json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}))
        .send()
        .await
        .unwrap();
    (
        response.status(),
        response.json().await.unwrap_or(Value::Null),
    )
}

async fn restore(root: &Path, directory: &Directory) -> Registry {
    Registry::restore(
        root.to_owned(),
        directory.clone(),
        CancellationToken::new(),
        None,
    )
    .await
    .unwrap()
}

#[cfg(windows)]
#[tokio::test]
async fn restart_rotation_conflict_and_removal_are_isolated_per_agent() {
    let root = tempfile::tempdir().unwrap();
    let busy = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = busy.local_addr().unwrap().port();
    let (directory, mut first) = setup(root.path(), port);
    let mut second = first.clone();
    second.port = free_port();
    second.id = Uuid::new_v4();
    second.token = http::new_token();
    let mut registry = restore(root.path(), &directory).await;
    registry
        .apply(first.id, Some(first.clone()), None)
        .await
        .unwrap();
    registry
        .apply(second.id, Some(second.clone()), None)
        .await
        .unwrap();
    let status = json!(registry.find(first.id).unwrap().status());
    assert_eq!(status["running"], false);
    assert!(!status["error"].as_str().unwrap().is_empty());
    assert!(!status.to_string().contains(&first.token));
    assert_eq!(
        tools(second.port, &first.token).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(tools(second.port, &second.token).await.0, StatusCode::OK);
    drop(busy);
    drop(registry);
    let mut registry = restore(root.path(), &directory).await;
    assert_eq!(tools(port, &first.token).await.0, StatusCode::OK);
    let previous = first.token.clone();
    first.token = http::new_token();
    registry
        .apply(first.id, Some(first.clone()), None)
        .await
        .unwrap();
    assert_eq!(tools(port, &previous).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(tools(port, &first.token).await.0, StatusCode::OK);
    second.enabled = false;
    registry
        .apply(second.id, Some(second.clone()), None)
        .await
        .unwrap();
    registry.apply(first.id, None, None).await.unwrap();
    drop(registry);
    let registry = restore(root.path(), &directory).await;
    assert!(registry.find(first.id).is_err());
    assert!(registry.find(second.id).unwrap().access().is_err());
}

#[cfg(windows)]
#[tokio::test]
async fn linked_kube_and_http_catalog_excludes_port_and_expires_without_stopping_agent() {
    let root = tempfile::tempdir().unwrap();
    let port = free_port();
    let (directory, saved) = setup(root.path(), port);
    let mut registry = restore(root.path(), &directory).await;
    registry
        .apply(saved.id, Some(saved.clone()), None)
        .await
        .unwrap();
    let access = registry.find(saved.id).unwrap().access().unwrap();
    let fixture = crate::kube::tests::Fixture::new();
    let kube = fixture.connected().await;
    crate::kube::tests::verified(&kube, "dev", "team");
    let grant = serde_json::from_value(json!({"session":"session","context":"dev","namespace":"team","label":"QA","diagnostics":false,"clusterRead":false,"changes":false})).unwrap();
    let mut entries = kubernetes::entries(&kube, &[grant]).unwrap();
    let http = serde_json::from_value(json!({
        "name":"QA 健康检查", "method":"GET", "includeBody":false,
        "request":{
            "id":"check", "projectId":Uuid::new_v4(), "environment":"Test", "method":"GET",
            "url":"http://127.0.0.1:9000/health", "headers":[], "timeoutMs":5000
        }
    }))
    .unwrap();
    entries.extend(requests::entries(&[http]).unwrap());
    entries.push(catalog::Entry::port());
    let entries = Arc::new(entries);
    let parent = CancellationToken::new();
    let link = || Link {
        tools: entries.clone(),
        cancel: parent.child_token(),
    };
    access.bind(Some(link()));
    let response = tools(port, &saved.token).await.1.to_string();
    assert!(response.contains("dockyard_kube_targets"));
    assert!(response.contains("dockyard_http_requests") && response.contains("dockyard_http_call"));
    assert!(!response.contains("dockyard_port") && !response.contains("dockyard_kube_scale"));
    let context = || {
        rpc(
            port,
            &saved.token,
            "tools/call",
            json!({"name":"dockyard_context","arguments":{}}),
        )
    };
    let (_, response) = context().await;
    let data = &response["result"]["structuredContent"];
    assert_eq!(data["ports"], false);
    assert_eq!(data["kubernetes"][0]["id"], "k1");
    assert_eq!(
        data["http"],
        json!([{"target":"h1","name":"QA 健康检查","method":"GET","includeBody":false}])
    );
    assert!(!data.to_string().contains("9000"));
    let child = access.linked().unwrap().cancel;
    access.bind(None);
    assert!(child.is_cancelled() && !parent.is_cancelled());
    access.bind(Some(link()));
    parent.cancel();
    let response = tools(port, &saved.token).await.1.to_string();
    assert!(response.contains("dockyard_projects") && !response.contains("dockyard_kube"));
    assert!(!response.contains("dockyard_http"));
    let (_, response) = context().await;
    let data = response["result"]["structuredContent"].as_object().unwrap();
    assert_eq!(data.len(), 2);
    assert_eq!(data["projects"][0]["id"], json!(saved.projects[0].id));
}
