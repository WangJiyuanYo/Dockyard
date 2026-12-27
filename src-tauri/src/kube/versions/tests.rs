use super::*;
use crate::kube::tests::{verified, Fixture};

#[test]
fn cancellation_and_reload_do_not_affect_newer_requests() {
    let kube = Kube::default();
    let old = kube.operation("id").unwrap();
    assert!(kube.operation("../bad").is_err());
    assert!(kube.operation("id").is_err());
    kube.clear();
    assert!(old.cancel.is_cancelled());
    let newer = kube.operation("id").unwrap();
    drop(old);
    assert!(!newer.cancel.is_cancelled());
    kube.cancel("id").unwrap();
    assert!(newer.cancel.is_cancelled());
    drop(newer);
    assert!(kube.registry.lock().unwrap().active.is_empty());
}

#[tokio::test]
async fn failed_matching_never_executes_an_unmatched_automatic_client() {
    let fixture = Fixture::new();
    let kube = fixture.connected().await;
    kube.registry
        .lock()
        .unwrap()
        .sessions
        .get_mut("session")
        .unwrap()
        .automatic = true;
    let cache = Cache::open(fixture.directory.path()).unwrap();
    assert!(kube.register("session", "prod", "work", "run").is_err());
    assert!(kube
        .match_context("session", "prod", "detect", &cache, &Reporter(None))
        .await
        .is_err());
    assert!(kube.shared_scope("session", "prod", "work").is_err());
    assert!(kube.register("session", "prod", "work", "run").is_err());
    assert!(kube.registry.lock().unwrap().active.is_empty());
}

#[tokio::test]
async fn manual_detection_failure_warns_and_scopes_to_selected_context() {
    let fixture = Fixture::new();
    let kube = fixture.connected().await;
    let cache = Cache::open(fixture.directory.path()).unwrap();
    let result = kube
        .match_context("session", "dev", "detect", &cache, &Reporter(None))
        .await
        .unwrap();
    assert!(result.compatible.is_none());
    assert!(result.warning.contains("兼容性未知"));
    let old = verified(&kube, "dev", "work").lifetime;
    assert!(kube.register("session", "prod", "work", "run").is_err());
    kube.match_context("session", "prod", "next", &cache, &Reporter(None))
        .await
        .unwrap();
    assert!(old.is_cancelled());
    assert!(kube.register("session", "prod", "work", "run").is_ok());
}

#[tokio::test]
async fn interrupted_switch_revokes_queries_and_sharing_until_a_fresh_match() {
    let fixture = Fixture::new();
    let kube = fixture.connected().await;
    let query = kube.register("session", "dev", "work", "query").unwrap();
    let share = verified(&kube, "dev", "work").lifetime;
    let (first, _) = kube.matching("session", "prod", "first").unwrap();
    assert!(query.cancel.is_cancelled());
    assert!(share.is_cancelled());
    let (next, _) = kube.matching("session", "dev", "next").unwrap();
    assert!(first.cancel.is_cancelled());
    drop(first);
    assert!(kube.register("session", "dev", "work", "run").is_err());
    kube.cancel("next").unwrap();
    assert!(next.cancel.is_cancelled());
    drop(next);
    for context in ["dev", "prod"] {
        assert!(kube.shared_scope("session", context, "work").is_err());
        assert!(kube.register("session", context, "work", "run").is_err());
    }
    let cache = Cache::open(fixture.directory.path()).unwrap();
    kube.match_context("session", "dev", "retry", &cache, &Reporter(None))
        .await
        .unwrap();
    assert!(kube.register("session", "dev", "work", "run").is_ok());
    assert!(share.is_cancelled());
}

#[tokio::test]
async fn changed_config_is_rejected_even_in_manual_mode() {
    let fixture = Fixture::new();
    let kube = fixture.connected().await;
    let cache = Cache::open(fixture.directory.path()).unwrap();
    std::fs::write(&fixture.config, "changed config").unwrap();
    let result = kube
        .match_context("session", "dev", "detect", &cache, &Reporter(None))
        .await;
    assert_eq!(result.unwrap_err(), crate::kube::files::CHANGED);
    assert!(kube.registry.lock().unwrap().sessions.is_empty());
}

#[tokio::test]
async fn installation_below_floor_never_starts_a_network_request() {
    let directory = tempfile::tempdir().unwrap();
    let cache = Cache::open(directory.path()).unwrap();
    let result = Kube::default()
        .obtain(&cache, Selection::Line(19), true, &Reporter(None))
        .await;
    assert_eq!(result.err().unwrap(), release::BELOW_FLOOR);
    assert!(cache.entries().unwrap().is_empty());
}

#[tokio::test]
#[ignore = "downloads the official Windows client in an isolated temporary directory"]
async fn official_client_download_checksum_self_report_and_cache() {
    let fixture = Fixture::new();
    let kube = Kube::default();
    let cache = Cache::open(fixture.directory.path()).unwrap();
    let report = Reporter(None);
    std::fs::write(
        &fixture.config,
        br#"{"apiVersion":"v1","kind":"Config","current-context":"qa","contexts":[{"name":"qa","context":{"cluster":"qa"}}],"clusters":[{"name":"qa","cluster":{"server":"http://127.0.0.1:1"}}],"users":[]}"#,
    )
    .unwrap();
    let requested = Selection::Line(23);
    let (client, source) = kube.obtain(&cache, requested, true, &report).await.unwrap();
    assert_eq!(source, "download");
    assert_eq!(client.info.version, "v1.23.17");
    let files = fixture
        .files()
        .await
        .with_binary(client.info.executable, client.digest)
        .await
        .unwrap();
    let output = crate::kube::process::inspect(&files, &["version", "--client", "-o", "json"])
        .await
        .unwrap();
    assert_eq!(crate::kube::config::version(&output).unwrap(), "v1.23.17");
    let (cached, source) = kube.obtain(&cache, requested, true, &report).await.unwrap();
    assert_eq!(source, "cache");
    assert_eq!(cached.digest, client.digest);
    let initial = kube
        .obtain(&cache, Selection::Stable, true, &report)
        .await
        .unwrap();
    assert_eq!(initial.1, "cache");
    let policy = Policy {
        initial: Some(initial),
        automatic: true,
        cache,
    };
    let connection = kube
        .connect(
            cached.info.executable,
            fixture.config.display().to_string(),
            "Local".into(),
            policy,
            |prompt| async move {
                assert!(prompt.message.contains("自动匹配已开启"));
                assert!(prompt.message.contains("dl.k8s.io"));
                Ok(())
            },
        )
        .await
        .unwrap();
    assert_eq!(connection.current, "qa");
    assert_eq!(connection.version, "v1.23.17");
    kube.disconnect(&connection.session).unwrap();
}
