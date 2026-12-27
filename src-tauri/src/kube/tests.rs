use super::*;
use serde_json::json;
use std::{fs, path::PathBuf};

fn args(input: &str) -> Vec<String> {
    Command::parse(input).unwrap().args
}

#[test]
fn resource_spellings_are_canonicalized() {
    for (short, singular, plural) in [
        ("po", "pod", "pods"),
        ("deploy", "deployment", "deployments"),
        ("svc", "service", "services"),
        ("ns", "namespace", "namespaces"),
        ("no", "node", "nodes"),
        ("ev", "event", "events"),
        ("sts", "statefulset", "statefulsets"),
        ("ds", "daemonset", "daemonsets"),
        ("rs", "replicaset", "replicasets"),
        ("job", "job", "jobs"),
        ("ing", "ingress", "ingresses"),
    ] {
        for value in [short, singular, plural] {
            assert_eq!(args(&format!("get {value}")), ["get", plural]);
            assert_eq!(
                args(&format!("kubectl get {value} app-1 -o wide")),
                ["get", plural, "app-1", "-o", "wide"]
            );
            assert_eq!(
                args(&format!("describe {value}/app-1")),
                ["describe", plural, "app-1"]
            );
        }
    }
    assert_eq!(
        args(" get  no/node.internal -o name  "),
        ["get", "nodes", "node.internal", "-o", "name"]
    );
    assert_eq!(args("describe po test"), ["describe", "pods", "test"]);
}

#[test]
fn logs_and_deployments_only_accept_defined_flags() {
    assert_eq!(args("logs pod-7"), ["logs", "pod-7"]);
    assert_eq!(
        args("logs pod-7 --timestamps -c app --tail=200 --previous"),
        [
            "logs",
            "pod-7",
            "--tail=200",
            "-c",
            "app",
            "--previous",
            "--timestamps"
        ]
    );
    let status = Command::parse("rollout status deploy/app --watch=false").unwrap();
    assert_eq!(
        status.args,
        ["rollout", "status", "deployment/app", "--watch=false"]
    );
    assert!(status.change.is_none());
    for input in [
        "kubectl rollout restart deployment/api",
        "scale deployment/api --replicas=0",
        "scale deploy/api --replicas=08",
    ] {
        assert!(Command::parse(input).unwrap().change.is_some());
    }
    assert_eq!(
        args("scale deploy/api --replicas=08"),
        ["scale", "deployment/api", "--replicas=8"]
    );
}

#[test]
fn rejects_injection_other_resources_and_incomplete_commands() {
    for input in [
        "",
        "kubectl",
        "get",
        "get secrets",
        "get secret/login",
        "get configmaps",
        "get all",
        "get pods,secret",
        "get pods/abc/secret",
        "get pods/../secret",
        "get pods foo bar",
        "get pods -o json",
        "get pods -o yaml",
        "get po -o wide -o name",
        "get pod --raw=/api/v1/secrets",
        "get pods --server=https://example.invalid",
        "get pods -A",
        "get pods -n other",
        "get pods --context=other",
        "get pods --as=admin",
        "get pods --kubeconfig=test",
        "get pods --token=anything",
        "kubectl --kuberc=file get pods",
        "get pods | more",
        "get pods;whoami",
        "get pods && echo test",
        "get pods $(whoami)",
        "get pods \r\n",
        "get pods\0",
        "get pods\t-o wide",
        "get pods --help",
        "get pods %TEMP%",
        "describe pods",
        "describe secrets pass",
        "describe pod/a -o wide",
        "describe pods app --show-events=false",
        "logs --help",
        "logs deployment/app",
        "logs pod -c --previous",
        "logs pod -c app -c other",
        "logs pod --previous --previous",
        "logs pod --timestamps=true",
        "logs pod --tail=-1",
        "logs pod --tail=1 --tail=2",
        "logs pod --tail=200 -f",
        "rollout status deployment/app",
        "rollout status deployment/app --watch=true",
        "rollout restart pod/app",
        "rollout restart deployment/app --dry-run=client",
        "scale deployment/app --replicas=-1",
        "scale deployment/app --replicas=2147483648",
        "scale deployment/app --replicas=2 --replicas=1",
        "scale deployment/--help --replicas=1",
        "exec pod -- whoami",
        "config use-context test",
        "plugin list",
        "proxy",
        "apply -f file",
        "kubectl kubectl get pods",
        "KUBECONFIG=file kubectl get pods",
    ] {
        assert!(Command::parse(input).is_err(), "{input:?}");
    }
}

#[test]
fn ipc_exposes_only_client_version_and_context_metadata() {
    let version = config::version(
        br#"{"clientVersion":{"gitVersion":"v1.38.0","gitCommit":"hidden"},"serverVersion":{}}"#,
    )
    .unwrap();
    let (current, contexts) = config::summary(
        br#"{"current-context":"west","contexts":[
          {"name":"west","context":{"cluster":"a","user":"hidden","extensions":[]}},
          {"name":"east","context":{"cluster":"b","namespace":"qa","user":"hidden"}}
        ],"clusters":[{"cluster":{"server":"https://hidden/"}}],
        "users":[{"user":{"exec":{"command":"hidden"},"token":"hidden"}}]}"#,
    )
    .unwrap();
    let reply = Connection {
        session: "opaque".into(),
        version,
        executable: "kubectl.exe".into(),
        current,
        contexts,
    };
    assert_eq!(
        serde_json::to_value(reply).unwrap(),
        json!({
            "session":"opaque", "version":"v1.38.0", "executable":"kubectl.exe", "current":"west", "contexts":[
                {"name":"west","cluster":"a","namespace":"default"},
                {"name":"east","cluster":"b","namespace":"qa"}
            ]
        })
    );
    let run = RunResult {
        ok: false,
        stdout: String::new(),
        stderr: String::new(),
        truncated: true,
        duration_ms: 123,
        code: None,
    };
    assert_eq!(
        serde_json::to_value(run).unwrap(),
        json!({"ok":false,"stdout":"","stderr":"","truncated":true,"durationMs":123,"code":null})
    );
}

#[test]
fn config_fails_closed_on_ambiguous_or_untrusted_content() {
    for bytes in [
        r#"{"contexts":[]}"#,
        r#"{"contexts":[{"name":"a","context":{"cluster":"x","namespace":"--all"}}]}"#,
        r#"{"contexts":[{"name":"a\nx","context":{"cluster":"x"}}]}"#,
        r#"{"contexts":[{"name":"a","context":{"cluster":"x\u202e"}}]}"#,
        r#"{"contexts":[{"name":"a","context":{"cluster":"x"}},{"name":"a","context":{"cluster":"y"}}]}"#,
        r#"{"contexts":[{"name":"--server=fake","context":{"cluster":"x"}}]}"#,
        r#"{"users":[{"token":"hidden"}]}"#,
    ] {
        let Err(error) = config::summary(bytes.as_bytes()) else {
            panic!("accepted invalid config");
        };
        assert!(!error.contains("hidden"));
    }
    assert!(config::version(br#"{"clientVersion":{"gitVersion":"v1\nhidden"}}"#).is_err());
}

pub(crate) struct Fixture {
    pub directory: tempfile::TempDir,
    pub binary: PathBuf,
    pub config: PathBuf,
}

impl Fixture {
    pub fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let binary = directory.path().join("kubectl.exe");
        let config = directory.path().join("config");
        fs::write(&binary, b"not a program").unwrap();
        fs::write(&config, b"test config").unwrap();
        Self {
            directory,
            binary,
            config,
        }
    }

    pub(super) async fn files(&self) -> Files {
        Files::inspect(
            self.binary.display().to_string(),
            self.config.display().to_string(),
        )
        .await
        .unwrap()
    }

    pub(crate) async fn connected(&self) -> Kube {
        let kube = Kube::default();
        self.add_session(&kube).await;
        self.bind(&kube, "dev");
        kube
    }

    pub(super) fn bind(&self, kube: &Kube, context: &str) {
        let mut registry = kube.registry.lock().unwrap();
        let link = registry.sessions.get_mut("session").unwrap();
        link.bind(
            context,
            link.files.clone(),
            link.version.clone(),
            "v1.38.0".into(),
        );
    }

    async fn add_session(&self, kube: &Kube) {
        let files = self.files().await;
        let mut registry = kube.registry.lock().unwrap();
        let session = Session {
            files,
            environment: "Test".into(),
            version: "v1.38.0".into(),
            source: "selected",
            automatic: false,
            binding: None,
            matching: None,
            contexts: ["dev", "prod"]
                .map(|name| Context {
                    name: name.into(),
                    cluster: format!("cluster-{name}"),
                    namespace: "default".into(),
                })
                .into(),
            lifetime: registry.lifetime.child_token(),
        };
        registry.sessions.insert("session".into(), session);
    }
}

#[tokio::test]
async fn trust_precedes_process_start_and_does_not_create_a_rejected_session() {
    let fixture = Fixture::new();
    let kube = Kube::default();
    let result = kube
        .connect(
            fixture.binary.display().to_string(),
            fixture.config.display().to_string(),
            "Local".into(),
            versions::Policy::manual(&fixture.directory),
            |prompt| async move {
                assert_eq!(prompt.title, "Dockyard · 信任 Kubernetes 连接");
                assert_eq!(prompt.button, "信任并连接");
                assert!(prompt.message.contains("认证插件"));
                for path in [&fixture.binary, &fixture.config] {
                    assert!(prompt
                        .message
                        .contains(&dunce::canonicalize(path).unwrap().display().to_string()));
                }
                Err("rejected".into())
            },
        )
        .await;
    assert_eq!(result.err().as_deref(), Some("rejected"));
    assert!(kube.registry.lock().unwrap().sessions.is_empty());
}

#[tokio::test]
async fn change_requires_specific_confirmation_and_releases_request_id() {
    let fixture = Fixture::new();
    let kube = fixture.connected().await;
    fixture.bind(&kube, "prod");
    for input in [
        "rollout restart deployment/web",
        "scale deployment/web --replicas=0",
    ] {
        let pending = kube.register("session", "prod", "shop", "r").unwrap();
        let result = pending
            .run(Command::parse(input).unwrap(), |prompt| async move {
                assert_eq!(prompt.title, "Dockyard · 确认 Kubernetes 变更");
                for text in ["cluster-prod", "prod", "shop", input] {
                    assert!(prompt.message.contains(text));
                }
                Err("rejected".into())
            })
            .await;
        assert_eq!(result.err().as_deref(), Some("rejected"));
        assert!(kube.registry.lock().unwrap().active.is_empty());
    }
}

#[tokio::test]
async fn session_checks_target_and_rejects_duplicate_ids_until_cleanup() {
    let fixture = Fixture::new();
    let kube = fixture.connected().await;
    for (context, namespace) in [
        ("unknown", "default"),
        ("--context=dev", "default"),
        ("dev", "--all-namespaces"),
        ("dev", "default --server=fake"),
        ("dev", "A"),
        ("dev", "one.two"),
    ] {
        assert!(kube.register("session", context, namespace, "r").is_err());
    }
    let pending = kube.register("session", "dev", "", "r").unwrap();
    assert_eq!(pending.namespace, "default");
    assert!(kube.register("session", "dev", "team", "r").is_err());
    kube.cancel("r").unwrap();
    let result = pending
        .run(
            Command::parse("scale deployment/web --replicas=2").unwrap(),
            |_| async { panic!("cancelled request opened confirmation") },
        )
        .await;
    assert!(result.is_err());
    assert!(kube.register("session", "dev", "team", "r").is_ok());
}

#[tokio::test]
async fn sharing_requires_a_live_connection_with_a_known_context() {
    let fixture = Fixture::new();
    let kube = fixture.connected().await;
    assert!(kube.shared_scope("other", "dev", "app").is_err());
    assert!(kube.shared_scope("session", "missing", "app").is_err());
    assert!(kube.shared_scope("session", "dev", "a/b").is_err());
    assert!(kube.shared_scope("session", "dev", "app").is_err());
    let scope = verified(&kube, "dev", "app");
    let lifetime = scope.lifetime;
    assert!(!lifetime.is_cancelled());
    kube.disconnect("session").unwrap();
    assert!(lifetime.is_cancelled());
}

pub(crate) fn verified(kube: &Kube, context: &str, namespace: &str) -> shared::Scope {
    let active = kube
        .register("session", context, namespace, "verify")
        .unwrap();
    active.select_namespace().unwrap().verify().unwrap();
    kube.shared_scope("session", context, namespace).unwrap()
}

async fn get(kube: &Kube, context: &str, namespace: &str, kind: &str) -> Outcome<String> {
    let scope = kube.shared_scope("session", context, namespace)?;
    let target = shared::Destination {
        scope: &scope,
        id: "k1",
        label: "测试",
    };
    kube.execute_shared(target, shared::Request::Get(kind), |_| async {
        panic!("read attempted a change")
    })
    .await
}

#[tokio::test]
async fn sharing_accepts_a_reauthorized_target_and_is_revoked_on_disconnect() {
    let fixture = Fixture::new();
    let kube = fixture.connected().await;
    for kind in ["pods", "deployments", "services"] {
        let request = Command::shared(kind).unwrap();
        assert_eq!(request.args, ["get", kind, "-o", "wide"]);
        assert!(request.change.is_none());
    }
    verified(&kube, "dev", "team");
    for kind in ["po", "nodes", "pods -o json", "pods/a", "secrets", "logs"] {
        assert!(get(&kube, "dev", "team", kind).await.is_err());
    }
    assert!(get(&kube, "dev", "", "pods").await.is_err());
    assert!(get(&kube, "unknown", "team", "pods").await.is_err());
    let first = kube.register("session", "dev", "team", "a").unwrap();
    assert!(kube.register("session", "prod", "other", "b").is_err());
    fixture.bind(&kube, "prod");
    assert!(first.cancel.is_cancelled());
    let second = kube.register("session", "prod", "other", "b").unwrap();
    assert_eq!(second.context.name, "prod");
    assert_eq!(second.namespace, "other");
    kube.disconnect("session").unwrap();
    assert!(first.cancel.is_cancelled());
    assert!(second.cancel.is_cancelled());
    assert_eq!(
        get(&kube, "dev", "team", "pods").await,
        Err(DISCONNECTED.into())
    );
    drop((first, second));
    assert!(kube.registry.lock().unwrap().active.is_empty());
}

#[tokio::test]
async fn reload_clears_work_and_does_not_let_old_requests_remove_reused_ids() {
    let fixture = Fixture::new();
    let kube = fixture.connected().await;
    let stale = kube.register("session", "dev", "team", "same-id").unwrap();
    kube.clear();
    assert!(stale.cancel.is_cancelled());
    assert!(kube.registry.lock().unwrap().active.is_empty());
    assert_eq!(
        get(&kube, "dev", "team", "pods").await,
        Err(DISCONNECTED.into())
    );
    fixture.add_session(&kube).await;
    fixture.bind(&kube, "prod");
    let fresh = kube
        .register("session", "prod", "other", "same-id")
        .unwrap();
    drop(stale);
    assert!(!fresh.cancel.is_cancelled());
    kube.cancel("same-id").unwrap();
    assert!(fresh.cancel.is_cancelled());
}

#[tokio::test]
async fn reload_revokes_a_connection_waiting_for_native_consent() {
    let fixture = Fixture::new();
    let kube = Kube::default();
    let (opened, visible) = tokio::sync::oneshot::channel();
    let connect = kube.connect(
        fixture.binary.display().to_string(),
        fixture.config.display().to_string(),
        "Local".into(),
        versions::Policy::manual(&fixture.directory),
        |_| async move {
            opened.send(()).unwrap();
            std::future::pending().await
        },
    );
    let reload = async {
        visible.await.unwrap();
        kube.clear();
    };
    let (result, ()) = tokio::join!(connect, reload);
    assert_eq!(result.err().as_deref(), Some(DISCONNECTED));
    assert!(kube.registry.lock().unwrap().sessions.is_empty());
}

#[tokio::test]
async fn same_size_changes_to_either_file_invalidate_the_session() {
    let fixture = Fixture::new();
    for (path, replacement) in [
        (&fixture.binary, "NOT A PROGRAM"),
        (&fixture.config, "TEST CONFIG"),
    ] {
        let kube = fixture.connected().await;
        verified(&kube, "dev", "team");
        let locks = fixture.files().await.lock().await.unwrap();
        assert!(fs::write(path, replacement).is_err());
        drop(locks);
        assert_eq!(fs::metadata(path).unwrap().len(), replacement.len() as u64);
        fs::write(path, replacement).unwrap();
        assert_eq!(
            get(&kube, "dev", "team", "pods").await,
            Err(files::CHANGED.into())
        );
        assert_eq!(
            get(&kube, "dev", "team", "pods").await,
            Err(DISCONNECTED.into())
        );
    }
}
