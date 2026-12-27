use super::{Auth, Outcome, Request};
use crate::storage::{protect, read_credential};
use serde::{Deserialize, Serialize};
use std::path::Path;
use uuid::Uuid;
use zeroize::Zeroizing;

const INVALID: &str = "已保存凭据无法用于此连接，请核对主机和账号后重新输入";
const FAILED: &str = "Windows 无法加密保存 SSH 凭据，可取消记住凭据后重试";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Access {
    project_id: Option<Uuid>,
    environment: String,
    server_id: Uuid,
    pub(super) reuse: Option<Uuid>,
}

impl Access {
    pub(super) fn validate(&self) -> Outcome<()> {
        if self.project_id.is_some_and(|id| id.is_nil())
            || self.server_id.is_nil()
            || self.reuse.is_some_and(|id| id.is_nil())
            || !matches!(
                self.environment.as_str(),
                "Local" | "Dev" | "Test" | "Staging" | "Production"
            )
            || (self.project_id.is_none() && self.environment != "Local")
        {
            return Err("SSH 凭据所属的项目、环境或服务器无效".into());
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize, PartialEq)]
struct Binding {
    id: Uuid,
    project: Option<Uuid>,
    environment: String,
    server: Uuid,
    host: String,
    port: u16,
    user: String,
    auth: Auth,
    key_path: String,
    fingerprint: String,
}

pub(super) type Sealed = (Uuid, Vec<u8>);

pub(super) fn prepare(
    directory: &Path,
    request: &mut Request,
    fingerprint: &str,
    known: bool,
) -> Outcome<Option<Sealed>> {
    let Some(access) = &request.credential else {
        return Ok(None);
    };
    let id = access.reuse.unwrap_or_else(Uuid::new_v4);
    let binding = Binding {
        id,
        project: access.project_id,
        environment: access.environment.clone(),
        server: access.server_id,
        host: request.host.clone(),
        port: request.port,
        user: request.user.clone(),
        auth: request.auth,
        key_path: request.key_path.clone(),
        fingerprint: fingerprint.to_owned(),
    };
    if access.reuse.is_some() {
        if !known {
            return Err("主机指纹已移除，请重新输入凭据并核对新指纹".into());
        }
        let encrypted = read_credential(directory.to_owned(), id)?;
        let bytes = Zeroizing::new(protect(&encrypted, false).map_err(|_| INVALID)?);
        let (saved, secret, content): (Binding, String, String) =
            serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        let mut secret = Zeroizing::new(secret);
        let mut content = Zeroizing::new(content);
        if saved != binding {
            return Err(INVALID.into());
        }
        request.secret = std::mem::take(&mut *secret);
        request.key_content = std::mem::take(&mut *content);
        request.validate_input()?;
        return Ok(None);
    }
    let bytes = Zeroizing::new(
        serde_json::to_vec(&(binding, &request.secret, &request.key_content))
            .map_err(|_| FAILED)?,
    );
    let encrypted = protect(&bytes, true).map_err(|_| FAILED)?;
    Ok(Some((id, encrypted)))
}
