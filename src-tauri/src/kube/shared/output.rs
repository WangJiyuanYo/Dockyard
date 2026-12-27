const LIMIT: usize = 256 * 1024;
const HIDDEN: &str = "[已隐藏敏感内容]";

fn sensitive(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    [
        "authorization",
        "bearer ",
        "password",
        "passwd",
        "secret",
        "token",
        "cookie",
        "accesskey",
        "access_key",
        "access-key",
        "api_key",
        "apikey",
        "api-key",
        "client-key",
        "private key",
        "private_key",
        "credential",
        "pwd=",
        "x-auth-",
        "signature=",
        "密钥",
        "密码",
    ]
    .iter()
    .any(|word| lower.contains(word))
        || (lower.contains("://") && lower.contains('@'))
        || line
            .split_whitespace()
            .any(|word| word.starts_with("eyJ") && word.contains('.'))
}

pub(super) fn clean(
    text: &str,
    describe: bool,
    filter: Option<&str>,
    mut truncated: bool,
) -> String {
    let mut result = String::new();
    let mut block = None;
    let mut pem = false;
    let keyword = filter.map(str::to_lowercase);
    for line in text.lines() {
        let trimmed = line.trim_start();
        let indent = line.len() - trimmed.len();
        if pem {
            if trimmed.contains("-----END ") {
                pem = false;
            }
            continue;
        }
        if block.is_some_and(|depth| trimmed.is_empty() || indent > depth) {
            continue;
        }
        block = None;
        let safe = if trimmed.contains("-----BEGIN ") {
            pem = !trimmed.contains("-----END ");
            HIDDEN
        } else if describe
            && [
                "Environment:",
                "Environment Variables from:",
                "Command:",
                "Args:",
                "Annotations:",
            ]
            .iter()
            .any(|field| trimmed.starts_with(field))
        {
            block = Some(indent);
            HIDDEN
        } else if sensitive(line) {
            HIDDEN
        } else {
            line
        };
        if keyword
            .as_ref()
            .is_some_and(|term| !safe.to_lowercase().contains(term))
        {
            continue;
        }
        if result.len() + safe.len() + 1 > LIMIT {
            truncated = true;
            break;
        }
        result.push_str(safe);
        result.push('\n');
    }
    if truncated {
        result.push_str("[输出已截断]");
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_before_matching_and_limits_long_responses() {
        let text = "ready\nAuthorization: Bearer hidden\n{\"password\":\"hidden\"}\n-----BEGIN PRIVATE KEY-----\nhidden\n-----END PRIVATE KEY-----\nhealthy\n";
        assert!(!clean(text, false, None, false).contains("hidden"));
        assert!(clean(text, false, Some("hidden"), false).is_empty());
        assert_eq!(clean(text, false, Some("READY"), false), "ready\n");
        assert!(clean(&"a".repeat(LIMIT), false, None, false).contains("已截断"));
        assert!(clean("", false, None, true).contains("已截断"));
    }

    #[test]
    fn omits_describe_sections_but_preserves_status() {
        let text = "Annotations: value=hidden\n  data: hidden\nContainers:\n  app:\n    Args:\n      hidden\n    Environment:\n      ACCOUNT: hidden\n    Ready: True\n";
        let result = clean(text, true, None, false);
        assert!(!result.contains("hidden"));
        assert!(result.contains("Ready: True"));
    }
}
