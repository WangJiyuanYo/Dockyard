use super::*;

fn check(text: &str, known: &[(&str, &str)], detect: bool, expected: &str) -> Masked {
    let result = mask(text, known, detect).unwrap();
    let mut display = result.text.clone();
    let mut restored = result.text.clone();
    let mut originals = HashSet::new();
    let mut hits = 0;
    for (token, original) in &result.replacements {
        assert_eq!(PLACEHOLDER.find(token).unwrap().as_str(), token);
        let (label, id) = token[2..token.len() - 2].split_once('_').unwrap();
        assert_eq!(id.len(), 32);
        assert!(id.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert!(originals.insert(original.as_str()));
        assert!(!original.is_empty());
        assert!(result.text.contains(token));
        hits += result.text.matches(token).count();
        display = display.replace(token, &format!("<{label}>"));
        restored = restored.replace(token, original.as_str());
    }
    assert_eq!(display, expected);
    assert_eq!(hits, result.hits);
    assert_eq!(restored, text);
    let again = mask(&result.text, known, detect).unwrap();
    assert_eq!(again.text, result.text);
    assert_eq!(again.hits, 0);
    assert!(again.replacements.is_empty());
    result
}

#[test]
fn reuses_one_random_token_per_literal_only_within_this_call() {
    let known = [("", "KEY"), ("松果", "PASSWORD"), ("松果", "PASSWORD")];
    let text = "松果，松果松果。\nTOKEN=unlisted";
    let result = check(
        text,
        &known,
        false,
        "<PASSWORD>，<PASSWORD><PASSWORD>。\nTOKEN=unlisted",
    );
    assert_eq!(result.hits, 3);
    assert_eq!(result.replacements.len(), 1);
    assert_ne!(result.text, mask(text, &known, false).unwrap().text);
    check("", &known, true, "");
}

#[test]
fn username_boundaries_preserve_identifiers_and_allow_chinese_context() {
    let known = [("sa", "USER"), ("王小明", "USER"), ("k9", "KEY")];
    check(
        "sales isa sa_2 a_sa sa9 8sa sa@host 用户sa，王小明登录 ok9end",
        &known,
        false,
        "sales isa sa_2 a_sa sa9 8sa <USER>@host 用户<USER>，<USER>登录 o<KEY>end",
    );
    check(
        "inside",
        &[("id", "USER"), ("id", "PASSWORD")],
        false,
        "ins<PASSWORD>e",
    );
}

#[test]
fn nested_crossing_and_self_overlapping_matches_cover_their_union() {
    let mut known = [
        ("alpha", "PASSWORD"),
        ("alpha-beta", "CONNECTION"),
        ("beta-尾", "KEY"),
        ("尾声", "USER"),
        ("aba", "PRIVATE"),
    ];
    let text = "前缀 alpha-beta-尾声，ababa!";
    let expected = "前缀 <CONNECTION>，<PRIVATE>!";
    let result = check(text, &known, false, expected);
    assert_eq!(result.hits, 2);
    assert_eq!(result.replacements[0].1.as_str(), "alpha-beta-尾声");
    known.reverse();
    check(text, &known, false, expected);
}

#[test]
fn saved_and_detected_spans_compete_on_the_original_input() {
    let known = [
        ("just", "USER"),
        ("substring", "PASSWORD"),
        ("fix=just", "PRIVATE"),
    ];
    check(
        "API_KEY=just-substring\nTOKEN=substring\nprefix=just",
        &known,
        true,
        "API_KEY=<KEY>\nTOKEN=<PASSWORD>\npre<PRIVATE>",
    );
    let result = check(
        "username=云端\nTOKEN=云端\nCookie: 云端",
        &[],
        true,
        "username=<USER>\nTOKEN=<USER>\nCookie: <USER>",
    );
    assert_eq!(result.replacements.len(), 1);
}

#[test]
fn auto_detection_also_covers_repeated_literals_outside_the_field() {
    let result = check(
        "retry qa-value\nAPI_KEY=qa-value\ntrace qa-value",
        &[],
        true,
        "retry <KEY>\nAPI_KEY=<KEY>\ntrace <KEY>",
    );
    assert_eq!(result.replacements.len(), 1);
}

#[test]
fn masks_email_addresses_and_preserves_reserved_sample_domains() {
    check(
        "联系 dev+ci@build.corp，保留 qa@example.com 或 user@lab.test",
        &[],
        true,
        "联系 <USER>，保留 qa@example.com 或 user@lab.test",
    );
}

#[test]
fn existing_placeholders_are_opaque_even_inside_larger_matches() {
    let old = mask("old", &[("old", "KEY")], false).unwrap().text;
    let combined = format!("left{old}right");
    let text = format!("值 {combined} {old}");
    let known = [("KEY", "PASSWORD"), (combined.as_str(), "PRIVATE")];
    let result = check(
        &text,
        &known,
        false,
        &format!("值 <PRIVATE>{old}<PRIVATE> {old}"),
    );
    assert_eq!(result.hits, 2);
    assert!(result
        .replacements
        .iter()
        .all(|(_, raw)| !raw.contains(&old)));
    check(
        &format!("Cookie: {old}; session=new"),
        &[],
        true,
        &format!("Cookie: {old}<KEY>"),
    );
}

#[test]
fn saved_values_in_different_batches_still_share_overlap_resolution() {
    let large = "中".repeat(BATCH_BYTES / 3 + 1);
    let suffix = format!("中{}", "x".repeat(BATCH_BYTES));
    let known = [(large.as_str(), "PASSWORD"), (suffix.as_str(), "PRIVATE")];
    let input = format!("登录 {large}{} 再试", &suffix['中'.len_utf8()..]);
    let result = check(&input, &known, false, "登录 <PRIVATE> 再试");
    assert_eq!(result.hits, 1);
}

#[test]
fn dotenv_yaml_and_json_keep_delimiters_comments_and_escapes() {
    let input = r#"export DB_PASSWORD='书房 # 1' # keep
SERVICE_USERNAME=林凡
APP_API_KEY=word\ with\ spaces#2 # note
spring.datasource.password: 'don''t show'
- user-name: alice
  clientSecret: "a\"b\\c#d"
{"username":"林凡","password":"abc\\\"def","refresh_token":"a,b","count":3}
{\"apiKey\":\"one\\\"two\",\"ok\":true}"#;
    let expected = r#"export DB_PASSWORD='<PASSWORD>' # keep
SERVICE_USERNAME=<USER>
APP_API_KEY=<KEY> # note
spring.datasource.password: '<PASSWORD>'
- user-name: <USER>
  clientSecret: "<KEY>"
{"username":"<USER>","password":"<PASSWORD>","refresh_token":"<KEY>","count":3}
{\"apiKey\":\"<KEY>\",\"ok\":true}"#;
    let result = check(input, &[], true, expected);
    assert_eq!(result.hits, 10);
    assert_eq!(result.replacements.len(), 9);
}

fn escape_json(text: &str) -> String {
    text.replace('\\', "\\\\").replace('"', "\\\"")
}

#[test]
fn nested_json_preserves_the_whole_token_after_escaped_quotes() {
    let mut token = format!(r#"sk-{}\"中间\\\"tail\\end\\"#, "a".repeat(24));
    let mut input = format!(r#"{{"token":"{token}","status":"ok"}}"#);
    let mut expected = r#"{"token":"<KEY>","status":"ok"}"#.to_owned();
    for _ in 0..3 {
        let result = check(&input, &[], true, &expected);
        assert_eq!(result.hits, 1);
        assert_eq!(result.replacements[0].1.as_str(), token);
        assert!(!result.text.contains("tail"));
        token = escape_json(&token);
        input = escape_json(&input);
        expected = escape_json(&expected);
    }
}

#[test]
fn escaped_json_urls_keep_the_escaped_closing_delimiter() {
    let query = Uuid::new_v4().simple().to_string();
    let mut input =
        format!(r#"{{"link":"https://web.test/?token={query}","db":"redis://host:6379"}}"#);
    let mut expected = r#"{"link":"https://web.test/?token=<KEY>","db":"<CONNECTION>"}"#.to_owned();
    for _ in 0..3 {
        check(&input, &[], true, &expected);
        input = escape_json(&input);
        expected = escape_json(&expected);
    }
}

#[test]
fn yaml_blocks_keep_indentation_and_the_next_field() {
    check(
        "db:\r\n  password: |-\r\n    first\r\n    第二行\r\n  port: 80\r\ntoken: >\n  two\n  words\nnext: ok",
        &[],
        true,
        "db:\r\n  password: |-\r\n    <PASSWORD>\r\n  port: 80\r\ntoken: >\n  <KEY>\nnext: ok",
    );
}

#[test]
fn inline_fields_and_query_values_stop_at_the_next_parameter() {
    check(
        "user=alice password=p@ss! debug=1\n{username: jdoe, api-key: v7, retries: 2}\nhttps://example.test/get?access_token=a%2Bb%3D&lang=zh#锚点",
        &[],
        true,
        "user=<USER> password=<PASSWORD> debug=1\n{username: <USER>, api-key: <KEY>, retries: 2}\nhttps://example.test/get?access_token=<KEY>&lang=zh#锚点",
    );
}

#[test]
fn nested_urls_keep_json_and_ipv6_delimiters() {
    let credential = Uuid::new_v4().simple().to_string();
    let input = format!(
        r#"{{"target":"https://user:{credential}@host.test?q=123","ok":true}}
{{"target":"https://web.test/jobs?api_key={credential}","ok":true}}
https://user:8080/profile
地址 (redis://[::1]).
jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)))"#,
    );
    let expected = r#"{"target":"<CONNECTION>","ok":true}
{"target":"https://web.test/jobs?api_key=<KEY>","ok":true}
https://user:8080/profile
地址 (<CONNECTION>).
<CONNECTION>"#;
    check(&input, &[], true, expected);
}

#[test]
fn templates_with_fallbacks_and_environment_punctuation_are_sensitive() {
    check(
        "DB_PASSWORD=${DB_PASS:-local-fallback}\nAPI_KEY=[brackets]\n密码：口令含有#号\n用户名：青竹\nDB_TOKEN=${DB_TOKEN}",
        &[],
        true,
        "DB_PASSWORD=<PASSWORD>\nAPI_KEY=<KEY>\n密码：<PASSWORD>\n用户名：<USER>\nDB_TOKEN=${DB_TOKEN}",
    );
}

#[test]
fn authorization_preserves_scheme_and_cookie_protects_every_pair() {
    let input = "Authorization: Bearer short\r\nProxy-Authorization: bAsIc YTpiYw==\r\nCookie: sid=alpha; prefs=\"abc\"; other=xyz\r\nSet-Cookie: sess=one; Secure; HttpOnly\r\nAccept: */*";
    let expected = "Authorization: Bearer <KEY>\r\nProxy-Authorization: bAsIc <KEY>\r\nCookie: <KEY>\r\nSet-Cookie: <KEY>; Secure; HttpOnly\r\nAccept: */*";
    check(input, &[], true, expected);
    check(
        r#"curl -H 'Authorization: Bearer abcd' -H "Cookie: sid=one; lang=zh" /path
{"Authorization":"Bearer sample+/==","X-API-Key":"alpha"}"#,
        &[],
        true,
        r#"curl -H 'Authorization: Bearer <KEY>' -H "Cookie: <KEY>" /path
{"Authorization":"Bearer <KEY>","X-API-Key":"<KEY>"}"#,
    );
}

#[test]
fn authorization_masks_the_whole_credential_after_known_schemes() {
    for scheme in ["Token", "aPiKeY", "bAsIc", "Bearer"] {
        let header = format!("Authorization: {scheme}\t  ");
        let result = check(
            &format!("{header}sample part two==\r\nretry sample part two=="),
            &[],
            true,
            &format!("{header}<KEY>\r\nretry <KEY>"),
        );
        assert_eq!(result.hits, 2);
        assert_eq!(result.replacements.len(), 1);
    }
}

#[test]
fn authorization_hides_unknown_schemes_and_all_their_parameters() {
    for value in [
        "Custom-v2 opaque part two",
        "Negotiate example==",
        "Custom request_id=sample, signature=opaque",
        r#"Digest username="sample user", realm="local", response="demo""#,
        r#"Signature keyId="demo",request_id="sample",signature="final part""#,
        "AWS4-HMAC-SHA256 Credential=demo/date, SignedHeaders=host;date, Signature=sample",
    ] {
        let result = check(
            &format!("[debug] Proxy-Authorization: {value}\nAccept: */*"),
            &[],
            true,
            "[debug] Proxy-Authorization: <KEY>\nAccept: */*",
        );
        assert_eq!(result.replacements[0].1.as_str(), value);
    }
}

#[test]
fn authorization_keeps_enclosing_quotes_and_log_fields() {
    let name = "Authorization";
    check(
        &format!(
            r#"curl -H '{name}: Token first part' -H "{name}: ApiKey second part" /path
curl -H '{name}: Digest username="sample user", realm="local"' /path
{{"{name}":"Token json value","ok":true}}
{{"{name}":"Other json value","ok":true}}
[info] {name}=ApiKey "quoted value" status=200
[info] {name}: Basic sample== status=204
[info] {name}: Token log part trace_id=42
[info] {name}: Custom-v2 opaque value status=401"#
        ),
        &[],
        true,
        r#"curl -H 'Authorization: Token <KEY>' -H "Authorization: ApiKey <KEY>" /path
curl -H 'Authorization: <KEY>' /path
{"Authorization":"Token <KEY>","ok":true}
{"Authorization":"<KEY>","ok":true}
[info] Authorization=ApiKey "<KEY>" status=200
[info] Authorization: Basic <KEY> status=204
[info] Authorization: Token <KEY> trace_id=42
[info] Authorization: <KEY> status=401"#,
    );
}

#[test]
fn authorization_only_strips_quotes_enclosing_the_entire_credential() {
    let header = "Authorization";
    check(
        &format!(
            r#"[info] {header}: Token "first part" "second part" status=200
[info] {header}: Bearer "Token inside the credential" traceId=42
[info] {header}: Digest username="demo status=200", response="last part"
curl -H '{header}: ApiKey "first part" final' /path"#
        ),
        &[],
        true,
        r#"[info] Authorization: Token <KEY> status=200
[info] Authorization: Bearer "<KEY>" traceId=42
[info] Authorization: <KEY>
curl -H 'Authorization: ApiKey <KEY>' /path"#,
    );
}

#[test]
fn multiline_private_keys_do_not_swallow_nearby_text_or_public_keys() {
    for label in [
        "PRIVATE KEY",
        "RSA PRIVATE KEY",
        "OPENSSH PRIVATE KEY",
        "ENCRYPTED PRIVATE KEY",
    ] {
        let pem = format!("-----BEGIN {label}-----\r\nabc\r\ndef\r\n-----END {label}-----");
        let input = format!("before\n{pem}\n{pem}\nafter");
        let result = check(
            &input,
            &[("abc", "KEY")],
            true,
            "before\n<PRIVATE>\n<PRIVATE>\nafter",
        );
        assert_eq!(result.replacements[0].1.as_str(), pem);
    }
    let public = "-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----";
    check(public, &[], true, public);
    check(
        "x\n-----BEGIN EC PRIVATE KEY-----\nfragment",
        &[],
        true,
        "x\n<PRIVATE>",
    );
}

#[test]
fn masks_complete_database_and_credential_uris_only() {
    let input = r#"链接 (https://alex:p%40ss@host.test:8080/path?a=1).
postgresql://db.test/app?sslmode=require
mongodb+srv://cluster.test/orders
jdbc:sqlserver://db.test:1433;databaseName=db;user=sa;password=abc
jdbc:oracle:thin:scott/tiger@127.0.0.1:1521:xe
{"url":"https:\/\/test:pw@server.test\/x"}
https://example.test/@profile?to=user@example.test"#;
    let expected = r#"链接 (<CONNECTION>).
<CONNECTION>
<CONNECTION>
<CONNECTION>
<CONNECTION>
{"url":"<CONNECTION>"}
https://example.test/@profile?to=user@example.test"#;
    check(
        input,
        &[("scott", "USER"), ("alex", "USER")],
        true,
        expected,
    );
}

#[test]
fn recognizes_distinctive_token_prefixes_and_jwt() {
    for value in [
        "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
        "github_pat_abcdefghij_1234567890",
        "glpat-abcdefghij0123456789",
        "AKIA0123456789ABCDEF",
        "sk-proj-abcdefghij_0123456789",
        "sk_live_0123456789abcdefghij",
        "xoxb-123456789-987654321-test",
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.example-signature",
    ] {
        check(&format!("令牌 {value}。"), &[], true, "令牌 <KEY>。");
    }
    check("Bearer aabbccddee112233", &[], true, "Bearer <KEY>");
}

#[test]
fn avoids_similar_names_empty_settings_and_public_values() {
    let text = r#"compass=west
monkey: banana
password_hint: public
tokenCount: 4
public_key: keep
password: # nothing
PASSWORD=${DB_PASSWORD}
api_key: "{{ api_key }}"
username: null
{"user":{"name":"public"},"token":false,"secret":""}
if password == expected
sk-short ghp_tiny aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
https://public.test/a?q=value"#;
    check(text, &[], true, text);
}

#[test]
fn budgets_are_inclusive_in_bytes_and_errors_do_not_echo_input() {
    let text = "字".repeat(MAX_TEXT / 3) + "x";
    assert_eq!(text.len(), MAX_TEXT);
    let value = "s".repeat(64 * 1024);
    let mut known = vec![(value.as_str(), "KEY"); MAX_KNOWN / value.len()];
    assert_eq!(mask(&text, &known, false).unwrap().text, text);
    known.push(("sensitive-value", "KEY"));
    for error in [
        mask(&(text + "sensitive-value"), &[], true).err(),
        mask("", &known, false).err(),
        mask(
            "sensitive-value",
            &[("sensitive-value", "sensitive-category")],
            false,
        )
        .err(),
        mask(&"ab".repeat(MAX_HITS + 1), &[("ab", "KEY")], false).err(),
        mask(&"x".repeat(MAX_MATCHES + 1), &[("x", "PASSWORD")], false).err(),
    ] {
        let message = error.unwrap();
        assert!(!message.contains("sensitive"));
        assert!(!message.is_ascii());
    }
}
