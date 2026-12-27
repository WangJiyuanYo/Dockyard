use super::{Kind, Matches};
use regex::Regex;
use std::sync::LazyLock;

static PEM: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"-----(BEGIN|END) ((?:[A-Z0-9]+ )?PRIVATE KEY(?: BLOCK)?)-----").unwrap()
});

static URI: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?ix)(?-u:\b)
        (?:(jdbc):[a-z][a-z0-9+.-]{0,31}:|([a-z][a-z0-9+.-]{0,31}):(?:\\?/){2})
        ([^\s"'<>`，。；！？、（）【】「」]+)"#,
    )
    .unwrap()
});

static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?x)(?-u:\b)(?:
            (?:AKIA|ASIA)[A-Z0-9]{16}(?-u:\b)
            |AIza[A-Za-z0-9_-]{35}(?-u:\b)
            |(?:gh[pousr]_|github_pat_|glpat-|hf_|npm_)[A-Za-z0-9_-]{20,}
            |xox[abpors]-[A-Za-z0-9-]{12,}
            |(?:sk-|[sr]k_(?:live|test)_)[A-Za-z0-9_-]{16,}
            |eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}
        )",
    )
    .unwrap()
});

static BEARER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?-u:\b)bearer[ \t]+([a-z0-9._~+/-]{12,}={0,2})").unwrap());

static EMAIL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i-u)[a-z0-9._%+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})\b").unwrap()
});

fn private_keys(text: &str, matches: &mut Matches) -> Result<(), String> {
    let mut open = None;
    for marker in PEM.captures_iter(text) {
        let boundary = marker.get(0).unwrap();
        let label = marker.get(2).unwrap().as_str();
        if &marker[1] == "BEGIN" {
            open.get_or_insert((boundary.start(), label));
        } else if let Some((start, expected)) = open {
            if label == expected {
                matches.add(start..boundary.end(), Kind::Private)?;
                open = None;
            }
        }
    }
    if let Some((start, _)) = open {
        matches.add(start..text.len(), Kind::Private)?;
    }
    Ok(())
}

fn database(scheme: &str) -> bool {
    let driver = scheme.split('+').next().unwrap_or_default();
    matches!(
        driver.to_ascii_lowercase().as_str(),
        "postgres"
            | "postgresql"
            | "mysql"
            | "mariadb"
            | "mongodb"
            | "redis"
            | "rediss"
            | "mssql"
            | "sqlserver"
            | "oracle"
            | "sqlite"
            | "clickhouse"
            | "cassandra"
            | "cockroachdb"
            | "neo4j"
            | "amqp"
            | "amqps"
    )
}

fn uri_len(raw: &str) -> usize {
    let mut value = raw.trim_end_matches(['.', ',', ';', '!', '?']);
    for (open, close) in [('(', ')'), ('[', ']'), ('{', '}')] {
        if value.ends_with(close) && value.matches(close).count() > value.matches(open).count() {
            value = &value[..value.len() - 1];
        }
    }
    value.len()
}

fn connections(text: &str, matches: &mut Matches) -> Result<(), String> {
    for captures in URI.captures_iter(text) {
        let body = captures.get(3).unwrap();
        let authority = body.as_str().split(['/', '\\', '?', '#']).next().unwrap();
        let credentials = authority
            .rsplit_once('@')
            .is_some_and(|(user, host)| !user.is_empty() && !host.is_empty());
        if !credentials && captures.get(1).is_none() && !database(&captures[2]) {
            continue;
        }
        let full = captures.get(0).unwrap();
        let value = if text[full.end()..].starts_with(['"', '\'']) {
            full.as_str().trim_end_matches('\\')
        } else {
            full.as_str()
        };
        let end = full.start() + uri_len(value);
        matches.add(full.start()..end, Kind::Connection)?;
    }
    Ok(())
}

pub(super) fn collect(text: &str, matches: &mut Matches) -> Result<(), String> {
    private_keys(text, matches)?;
    connections(text, matches)?;
    for token in TOKEN.find_iter(text) {
        matches.add(token.range(), Kind::Key)?;
    }
    for header in BEARER.captures_iter(text) {
        matches.add(header.get(1).unwrap().range(), Kind::Key)?;
    }
    for address in EMAIL.captures_iter(text) {
        let domain = address[1].to_ascii_lowercase();
        if ![
            "example.com",
            "example.net",
            "example.org",
            "test",
            "invalid",
        ]
        .iter()
        .any(|suffix| domain == *suffix || domain.ends_with(&format!(".{suffix}")))
        {
            matches.add(address.get(0).unwrap().range(), Kind::User)?;
        }
    }
    Ok(())
}
