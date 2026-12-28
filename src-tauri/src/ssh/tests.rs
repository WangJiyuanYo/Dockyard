use super::*;
use zeroize::Zeroizing;

fn request() -> Request {
    Request {
        id: Uuid::new_v4(),
        host: "App-01.LAN".into(),
        port: 22,
        user: "ops".into(),
        auth: Auth::Password,
        key_path: String::new(),
        key_content: String::new(),
        credential: None,
        secret: Uuid::new_v4().to_string(),
    }
}

#[test]
fn endpoint_is_scoped_by_host_and_port() {
    assert_eq!(endpoint("App-01.LAN", 2222).unwrap().1, "app-01.lan:2222");
    assert_eq!(
        endpoint("[::1]", 22).unwrap(),
        ("::1".into(), "[::1]:22".into())
    );
    assert_eq!(endpoint("::1", 22), endpoint("[0:0::1]", 22));
    assert_ne!(endpoint("app", 22), endpoint("app", 23));
    assert!(endpoint("app", 0).is_err());
    for host in [
        "",
        ".local",
        "http://app",
        "user@host",
        "app\naddr",
        "server:22",
        "-o",
        "a..b",
        "a b",
    ] {
        assert!(endpoint(host, 22).is_err());
    }
}

#[test]
fn only_named_fields_and_supported_methods_reach_transport() {
    let mut value = serde_json::json!({
        "id": Uuid::new_v4(), "user":"ops", "host":"localhost", "port":22,
        "auth":"key", "secret":"", "keyPath":"test"
    });
    assert!(serde_json::from_value::<Request>(value.clone()).is_ok());
    value["command"] = "false".into();
    assert!(serde_json::from_value::<Request>(value.clone()).is_err());
    value.as_object_mut().unwrap().remove("command");
    value["auth"] = "other".into();
    assert!(serde_json::from_value::<Request>(value).is_err());
}

#[test]
fn stored_credentials_cannot_mix_with_new_secrets_or_invalid_scopes() {
    let mut input = request();
    let mut options = serde_json::json!({
        "projectId": null, "environment":"Local", "serverId":Uuid::new_v4(), "reuse":Uuid::new_v4()
    });
    input.credential = Some(serde_json::from_value(options.clone()).unwrap());
    assert!(input.validate().is_err());
    input.secret.clear();
    assert!(input.validate().is_ok());
    input.key_content = "invalid".into();
    assert!(input.validate().is_err());
    input.key_content.clear();
    options["environment"] = "Production".into();
    input.credential = Some(serde_json::from_value(options.clone()).unwrap());
    assert!(input.validate().is_err());
    options["projectId"] = Uuid::nil().to_string().into();
    input.credential = Some(serde_json::from_value(options.clone()).unwrap());
    assert!(input.validate().is_err());
    options["expose"] = true.into();
    assert!(serde_json::from_value::<credentials::Access>(options).is_err());
}

#[cfg(windows)]
#[test]
fn stored_credentials_require_matching_scope_identity_and_trusted_fingerprint() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path();
    let mut input = request();
    let mut options = serde_json::json!({
        "projectId":Uuid::new_v4(), "environment":"Local", "serverId":Uuid::new_v4()
    });
    input.credential = Some(serde_json::from_value(options.clone()).unwrap());
    input.validate().unwrap();
    let (id, encrypted) = credentials::prepare(path, &mut input, "verified", false)
        .unwrap()
        .unwrap();
    assert!(!encrypted
        .windows(input.secret.len())
        .any(|bytes| bytes == input.secret.as_bytes()));
    assert!(crate::storage::read_credential(path.to_owned(), id).is_err());
    let db = rusqlite::Connection::open(path.join("dockyard.sqlite3")).unwrap();
    db.execute(
        "INSERT INTO ssh_credentials VALUES(?1,?2)",
        rusqlite::params![id.to_string(), encrypted],
    )
    .unwrap();
    options["reuse"] = id.to_string().into();
    let restore = |scope: &serde_json::Value| {
        let mut candidate = request();
        candidate.secret.clear();
        candidate.credential = Some(serde_json::from_value(scope.clone()).unwrap());
        candidate.validate().unwrap();
        candidate
    };
    let mut good = restore(&options);
    assert!(credentials::prepare(path, &mut good, "verified", true)
        .unwrap()
        .is_none());
    assert!(good.secret == input.secret);
    for field in ["projectId", "environment", "serverId"] {
        let mut scope = options.clone();
        scope[field] = if field == "environment" {
            "Dev".into()
        } else {
            Uuid::new_v4().to_string().into()
        };
        let mut other = restore(&scope);
        assert!(credentials::prepare(path, &mut other, "verified", true).is_err());
        assert!(other.secret.is_empty());
    }
    for field in ["host", "port", "user", "auth", "path", "pin", "unknown"] {
        let mut other = restore(&options);
        match field {
            "host" => other.host = "another.lan".into(),
            "port" => other.port = 23,
            "user" => other.user = "another".into(),
            "auth" => other.auth = Auth::Inline,
            "path" => other.key_path = "other".into(),
            _ => {}
        }
        let pin = if field == "pin" { "new" } else { "verified" };
        assert!(credentials::prepare(path, &mut other, pin, field != "unknown").is_err());
        assert!(other.secret.is_empty());
    }
    db.execute("UPDATE ssh_credentials SET payload=x'01'", [])
        .unwrap();
    let mut damaged = restore(&options);
    assert!(credentials::prepare(path, &mut damaged, "verified", true).is_err());
    assert!(damaged.secret.is_empty());
}

#[test]
fn credentials_and_dialog_fields_are_validated() {
    let mut input = request();
    input.key_path = "unused".into();
    assert_eq!(input.validate().unwrap(), "app-01.lan:22");
    assert!(input.key_path.is_empty());
    input.user = "bad\u{202e}display".into();
    assert!(input.validate().is_err());
    input.user = "ops".into();
    input.secret.clear();
    assert!(input.validate().is_err());
    input.auth = Auth::Key;
    assert!(input.validate().is_err());
    input.key_path = std::env::temp_dir().join("local-key").display().to_string();
    assert!(input.validate().is_ok());
    input.secret = "x".repeat(4097);
    assert!(input.validate().is_err());
}

#[test]
fn pasted_key_is_scoped_to_one_auth_method() {
    let mut input = request();
    input.secret = "-----BEGIN OPENSSH PRIVATE KEY-----".into();
    assert!(input.validate().is_err());
    input.secret = Uuid::new_v4().to_string();
    input.key_content =
        " \u{feff}-----BEGIN OPENSSH PRIVATE KEY-----\r\nYQ==\r\n-----END OPENSSH PRIVATE KEY-----\r\n".into();
    assert!(input.validate().is_err());
    input.auth = Auth::Key;
    input.key_path = std::env::temp_dir().join("local-key").display().to_string();
    assert!(input.validate().is_err());
    input.auth = Auth::Inline;
    assert!(input.validate().is_err());
    input.key_path.clear();
    assert!(input.validate().is_ok());
    input.secret.clear();
    assert!(input.validate().is_ok());
}

#[test]
fn pasted_key_rejects_incomplete_public_mixed_and_oversized_inputs() {
    let mut input = request();
    input.auth = Auth::Inline;
    let block = "-----BEGIN PRIVATE KEY-----\nYQ==\n-----END PRIVATE KEY-----";
    for invalid in [
        String::new(),
        "ssh-ed25519 AAAA".into(),
        "C:/keys/id".into(),
        block.replace("YQ==", " "),
        block.replace("YQ==", "\0"),
        block.replace("END PRIVATE", "END EC PRIVATE"),
        block.replace("PRIVATE", "PUBLIC"),
        format!("{block}\n{block}"),
        block.replace("YQ==", &"a".repeat(128 * 1024)),
    ] {
        input.key_content = invalid;
        assert!(input.validate().is_err());
    }
}

#[test]
fn pasted_key_parse_failure_does_not_echo_secrets() {
    let marker = Uuid::new_v4().to_string();
    let content =
        format!("-----BEGIN RSA PRIVATE KEY-----\n{marker}\n-----END RSA PRIVATE KEY-----");
    let secret = Uuid::new_v4().to_string();
    trust::validate_inline_key(&content).unwrap();
    let error =
        trust::decode_key(Zeroizing::new(content), Zeroizing::new(secret.clone())).unwrap_err();
    assert!(error.contains("无法解锁私钥"));
    assert!(!error.contains(&marker));
    assert!(!error.contains(&secret));
}

#[test]
fn invalid_keys_do_not_leak_contents_or_passphrases() {
    let file = tempfile::NamedTempFile::new().unwrap();
    let data = Uuid::new_v4().to_string();
    let secret = Uuid::new_v4().to_string();
    let path = file.path().to_str().unwrap();
    for content in [data.clone(), data.repeat(5000)] {
        std::fs::write(path, content).unwrap();
        let error = trust::read_key(path, Zeroizing::new(secret.clone())).unwrap_err();
        assert!(!error.contains(&data));
        assert!(!error.contains(&secret));
        assert!(!error.contains(path));
    }
}

#[cfg(windows)]
#[test]
fn key_files_must_be_absolute_local_paths() {
    for name in [
        r"..\id",
        r"\\server\share\id",
        r"\\.\pipe\key",
        r"C:\key:alt",
        "C:\\key\nname",
    ] {
        assert!(trust::validate_key_path(name).is_err());
    }
    assert!(trust::validate_key_path(r"D:\个人目录\ssh key").is_ok());
}

#[cfg(windows)]
#[test]
fn encrypted_pins_are_durable_and_cannot_be_overwritten_silently() {
    let dir = tempfile::tempdir().unwrap();
    let load = || trust::Pins::load(dir.path().to_owned());
    let label = "dev-test-pin.lan:2222";
    let fingerprint = "SHA256:original";
    let mut pins = load().unwrap();
    assert!(!pins.known(label, fingerprint).unwrap());
    pins.remember(label.into(), fingerprint.into()).unwrap();
    let mut saved = load().unwrap();
    assert!(saved.known(label, fingerprint).unwrap());
    assert!(!saved.known("dev-test-pin.lan:22", fingerprint).unwrap());
    assert!(saved.known(label, "changed").is_err());
    assert!(saved.remember(label.into(), "changed".into()).is_err());
    assert!(load().unwrap().known(label, fingerprint).unwrap());
    let file = dir.path().join("ssh-hosts.bin");
    let payload = std::fs::read(&file).unwrap();
    for text in [label, fingerprint] {
        assert!(!payload
            .windows(text.len())
            .any(|part| part == text.as_bytes()));
    }
    std::fs::write(file, b"invalid").unwrap();
    assert!(load().is_err());
}

#[test]
fn each_connection_has_an_independent_lifetime_and_endpoint() {
    let ssh = Ssh::default();
    let first = Uuid::new_v4();
    let second = Uuid::new_v4();
    let stopped = ssh.reserve(first, "first:22".into()).unwrap();
    assert!(ssh.live(first).is_none());
    assert!(ssh.reserve(first, "second:22".into()).is_err());
    let active = ssh.reserve(second, "second:22".into()).unwrap();
    assert!(ssh.uses_endpoint("first:22").unwrap());
    assert!(ssh.uses_endpoint("second:22").unwrap());
    assert!(!ssh.uses_endpoint("elsewhere:22").unwrap());
    let (tx, rx) = mpsc::channel(1);
    let session = Arc::new(Session::new(
        "second:22".into(),
        "ops".into(),
        active.clone(),
        tx,
    ));
    ssh.sessions
        .lock()
        .unwrap()
        .get_mut(&second)
        .unwrap()
        .session = Some(session);
    ssh.disconnect(first);
    assert!(stopped.is_cancelled());
    assert!(!active.is_cancelled());
    assert!(ssh.live(first).is_none());
    assert!(!ssh.uses_endpoint("first:22").unwrap());
    assert!(ssh.live(second).is_some());
    assert!(ssh.shared(second).is_err());
    drop(rx);
    assert!(ssh.live(second).is_none());
    ssh.clear();
    assert!(active.is_cancelled());
}

#[test]
fn session_limit_prunes_expired_slots_and_clear_stops_all() {
    let ssh = Ssh::default();
    let mut slots: Vec<_> = (0..MAX_SESSIONS)
        .map(|_| ssh.reserve(Uuid::new_v4(), "app:22".into()).unwrap())
        .collect();
    assert!(ssh.reserve(Uuid::new_v4(), "app:22".into()).is_err());
    slots[0].cancel();
    slots.push(ssh.reserve(Uuid::new_v4(), "app:22".into()).unwrap());
    ssh.clear();
    assert!(slots.iter().all(CancellationToken::is_cancelled));
    assert!(!ssh.uses_endpoint("app:22").unwrap());
}

#[tokio::test]
async fn snapshot_is_single_flight_preserves_success_and_expires_on_disconnect() {
    let ssh = Ssh::default();
    let id = Uuid::new_v4();
    let stop = ssh.reserve(id, "app:22".into()).unwrap();
    let (sender, mut rx) = mpsc::channel(1);
    let session = Arc::new(Session::new("app:22".into(), "ops".into(), stop, sender));
    ssh.sessions.lock().unwrap().get_mut(&id).unwrap().session = Some(session.clone());
    assert!(ssh.shared(id).is_err());
    let (first, ()) = tokio::join!(session.refresh(), async {
        let reply = rx.recv().await.unwrap();
        assert_eq!(session.refresh().await.err().unwrap(), BUSY);
        reply.send(Ok(Inventory::default())).unwrap();
    });
    let snapshot = first.unwrap();
    assert!(snapshot.collected_at > 0);
    assert!(ssh.shared(id).is_ok());
    let (failed, ()) = tokio::join!(session.refresh(), async {
        rx.recv()
            .await
            .unwrap()
            .send(Err("invalid".into()))
            .unwrap();
    });
    assert!(failed.is_err());
    assert!(Arc::ptr_eq(&session.latest().unwrap().data, &snapshot.data));
    let (cancelled, ()) = tokio::join!(session.refresh(), async {
        let mut reply = rx.recv().await.unwrap();
        ssh.disconnect(id);
        reply.closed().await;
    });
    assert!(cancelled.is_err());
    assert!(session.latest().is_err());
    assert!(ssh.shared(id).is_err());
    ssh.reserve(id, "app:22".into()).unwrap();
    assert!(!session.active());
}
