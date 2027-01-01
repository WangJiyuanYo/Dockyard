use super::*;
use crate::kube::tests::{verified, Fixture};

fn grant() -> Value {
    json!({"session":"session","context":"dev","namespace":"team","label":"development","diagnostics":false,"clusterRead":false,"changes":false})
}

#[tokio::test]
async fn untrusted_ipc_cannot_provide_metadata_or_duplicate_a_session() {
    let fixture = Fixture::new();
    let kube = fixture.connected().await;
    let parse = |value| serde_json::from_value::<Grant>(value).unwrap();
    assert!(entries(&kube, &[parse(grant())]).is_err());
    verified(&kube, "dev", "team");
    for key in [
        "environment",
        "cluster",
        "serverVersion",
        "path",
        "command",
        "id",
    ] {
        let mut input = grant();
        input[key] = json!("fake");
        assert!(serde_json::from_value::<Grant>(input).is_err());
    }
    for label in ["", "a\nb", "a\u{202e}", r"D:\private\config"] {
        let mut input = grant();
        input["label"] = json!(label);
        assert!(entries(&kube, &[parse(input)]).is_err());
    }
    assert!(entries(&kube, &[parse(grant()), parse(grant())]).is_err());
    let catalog = entries(&kube, &[parse(grant())]).unwrap();
    assert_eq!(catalog.len(), 3);
    assert_eq!(catalog[0].tool.name, "dockyard_kube_get");
    let Source::Kubernetes(route) = &catalog[0].source else {
        panic!()
    };
    assert!(route.select(&Args::new()).is_ok());
    assert!(route
        .parse(
            &route.targets[0],
            json!({"resource":"jobs"}).as_object().unwrap()
        )
        .is_err());
    let Source::Kubernetes(list) = &catalog[1].source else {
        panic!()
    };
    let published = list
        .execute(None, &Args::new())
        .await
        .unwrap()
        .structured_content
        .unwrap();
    let target = &published["targets"][0];
    assert_eq!(target["environment"], "Test");
    assert_eq!(target["serverVersion"], "v1.38.0");
    assert!(target.get("session").is_none() && target.get("config").is_none());
    assert!(list
        .execute(None, json!({"target":"k1"}).as_object().unwrap())
        .await
        .is_err());
    kube.clear();
    assert!(list.execute(None, &Args::new()).await.is_err());
}

#[tokio::test]
async fn multi_target_catalog_is_a_union_but_permissions_are_individual() {
    let fixture = Fixture::new();
    let first = fixture.connected().await;
    let second = fixture.connected().await;
    let targets = Arc::new(vec![
        Target {
            id: "k1".into(),
            label: "a".into(),
            scope: verified(&first, "dev", "one"),
            permissions: Permissions {
                diagnostics: false,
                cluster_read: false,
                changes: false,
            },
        },
        Target {
            id: "k2".into(),
            label: "b".into(),
            scope: verified(&second, "dev", "two"),
            permissions: Permissions {
                diagnostics: true,
                cluster_read: true,
                changes: true,
            },
        },
    ]);
    let catalog = schema::catalog(targets.clone());
    assert_eq!(catalog.len(), 12);
    for entry in &catalog {
        let Source::Kubernetes(route) = &entry.source else {
            panic!()
        };
        let tool = json!(&entry.tool);
        let schema = &tool["inputSchema"];
        assert_eq!(schema["additionalProperties"], false);
        assert_eq!(tool["annotations"]["readOnlyHint"], !route.action.writes());
        if route.action == Action::Targets {
            continue;
        }
        assert!(schema["required"]
            .as_array()
            .unwrap()
            .contains(&json!("target")));
        assert!(route.select(&Args::new()).is_err());
        assert!(route
            .select(json!({"target":"unknown"}).as_object().unwrap())
            .is_err());
        let first_allowed = matches!(route.action, Action::Get | Action::Overview);
        assert_eq!(
            route
                .select(json!({"target":"k1"}).as_object().unwrap())
                .is_ok(),
            first_allowed
        );
        let expected = if first_allowed {
            json!(["k1", "k2"])
        } else {
            json!(["k2"])
        };
        assert_eq!(schema["properties"]["target"]["enum"], expected);
        assert!(route
            .select(json!({"target":"k2"}).as_object().unwrap())
            .is_ok());
    }
    drop(catalog);
    let mut single = targets;
    Arc::get_mut(&mut single).unwrap().remove(0);
    let write = Route {
        action: Action::Scale,
        targets: single.clone(),
    };
    assert!(write.select(&Args::new()).is_err());
    assert!(write
        .audit(json!({"target":"untrusted input"}).as_object().unwrap())
        .0
        .is_none());
    let target = &single[0];
    for (action, args) in [
        (Action::Scale, json!({"deployment":"app","replicas":-1})),
        (
            Action::Restart,
            json!({"deployment":"app","namespace":"test"}),
        ),
        (Action::Logs, json!({"pod":"app","container":null})),
        (Action::Logs, json!({"pod":"app","tail":"20"})),
        (Action::Logs, json!({"pod":"app","previous":1})),
        (Action::Get, json!({"resource":"secrets"})),
        (Action::Nodes, json!({"context":"other"})),
    ] {
        let route = Route {
            action,
            targets: single.clone(),
        };
        assert!(route.parse(target, args.as_object().unwrap()).is_err());
    }
}
