use super::*;

pub(super) fn catalog(targets: Arc<Vec<Target>>) -> Vec<Entry> {
    use Action::*;
    [
        (Get, "get", "列出目标命名空间的资源。基础支持 pods、deployments、services，其余需诊断权限。"),
        (Targets, "targets", "列出本次授权的集群、命名空间、环境、版本和权限。多目标时必须使用返回的 id 指定 target。"),
        (Overview, "overview", "一次查看目标命名空间的 Pod、Deployment 和 Service。"),
        (Describe, "describe", "查看指定命名空间级资源的详情，已尽力过滤敏感信息。"),
        (Logs, "logs", "读取指定 Pod 日志。filter 在本地过滤，忽略大小写。输出可能包含敏感信息。"),
        (Events, "events", "列出目标命名空间的事件。"),
        (Images, "images", "获取 Pod 或 Deployment 的容器镜像。"),
        (Rollout, "rollout_status", "读取 Deployment 当前发布状态，不持续监听。"),
        (Namespaces, "namespaces", "列出集群全部命名空间。"),
        (Nodes, "nodes", "列出集群节点及地址。"),
        (Restart, "restart", "滚动重启 Deployment。必须指定目标，每次需工作台用户确认。"),
        (Scale, "scale", "设置 Deployment 副本数，设为 0 将停止所有副本。必须指定目标，每次需工作台用户确认。"),
    ].into_iter().filter_map(|(action, suffix, description)| {
        let allowed: Vec<_> = targets.iter().filter(|item| action.allowed(item)).collect();
        if allowed.is_empty() { return None; }
        let schema = parameters(action, &allowed, targets.len() > 1);
        let tool = Tool::new(format!("dockyard_kube_{suffix}"), description, schema)
            .with_annotations(ToolAnnotations::new().read_only(!action.writes()).destructive(action.writes()));
        Some(Entry { tool, source: Source::Kubernetes(Route { action, targets: targets.clone() }) })
    }).collect()
}

fn parameters(action: Action, allowed: &[&Target], multiple: bool) -> Args {
    use Action::*;
    let mut fields = json!({});
    let mut required = Vec::new();
    if action != Targets {
        let ids: Vec<_> = allowed.iter().map(|item| &item.id).collect();
        fields["target"] = json!({"type":"string","enum":ids,"description":"本次授权的目标 ID，见 dockyard_kube_targets"});
        if multiple || action.writes() {
            required.push("target");
        }
    }
    let name =
        json!({"type":"string","minLength":1,"maxLength":253,"pattern":"^[a-z0-9][a-z0-9.-]*$"});
    match action {
        Get | Describe | Images => {
            let mut resources = BASIC.to_vec();
            if action == Images {
                resources = vec!["pods", "deployments"];
            } else if allowed.iter().any(|item| item.permissions.diagnostics) {
                resources.extend(EXTENDED);
            }
            fields["resource"] = json!({"type":"string","enum":resources});
            required.push("resource");
            if action != Get {
                fields["name"] = name;
                required.push("name");
            }
        }
        Logs => {
            fields["pod"] = name;
            fields["container"] = json!({"type":"string","minLength":1,"maxLength":63});
            fields["tail"] = json!({"type":"integer","minimum":1,"maximum":2000,"default":200});
            fields["previous"] = json!({"type":"boolean","default":false});
            fields["timestamps"] = json!({"type":"boolean","default":false});
            fields["filter"] = json!({"type":"string","minLength":1,"maxLength":128});
            required.push("pod");
        }
        Rollout | Restart | Scale => {
            fields["deployment"] = name;
            required.push("deployment");
            if action == Scale {
                fields["replicas"] = json!({"type":"integer","minimum":0,"maximum":1000});
                required.push("replicas");
            }
        }
        _ => {}
    }
    json!({"type":"object","properties":fields,"required":required,"additionalProperties":false})
        .as_object()
        .unwrap()
        .clone()
}
