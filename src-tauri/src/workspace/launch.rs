use super::canonical;
use std::path::{Component, Path, PathBuf};
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use url::Url;

fn user_directory() -> Option<PathBuf> {
    let profile = PathBuf::from(std::env::var_os("USERPROFILE")?);
    Some(Path::new(r"D:\Users").join(profile.file_name()?))
}

fn confirm(app: &AppHandle, message: String) -> Result<(), String> {
    if app
        .dialog()
        .message(message)
        .title("Dockyard · 确认打开")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancel)
        .blocking_show()
    {
        Ok(())
    } else {
        Err("已取消打开".into())
    }
}

fn misleading(text: &str) -> bool {
    text.chars().any(|ch| {
        ch.is_control() || matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    })
}

pub(super) fn web(value: &str) -> Result<Option<String>, String> {
    if value.is_empty() || misleading(value) || value.trim() != value {
        return Err("资源地址无效".into());
    }
    if Path::new(value).is_absolute() {
        return Ok(None);
    }
    let Some((scheme, rest)) = value.split_once(':') else {
        return Ok(None);
    };
    if !(scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
        || !rest.starts_with("//")
        || rest[2..].starts_with('/')
        || value.contains(['\\', '"'])
    {
        return Err("仅允许 HTTP 或 HTTPS 链接和本地文件".into());
    }
    let url = Url::parse(value).map_err(|_| "链接格式无效")?;
    let authority = rest[2..].split(['/', '?', '#']).next().unwrap_or_default();
    if !url.has_host() || !url.username().is_empty() || authority.contains('@') {
        return Err("链接缺少主机或含有身份信息".into());
    }
    Ok(Some(url.to_string()))
}

pub(super) fn resolve(root: &Path, input: &str) -> Result<PathBuf, String> {
    if input.is_empty() || misleading(input) {
        return Err("目标路径无效".into());
    }
    let path = Path::new(input);
    if path.is_absolute() {
        return canonical(path);
    }
    if input.contains(':')
        || path
            .components()
            .any(|part| !matches!(part, Component::Normal(_) | Component::CurDir))
    {
        return Err("相对路径必须位于项目内".into());
    }
    let file = canonical(&root.join(path))?;
    if !file.starts_with(root) {
        return Err("路径指向项目外部，请显式选择绝对路径".into());
    }
    Ok(file)
}

pub(super) fn safe_file(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|part| part.to_str())
        .unwrap_or_default();
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "txt"
            | "log"
            | "md"
            | "markdown"
            | "json"
            | "jsonl"
            | "yaml"
            | "yml"
            | "toml"
            | "csv"
            | "tsv"
            | "pdf"
            | "docx"
            | "xlsx"
            | "pptx"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "bmp"
            | "ico"
            | "avif"
            | "mp3"
            | "wav"
            | "mp4"
            | "webm"
    )
}

pub(super) fn idea_executable(value: Option<&str>) -> Result<(PathBuf, bool), String> {
    let default =
        user_directory().map(|root| root.join(r"PycharmProjects\IntelliJ IDEA\bin\idea64.exe"));
    let input = value
        .filter(|value| !value.trim().is_empty())
        .map(Path::new)
        .or(default.as_deref())
        .ok_or("请在设置中选择 IDEA 路径")?;
    let path = canonical(input)?;
    let display = path.to_string_lossy();
    if !path.is_file()
        || misleading(&display)
        || !path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
    {
        return Err("请选择本机 IDEA 的 .exe 文件".into());
    }
    let custom =
        !default.is_some_and(|program| display.eq_ignore_ascii_case(&program.to_string_lossy()));
    Ok((path, custom))
}

pub(super) fn open(
    app: &AppHandle,
    root: &Path,
    kind: &str,
    target: Option<&str>,
    line: Option<u32>,
    idea: Option<&str>,
) -> Result<(), String> {
    let target = target.filter(|value| !value.is_empty());
    if kind == "resource" {
        if let Some(url) = web(target.ok_or("请选择资源")?)? {
            return platform::open(&url);
        }
    } else if !matches!(kind, "idea" | "code" | "terminal" | "folder") {
        return Err("不支持的打开方式".into());
    }
    let file = match target {
        Some(input) => resolve(root, input)?,
        None => root.to_owned(),
    };
    if !file.is_dir() && !file.is_file() {
        return Err("目标必须是普通文件或目录".into());
    }
    if kind == "resource" && (!file.is_file() || !safe_file(&file)) {
        return Err("仅可打开受支持的文档、图片或音视频文件".into());
    }
    if !file.starts_with(root) {
        confirm(
            app,
            format!("目标在项目目录之外，是否继续打开？\n\n{}", file.display()),
        )?;
    }
    let directory = if file.is_file() {
        file.parent().ok_or("目标没有父目录")?
    } else {
        &file
    };
    let line = line.filter(|number| *number > 0 && file.is_file());
    match kind {
        "resource" => platform::open(&file.to_string_lossy()),
        "folder" => platform::open(&directory.to_string_lossy()),
        "terminal" => platform::terminal(directory),
        "idea" => {
            let (program, custom) = idea_executable(idea)?;
            if custom {
                confirm(
                    app,
                    format!(
                        "即将运行自定义程序，请确认你信任此文件。\n\n程序：{}\n目标：{}",
                        program.display(),
                        file.display()
                    ),
                )?;
            }
            platform::editor(&program, &file, line, true)
        }
        "code" => platform::editor(&platform::code()?, &file, line, false),
        _ => Err("不支持的打开方式".into()),
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::env;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::ptr::null;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            window: isize,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show: i32,
        ) -> isize;
    }

    pub(super) fn open(target: &str) -> Result<(), String> {
        let file: Vec<_> = target.encode_utf16().chain([0]).collect();
        let verb: Vec<_> = "open".encode_utf16().chain([0]).collect();
        let result = unsafe { ShellExecuteW(0, verb.as_ptr(), file.as_ptr(), null(), null(), 1) };
        if result > 32 {
            Ok(())
        } else {
            Err(format!("系统无法打开目标，请检查默认应用（{result}）"))
        }
    }

    pub(super) fn code() -> Result<PathBuf, String> {
        let mut candidates = Vec::new();
        if let Some(root) = user_directory() {
            candidates.push(root.join(r"AppData\Local\Programs\Microsoft VS Code\Code.exe"));
        }
        if let Some(local) = env::var_os("LOCALAPPDATA") {
            candidates.push(PathBuf::from(local).join(r"Programs\Microsoft VS Code\Code.exe"));
        }
        for variable in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(base) = env::var_os(variable) {
                candidates.push(PathBuf::from(base).join(r"Microsoft VS Code\Code.exe"));
            }
        }
        candidates
            .into_iter()
            .filter_map(|candidate| canonical(&candidate).ok())
            .find(|candidate| candidate.is_file())
            .ok_or_else(|| "未找到 VS Code 桌面程序".into())
    }

    pub(super) fn terminal(directory: &Path) -> Result<(), String> {
        if let Some(local) = env::var_os("LOCALAPPDATA") {
            let terminal = PathBuf::from(local).join(r"Microsoft\WindowsApps\wt.exe");
            if Command::new(terminal)
                .args(["-d", "."])
                .current_dir(directory)
                .creation_flags(0x08000000)
                .spawn()
                .is_ok()
            {
                return Ok(());
            }
        }
        let system = env::var_os("SystemRoot").ok_or("未找到 Windows 系统目录")?;
        Command::new(PathBuf::from(system).join(r"System32\cmd.exe"))
            .arg("/D")
            .creation_flags(0x00000010)
            .current_dir(directory)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("无法启动终端：{error}"))
    }

    pub(super) fn editor(
        program: &Path,
        file: &Path,
        line: Option<u32>,
        idea: bool,
    ) -> Result<(), String> {
        let mut command = Command::new(program);
        match (idea, line) {
            (true, Some(number)) => command.arg("--line").arg(number.to_string()).arg(file),
            (false, Some(number)) => command
                .arg("--goto")
                .arg(format!("{}:{number}", file.display())),
            _ => command.arg(file),
        };
        command
            .current_dir(program.parent().ok_or("程序目录无效")?)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("无法启动编辑器：{error}"))
    }
}

#[cfg(not(windows))]
mod platform {
    use std::path::{Path, PathBuf};

    pub(super) fn open(_: &str) -> Result<(), String> {
        Err("仅支持 Windows 桌面".into())
    }

    pub(super) fn code() -> Result<PathBuf, String> {
        Err("仅支持 Windows 桌面".into())
    }

    pub(super) fn terminal(_: &Path) -> Result<(), String> {
        Err("仅支持 Windows 桌面".into())
    }

    pub(super) fn editor(_: &Path, _: &Path, _: Option<u32>, _: bool) -> Result<(), String> {
        Err("仅支持 Windows 桌面".into())
    }
}
