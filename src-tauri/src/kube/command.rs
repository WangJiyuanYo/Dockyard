use super::Outcome;

const DENIED: &str = "不支持该 Kubernetes 命令、资源名称或参数";

pub(super) struct Command {
    pub args: Vec<String>,
    pub change: Option<&'static str>,
}

pub(super) fn label(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 63
        && !value.starts_with('-')
        && !value.ends_with('-')
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

pub(super) fn name(value: &str) -> bool {
    value.len() <= 253 && value.split('.').all(label)
}

fn resource(value: &str) -> Outcome<&'static str> {
    match value {
        "pods" | "pod" | "po" => Ok("pods"),
        "deployments" | "deployment" | "deploy" => Ok("deployments"),
        "services" | "service" | "svc" => Ok("services"),
        "namespaces" | "namespace" | "ns" => Ok("namespaces"),
        "nodes" | "node" | "no" => Ok("nodes"),
        "events" | "event" | "ev" => Ok("events"),
        "statefulsets" | "statefulset" | "sts" => Ok("statefulsets"),
        "daemonsets" | "daemonset" | "ds" => Ok("daemonsets"),
        "replicasets" | "replicaset" | "rs" => Ok("replicasets"),
        "jobs" | "job" => Ok("jobs"),
        "ingresses" | "ingress" | "ing" => Ok("ingresses"),
        _ => Err(DENIED.into()),
    }
}

fn number(value: &str, prefix: &str) -> Outcome<i32> {
    value
        .strip_prefix(prefix)
        .filter(|digits| digits.bytes().all(|byte| byte.is_ascii_digit()))
        .and_then(|digits| digits.parse().ok())
        .ok_or_else(|| DENIED.into())
}

fn deployment(target: &str) -> Outcome<String> {
    let (kind, object) = target.split_once('/').ok_or(DENIED)?;
    if resource(kind)? != "deployments" || !name(object) {
        return Err(DENIED.into());
    }
    Ok(format!("deployment/{object}"))
}

impl Command {
    pub fn shared(kind: &str) -> Outcome<Self> {
        match kind {
            "pods" | "deployments" | "services" => Ok(Self {
                args: ["get", kind, "-o", "wide"].map(str::to_owned).into(),
                change: None,
            }),
            _ => Err("共享查询仅允许 pods、deployments、services".into()),
        }
    }

    pub fn parse(input: &str) -> Outcome<Self> {
        if input.len() > 1024 || !input.bytes().all(|byte| (b' '..=b'~').contains(&byte)) {
            return Err(DENIED.into());
        }
        let words: Vec<_> = input.split_ascii_whitespace().collect();
        let tokens = words.strip_prefix(&["kubectl"]).unwrap_or(&words);
        let mut change = None;
        let args = match tokens {
            [verb @ ("get" | "describe"), target, rest @ ..] => {
                let (kind, object, options) = match target.split_once('/') {
                    Some((kind, object)) => (kind, Some(object), rest),
                    None => match rest {
                        [object, options @ ..] if !object.starts_with('-') => {
                            (*target, Some(*object), options)
                        }
                        _ => (*target, None, rest),
                    },
                };
                let mut args = vec![verb.to_string(), resource(kind)?.into()];
                match object {
                    Some(object) if name(object) => args.push(object.into()),
                    None if *verb == "get" => {}
                    _ => return Err(DENIED.into()),
                }
                match options {
                    [] => {}
                    ["-o", format @ ("wide" | "name")] if *verb == "get" => {
                        args.extend(["-o".into(), format.to_string()]);
                    }
                    _ => return Err(DENIED.into()),
                }
                args
            }
            ["logs", pod, options @ ..] if name(pod) => logs(pod, options)?,
            ["rollout", "status", target, "--watch=false"] => vec![
                "rollout".into(),
                "status".into(),
                deployment(target)?,
                "--watch=false".into(),
            ],
            ["rollout", "restart", target] => {
                change = Some("重启部署");
                vec!["rollout".into(), "restart".into(), deployment(target)?]
            }
            ["scale", target, replicas] => {
                let count = number(replicas, "--replicas=")?;
                change = Some("调整副本数");
                vec![
                    "scale".into(),
                    deployment(target)?,
                    format!("--replicas={count}"),
                ]
            }
            _ => return Err(DENIED.into()),
        };
        Ok(Self { args, change })
    }
}

fn logs(pod: &str, mut options: &[&str]) -> Outcome<Vec<String>> {
    let mut args = vec!["logs".into(), pod.into()];
    let mut tail = None;
    let mut container = None;
    let mut previous = false;
    let mut timestamps = false;
    while let Some((flag, rest)) = options.split_first() {
        options = rest;
        match *flag {
            "-c" if container.is_none() => {
                let (value, remaining) = rest.split_first().ok_or(DENIED)?;
                if !label(value) {
                    return Err(DENIED.into());
                }
                container = Some(*value);
                options = remaining;
            }
            "--previous" if !previous => previous = true,
            "--timestamps" if !timestamps => timestamps = true,
            value if tail.is_none() => tail = Some(number(value, "--tail=")?),
            _ => return Err(DENIED.into()),
        }
    }
    if let Some(count) = tail {
        args.push(format!("--tail={count}"));
    }
    if let Some(value) = container {
        args.extend(["-c".into(), value.into()]);
    }
    if previous {
        args.push("--previous".into());
    }
    if timestamps {
        args.push("--timestamps".into());
    }
    Ok(args)
}
