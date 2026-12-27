use super::*;
use crate::http_client::{tests::*, Requests};
use crate::storage::{open, save};
use serde_json::json;
use std::path::Path;

fn config(project: Uuid, base: &str, token: &str) -> ProfileInput {
    serde_json::from_value(json!({
        "projectId": project, "environment":"Local", "baseUrl":base, "token":token,
        "headers":[
            {"name":"X-Api-Key","enabled":true,"value":"private-header-fixture"},
            {"name":"X-Disabled","enabled":false,"value":"skipped"},
            {"name":"X-Mode","enabled":true,"value":"default"}
        ]
    }))
    .unwrap()
}

fn commit(root: &Path, vault: &Vault, profile: &ProfileInfo) {
    let payload = json!({"projects":[{"httpProfiles":{"Local":profile}}]}).to_string();
    assert!(!payload.contains("private-header-fixture"));
    assert!(!payload.contains("value"));
    save(&open(root.to_owned()).unwrap(), &payload, vault).unwrap();
}

#[tokio::test]
async fn sends_only_matching_credentials_and_scrubs_echoes() {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().to_owned();
    let vault = Vault::default();
    let project = Uuid::new_v4();
    let (server, mut request) = local().await;
    let secret = Uuid::new_v4().to_string();
    let base = request.url.split('?').next().unwrap();
    let profile = stage(root.clone(), &vault, config(project, base, &secret)).unwrap();
    assert!(!serde_json::to_string(&profile).unwrap().contains(&secret));
    assert!(read_http_profile(root.clone(), profile.id).is_err());
    commit(&root, &vault, &profile);
    let db = std::fs::read(root.join("dockyard.sqlite3")).unwrap();
    assert!(!db
        .windows(secret.len())
        .any(|part| part == secret.as_bytes()));
    request.project_id = Some(project);
    request.profile_id = Some(profile.id);
    request.headers.push(("x-mode".into(), "override".into()));
    let echo = format!("HTTP/1.1 401 Unauthorized\r\nX-Echo: {secret}\r\nConnection: close\r\n\r\n{{\"message\":\"expired\",\"echo\":\"{secret}\",\"private\":\"private-header-fixture\"}}");
    let state = Requests::default();
    let (wire, result) = tokio::join!(
        reply(server, echo.as_bytes()),
        state.run(request, Some(root), unexpected_dialog)
    );
    assert!(wire
        .to_ascii_lowercase()
        .contains(&format!("authorization: bearer {secret}")));
    assert!(wire
        .to_ascii_lowercase()
        .contains("x-api-key: private-header-fixture"));
    assert!(!wire.contains("skipped") && !wire.contains("default") && wire.contains("override"));
    let result = result.unwrap();
    assert_eq!(result.status, 401);
    let serialized = serde_json::to_string(&result).unwrap();
    assert!(serialized.contains("expired"));
    assert!(!serialized.contains(&secret) && !serialized.contains("private-header-fixture"));
}

#[test]
fn rotation_reuse_and_forgetting_are_atomic_and_scoped() {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().to_owned();
    let vault = Vault::default();
    let project = Uuid::new_v4();
    let base = "https://example.test:443/v1";
    let original = stage(root.clone(), &vault, config(project, base, "first")).unwrap();
    commit(&root, &vault, &original);
    let read = |id| load(root.clone(), id, project, Environment::Local);
    for (other, env) in [
        (project, Environment::Production),
        (Uuid::new_v4(), Environment::Local),
    ] {
        assert_eq!(
            load(root.clone(), original.id, other, env).err(),
            Some("profileScope")
        );
    }
    for target in [
        "http://example.test",
        "https://other.test",
        "https://example.test:444",
    ] {
        let request = &mut Request::new(Method::GET, address(target).unwrap());
        assert_eq!(
            read(original.id).unwrap().apply(request),
            Err("profileScope")
        );
        assert!(request.headers().is_empty());
        let mut changed = config(project, target, "");
        changed.previous_id = Some(original.id);
        changed.token = None;
        assert_eq!(
            stage(root.clone(), &vault, changed).err(),
            Some("profileScope")
        );
    }
    let mut updated = config(project, "https://example.test/v2", "second");
    updated.previous_id = Some(original.id);
    updated.headers[0].value = None;
    let second = stage(root.clone(), &vault, updated).unwrap();
    let db = open(root.clone()).unwrap();
    db.execute_batch("CREATE TRIGGER fail BEFORE INSERT ON http_profiles BEGIN SELECT RAISE(ABORT, 'fail'); END;").unwrap();
    let payload = json!({"projects":[{"httpProfiles":{"Local":second}}]}).to_string();
    assert!(save(&db, &payload, &vault).is_err());
    assert!(read(original.id).unwrap().token.ends_with("first"));
    assert!(read(second.id).is_err());
    db.execute_batch("DROP TRIGGER fail").unwrap();
    commit(&root, &vault, &second);
    assert!(read(original.id).is_err());
    let stored = read(second.id).unwrap();
    assert!(stored.token.ends_with("second"));
    assert_eq!(stored.headers[0].2, "private-header-fixture");
    let mut clear = config(project, base, "");
    clear.previous_id = Some(second.id);
    let no_token = stage(root.clone(), &vault, clear).unwrap();
    commit(&root, &vault, &no_token);
    assert!(!no_token.has_token);
    assert!(read(no_token.id).unwrap().token.is_empty());
    save(&db, r#"{"projects":[]}"#, &vault).unwrap();
    assert!(read(no_token.id).is_err());
}

#[test]
fn repeated_echoes_cannot_expand_past_the_response_limit() {
    let mut text = "test".repeat(MAX_RESPONSE / 4);
    mask(&mut text, "test", "••••••");
    assert_eq!(text, "••••••");
}

#[test]
fn inherited_headers_still_require_confirmation_and_count_toward_limits() {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().to_owned();
    let project = Uuid::new_v4();
    let vault = Vault::default();
    let base = "http://localhost";
    let mut input = config(project, base, "test");
    input.headers[0].name = "X-HTTP-Method-Override".into();
    input.headers[0].value = Some("DELETE".into());
    let info = stage(root.clone(), &vault, input).unwrap();
    commit(&root, &vault, &info);
    let profile = load(root, info.id, project, Environment::Local).unwrap();
    let mut request = Request::new(Method::GET, address(base).unwrap());
    profile.apply(&mut request).unwrap();
    assert!(crate::http_client::confirmation(&request, &Environment::Local).is_some());
    let mut full = Request::new(Method::GET, address(base).unwrap());
    for index in 0..MAX_HEADERS {
        let key = format!("X-Fixture-{index}");
        append_headers(&mut full, std::iter::once((key.as_str(), "a"))).unwrap();
    }
    assert_eq!(profile.apply(&mut full), Err("headerLimit"));
}

#[test]
fn validates_all_fields_including_disabled_headers() {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().to_owned();
    let project = Uuid::new_v4();
    let vault = Vault::default();
    let base = "http://localhost";
    let check = |input| stage(root.clone(), &vault, input).err();
    assert_eq!(
        check(config(project, "https://example.test/?q=1", "")),
        Some("profileInvalid")
    );
    assert_eq!(
        check(config(project, base, "bad\r\nheader")),
        Some("invalidHeader")
    );
    for name in ["host", "X-Mode", "AUTHORIZATION"] {
        let mut input = config(project, base, "token");
        input.headers[1].name = name.into();
        assert_eq!(check(input), Some("reservedHeader"));
    }
    let mut input = config(project, base, "");
    input.headers[0].value = Some("a".repeat(MAX_HEADER_BYTES));
    assert_eq!(check(input), Some("headerLimit"));
}
