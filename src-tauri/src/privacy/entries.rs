use super::{Outcome, Scope, INVALID, STORAGE};
use crate::storage::protect;
use rusqlite::{params, types::ValueRef, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

const MISSING: &str = "凭据不存在或不属于当前项目环境，请刷新";
const FULL: &str = "凭据库已达上限，请先清理不再使用的凭据";
const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_ITEMS: usize = 512;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Kind {
    Login,
    Key,
    Connection,
    Private,
}

impl Kind {
    fn label(self) -> &'static str {
        match self {
            Self::Login => "PASSWORD",
            Self::Key => "KEY",
            Self::Connection => "CONNECTION",
            Self::Private => "PRIVATE",
        }
    }
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Field {
    User,
    Value,
    Link,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Fields {
    user: String,
    value: String,
    link: String,
}

impl Drop for Fields {
    fn drop(&mut self) {
        self.user.zeroize();
        self.value.zeroize();
        self.link.zeroize();
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Change {
    id: Option<Uuid>,
    global: bool,
    kind: Kind,
    name: String,
    favorite: bool,
    user: Option<String>,
    value: Option<String>,
    link: Option<String>,
}

impl Drop for Change {
    fn drop(&mut self) {
        self.user.zeroize();
        self.value.zeroize();
        self.link.zeroize();
    }
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum Summary {
    Unavailable,
    #[serde(untagged, rename_all = "camelCase")]
    Available {
        id: Uuid,
        global: bool,
        kind: Kind,
        name: String,
        favorite: bool,
        has_link: bool,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Entry {
    id: Uuid,
    scope: Option<Scope>,
    kind: Kind,
    name: String,
    favorite: bool,
    fields: Fields,
}

impl Entry {
    pub(super) fn summary(&self) -> Summary {
        Summary::Available {
            id: self.id,
            global: self.scope.is_none(),
            kind: self.kind,
            name: self.name.clone(),
            favorite: self.favorite,
            has_link: !self.fields.link.is_empty(),
        }
    }

    pub(super) fn field(&self, field: Field) -> Outcome<&str> {
        let value = match field {
            Field::User => &self.fields.user,
            Field::Value => &self.fields.value,
            Field::Link => &self.fields.link,
        };
        if value.is_empty() {
            return Err(INVALID.into());
        }
        Ok(value)
    }

    pub(super) fn copy_prompt(&self, field: Field) -> String {
        let label = match (field, self.kind) {
            (Field::User, _) => "用户名",
            (Field::Link, _) | (Field::Value, Kind::Connection) => "连接信息",
            (Field::Value, Kind::Key) => "密钥",
            (Field::Value, Kind::Private) => "私密文本",
            (Field::Value, Kind::Login) => "密码",
        };
        let environment = self
            .scope
            .as_ref()
            .map_or("全局", |scope| &scope.environment);
        format!("复制「{}」的{label}（{environment}）？", self.name)
    }

    pub(super) fn values(&self) -> impl Iterator<Item = (&str, &'static str)> {
        [
            (self.fields.user.as_str(), "USER"),
            (self.fields.link.as_str(), "CONNECTION"),
            (self.fields.value.as_str(), self.kind.label()),
        ]
        .into_iter()
        .filter(|(value, _)| !value.is_empty())
    }

    fn validate(&self) -> Outcome<()> {
        if self.name.is_empty()
            || self.name.chars().count() > 80
            || self.name.chars().any(char::is_control)
        {
            return Err("请填写 1 到 80 个字符的显示名称".into());
        }
        if self.fields.value.trim().is_empty()
            || self.fields.value.len() > 64 * 1024
            || self.fields.user.len() > 1024
            || self.fields.link.len() > 8192
            || self.values().any(|(value, _)| value.contains('\0'))
        {
            return Err("请检查凭据内容，单个密文原文不能超过 64 KiB".into());
        }
        if self.kind == Kind::Login {
            if self.fields.user.trim().is_empty() || self.fields.user.contains(['\r', '\n']) {
                return Err("请填写有效的用户名".into());
            }
        } else if !self.fields.user.is_empty() || !self.fields.link.is_empty() {
            return Err(INVALID.into());
        }
        Ok(())
    }
}

fn decode(id: Uuid, scope: Option<&Scope>, encrypted: &[u8]) -> Outcome<Entry> {
    let bytes = Zeroizing::new(protect(encrypted, false).map_err(|_| STORAGE)?);
    let entry: Entry = serde_json::from_slice(&bytes).map_err(|_| STORAGE)?;
    if entry.id != id || entry.scope.as_ref() != scope {
        return Err(STORAGE.into());
    }
    entry.validate()?;
    Ok(entry)
}

fn decode_row(id: ValueRef<'_>, scope: Option<&Scope>, payload: ValueRef<'_>) -> Outcome<Entry> {
    let id = Uuid::parse_str(id.as_str().map_err(|_| STORAGE)?).map_err(|_| STORAGE)?;
    decode(id, scope, payload.as_blob().map_err(|_| STORAGE)?)
}

fn read_entries<Item>(
    db: &Connection,
    scope: &Scope,
    map: impl Fn(Outcome<Entry>) -> Outcome<Item>,
) -> Outcome<Vec<Item>> {
    let mut statement = db
        .prepare(
            "SELECT id, project IS NULL, payload FROM private_entries
             WHERE project IS NULL OR (project=?1 AND environment=?2)
             ORDER BY rowid DESC LIMIT 513",
        )
        .map_err(|_| STORAGE)?;
    let mut rows = statement
        .query(params![scope.project(), scope.environment])
        .map_err(|_| STORAGE)?;
    let mut entries = Vec::new();
    let mut size = 0;
    while let Some(row) = rows.next().map_err(|_| STORAGE)? {
        let id = row.get_ref(0).map_err(|_| STORAGE)?;
        let global: bool = row.get(1).map_err(|_| STORAGE)?;
        let payload = row.get_ref(2).map_err(|_| STORAGE)?;
        if let ValueRef::Blob(bytes) | ValueRef::Text(bytes) = payload {
            size += bytes.len();
        }
        if entries.len() == MAX_ITEMS || size > MAX_BYTES {
            return Err(FULL.into());
        }
        entries.push(map(decode_row(id, (!global).then_some(scope), payload))?);
    }
    Ok(entries)
}

pub(super) fn list(db: &Connection, scope: &Scope) -> Outcome<Vec<Entry>> {
    read_entries(db, scope, |entry| entry)
}

pub(super) fn summaries(db: &Connection, scope: &Scope) -> Outcome<Vec<Summary>> {
    read_entries(db, scope, |entry| {
        Ok(entry.map_or(Summary::Unavailable, |entry| entry.summary()))
    })
}

pub(super) fn get(db: &Connection, scope: &Scope, id: Uuid) -> Outcome<Entry> {
    let record: Option<(bool, Vec<u8>)> = db
        .query_row(
            "SELECT project IS NULL, payload FROM private_entries
             WHERE id=?1 AND (project IS NULL OR (project=?2 AND environment=?3))
             AND length(payload) <= 524288",
            params![id.to_string(), scope.project(), scope.environment],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|_| STORAGE)?;
    let (global, bytes) = record.ok_or(MISSING)?;
    decode(id, (!global).then_some(scope), &bytes)
}

pub(super) fn save(db: &Transaction<'_>, scope: &Scope, mut change: Change) -> Outcome<Summary> {
    let mut entry = if let Some(id) = change.id {
        let saved = get(db, scope, id)?;
        if change.global != saved.scope.is_none() || change.kind != saved.kind {
            return Err(INVALID.into());
        }
        saved
    } else {
        if !change.global && scope.project_id.is_none() {
            return Err(INVALID.into());
        }
        Entry {
            id: Uuid::new_v4(),
            scope: (!change.global).then(|| scope.clone()),
            name: String::new(),
            kind: change.kind,
            favorite: false,
            fields: Fields::default(),
        }
    };
    entry.name = change.name.trim().to_owned();
    entry.favorite = change.favorite;
    let fields = &mut entry.fields;
    for (dest, source) in [
        (&mut fields.user, &mut change.user),
        (&mut fields.value, &mut change.value),
        (&mut fields.link, &mut change.link),
    ] {
        if let Some(value) = source.take() {
            dest.zeroize();
            *dest = value;
        }
    }
    entry.validate()?;
    let data = Zeroizing::new(serde_json::to_vec(&entry).map_err(|_| STORAGE)?);
    let sealed = protect(&data, true).map_err(|_| STORAGE)?;
    let (count, total): (u32, u32) = db
        .query_row(
            "SELECT count(*), coalesce(sum(length(payload)),0) FROM private_entries WHERE id<>?1",
            [entry.id.to_string()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| STORAGE)?;
    if count as usize >= MAX_ITEMS || total as usize + sealed.len() > MAX_BYTES {
        return Err(FULL.into());
    }
    db.execute(
        "INSERT INTO private_entries (id,project,environment,payload) VALUES (?1,?2,?3,?4)
         ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
        params![
            entry.id.to_string(),
            entry.scope.as_ref().and_then(Scope::project),
            entry.scope.as_ref().map(|item| &item.environment),
            sealed
        ],
    )
    .map_err(|_| STORAGE)?;
    Ok(entry.summary())
}

pub(super) fn delete(db: &Transaction<'_>, scope: &Scope, id: Uuid) -> Outcome<()> {
    get(db, scope, id)?;
    db.execute("DELETE FROM private_entries WHERE id=?1", [id.to_string()])
        .map_err(|_| STORAGE)?;
    Ok(())
}

pub(crate) fn prune(db: &Transaction<'_>, payload: &str) -> Outcome<()> {
    let mut query = db
        .prepare("SELECT DISTINCT project FROM private_entries WHERE project IS NOT NULL")
        .map_err(|_| STORAGE)?;
    let projects = query
        .query_map([], |row| row.get::<_, String>(0))
        .and_then(|items| items.collect::<rusqlite::Result<Vec<_>>>())
        .map_err(|_| STORAGE)?;
    if !projects.is_empty() {
        let workspace: super::Workspace = serde_json::from_str(payload).map_err(|_| STORAGE)?;
        let ids: HashSet<_> = workspace
            .projects
            .iter()
            .map(|item| item.id.to_string())
            .collect();
        for project in projects {
            if !ids.contains(&project) {
                db.execute("DELETE FROM private_entries WHERE project=?1", [project])
                    .map_err(|_| STORAGE)?;
            }
        }
    }
    Ok(())
}
