use super::*;

#[test]
fn queries_are_bounded_and_cannot_select_another_host_or_request_paths() {
    let parse = |input: Value| Query::parse(input.as_object().unwrap().clone());
    let defaults = parse(json!({})).unwrap();
    assert_eq!(defaults.limit, 30);
    assert_eq!(defaults.target, None);
    assert!(!defaults.refresh);
    assert!(parse(json!({
        "target":"s1", "query":"orders 运行中", "port":65535, "limit":100, "offset":4096, "refresh":true
    }))
    .is_ok());
    for input in [
        json!({"host":"localhost"}),
        json!({"target":"localhost"}),
        json!({"target":null}),
        json!({"command":"ls"}),
        json!({"paths":true}),
        json!({"session":Uuid::new_v4()}),
        json!({"query":"\u{202e}hidden"}),
        json!({"query":"x".repeat(129)}),
        json!({"query":"x\n"}),
        json!({"port":null}),
        json!({"port":0}),
        json!({"port":65536}),
        json!({"port":"80"}),
        json!({"limit":0}),
        json!({"limit":101}),
        json!({"offset":-1}),
        json!({"offset":4097}),
        json!({"refresh":1}),
    ] {
        assert!(parse(input).is_err());
    }
}

#[test]
fn sharing_requires_a_live_session_and_explicit_valid_permissions() {
    let ssh = Ssh::default();
    let session = Uuid::new_v4();
    for (java, paths, docker) in [
        (false, false, false),
        (false, true, false),
        (false, true, true),
        (true, true, true),
        (true, false, false),
        (false, false, true),
    ] {
        let grant = Grant {
            session,
            java,
            paths,
            docker,
        };
        let error = entries(&ssh, &[grant]).err().unwrap();
        assert_eq!(error.contains("请至少选择"), !java && (paths || !docker));
    }
    let mut grant = json!({"session":session,"java":true,"docker":false,"paths":false});
    assert!(serde_json::from_value::<Grant>(grant.clone()).is_ok());
    grant["user"] = json!("another");
    assert!(serde_json::from_value::<Grant>(grant).is_err());
}

#[tokio::test]
async fn stopping_a_share_keeps_ssh_and_closing_ssh_revokes_the_share() {
    let ssh = CancellationToken::new();
    let first = CancellationToken::new();
    let second = CancellationToken::new();
    super::super::revoke_on_close(ssh.clone(), first.clone());
    first.cancel();
    tokio::task::yield_now().await;
    assert!(!ssh.is_cancelled());
    super::super::revoke_on_close(ssh.clone(), second.clone());
    ssh.cancel();
    tokio::time::timeout(std::time::Duration::from_secs(1), second.cancelled())
        .await
        .unwrap();
}
