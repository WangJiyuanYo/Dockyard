use super::*;
use crate::kube::tests::{verified, Fixture};
use std::sync::Mutex;

#[test]
fn restricted_commands_do_not_accept_injected_flags_or_objects() {
    for input in [
        Request::Get("nodes"),
        Request::Get("secrets"),
        Request::Describe("configmaps", "data"),
        Request::Describe("namespaces", "default"),
        Request::Describe("pods", "app --help"),
        Request::Images("secrets", "x"),
        Request::Images("pods", "name -o json"),
        Request::Scale("api", 1001),
        Request::Scale("api --replicas=2", 0),
        Request::Restart("deploy/foo"),
        Request::Rollout("node -n prod"),
    ] {
        assert!(input.command().is_err());
    }
    let logs = |pod, container, tail, filter| {
        Request::Logs {
            pod,
            container,
            tail,
            previous: true,
            timestamps: true,
            filter,
        }
        .command()
    };
    assert!(logs("app --previous", None, 2, None).is_err());
    assert!(logs("app", Some("app -n dev"), 2, None).is_err());
    assert!(logs("app", None, 0, None).is_err());
    assert!(logs("app", None, 2001, None).is_err());
    assert!(logs("app", None, 2, Some("x\nz")).is_err());
    assert_eq!(
        logs("app", Some("main"), 500, Some("hello")).unwrap().args,
        [
            "logs",
            "app",
            "--tail=500",
            "-c",
            "main",
            "--previous",
            "--timestamps"
        ]
    );
    assert_eq!(
        Request::Images("deployments", "api")
            .command()
            .unwrap()
            .args,
        [
            "get",
            "deployments",
            "api",
            "-o",
            "jsonpath={.spec.template.spec.containers[*].image}"
        ]
    );
}

#[tokio::test]
async fn unverified_or_reselected_namespaces_cannot_reuse_old_grants() {
    let fixture = Fixture::new();
    let kube = fixture.connected().await;
    let scope = verified(&kube, "dev", "team");
    assert!(!scope.production);
    assert!(kube.shared_scope("session", "dev", "changed").is_err());
    let pending = kube
        .register("session", "dev", "changed", "switch")
        .unwrap();
    let stale = pending.select_namespace().unwrap();
    assert!(scope.lifetime.is_cancelled());
    assert!(kube.shared_scope("session", "dev", "changed").is_err());
    let fresh = verified(&kube, "dev", "team");
    assert!(stale.verify().is_err());
    assert!(!fresh.lifetime.is_cancelled());
    let target = Destination {
        scope: &scope,
        id: "k1",
        label: "dev",
    };
    assert!(kube
        .execute_shared(target, Request::Restart("api"), |_| async {
            panic!("must not open an expired confirmation")
        })
        .await
        .is_err());
}

#[tokio::test]
async fn production_approval_must_include_destination_and_zero_replicas_warning() {
    let fixture = Fixture::new();
    let kube = fixture.connected().await;
    for (name, expected) in [("work", 1), ("api-prod", 2)] {
        let scope = verified(&kube, "dev", name);
        let target = Destination {
            scope: &scope,
            id: "k2",
            label: "connect",
        };
        let prompts = Mutex::new(Vec::new());
        let result = kube
            .execute_shared(target, Request::Scale("app", 0), |prompt| {
                let mut prompts = prompts.lock().unwrap();
                prompts.push(prompt.title);
                for value in [
                    "k2",
                    "connect",
                    "Test",
                    "cluster-dev",
                    name,
                    "缩容至 0",
                    "kubectl scale deployment/app --replicas=0",
                ] {
                    assert!(prompt.message.contains(value));
                }
                std::future::ready(if prompts.len() == expected {
                    Err("declined".into())
                } else {
                    Ok(())
                })
            })
            .await;
        assert_eq!(result, Err("declined".into()));
        let prompts = prompts.into_inner().unwrap();
        assert_eq!(prompts.len(), expected);
        assert_eq!(prompts[0], "Dockyard · 确认 MCP 集群变更");
        if expected == 2 {
            assert_eq!(prompts[1], "Dockyard · 再次确认生产变更");
        }
    }
    assert!(production("Production"));
    assert!(production("生产环境"));
    assert!(production("my-PROD01"));
    assert!(!production("product"));
}

#[tokio::test]
async fn cancelled_during_consent_does_not_start_kubectl() {
    let fixture = Fixture::new();
    let kube = fixture.connected().await;
    let scope = verified(&kube, "dev", "work");
    let target = Destination {
        scope: &scope,
        id: "k1",
        label: "dev",
    };
    let result = kube
        .execute_shared(target, Request::Restart("app"), |_| async {
            scope.lifetime.cancel();
            Ok(())
        })
        .await;
    assert_eq!(result, Err(STALE.into()));
    assert!(kube.registry.lock().unwrap().active.is_empty());
}
