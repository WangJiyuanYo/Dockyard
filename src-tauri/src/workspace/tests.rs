use super::*;
use std::process::Command;
use std::time::Duration;
use tempfile::tempdir;

fn fixture() -> (tempfile::TempDir, PathBuf) {
    let temp = tempdir().unwrap();
    let directory = dunce::canonicalize(temp.path()).unwrap();
    (temp, directory)
}

#[test]
fn package_manager_and_build_markers_are_detected_together() {
    let (_temp, directory) = fixture();
    fs::write(
        directory.join("package.json"),
        r#"{"packageManager":"pnpm@10.0.0","scripts":{"build":"echo ok"}}"#,
    )
    .unwrap();
    for marker in [
        "pom.xml",
        "build.gradle.kts",
        "pyproject.toml",
        "Cargo.toml",
    ] {
        fs::write(directory.join(marker), "").unwrap();
    }
    let data = discovery::inspect(&directory).unwrap();
    for name in ["pnpm", "Cargo", "Maven", "Gradle", "Python"] {
        assert!(data.stack.iter().any(|label| label == name));
    }
    assert!(!data.stack.iter().any(|label| label == "npm"));
    assert_eq!(data.scripts, ["build"]);
}

#[test]
fn script_discovery_limits_count_and_rejects_ambiguous_names() {
    let (_temp, directory) = fixture();
    let mut scripts = serde_json::Map::new();
    for index in 0..160 {
        scripts.insert(format!("test:{index}"), serde_json::json!("echo ok"));
    }
    for name in ["", "-dev", "a b", "a\nb", "a&b", "a|b"] {
        scripts.insert(name.to_string(), serde_json::json!("echo invalid"));
    }
    fs::write(
        directory.join("package.json"),
        serde_json::json!({ "scripts": scripts }).to_string(),
    )
    .unwrap();
    let data = discovery::inspect(&directory).unwrap();
    assert_eq!(data.scripts.len(), 128);
    assert!(data.scripts.iter().all(|name| name.starts_with("test:")));
}

#[test]
fn unicode_paths_with_spaces_and_mixed_case_extensions_are_supported() {
    let (_temp, directory) = fixture();
    let document = directory.join("工作 笔记.Md");
    fs::write(&document, "read only").unwrap();
    assert_eq!(
        launch::resolve(&directory, "工作 笔记.Md").unwrap(),
        document
    );
    assert!(launch::safe_file(&document));
    assert!(!launch::safe_file(&directory.join("说明.md.EXE")));
    assert!(launch::resolve(&directory, "不存在.md").is_err());
}

#[test]
fn scan_limits_depth_and_skips_dependencies() {
    let (_temp, directory) = fixture();
    for path in [
        "one",
        "one/packages/web",
        "one/packages/web/deep",
        "one/packages/web/deep/hidden",
        "node_modules/library",
        ".cache/other",
        "one/target/generated",
        "two/.venv/library",
    ] {
        let project = directory.join(path);
        fs::create_dir_all(&project).unwrap();
        fs::write(project.join("package.json"), "{}").unwrap();
    }
    fs::create_dir(directory.join("two/.git")).unwrap();
    let found = discovery::scan(directory.clone()).unwrap();
    let expected = ["one", "one/packages/web", "one/packages/web/deep", "two"].map(|path| {
        dunce::canonicalize(directory.join(path))
            .unwrap()
            .to_string_lossy()
            .into_owned()
    });
    assert_eq!(found, expected);
}

#[tokio::test]
async fn inspection_is_serializable_and_never_runs_scripts() {
    let (_temp, directory) = fixture();
    fs::write(
        directory.join("package.json"),
        r#"{
            "dependencies":{"react":"18"},
            "devDependencies":{"vite":"6"},
            "scripts":{"dev":"echo ran > marker", "bad & name":"x", "test:ui":"x", "test":false}
        }"#,
    )
    .unwrap();
    fs::write(directory.join("Cargo.toml"), "").unwrap();
    let info = inspect(directory.to_string_lossy().into_owned())
        .await
        .unwrap();
    assert!(info.git.is_none());
    assert_eq!(info.scripts, ["dev", "test:ui"]);
    assert_eq!(
        info.stack,
        ["Cargo", "Node.js", "React", "Rust", "Vite", "npm"]
    );
    assert!(!directory.join("marker").exists());
    let json = serde_json::to_value(info).unwrap();
    assert_eq!(json["path"], directory.to_string_lossy().as_ref());
    assert!(json["git"].is_null());
    fs::write(directory.join("package.json"), "{").unwrap();
    assert!(discovery::inspect(&directory).unwrap().scripts.is_empty());
}

#[test]
fn resources_accept_only_web_links_and_supported_documents() {
    assert_eq!(
        launch::web("https://example.org/a b?q=1").unwrap().unwrap(),
        "https://example.org/a%20b?q=1"
    );
    for address in [
        "file:///C:/x.cmd",
        "javascript:alert(1)",
        "data:text/html,example",
        "shell:AppsFolder",
        "ms-settings:display",
        "https://user@example.org/",
        "https:///example.org",
        "https://example.org\n",
        "https:\\\\example.org",
    ] {
        assert!(launch::web(address).is_err(), "{address}");
    }
    for name in [
        "readme.md.exe",
        "a.cmd",
        "b.PS1",
        "c.lnk",
        "d.url",
        "e.js",
        "f.hta",
        "g.scr",
    ] {
        assert!(!launch::safe_file(Path::new(name)), "{name}");
    }
    assert!(launch::safe_file(Path::new("说明.PDF")));
}

#[test]
fn relative_paths_stay_local_and_custom_idea_needs_confirmation() {
    let (_temp, directory) = fixture();
    let project = directory.join("project");
    fs::create_dir(&project).unwrap();
    let file = project.join("a & b.txt");
    fs::write(&file, "").unwrap();
    assert_eq!(launch::resolve(&project, "a & b.txt").unwrap(), file);
    assert_eq!(
        launch::resolve(&project, file.to_str().unwrap()).unwrap(),
        file
    );
    let program = directory.join("idea64.exe");
    fs::write(&program, "").unwrap();
    assert!(launch::resolve(&project, "../idea64.exe").is_err());
    assert!(launch::resolve(&project, "a.txt:stream").is_err());
    assert!(launch::idea_executable(program.to_str()).unwrap().1);
    assert!(launch::idea_executable(file.to_str()).is_err());
    #[cfg(windows)]
    for path in [r"\\host\share\file.txt", r"\\?\C:\a", r"C:\a:b", r"C:a"] {
        assert!(local(Path::new(path)).is_err());
    }
}

#[test]
fn events_include_git_state_and_ignore_generated_content() {
    let base = Path::new("project");
    for path in [
        "src/lib.rs",
        ".git/HEAD",
        ".git/index",
        ".git/refs/heads/main",
    ] {
        assert!(watch::relevant(base, &base.join(path)));
    }
    for path in [
        "node_modules/a",
        ".git/objects/a",
        "src-tauri/target/a",
        ".git/index.lock",
    ] {
        assert!(!watch::relevant(base, &base.join(path)));
    }
    assert!(!watch::relevant(base, Path::new("other/file")));
}

#[tokio::test]
async fn event_burst_coalesces_and_disconnect_stops() {
    let (send, mut receive) = tokio::sync::watch::channel(());
    send.send(()).unwrap();
    {
        let refresh = watch::settled(&mut receive);
        tokio::pin!(refresh);
        assert!(
            tokio::time::timeout(Duration::from_millis(50), &mut refresh)
                .await
                .is_err()
        );
        send.send(()).unwrap();
        send.send(()).unwrap();
        assert!(tokio::time::timeout(Duration::from_secs(3), refresh)
            .await
            .unwrap());
    }
    drop(send);
    assert!(!watch::settled(&mut receive).await);
}

#[test]
fn remote_does_not_expose_user_info_or_query() {
    let config = "[remote \"origin\"]\n url = https://user@example.org/team/app?key=secret#ref";
    assert_eq!(git::origin(config), "https://example.org/team/app");
    for value in [
        "git@example.org:team/app.git",
        "ssh://git@example.org:2222/team/app.git",
    ] {
        let config = format!("[remote \"origin\"]\n url = {value}");
        assert_eq!(git::origin(&config), "https://example.org/team/app");
    }
    assert_eq!(git::origin("[remote \"origin\"]\nurl = file:///app"), "");
    assert_eq!(git::origin("[include]\n path = ../other"), "");
}

fn fixture_git(directory: &Path, args: &[&str]) {
    let mut command = Command::new(git::executable(directory).expect("Git required for this test"));
    command.env_clear();
    for name in ["SystemRoot", "WINDIR", "SystemDrive", "TEMP", "TMP"] {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
    let output = command
        .current_dir(directory)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", directory.join("absent"))
        .args(["-c", "user.name=Dockyard"])
        .args(["-c", "user.email=test@example.org"])
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[tokio::test]
async fn git_reads_history_and_changes_without_loading_local_commands() {
    let (_temp, directory) = fixture();
    fixture_git(&directory, &["init", "-b", "main"]);
    let empty = git::inspect(directory.clone()).await.unwrap();
    assert_eq!(empty.branch, "main");
    assert!(empty.commit.is_empty() && empty.recent.is_empty());
    fs::write(directory.join("note.txt"), "first\n").unwrap();
    fixture_git(&directory, &["add", "note.txt"]);
    fixture_git(&directory, &["commit", "-m", "first | message"]);
    fs::write(directory.join("note.txt"), "second version\n").unwrap();
    fs::write(directory.join(".gitattributes"), "*.txt filter=local\n").unwrap();
    fs::write(
        directory.join(".git/config"),
        "[core]\n fsmonitor = echo touched > marker\n hooksPath = unsafe\n\
         [filter \"local\"]\n clean = false\n required = true\n\
         [remote \"origin\"]\n url = https://example.org/team/app\n",
    )
    .unwrap();
    let index = fs::read(directory.join(".git/index")).unwrap();
    let data = git::inspect(directory.clone()).await.unwrap();
    assert!(!directory.join("marker").exists());
    assert_eq!(fs::read(directory.join(".git/index")).unwrap(), index);
    assert_eq!(data.branch, "main");
    assert_eq!(data.remote, "https://example.org/team/app");
    assert_eq!(data.recent[0].message, "first | message");
    assert_eq!(data.commit, data.recent[0].hash);
    assert!(data.changes.iter().any(|line| line == " M note.txt"));
    assert!(data.changes.iter().any(|line| line == "?? .gitattributes"));
    fs::write(directory.join(".git/HEAD"), "ref: refs/heads/../../config").unwrap();
    assert!(git::inspect(directory).await.is_none());
}
