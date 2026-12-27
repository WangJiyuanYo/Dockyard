use super::*;
use crate::storage::{load, open, save, Vault};
use serde_json::{json, Value};

fn workspace(db: &Connection, scope: &Scope) {
    let projects: Vec<_> = scope
        .project_id
        .into_iter()
        .map(|id| json!({"id":id,"env":scope.environment}))
        .collect();
    let data =
        json!({"version":1,"projects":projects,"current":scope.project().unwrap_or_default()});
    save(db, &data.to_string(), &Vault::default()).unwrap();
}

fn scope() -> Scope {
    Scope {
        project_id: Some(Uuid::new_v4()),
        environment: "Dev".into(),
    }
}

fn write(db: &mut Connection, scope: &Scope, value: Value) -> Outcome<Uuid> {
    let transaction = db.transaction().unwrap();
    scope.check(&transaction)?;
    let row = entries::save(&transaction, scope, serde_json::from_value(value).unwrap())?;
    let summary = serde_json::to_value(&row).unwrap();
    for name in ["link", "user", "value"] {
        assert!(summary.get(name).is_none());
    }
    transaction.commit().unwrap();
    Ok(serde_json::from_value(summary["id"].clone()).unwrap())
}

fn account() -> Value {
    json!({
        "name":"private-account-label","kind":"login","favorite":false,"global":false,
        "user":"private-account-user","value":" private-account-value ",
        "link":"https://account.example.test/internal"
    })
}

#[test]
fn private_fields_are_separate_encrypted_bound_and_preserved_on_partial_edit() {
    let directory = tempfile::tempdir().unwrap();
    let mut db = open(directory.path().to_owned()).unwrap();
    let local = scope();
    workspace(&db, &local);
    let id = write(&mut db, &local, account()).unwrap();
    let mut edit =
        json!({"id":id,"name":"changed","kind":"login","favorite":true,"global":false,"link":""});
    let mut db = open(directory.path().to_owned()).unwrap();
    write(&mut db, &local, edit.clone()).unwrap();
    let row = entries::get(&db, &local, id).unwrap();
    assert_eq!(row.field(Field::User).unwrap(), "private-account-user");
    assert_eq!(row.field(Field::Value).unwrap(), " private-account-value ");
    assert!(row.field(Field::Link).is_err());
    assert!(!load(&db).unwrap().unwrap().contains("private-account"));
    let data = std::fs::read(directory.path().join("dockyard.sqlite3")).unwrap();
    for term in ["private-account", "account.example.test"] {
        assert!(!data
            .windows(term.len())
            .any(|bytes| bytes == term.as_bytes()));
    }
    edit["global"] = true.into();
    assert!(write(&mut db, &local, edit).is_err());
    let other = scope();
    assert!(other.check(&db).is_err());
    assert!(entries::get(&db, &other, id).is_err());
    db.execute(
        "UPDATE private_entries SET project=NULL,environment=NULL",
        [],
    )
    .unwrap();
    assert!(entries::list(&db, &local).is_err());
    assert_eq!(
        serde_json::to_value(entries::summaries(&db, &local).unwrap()).unwrap(),
        json!([{"status":"unavailable"}])
    );
    db.execute("UPDATE private_entries SET payload=x'0102'", [])
        .unwrap();
    assert!(entries::get(&db, &local, id).is_err());
}

#[test]
fn corrupt_global_only_affects_its_summary_but_blocks_automatic_masking() {
    let directory = tempfile::tempdir().unwrap();
    let mut db = open(directory.path().to_owned()).unwrap();
    let local = scope();
    workspace(&db, &local);
    let shared = write(
        &mut db,
        &local,
        json!({"global":true,"name":"shared","kind":"key","favorite":true,"value":"test-key"}),
    )
    .unwrap();
    let mut broken = account();
    broken["global"] = true.into();
    broken["name"] = "unverified-label".into();
    let damaged = write(&mut db, &local, broken.clone()).unwrap();
    let current = write(&mut db, &local, account()).unwrap();
    db.execute(
        "UPDATE private_entries SET payload=x'0102' WHERE id=?1",
        [damaged.to_string()],
    )
    .unwrap();

    let global = json!({"id":shared,"global":true,"name":"shared","kind":"key","favorite":true,"hasLink":false});
    let unavailable = json!({"status":"unavailable"});
    assert_eq!(
        serde_json::to_value(entries::summaries(&db, &local).unwrap()).unwrap(),
        json!([
            {"id":current,"global":false,"name":"private-account-label","kind":"login","favorite":false,"hasLink":true},
            unavailable, global
        ])
    );
    let other = scope();
    assert_eq!(
        serde_json::to_value(entries::summaries(&db, &other).unwrap()).unwrap(),
        json!([unavailable, global])
    );
    assert!(entries::list(&db, &local).is_err());
    assert!(entries::list(&db, &other).is_err());
    assert!(entries::get(&db, &local, damaged).is_err());
    assert!(entries::delete(&db.transaction().unwrap(), &local, damaged).is_err());
    broken["id"] = json!(damaged);
    assert!(write(&mut db, &local, broken).is_err());
}

#[test]
fn scope_isolation_project_removal_and_rollback_preserve_global_entries() {
    let directory = tempfile::tempdir().unwrap();
    let mut db = open(directory.path().to_owned()).unwrap();
    let local = scope();
    let no_project = Scope {
        project_id: None,
        environment: "Local".into(),
    };
    let mut global = account();
    global["global"] = true.into();
    let shared = write(&mut db, &no_project, global).unwrap();
    assert!(write(&mut db, &no_project, account()).is_err());
    workspace(&db, &local);
    let id = write(&mut db, &local, account()).unwrap();
    let other = Scope {
        environment: "Production".into(),
        ..local.clone()
    };
    assert!(other.check(&db).is_err());
    workspace(&db, &other);
    assert!(local.check(&db).is_err());
    assert_eq!(entries::list(&db, &other).unwrap().len(), 1);
    assert!(entries::get(&db, &other, id).is_err());
    assert!(entries::delete(&db.transaction().unwrap(), &other, id).is_err());
    assert_eq!(entries::list(&db, &local).unwrap().len(), 2);
    assert!(save(&db, "{}", &Vault::default()).is_err());
    assert!(entries::get(&db, &local, id).is_ok());
    workspace(&db, &no_project);
    assert!(entries::get(&db, &local, id).is_err());
    let transaction = db.transaction().unwrap();
    entries::delete(&transaction, &no_project, shared).unwrap();
    transaction.commit().unwrap();
    assert!(entries::list(&db, &local).unwrap().is_empty());
}

#[test]
fn rejects_incomplete_or_oversized_entries_and_unknown_fields() {
    let directory = tempfile::tempdir().unwrap();
    let mut db = open(directory.path().to_owned()).unwrap();
    let local = scope();
    workspace(&db, &local);
    for (name, invalid) in [
        ("name", "\n".to_owned()),
        ("user", " ".to_owned()),
        ("value", "x".repeat(65537)),
        ("value", "a\0b".to_owned()),
        ("link", "x".repeat(8193)),
    ] {
        let mut record = account();
        record[name] = invalid.into();
        assert!(write(&mut db, &local, record).is_err());
    }
    let mut record = account();
    record["extra"] = "not accepted".into();
    assert!(serde_json::from_value::<Change>(record).is_err());
    assert!(entries::list(&db, &local).unwrap().is_empty());
}

#[test]
fn simultaneous_previews_restore_only_their_own_tokens_and_expire_independently() {
    let sessions = Sessions::default();
    let local = scope();
    let source = "token-one token-two token-one";
    let preview = || {
        sessions
            .put(
                local.clone(),
                mask::mask(
                    source,
                    &[("token-one", "KEY"), ("token-two", "PRIVATE")],
                    false,
                )
                .unwrap(),
                None,
            )
            .unwrap()
    };
    let first = preview();
    let id = first.session.unwrap();
    assert_eq!(first.distinct, 2);
    assert_eq!(sessions.inspect(&local, id, &first.text).unwrap(), 3);
    assert!(sessions.restore(&scope(), id, &first.text).is_err());
    assert!(sessions.restore(&local, id, "unknown").is_err());
    assert_eq!(
        sessions.restore(&local, id, &first.text).unwrap().as_str(),
        source
    );
    let second = preview();
    assert_ne!(first.text, second.text);
    assert!(sessions.restore(&local, id, &first.text).is_ok());
    let new_id = second.session.unwrap();
    sessions.forget(id);
    assert!(sessions.restore(&local, id, &first.text).is_err());
    let mixed = format!("{} {}", second.text, first.text);
    assert!(sessions.restore(&local, new_id, &mixed).is_err());
    let reply = format!("回复 {}", second.text);
    assert_eq!(
        sessions.restore(&local, new_id, &reply).unwrap().as_str(),
        format!("回复 {source}")
    );
    sessions.forget(new_id);
    assert!(sessions.inspect(&local, new_id, &second.text).is_err());
}
