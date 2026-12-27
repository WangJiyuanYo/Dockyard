use super::{Kind, Matches};
use regex::{Captures, Regex};
use std::ops::Range;
use std::sync::LazyLock;

static FIELD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?ix)(?:^|[^a-z0-9])
        (?P<name>
            (?P<user>(?:db|database|admin)?user(?:[_.\x20-]?name)?|login[_.-]?name|用户名)
            |(?P<pass>(?:db|database|admin|root)?pass(?:word|wd|phrase)?|pwd|密码|口令)
            |(?P<private>private[_.-]?key|client[_.-]?key[_.-]?data|私钥)
            |(?P<connection>connection[_.-]?string|(?:db|database|jdbc)[_.-]?ur[il]|dsn)
            |(?P<auth>authorization)
            |(?P<cookie>(?:set-)?cookie)
            |(?:(?:access|refresh|auth|id|api|jwt|session|bearer|personalAccess)[_.\x20-]?)?token
            |(?:(?:api|client|app|jwt|access(?:[_.-]?key)?)[_.-]?)?secret(?:[_.-]?key(?:[_.-]?base)?)?
            |(?:api|access|auth|app|signing|encryption)[_.\x20-]?key(?:[_.-]?id)?
            |session[_.-]?id|密钥|令牌
        )(?:\\*["'])?[\x20\t]*(?P<op>[:=：])[\x20\t]*"#,
    )
    .unwrap()
});

static NEXT_FIELD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"^(?:[a-zA-Z0-9_.-]+|"[^"\r\n]+"|'[^'\r\n]+')[ \t]*[:=]"#).unwrap()
});

static AUTH_PARAMS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[^\s,={}]+\s+[a-zA-Z0-9_.-]+[ \t]*=[^=\s]").unwrap());

static AUTH_LOG_FIELD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?ix)^(?:,\s*|\s)
        (?:status(?:[_-]?code)?|(?:trace|request|span)[_-]?id|duration(?:[_-]?ms)?)
        [\x20\t]*[:=]",
    )
    .unwrap()
});

fn category(field: &Captures<'_>) -> Kind {
    if field.name("user").is_some() {
        Kind::User
    } else if field.name("pass").is_some() {
        Kind::Password
    } else if field.name("private").is_some() {
        Kind::Private
    } else if field.name("connection").is_some() {
        Kind::Connection
    } else {
        Kind::Key
    }
}

fn quoted(raw: &str) -> Option<Range<usize>> {
    let bytes = raw.as_bytes();
    let prefix = raw.len() - raw.trim_start_matches('\\').len();
    let quote = *bytes.get(prefix)?;
    if !matches!(quote, b'"' | b'\'' | b'`') {
        return None;
    }
    let start = prefix + 1;
    let mut index = start;
    let mut slashes = 0;
    while index < bytes.len() {
        if bytes[index] == b'\\' {
            slashes += 1;
            index += 1;
            continue;
        }
        if bytes[index] == quote && slashes % (2 * start) == prefix {
            if prefix == 0 && quote == b'\'' && bytes.get(index + 1) == Some(&quote) {
                index += 1;
            } else {
                return Some(start..index - prefix);
            }
        }
        slashes = 0;
        index += 1;
    }
    Some(start..raw.len())
}

fn plain_end(raw: &str, prefix: &str, field: &Captures<'_>, auth_params: bool) -> usize {
    let query = prefix.ends_with(['?', '&']);
    let standalone = matches!(prefix.trim_end(), "" | "export" | "-" | "'" | "\"");
    let auth = field.name("auth").is_some() && !query;
    let auth_log = auth && !standalone && !prefix.ends_with(['"', '\'', '`']) && !auth_params;
    let cookie = field.name("cookie").is_some();
    let set_cookie = cookie && field["name"].eq_ignore_ascii_case("set-cookie");
    let connection = field.name("connection").is_some();
    let mut escaped = false;
    let mut auth_quote = None;
    let mut whitespace = false;
    let mut depth = 0;
    for (index, ch) in raw.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' {
            if query {
                if let Some(rest) = raw[index + 1..].strip_prefix(['"', '\'']) {
                    if rest.is_empty() || rest.starts_with([',', '}', ']', ' ', '\t']) {
                        return raw[..index].trim_end_matches('\\').len();
                    }
                }
            }
            escaped = true;
            continue;
        }
        if let Some(quote) = auth_quote {
            if ch == quote {
                auth_quote = None;
            }
            continue;
        }
        if matches!(ch, '"' | '\'' | '`') {
            if prefix.ends_with(ch) || (!auth && !cookie && !standalone) {
                return index;
            }
            if auth {
                auth_quote = Some(ch);
                continue;
            }
        }
        if cookie {
            if set_cookie && ch == ';' {
                return index;
            }
            continue;
        }
        if query && matches!(ch, '&' | '#') {
            return index;
        }
        if matches!(ch, '{' | '[') {
            depth += 1;
        }
        if depth > 0 {
            if matches!(ch, '}' | ']') {
                depth -= 1;
            }
            continue;
        }
        if auth {
            if auth_log && (matches!(ch, '}' | ']') || AUTH_LOG_FIELD.is_match(&raw[index..])) {
                return index;
            }
            continue;
        }
        if !standalone && matches!(ch, ',' | '}' | ']') {
            return index;
        }
        if ch.is_whitespace() {
            if !whitespace {
                let next = raw[index..].trim_start();
                if !standalone
                    || next.starts_with('#')
                    || (!connection && NEXT_FIELD.is_match(next))
                {
                    return index;
                }
            }
            whitespace = true;
        } else {
            whitespace = false;
            if !connection
                && matches!(ch, ',' | ';' | '&')
                && NEXT_FIELD.is_match(raw[index + 1..].trim_start())
            {
                return index;
            }
        }
    }
    raw.len()
}

fn scheme_len(raw: &str) -> usize {
    let Some((scheme, rest)) = raw.trim_start().split_once(char::is_whitespace) else {
        return 0;
    };
    if ["bearer", "basic", "token", "apikey"]
        .iter()
        .any(|known| scheme.eq_ignore_ascii_case(known))
    {
        raw.len() - rest.trim_start().len()
    } else {
        0
    }
}

fn value(line: &str, field: &Captures<'_>) -> Option<Range<usize>> {
    let before = &line[..field.name("name").unwrap().start()];
    if &field["op"] == ":" && before.ends_with('/') {
        return None;
    }
    let start = field.get(0).unwrap().end();
    let auth = field.name("auth").is_some();
    let raw = &line[start..];
    if let Some(range) = quoted(raw) {
        let skip = if auth {
            scheme_len(&raw[range.clone()])
        } else {
            0
        };
        return Some(start + range.start + skip..start + range.end);
    }
    if (&field["op"] == ":" && raw.starts_with(['{', '[']) && !raw.starts_with("{{"))
        || (raw.starts_with('#') && line[..start].ends_with(char::is_whitespace))
        || (&field["op"] == "=" && raw.starts_with(['=', '>']))
        || (&field["op"] == ":" && raw.starts_with(':'))
    {
        return None;
    }
    let prefix =
        before.trim_end_matches(|ch: char| ch.is_ascii_alphanumeric() || "_.-".contains(ch));
    let auth_params = auth && AUTH_PARAMS.is_match(raw);
    let scheme = if auth { scheme_len(raw) } else { 0 };
    let start = start + scheme;
    let raw = &raw[scheme..];
    let end = plain_end(raw, prefix, field, auth_params);
    let plain = raw[..end].trim_end();
    if scheme > 0 {
        if let Some(range) = quoted(plain) {
            if range.end + range.start >= plain.len() {
                return Some(start + range.start..start + range.end);
            }
        }
    } else if matches!(plain, "" | "~")
        || ["null", "true", "false"]
            .iter()
            .any(|word| plain.eq_ignore_ascii_case(word))
    {
        return None;
    }
    Some(start..start + plain.len())
}

fn block(text: &str, offset: usize, line: &str) -> Option<Range<usize>> {
    let indent = line.len() - line.trim_start().len();
    let mut start = None;
    let mut end = offset;
    let mut cursor = offset;
    for part in text[offset..].split_inclusive('\n') {
        let trimmed = part.trim_start();
        if !trimmed.is_empty() {
            let padding = part.len() - trimmed.len();
            if padding <= indent {
                break;
            }
            start.get_or_insert(cursor + padding);
            end = cursor + part.trim_end_matches(['\r', '\n']).len();
        }
        cursor += part.len();
    }
    Some(start?..end)
}

fn reference(value: &str) -> bool {
    let name = value
        .strip_prefix("${")
        .and_then(|raw| raw.strip_suffix('}'))
        .or_else(|| value.strip_prefix("{{")?.strip_suffix("}}"));
    name.is_some_and(|raw| {
        raw.trim()
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
    }) || value.chars().all(|ch| matches!(ch, '*' | '•'))
        || value.eq_ignore_ascii_case("<redacted>")
        || value.eq_ignore_ascii_case("[redacted]")
}

pub(super) fn collect(text: &str, matches: &mut Matches) -> Result<(), String> {
    let mut offset = 0;
    let mut consumed = 0;
    for part in text.split_inclusive('\n') {
        let base = offset;
        offset += part.len();
        if base < consumed {
            continue;
        }
        let line = part.trim_end_matches(['\r', '\n']);
        for field in FIELD.captures_iter(line) {
            if base + field.name("name").unwrap().start() < consumed {
                continue;
            }
            let Some(range) = value(line, &field) else {
                continue;
            };
            let original = &line[range.clone()];
            let range = if &field["op"] == ":"
                && matches!(original, "|" | "|+" | "|-" | ">" | ">+" | ">-")
            {
                let Some(body) = block(text, offset, line) else {
                    continue;
                };
                body
            } else {
                if reference(original) {
                    continue;
                }
                base + range.start..base + range.end
            };
            consumed = range.end;
            matches.add(range, category(&field))?;
        }
    }
    Ok(())
}
