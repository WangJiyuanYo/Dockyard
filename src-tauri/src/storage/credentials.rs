use super::open;
use rusqlite::{params, Transaction};
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::Mutex,
};
use uuid::Uuid;

const FAILED: &str = "无法保存加密的 SSH 凭据，请重试";
const MISSING: &str = "无法读取已保存的 SSH 凭据，请重新输入或忘记凭据";

#[derive(Default)]
pub(crate) struct Vault {
    pending: Mutex<HashMap<Uuid, Vec<u8>>>,
}

#[derive(Deserialize)]
struct Workspace {
    #[serde(default)]
    projects: Vec<Project>,
    #[serde(rename = "standaloneSsh")]
    standalone: Option<Profiles>,
}

#[derive(Deserialize)]
struct Project {
    #[serde(default)]
    ssh: HashMap<String, Profiles>,
}

#[derive(Deserialize)]
struct Profiles {
    servers: Vec<Profile>,
}

#[derive(Deserialize)]
struct Profile {
    #[serde(rename = "credentialId")]
    credential_id: Option<Uuid>,
}

fn references(payload: &str) -> Result<HashSet<Uuid>, String> {
    if !payload.contains("\"credentialId\"") {
        return Ok(HashSet::new());
    }
    let workspace: Workspace = serde_json::from_str(payload).map_err(|_| FAILED)?;
    Ok(workspace
        .projects
        .into_iter()
        .flat_map(|project| project.ssh.into_values())
        .chain(workspace.standalone)
        .flat_map(|group| group.servers)
        .filter_map(|server| server.credential_id)
        .collect())
}

impl Vault {
    pub(crate) fn stage(&self, id: Uuid, encrypted: Vec<u8>) -> Result<(), String> {
        let mut pending = self.pending.lock().map_err(|_| FAILED)?;
        if pending.len() >= 16 {
            return Err(FAILED.into());
        }
        pending.insert(id, encrypted);
        Ok(())
    }

    pub(super) fn commit(&self, transaction: Transaction<'_>, payload: &str) -> Result<(), String> {
        let keep = references(payload)?;
        let mut pending = self.pending.lock().map_err(|_| FAILED)?;
        let stored = transaction
            .prepare("SELECT id FROM ssh_credentials")
            .and_then(|mut query| {
                query
                    .query_map([], |row| row.get::<_, String>(0))?
                    .collect::<Result<Vec<_>, _>>()
            })
            .map_err(|_| FAILED)?;
        for id in stored {
            if !Uuid::try_parse(&id).is_ok_and(|value| keep.contains(&value)) {
                transaction
                    .execute("DELETE FROM ssh_credentials WHERE id=?1", [id])
                    .map_err(|_| FAILED)?;
            }
        }
        for id in &keep {
            if let Some(encrypted) = pending.get(id) {
                transaction
                    .execute(
                        "INSERT INTO ssh_credentials(id,payload) VALUES (?1,?2)",
                        params![id.to_string(), encrypted],
                    )
                    .map_err(|_| FAILED)?;
            }
        }
        transaction.commit().map_err(|_| FAILED)?;
        pending.retain(|id, _| !keep.contains(id));
        Ok(())
    }
}

pub(crate) fn read_credential(directory: PathBuf, id: Uuid) -> Result<Vec<u8>, String> {
    open(directory)
        .map_err(|_| MISSING)?
        .query_row(
            "SELECT payload FROM ssh_credentials WHERE id=?1 AND length(payload) <= 1048576",
            [id.to_string()],
            |row| row.get(0),
        )
        .map_err(|_| MISSING.into())
}

#[cfg(all(test, windows))]
mod tests {
    use super::super::{load, protect, save};
    use super::*;

    fn workspace(id: Uuid) -> String {
        serde_json::json!({
            "projects":[{"ssh":{"Dev":{"servers":[{"credentialId":id}]}}}]
        })
        .to_string()
    }

    #[test]
    fn credentials_are_committed_and_pruned_atomically_with_profiles() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().to_owned();
        let db = open(path.clone()).unwrap();
        let vault = Vault::default();
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let secret = Uuid::new_v4().to_string();
        let sealed = protect(secret.as_bytes(), true).unwrap();
        vault.stage(first, sealed.clone()).unwrap();
        save(&db, "{}", &vault).unwrap();
        assert!(read_credential(path.clone(), first).is_err());
        save(&db, &workspace(first), &vault).unwrap();
        assert_eq!(read_credential(path.clone(), first).unwrap(), sealed);
        assert!(!load(&db).unwrap().unwrap().contains(&secret));
        vault.stage(second, sealed.clone()).unwrap();
        db.execute_batch(
            "CREATE TRIGGER reject_credential BEFORE INSERT ON ssh_credentials
             BEGIN SELECT RAISE(ABORT,'rejected'); END;",
        )
        .unwrap();
        assert!(save(&db, &workspace(second), &vault).is_err());
        assert_eq!(load(&db).unwrap().unwrap(), workspace(first));
        assert_eq!(read_credential(path.clone(), first).unwrap(), sealed);
        assert!(read_credential(path.clone(), second).is_err());
        db.execute_batch("DROP TRIGGER reject_credential").unwrap();
        let independent =
            serde_json::json!({"standaloneSsh":{"servers":[{"credentialId":second}]}});
        save(&db, &independent.to_string(), &vault).unwrap();
        assert!(read_credential(path.clone(), first).is_err());
        assert_eq!(read_credential(path.clone(), second).unwrap(), sealed);
        save(&db, r#"{"projects":[]}"#, &vault).unwrap();
        assert!(read_credential(path, second).is_err());
        assert!(vault.pending.lock().unwrap().is_empty());
    }
}
