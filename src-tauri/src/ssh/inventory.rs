use serde::Serialize;
use std::collections::HashSet;

pub(crate) mod shared;

pub(super) const SCRIPT: &str = include_str!("inventory/collect.sh");

const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_LINE: usize = 16 * 1024;
const MAX_JAVA: usize = 512;
const MAX_DOCKER: usize = 4096;
const MAX_PORTS: usize = 256;
const INCOMPLETE: &str = "SSH 服务清单缺失或被截断，无法确认采集结果。";
const INVALID: &str = "SSH 服务清单格式无效，已拒绝异常数据。";
const TOO_LARGE: &str = "SSH 服务清单超过安全上限，结果不完整。";

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Inventory {
    java: Vec<JavaService>,
    docker: Vec<Container>,
    docker_version: String,
    warnings: Vec<&'static str>,
}

#[derive(Debug, Serialize)]
struct JavaService {
    pid: u32,
    name: String,
    path: String,
    cwd: String,
    executable: String,
    ports: Vec<u16>,
}

#[derive(Debug, Serialize)]
struct Container {
    id: String,
    name: String,
    image: String,
    state: String,
    status: String,
    ports: String,
    networks: String,
    project: String,
    service: String,
}

pub(super) fn parse(stdout: &[u8]) -> Result<Inventory, String> {
    if stdout.len() > MAX_BYTES {
        return Err(TOO_LARGE.into());
    }
    let mut lines = std::str::from_utf8(stdout).map_err(|_| INVALID)?.lines();
    if !stdout.ends_with(b"\n")
        || lines.next() != Some("DOCKYARD_INVENTORY_V1")
        || lines.next_back() != Some("END")
    {
        return Err(INCOMPLETE.into());
    }

    let mut result = Inventory::default();
    let mut pids = HashSet::new();
    let mut containers = HashSet::new();
    let mut docker_reported = false;
    for (index, line) in lines.enumerate() {
        if line.len() > MAX_LINE || index >= MAX_JAVA + MAX_DOCKER + 32 {
            return Err(TOO_LARGE.into());
        }
        let (kind, data) = line.split_once('\t').ok_or(INVALID)?;
        match kind {
            "J" => {
                if result.java.len() >= MAX_JAVA {
                    return Err(TOO_LARGE.into());
                }
                let service = parse_java(data)?;
                if !pids.insert(service.pid) {
                    return Err(INVALID.into());
                }
                result.java.push(service);
            }
            "D" => {
                if result.docker.len() >= MAX_DOCKER {
                    return Err(TOO_LARGE.into());
                }
                let container = parse_container(data)?;
                if !containers.insert(container.id.clone()) {
                    return Err(INVALID.into());
                }
                result.docker.push(container);
            }
            "V" if result.docker_version.is_empty() => {
                let version = serde_json::from_str::<String>(data).map_err(|_| INVALID)?;
                if version.len() > 128
                    || !version.starts_with(|ch: char| ch.is_ascii_digit())
                    || !version
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b".+-_~".contains(&byte))
                {
                    return Err(INVALID.into());
                }
                result.docker_version = version;
                docker_reported = true;
            }
            "W" => {
                let message = warning(data).ok_or(INVALID)?;
                if !result.warnings.contains(&message) {
                    result.warnings.push(message);
                }
                docker_reported |= data.starts_with("docker_") || matches!(data, "tools" | "limit");
            }
            _ => return Err(INVALID.into()),
        }
    }
    if !docker_reported {
        return Err(INCOMPLETE.into());
    }
    Ok(result)
}

fn parse_java(data: &str) -> Result<JavaService, &'static str> {
    let mut fields = data.split('\t');
    let pid = fields.next().ok_or(INVALID)?;
    let name = fields.next().ok_or(INVALID)?;
    let path = fields.next().ok_or(INVALID)?;
    let cwd = fields.next().ok_or(INVALID)?;
    let executable = fields.next().ok_or(INVALID)?;
    let listeners = fields.next().ok_or(INVALID)?;
    if fields.next().is_some()
        || !pid.bytes().all(|byte| byte.is_ascii_digit())
        || !safe_text(name, 1024)
        || [path, cwd, executable]
            .iter()
            .any(|value| !value.is_empty() && (!value.starts_with('/') || !safe_text(value, 4096)))
    {
        return Err(INVALID);
    }
    let pid = pid.parse::<u32>().map_err(|_| INVALID)?;
    if pid == 0 || pid > i32::MAX as u32 {
        return Err(INVALID);
    }
    let mut ports = Vec::new();
    if !listeners.is_empty() {
        for port in listeners.split(',') {
            if ports.len() >= MAX_PORTS {
                return Err(TOO_LARGE);
            }
            if !port.bytes().all(|byte| byte.is_ascii_digit()) {
                return Err(INVALID);
            }
            let port = port.parse::<u16>().map_err(|_| INVALID)?;
            if port == 0 {
                return Err(INVALID);
            }
            ports.push(port);
        }
        ports.sort_unstable();
        ports.dedup();
    }
    Ok(JavaService {
        pid,
        name: name.into(),
        path: path.into(),
        cwd: cwd.into(),
        executable: executable.into(),
        ports,
    })
}

fn parse_container(data: &str) -> Result<Container, &'static str> {
    let fields = serde_json::from_str::<[String; 9]>(data).map_err(|_| INVALID)?;
    if !fields.iter().all(|value| safe_text(value, 8192)) {
        return Err(INVALID);
    }
    let [id, name, image, state, status, ports, networks, project, service] = fields;
    if id.is_empty()
        || id.len() > 64
        || !id.bytes().all(|byte| byte.is_ascii_hexdigit())
        || ![&project, &service].iter().all(|field| {
            field.len() <= 256
                && field
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
        })
    {
        return Err(INVALID);
    }
    Ok(Container {
        id,
        name,
        image,
        state,
        status,
        ports,
        networks,
        project,
        service,
    })
}

fn safe_text(text: &str, max: usize) -> bool {
    text.len() <= max
        && !text.chars().any(|ch| {
            ch.is_control() || matches!(ch, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
}

fn warning(code: &str) -> Option<&'static str> {
    Some(match code {
        "tools" => "远端缺少 awk 或 head，无法安全采集 Java 和 Docker 信息。",
        "proc_missing" => "无法读取 Linux /proc，可能未挂载或权限不足，未采集 Java 进程。",
        "proc_hidden" => "远端限制了 /proc 的可见性，仅能列出当前用户可见的 Java 进程。",
        "java_tools" => "远端缺少 readlink 或 od，Java 路径和启动目标可能不全。",
        "java_details" => "Java 进程权限不足或已退出，部分路径或启动目标无法读取。",
        "java_target" => "部分 Java 启动目标无法安全识别，名称或 JAR 路径可能不全。",
        "ss_missing" => "ss 缺失或查询失败，已改用 /proc 查询 TCP 监听端口。",
        "java_ports" => "进程 socket 权限不足或 TCP 表读取失败，Java 监听端口可能不全。",
        "docker_missing" => "远端缺少 Docker 客户端，未采集容器信息。",
        "docker_socket" => "未找到本机 Docker Unix socket，守护进程可能未启动或当前用户无权访问。",
        "docker_permission" => "当前用户无权访问本机 Docker Unix socket，未采集容器信息。",
        "docker_version" => "无法获取本机 Docker 服务端版本，可能权限不足或服务不可用。",
        "docker_query" => {
            "本机 Docker 容器查询失败或超时，请检查 socket 权限和守护进程状态，结果可能不全。"
        }
        "docker_format" => "Docker 返回了异常或过长的字段，部分容器信息已忽略。",
        "limit" => "采集数据超过安全上限，服务清单可能不全。",
        _ => return None,
    })
}

#[cfg(test)]
mod tests;
