use super::super::{
    catalog::{Entry, Source, Summary},
    Outcome,
};
use crate::mcp::printable;
use rmcp::model::CallToolResult;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, RwLock, Weak},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const DENIED: &str = "项目未授权或已移除，请通过 dockyard_projects 查询可用项目";

#[derive(Clone, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Project {
    id: Uuid,
    name: String,
    path: String,
    env: String,
    stack: Vec<String>,
}

#[derive(Deserialize)]
struct SavedWorkspace {
    version: u32,
    current: String,
    projects: Vec<SavedProject>,
}

#[derive(Deserialize)]
struct SavedProject {
    id: Uuid,
    name: String,
    path: String,
    env: String,
    stack: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
pub(super) struct Grant {
    pub id: Uuid,
    pub path: String,
}

#[derive(Default)]
struct Index {
    current: Option<Uuid>,
    items: HashMap<Uuid, Project>,
    scope: CancellationToken,
}

#[derive(Clone, Default)]
pub(super) struct Directory(Arc<RwLock<Index>>);

impl Directory {
    pub(super) fn restore(&self, payload: &str) -> Outcome<()> {
        let data: SavedWorkspace = serde_json::from_str(payload).map_err(|_| DENIED)?;
        if data.version != 1 {
            return Err(DENIED.into());
        }
        let current = if data.current.is_empty() {
            None
        } else {
            Some(Uuid::parse_str(&data.current).map_err(|_| DENIED)?)
        };
        let projects = data
            .projects
            .into_iter()
            .map(|project| Project {
                id: project.id,
                name: project.name,
                path: project.path,
                env: project.env,
                stack: project.stack,
            })
            .collect();
        self.replace(current, projects)?;
        Ok(())
    }

    pub(super) fn replace(&self, current: Option<Uuid>, projects: Vec<Project>) -> Outcome<bool> {
        let mut index = self.0.write().map_err(|_| DENIED)?;
        let mut items = HashMap::new();
        for project in projects {
            if items.insert(project.id, project).is_some() {
                index.scope.cancel();
                *index = Index::default();
                return Err("项目 ID 重复，已暂停项目访问".into());
            }
        }
        let active = |entry: &Project| (entry.id, entry.path.clone(), entry.env.clone());
        let changed = index
            .current
            .and_then(|id| index.items.get(&id))
            .map(active)
            != current.and_then(|id| items.get(&id)).map(active);
        if changed {
            index.scope.cancel();
            index.scope = CancellationToken::new();
        }
        index.current = current;
        index.items = items;
        Ok(changed)
    }

    pub(super) fn grant(&self, id: Uuid) -> Outcome<Grant> {
        let index = self.0.read().map_err(|_| DENIED)?;
        let project = index.items.get(&id).ok_or(DENIED)?;
        Ok(Grant {
            id,
            path: project.path.clone(),
        })
    }

    pub(super) fn current_scope(&self, id: Uuid, environment: &str) -> bool {
        self.0.read().ok().is_some_and(|index| {
            index.current == Some(id)
                && index
                    .items
                    .get(&id)
                    .is_some_and(|item| item.env == environment)
        })
    }

    pub(super) fn describe(&self, grant: &Grant) -> Outcome<String> {
        let project = self.get(std::slice::from_ref(grant), Some(grant.id))?;
        if !printable(&project.path) || project.path.is_empty() {
            return Err("项目目录含不可见字符".into());
        }
        Ok(format!(
            "{} · {}  {}",
            project.name, project.env, project.path
        ))
    }

    fn get(&self, grants: &[Grant], id: Option<Uuid>) -> Outcome<Project> {
        let index = self.0.read().map_err(|_| DENIED)?;
        let id = id.or(index.current).ok_or(DENIED)?;
        let grant = grants.iter().find(|grant| grant.id == id).ok_or(DENIED)?;
        index
            .authorized(grant)
            .cloned()
            .ok_or_else(|| DENIED.into())
    }
}

impl Index {
    fn authorized(&self, grant: &Grant) -> Option<&Project> {
        self.items.get(&grant.id).filter(|project| {
            project.path == grant.path
                && [&project.name, &project.env]
                    .into_iter()
                    .all(|value| !value.trim().is_empty() && value.len() <= 512 && printable(value))
        })
    }
}

pub(in crate::mcp::host) struct Link {
    pub tools: Arc<Vec<Entry>>,
    pub cancel: CancellationToken,
}

struct Binding {
    tools: Option<BoundTools>,
    scope: Option<Uuid>,
    cancel: CancellationToken,
}

enum BoundTools {
    Shared(Weak<Vec<Entry>>),
    Direct(Arc<Vec<Entry>>),
}

impl Drop for Binding {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

pub(in crate::mcp::host) struct Access {
    grants: Vec<Grant>,
    directory: Directory,
    binding: Mutex<Option<Binding>>,
}

impl Access {
    pub(super) fn new(grants: Vec<Grant>, directory: Directory) -> Self {
        Self {
            grants,
            directory,
            binding: Mutex::default(),
        }
    }

    pub(super) fn current(&self) -> Outcome<Uuid> {
        Ok(self.directory.get(&self.grants, None)?.id)
    }

    pub(super) fn bind(&self, link: Option<Link>) {
        *self.binding.lock().unwrap_or_else(|err| err.into_inner()) = link.map(|link| Binding {
            tools: Some(BoundTools::Shared(Arc::downgrade(&link.tools))),
            scope: None,
            cancel: link.cancel,
        });
    }

    pub(super) fn reserve(
        &self,
        scope: Uuid,
        project: Uuid,
        environment: &str,
    ) -> Outcome<CancellationToken> {
        let index = self.directory.0.read().map_err(|_| DENIED)?;
        let authorized = self.grants.iter().any(|grant| {
            grant.id == project
                && Some(project) == index.current
                && index
                    .authorized(grant)
                    .is_some_and(|item| item.env == environment)
        });
        if !authorized {
            return Err(DENIED.into());
        }
        let mut binding = self.binding.lock().map_err(|_| DENIED)?;
        if binding
            .as_ref()
            .is_some_and(|item| !item.cancel.is_cancelled())
        {
            return Err("请先撤销当前工具授权".into());
        }
        let cancel = index.scope.child_token();
        *binding = Some(Binding {
            tools: None,
            scope: Some(scope),
            cancel: cancel.clone(),
        });
        Ok(cancel)
    }

    pub(super) fn authorize(&self, scope: Uuid, tools: Vec<Entry>) -> Outcome<()> {
        let mut binding = self.binding.lock().map_err(|_| DENIED)?;
        let item = binding
            .as_mut()
            .filter(|item| item.scope == Some(scope) && !item.cancel.is_cancelled())
            .ok_or("授权范围已变化，请重新选择")?;
        item.tools = Some(BoundTools::Direct(Arc::new(tools)));
        Ok(())
    }

    pub(super) fn revoke(&self, scope: Uuid) {
        let mut binding = self.binding.lock().unwrap_or_else(|err| err.into_inner());
        if binding
            .as_ref()
            .is_some_and(|item| item.scope == Some(scope))
        {
            *binding = None;
        }
    }

    pub(in crate::mcp::host) fn linked(&self) -> Option<Link> {
        let binding = self.binding.lock().ok()?;
        let live = binding
            .as_ref()
            .filter(|live| !live.cancel.is_cancelled())?;
        let tools = match live.tools.as_ref()? {
            BoundTools::Shared(tools) => tools.upgrade()?,
            BoundTools::Direct(tools) => tools.clone(),
        };
        Some(Link {
            tools,
            cancel: live.cancel.clone(),
        })
    }

    pub(in crate::mcp::host) fn projects(&self) -> Outcome<Vec<Value>> {
        let index = self.directory.0.read().map_err(|_| DENIED)?;
        Ok(self
            .grants
            .iter()
            .filter_map(|grant| {
                let project = index.authorized(grant)?;
                Some(
                    json!({"id":project.id,"name":project.name,"env":project.env,
                "active":index.current == Some(project.id)}),
                )
            })
            .collect())
    }

    pub(in crate::mcp::host) fn list(&self) -> Outcome<CallToolResult> {
        Ok(CallToolResult::structured(
            json!({"projects":self.projects()?}),
        ))
    }

    pub(in crate::mcp::host) async fn summary(
        &self,
        args: Map<String, Value>,
    ) -> Outcome<CallToolResult> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        struct Target {
            project_id: Uuid,
        }
        let id = if args.is_empty() {
            None
        } else {
            Some(
                serde_json::from_value::<Target>(Value::Object(args))
                    .map_err(|_| "只接受有效的 projectId")?
                    .project_id,
            )
        };
        let project = self.directory.get(&self.grants, id)?;
        let (branch, commit, changes) = crate::workspace::git_summary(project.path.clone())
            .await
            .map_err(|_| "授权的项目目录不可用")?;
        if self.directory.get(&self.grants, id)? != project {
            return Err("项目已变化，请重新查询".into());
        }
        let summary = Summary {
            name: project.name,
            env: project.env,
            stack: project.stack,
            branch,
            commit,
            changes,
        };
        if !summary.valid() {
            return Err("项目摘要字段无效".into());
        }
        Ok(CallToolResult::structured(json!(summary)))
    }
}

pub(super) fn tools(ports: bool) -> Vec<Entry> {
    let mut tools = vec![
        Entry::read_only(
            "dockyard_context",
            "列出已授权项目、SSH、Kubernetes 和 HTTP 目标及权限。首次查询优先使用。",
            json!({"type":"object","properties":{},"additionalProperties":false}),
            Source::Context,
        ),
        Entry::read_only(
            "dockyard_projects",
            "列出已授权的项目 ID、名称、环境和选中状态",
            json!({"type":"object","properties":{},"additionalProperties":false}),
            Source::Projects,
        ),
        Entry::read_only(
            "dockyard_workspace",
            "查询已授权的项目摘要与 Git 状态。省略 projectId 时使用当前项目",
            json!({"type":"object","properties":{"projectId":{"type":"string","format":"uuid"}},"additionalProperties":false}),
            Source::Project,
        ),
    ];
    if ports {
        tools.push(Entry::port());
    }
    tools
}
