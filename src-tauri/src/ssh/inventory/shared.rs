use super::{warning, Inventory};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::net::IpAddr;
use std::ops::RangeInclusive;

const MAX_PAGE_BYTES: usize = 200 * 1024;

#[derive(Copy, Clone)]
pub(crate) enum Kind {
    Java,
    Docker,
}

pub(crate) struct Filter {
    pub(crate) query: String,
    pub(crate) port: Option<u16>,
    pub(crate) offset: usize,
    pub(crate) limit: usize,
    pub(crate) paths: bool,
}

pub(crate) fn page(data: &Inventory, kind: Kind, filter: &Filter) -> Result<Value, String> {
    let words = filter
        .query
        .split_whitespace()
        .map(str::to_ascii_lowercase)
        .collect::<Vec<_>>();
    let matches = |mut text: String| {
        text.make_ascii_lowercase();
        words.iter().all(|word| text.contains(word))
    };
    let warnings = scoped_warnings(data, kind);
    match kind {
        Kind::Java => {
            let mut rows = Vec::new();
            let mut ports = HashSet::new();
            for process in &data.java {
                if filter
                    .port
                    .is_some_and(|port| !process.ports.contains(&port))
                {
                    continue;
                }
                let name = if filter.paths {
                    process.name.as_str()
                } else {
                    match process.name.rsplit(['/', '\\']).next() {
                        Some("." | "..") | None => "",
                        Some(leaf) => leaf,
                    }
                };
                if !words.is_empty() {
                    let mut text = format!("{} {name}", process.pid);
                    for port in &process.ports {
                        text.push(' ');
                        text.push_str(&port.to_string());
                    }
                    if filter.paths {
                        for path in [&process.path, &process.cwd, &process.executable] {
                            text.push(' ');
                            text.push_str(path);
                        }
                    }
                    if !matches(text) {
                        continue;
                    }
                }
                ports.extend(process.ports.iter().copied());
                rows.push((process, name));
            }
            let stats = json!({ "distinctPorts": ports.len() });
            let items = rows.into_iter().map(|(process, name)| {
                if filter.paths {
                    json!(process)
                } else {
                    json!({ "pid": process.pid, "name": name, "ports": process.ports })
                }
            });
            paginate(items, filter, warnings, stats)
        }
        Kind::Docker => {
            let mut rows = Vec::new();
            let mut running = 0;
            let mut services = HashSet::new();
            for container in &data.docker {
                if filter
                    .port
                    .is_some_and(|port| !has_port(&container.ports, port))
                {
                    continue;
                }
                if !words.is_empty()
                    && !matches(
                        [
                            container.id.as_str(),
                            &container.name,
                            &container.image,
                            &container.state,
                            &container.status,
                            &container.ports,
                            &container.networks,
                            &container.project,
                            &container.service,
                        ]
                        .join(" "),
                    )
                {
                    continue;
                }
                if container.state.eq_ignore_ascii_case("running") {
                    running += 1;
                }
                if !container.service.is_empty() {
                    services.insert((&container.project, &container.service));
                }
                rows.push(container);
            }
            let stats = json!({
                "running": running,
                "composeServices": services.len(),
                "dockerVersion": data.docker_version,
            });
            let items = rows.into_iter().map(|container| json!(container));
            paginate(items, filter, warnings, stats)
        }
    }
}

fn scoped_warnings(data: &Inventory, kind: Kind) -> Vec<&'static str> {
    let codes: &[&str] = match kind {
        Kind::Java => &[
            "proc_missing",
            "proc_hidden",
            "java_tools",
            "java_details",
            "java_target",
            "ss_missing",
            "java_ports",
        ],
        Kind::Docker => &[
            "docker_missing",
            "docker_socket",
            "docker_permission",
            "docker_version",
            "docker_query",
            "docker_format",
        ],
    };
    data.warnings
        .iter()
        .filter_map(|&message| {
            if warning("tools") == Some(message) {
                Some("远端缺少 awk 或 head，无法安全采集服务清单。")
            } else if warning("limit") == Some(message)
                || codes.iter().any(|code| warning(code) == Some(message))
            {
                Some(message)
            } else {
                None
            }
        })
        .collect()
}

fn port_range(text: &str) -> Option<RangeInclusive<u16>> {
    let number = |part: &str| {
        if !part.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        part.parse::<u16>().ok().filter(|port| *port != 0)
    };
    let (first, last) = text.split_once('-').unwrap_or((text, text));
    let range = number(first)?..=number(last)?;
    (!range.is_empty()).then_some(range)
}

fn host_ports(text: &str) -> Option<RangeInclusive<u16>> {
    let Some((address, ports)) = text.rsplit_once(':') else {
        return port_range(text);
    };
    let address = address
        .strip_prefix('[')
        .and_then(|address| address.strip_suffix(']'))
        .unwrap_or(address);
    if !matches!(address, "" | "*") && address.parse::<IpAddr>().is_err() {
        return None;
    }
    port_range(ports)
}

fn has_port(ports: &str, port: u16) -> bool {
    ports.split(',').any(|entry| {
        let endpoint = match entry.trim().rsplit_once('/') {
            Some((endpoint, protocol))
                if ["tcp", "udp", "sctp"]
                    .iter()
                    .any(|name| protocol.eq_ignore_ascii_case(name)) =>
            {
                endpoint.trim()
            }
            Some(_) => return false,
            None => entry.trim(),
        };
        if let Some((host, container)) = endpoint.split_once("->") {
            match (host_ports(host.trim()), port_range(container.trim())) {
                (Some(published), Some(target)) => {
                    published.contains(&port) || target.contains(&port)
                }
                _ => false,
            }
        } else {
            endpoint.parse::<IpAddr>().is_err()
                && host_ports(endpoint).is_some_and(|range| range.contains(&port))
        }
    })
}

fn encoded_size(value: &Value) -> Result<usize, String> {
    serde_json::to_vec(value)
        .map(|bytes| bytes.len())
        .map_err(|_| "服务清单序列化失败。".to_owned())
}

fn paginate(
    items: impl ExactSizeIterator<Item = Value>,
    filter: &Filter,
    warnings: Vec<&'static str>,
    stats: Value,
) -> Result<Value, String> {
    let total = items.len();
    let mut page = json!({
        "total": total,
        "offset": filter.offset,
        "nextOffset": null,
        "items": [],
        "warnings": warnings,
        "stats": stats,
    });
    let mut size = encoded_size(&page)? - "null".len();
    let mut selected = Vec::new();
    for item in items.skip(filter.offset).take(filter.limit) {
        let end = filter.offset + selected.len() + 1;
        let next = json!((end < total).then_some(end));
        let added = usize::from(!selected.is_empty()) + encoded_size(&item)?;
        if size + added + encoded_size(&next)? > MAX_PAGE_BYTES {
            if selected.is_empty() {
                return Err("单条服务记录超过输出上限，无法分页。".into());
            }
            break;
        }
        size += added;
        selected.push(item);
        page["nextOffset"] = next;
    }
    page["items"] = Value::Array(selected);
    Ok(page)
}

#[cfg(test)]
mod tests;
