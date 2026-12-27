use super::{command::label, files::unsafe_text, Context, Outcome};
use serde::Deserialize;
use std::collections::HashSet;

const INVALID_VERSION: &str = "无法读取 kubectl 客户端版本";
const INVALID_CONFIG: &str = "kubeconfig 中的上下文无效或重复，请检查配置";

#[derive(Deserialize)]
struct Version {
    #[serde(rename = "clientVersion")]
    client: Client,
}

#[derive(Deserialize)]
struct Client {
    #[serde(rename = "gitVersion")]
    version: String,
}

pub(super) fn version(bytes: &[u8]) -> Outcome<String> {
    let data: Version = serde_json::from_slice(bytes).map_err(|_| INVALID_VERSION)?;
    let version = data.client.version;
    if !version.starts_with('v')
        || version.len() > 128
        || !version.as_bytes().get(1).is_some_and(u8::is_ascii_digit)
        || !version
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".-+_".contains(&byte))
    {
        return Err(INVALID_VERSION.into());
    }
    Ok(version)
}

#[derive(Deserialize)]
struct Config {
    #[serde(default, rename = "current-context")]
    current: String,
    contexts: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    name: String,
    context: Details,
}

#[derive(Deserialize)]
struct Details {
    cluster: String,
    #[serde(default)]
    namespace: String,
}

fn safe_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 512
        && value.trim() == value
        && !value.starts_with('-')
        && !unsafe_text(value)
}

pub(super) fn summary(bytes: &[u8]) -> Outcome<(String, Vec<Context>)> {
    let data: Config = serde_json::from_slice(bytes).map_err(|_| INVALID_CONFIG)?;
    if data.contexts.is_empty() || data.contexts.len() > 4096 {
        return Err(INVALID_CONFIG.into());
    }
    let mut names = HashSet::new();
    let mut contexts = Vec::with_capacity(data.contexts.len());
    for Entry { name, context } in data.contexts {
        let Details { cluster, namespace } = context;
        if !safe_name(&name)
            || !safe_name(&cluster)
            || !names.insert(name.clone())
            || (!namespace.is_empty() && !label(&namespace))
        {
            return Err(INVALID_CONFIG.into());
        }
        contexts.push(Context {
            name,
            cluster,
            namespace: if namespace.is_empty() {
                "default".into()
            } else {
                namespace
            },
        });
    }
    let current = if names.contains(&data.current) {
        data.current
    } else {
        String::new()
    };
    Ok((current, contexts))
}
