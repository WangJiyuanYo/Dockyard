use super::{transfer::PACKAGE_LIMIT, Info, Outcome, Pending, SIGNATURE};
use crate::runner::Runner;
use std::{
    fs,
    io::{Read, Seek, Write},
    path::Path,
};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

const WRITE: &str = "不能更新免安装版，请确认程序所在目录可写、磁盘空间足够且文件未被占用";

fn replace_portable(exe: &Path, version: &str, bytes: &[u8]) -> Outcome<()> {
    let folder = exe.parent().ok_or(WRITE)?;
    let mut replacement = tempfile::Builder::new()
        .prefix(".dockyard-")
        .suffix(".exe")
        .tempfile_in(folder)
        .map_err(|_| WRITE)?;
    replacement.write_all(bytes).map_err(|_| WRITE)?;
    replacement.as_file().sync_all().map_err(|_| WRITE)?;
    let mut name = exe.as_os_str().to_owned();
    name.push(format!(".{version}.bak"));
    let backup = Path::new(&name);
    if backup.try_exists().map_err(|_| WRITE)? {
        return Err(format!(
            "同目录已有 {version} 的 .bak 备份，请先移走该备份再更新"
        ));
    }
    let temporary = replacement.into_temp_path();
    fs::rename(exe, backup).map_err(|_| WRITE)?;
    if temporary.persist_noclobber(exe).is_err() {
        fs::rename(backup, exe)
            .map_err(|_| "替换失败，旧版仍在程序同目录的 .bak 文件中，请手动恢复")?;
        return Err(WRITE.into());
    }
    Ok(())
}

pub(super) fn confirm_and_install(
    window: &WebviewWindow,
    pending: &mut Pending,
    local: &Info,
) -> Outcome<bool> {
    let file = pending.download.as_mut().ok_or("请先下载并校验更新")?;
    let runner = window.state::<Runner>();
    let _idle = runner.idle_for_update()?;
    let kind = if local.portable {
        "免安装版将原位更新，旧版保留在同目录的 .bak 文件。"
    } else {
        "将运行已验签的 Windows 安装程序。"
    };
    let accepted = window
        .dialog()
        .message(format!(
            "安装 Dockyard {} 并重启？\n\n{kind}\n重启会断开 SSH、集群和 MCP 会话。未保存的临时草稿会丢失，请确认已保存。",
            pending.update.version
        ))
        .title("Dockyard 更新")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancel)
        .blocking_show();
    if !accepted {
        return Ok(false);
    }
    let mut bytes = Vec::new();
    file.rewind().map_err(|_| SIGNATURE)?;
    file.take(PACKAGE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| SIGNATURE)?;
    if bytes.len() > PACKAGE_LIMIT || !bytes.starts_with(b"MZ") {
        return Err(SIGNATURE.into());
    }
    pending.update.verify(&bytes).map_err(|_| SIGNATURE)?;
    crate::privacy::clipboard::clear_pending();
    window.state::<crate::privacy::Sessions>().clear();
    if local.portable {
        let exe = tauri::utils::platform::current_exe().map_err(|_| WRITE)?;
        replace_portable(&exe, &local.version, &bytes)?;
        window.app_handle().request_restart();
    } else {
        pending
            .update
            .install(bytes)
            .map_err(|_| "无法启动更新安装程序，请检查磁盘空间、系统权限和安全软件")?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portable_update_preserves_original_and_never_reuses_backup() {
        let directory = tempfile::tempdir().unwrap();
        let binary = directory.path().join("开发 坞.exe");
        let backup = directory.path().join("开发 坞.exe.0.10.0.bak");
        fs::write(&binary, b"old").unwrap();
        replace_portable(&binary, "0.10.0", b"new").unwrap();
        assert!(replace_portable(&binary, "0.10.0", b"another").is_err());
        assert_eq!(fs::read(&binary).unwrap(), b"new");
        assert_eq!(fs::read(backup).unwrap(), b"old");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 2);
    }
}
