use super::{is_link, read_small, Inspection};
use serde_json::Value;
use std::collections::{BTreeSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};

const DEPTH: usize = 4;
const MAX_DIRS: usize = 4096;
const MAX_ENTRIES: usize = 100_000;
const MAX_PROJECTS: usize = 512;

const MARKERS: &[(&str, &str)] = &[
    ("package.json", "Node.js"),
    ("package-lock.json", "npm"),
    ("pnpm-lock.yaml", "pnpm"),
    ("pnpm-workspace.yaml", "pnpm"),
    ("yarn.lock", "Yarn"),
    ("tsconfig.json", "TypeScript"),
    ("Cargo.toml", "Rust"),
    ("Cargo.lock", "Cargo"),
    ("go.mod", "Go"),
    ("go.work", "Go"),
    ("pom.xml", "Maven"),
    ("build.gradle", "Gradle"),
    ("build.gradle.kts", "Gradle"),
    ("settings.gradle", "Gradle"),
    ("settings.gradle.kts", "Gradle"),
    ("pyproject.toml", "Python"),
    ("requirements.txt", "Python"),
    ("Pipfile", "Python"),
    ("setup.py", "Python"),
    ("composer.json", "PHP"),
    ("Gemfile", "Ruby"),
    ("CMakeLists.txt", "CMake"),
    ("Makefile", "Make"),
    ("pubspec.yaml", "Dart"),
    ("Package.swift", "Swift"),
    ("Dockerfile", "Docker"),
    ("compose.yaml", "Docker"),
    ("docker-compose.yml", "Docker"),
    ("tauri.conf.json", "Tauri"),
];

pub(super) fn ignored(name: &str) -> bool {
    if name.starts_with(".dockyard-git-") {
        return true;
    }
    matches!(
        name.to_ascii_lowercase().as_str(),
        ".git"
            | ".svn"
            | ".hg"
            | ".idea"
            | ".vscode"
            | "node_modules"
            | "bower_components"
            | "vendor"
            | ".pnpm-store"
            | ".yarn"
            | ".gradle"
            | ".m2"
            | ".venv"
            | "venv"
            | "__pycache__"
            | "site-packages"
            | ".tox"
            | ".cache"
            | "target"
            | "build"
            | "dist"
            | "out"
            | "bin"
            | "obj"
            | "coverage"
            | ".next"
            | ".nuxt"
            | ".turbo"
            | "$recycle.bin"
            | "system volume information"
    )
}

fn technology(name: &str) -> Option<&'static str> {
    if name.ends_with(".sln") || name.ends_with(".csproj") || name.ends_with(".slnx") {
        return Some(".NET");
    }
    MARKERS
        .iter()
        .find_map(|(marker, label)| (*marker == name).then_some(*label))
}

pub(super) fn scan(directory: PathBuf) -> Result<Vec<String>, String> {
    let mut pending = VecDeque::from([(directory, 0)]);
    let mut results = Vec::new();
    let mut remaining = MAX_ENTRIES;
    let mut queued = 1;
    while let Some((current, depth)) = pending.pop_front() {
        let entries = match fs::read_dir(&current) {
            Ok(entries) => entries,
            Err(error) if depth == 0 => return Err(format!("无法扫描目录：{error}")),
            Err(_) => continue,
        };
        let mut project = false;
        for entry in entries.take(remaining) {
            remaining -= 1;
            let Ok(entry) = entry else { continue };
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            if is_link(&metadata) {
                continue;
            }
            project |= name == ".git" || (metadata.is_file() && technology(&name).is_some());
            if depth < DEPTH
                && queued < MAX_DIRS
                && metadata.is_dir()
                && !ignored(&name)
                && !name.starts_with('.')
            {
                pending.push_back((entry.path(), depth + 1));
                queued += 1;
            }
        }
        if project {
            results.push(current.to_string_lossy().into_owned());
        }
        if results.len() == MAX_PROJECTS || remaining == 0 {
            break;
        }
    }
    results.sort();
    Ok(results)
}

pub(super) fn inspect(directory: &Path) -> Result<Inspection, String> {
    let mut stack = BTreeSet::new();
    let mut scripts = BTreeSet::new();
    let entries = fs::read_dir(directory).map_err(|error| format!("无法读取项目：{error}"))?;
    for entry in entries.take(MAX_ENTRIES).flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if let Some(label) = technology(&name) {
            if entry.file_type().is_ok_and(|kind| kind.is_file()) {
                stack.insert(label);
                if name == "Cargo.toml" {
                    stack.insert("Cargo");
                }
            }
        }
        if name == "src-tauri"
            && entry
                .metadata()
                .is_ok_and(|meta| meta.is_dir() && !is_link(&meta))
            && entry.path().join("tauri.conf.json").is_file()
        {
            stack.extend(["Tauri", "Rust"]);
        }
    }
    if let Some(package) = read_small(&directory.join("package.json"), 1024 * 1024)
        .and_then(|text| serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')).ok())
    {
        if let Some(manager) = package["packageManager"].as_str() {
            match manager.split('@').next() {
                Some("pnpm") => {
                    stack.insert("pnpm");
                }
                Some("yarn") => {
                    stack.insert("Yarn");
                }
                Some("npm") => {
                    stack.insert("npm");
                }
                _ => {}
            }
        }
        if !stack.contains("pnpm") && !stack.contains("Yarn") {
            stack.insert("npm");
        }
        for (dependency, label) in [
            ("react", "React"),
            ("vue", "Vue"),
            ("svelte", "Svelte"),
            ("@angular/core", "Angular"),
            ("next", "Next.js"),
            ("vite", "Vite"),
            ("typescript", "TypeScript"),
            ("@tauri-apps/api", "Tauri"),
            ("electron", "Electron"),
        ] {
            if ["dependencies", "devDependencies"]
                .iter()
                .any(|section| package[*section].get(dependency).is_some())
            {
                stack.insert(label);
            }
        }
        if let Some(entries) = package["scripts"].as_object() {
            for (name, value) in entries {
                if value.is_string()
                    && !name.is_empty()
                    && name.len() <= 128
                    && !name.starts_with('-')
                    && name
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"_:.-".contains(&byte))
                {
                    scripts.insert(name.clone());
                    if scripts.len() == 128 {
                        break;
                    }
                }
            }
        }
    }
    Ok(Inspection {
        path: directory.to_string_lossy().into_owned(),
        name: directory
            .file_name()
            .unwrap_or(directory.as_os_str())
            .to_string_lossy()
            .into_owned(),
        stack: stack.into_iter().map(str::to_owned).collect(),
        git: None,
        scripts: scripts.into_iter().collect(),
    })
}
