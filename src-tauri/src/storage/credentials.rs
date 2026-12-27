use super::open;
use rusqlite::{params, Transaction};
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::Mutex,
};
use uuid::Uuid;

const FAILED: &str = "无法保存加密凭据，请重试";
const MISSING: &str = "无法读取已保存的 SSH 凭据，请重新输入或忘记凭据";

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Kind {
    Ssh,
    Http,
}

impl Kind {
    fn table(self) -> &'static str {
        match self {
            Self::Ssh => "ssh_credentials",
            Self::Http => "http_profiles",
        }
    }
}

#[derive(Default)]
pub(crate) struct Vault {
    pending: Mutex<HashMap<(Kind, Uuid), Vec<u8>>>,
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
    #[serde(default, rename = "httpProfiles")]
    http: HashMap<String, HttpProfile>,
}

#[derive(Deserialize)]
struct HttpProfile {
    id: Uuid,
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

fn references(payload: &str) -> Result<HashSet<(Kind, Uuid)>, String> {
    if !payload.contains("\"credentialId\"") && !payload.contains("\"httpProfiles\"") {
        return Ok(HashSet::new());
    }
    let workspace: Workspace = serde_json::from_str(payload).map_err(|_| FAILED)?;
    let http = workspace
        .projects
        .iter()
        .flat_map(|project| project.http.values())
        .map(|profile| (Kind::Http, profile.id));
    let ssh = workspace
        .projects
        .iter()
        .flat_map(|project| project.ssh.values())
        .chain(workspace.standalone.as_ref())
        .flat_map(|group| &group.servers)
        .filter_map(|server| server.credential_id)
        .map(|id| (Kind::Ssh, id));
    Ok(http.chain(ssh).collect())
}

impl Vault {
    pub(crate) fn stage(&self, id: Uuid, encrypted: Vec<u8>) -> Result<(), String> {
        self.insert(Kind::Ssh, id, encrypted)
    }

    pub(crate) fn stage_http(&self, id: Uuid, encrypted: Vec<u8>) -> Result<(), String> {
        self.insert(Kind::Http, id, encrypted)
    }

    fn insert(&self, kind: Kind, id: Uuid, encrypted: Vec<u8>) -> Result<(), String> {
        let mut pending = self.pending.lock().map_err(|_| FAILED)?;
        if pending.len() >= 16 {
            return Err(FAILED.into());
        }
        pending.insert((kind, id), encrypted);
        Ok(())
    }

    pub(super) fn commit(&self, transaction: Transaction<'_>, payload: &str) -> Result<(), String> {
        let keep = references(payload)?;
        let mut pending = self.pending.lock().map_err(|_| FAILED)?;
        for kind in [Kind::Ssh, Kind::Http] {
            let table = kind.table();
            let stored = transaction
                .prepare(&format!("SELECT id FROM {table}"))
                .and_then(|mut query| {
                    query
                        .query_map([], |row| row.get::<_, String>(0))?
                        .collect::<Result<Vec<_>, _>>()
                })
                .map_err(|_| FAILED)?;
            for id in stored {
                if !Uuid::try_parse(&id).is_ok_and(|value| keep.contains(&(kind, value))) {
                    transaction
                        .execute(&format!("DELETE FROM {table} WHERE id=?1"), [id])
                        .map_err(|_| FAILED)?;
                }
            }
        }
        for &(kind, id) in &keep {
            if let Some(encrypted) = pending.get(&(kind, id)) {
                transaction
                    .execute(
                        &format!("INSERT INTO {}(id,payload) VALUES (?1,?2)", kind.table()),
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

pub(crate) fn read_http_profile(directory: PathBuf, id: Uuid) -> Result<Vec<u8>, &'static str> {
    open(directory)
        .map_err(|_| "profileStorage")?
        .query_row(
            "SELECT payload FROM http_profiles WHERE id=?1 AND length(payload) <= 1048576",
            [id.to_string()],
            |row| row.get(0),
        )
        .map_err(|_| "profileMissing")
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
