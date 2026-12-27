use rusqlite::{Connection, OptionalExtension};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use zeroize::Zeroize;

mod credentials;
pub(crate) use credentials::{read_credential, read_http_profile, Vault};

#[cfg(windows)]
pub(crate) fn protect(input: &[u8], encrypt: bool) -> Result<Vec<u8>, String> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    let source = CRYPT_INTEGER_BLOB {
        cbData: input.len().try_into().map_err(|_| "数据过大")?,
        pbData: input.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        let result = if encrypt {
            CryptProtectData(
                &source,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &source,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if result == 0 {
            return Err(format!(
                "Windows 数据保护失败：{}",
                std::io::Error::last_os_error()
            ));
        }
        let buffer = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let data = buffer.to_vec();
        if !encrypt {
            buffer.zeroize();
        }
        LocalFree(output.pbData.cast());
        Ok(data)
    }
}

#[cfg(not(windows))]
pub(crate) fn protect(_: &[u8], _: bool) -> Result<Vec<u8>, String> {
    Err("此平台尚未配置安全存储".to_string())
}

pub(crate) fn open(path: PathBuf) -> Result<Connection, String> {
    std::fs::create_dir_all(&path).map_err(|error| error.to_string())?;
    let connection =
        Connection::open(path.join("dockyard.sqlite3")).map_err(|error| error.to_string())?;
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS state (
        id INTEGER PRIMARY KEY CHECK(id=1), payload BLOB NOT NULL, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ssh_credentials (
        id TEXT PRIMARY KEY NOT NULL, payload BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS http_profiles (
        id TEXT PRIMARY KEY NOT NULL, payload BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS private_entries (
        id TEXT PRIMARY KEY NOT NULL, project TEXT, environment TEXT, payload BLOB NOT NULL,
        CHECK ((project IS NULL) = (environment IS NULL))
    )",
        )
        .map_err(|error| error.to_string())?;
    Ok(connection)
}

pub(crate) fn load(connection: &Connection) -> Result<Option<String>, String> {
    let data: Option<Vec<u8>> = connection
        .query_row("SELECT payload FROM state WHERE id=1", [], |row| row.get(0))
        .optional()
        .map_err(|error| error.to_string())?;
    data.map(|bytes| {
        String::from_utf8(protect(&bytes, false)?).map_err(|_| "数据格式无效".to_string())
    })
    .transpose()
}

pub(crate) fn save(connection: &Connection, payload: &str, vault: &Vault) -> Result<(), String> {
    if payload.len() > 32 * 1024 * 1024 {
        return Err("工作区超过 32 MB，请清理历史记录".into());
    }
    let bytes = protect(payload.as_bytes(), true)?;
    let transaction = connection
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "INSERT OR REPLACE INTO state VALUES (1,?1,unixepoch())",
            [bytes],
        )
        .map_err(|error| error.to_string())?;
    crate::privacy::prune(&transaction, payload)?;
    vault.commit(transaction, payload)?;
    tracing::debug!("workspace persisted");
    Ok(())
}

#[tauri::command]
pub async fn load_state(app: AppHandle) -> Result<Option<String>, String> {
    let directory = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || load(&open(directory)?))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn save_state(app: AppHandle, payload: String) -> Result<(), String> {
    let directory = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        save(&open(directory)?, &payload, &app.state::<Vault>())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    fn save(connection: &Connection, payload: &str) -> Result<(), String> {
        super::save(connection, payload, &Vault::default())
    }

    #[test]
    fn replacing_state_keeps_one_latest_encrypted_record() {
        let folder = tempfile::tempdir().unwrap();
        let connection = open(folder.path().to_owned()).unwrap();
        save(&connection, "最初的现场").unwrap();
        save(&connection, "最后的现场").unwrap();
        let count: u32 = connection
            .query_row("SELECT COUNT(*) FROM state", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(load(&connection).unwrap().as_deref(), Some("最后的现场"));
    }

    #[test]
    fn rejected_oversized_state_does_not_replace_previous_data() {
        let folder = tempfile::tempdir().unwrap();
        let connection = open(folder.path().to_owned()).unwrap();
        save(&connection, "last-good").unwrap();
        let oversized = "a".repeat(32 * 1024 * 1024 + 1);
        assert!(save(&connection, &oversized).unwrap_err().contains("32 MB"));
        assert_eq!(load(&connection).unwrap().as_deref(), Some("last-good"));
    }

    #[test]
    fn failed_sqlite_transaction_preserves_original_state() {
        let folder = tempfile::tempdir().unwrap();
        let connection = open(folder.path().to_owned()).unwrap();
        save(&connection, "before").unwrap();
        connection.execute_batch("PRAGMA query_only=ON").unwrap();
        assert!(save(&connection, "blocked").is_err());
        assert_eq!(load(&connection).unwrap().as_deref(), Some("before"));
        connection.execute_batch("PRAGMA query_only=OFF").unwrap();
        save(&connection, "after").unwrap();
        assert_eq!(load(&connection).unwrap().as_deref(), Some("after"));
    }

    #[test]
    fn encrypted_round_trip_and_tamper_detection() {
        let folder = tempfile::tempdir().unwrap();
        let connection = open(folder.path().to_owned()).unwrap();
        assert_eq!(load(&connection).unwrap(), None);
        let text = "private-fixture-不可明文";
        save(&connection, text).unwrap();
        drop(connection);
        let file = std::fs::read(folder.path().join("dockyard.sqlite3")).unwrap();
        assert!(!file.windows(text.len()).any(|part| part == text.as_bytes()));
        let connection = open(folder.path().to_owned()).unwrap();
        assert_eq!(load(&connection).unwrap().as_deref(), Some(text));
        connection
            .execute("UPDATE state SET payload=x'0001'", [])
            .unwrap();
        assert!(load(&connection).is_err());
    }
}
