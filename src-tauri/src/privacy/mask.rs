use aho_corasick::{AhoCorasick, AhoCorasickKind};
use regex::Regex;
use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::sync::LazyLock;
use uuid::Uuid;
use zeroize::Zeroizing;

mod detect;
mod fields;
#[cfg(test)]
mod tests;

const MAX_TEXT: usize = 256 * 1024;
const MAX_KNOWN: usize = 4 * 1024 * 1024;
const MAX_VALUES: usize = 65_536;
const BATCH_BYTES: usize = 32 * 1024;
const MAX_MATCHES: usize = 131_072;
pub(super) const MAX_HITS: usize = 16_384;
const OVERLOAD: &str = "脱敏匹配过多，请缩短文本或减少已保存的值";

pub(super) static PLACEHOLDER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\{\{(?:USER|PASSWORD|KEY|CONNECTION|PRIVATE)_[0-9a-fA-F]{8,64}\}\}").unwrap()
});

pub(super) struct Masked {
    pub(super) text: String,
    pub(super) replacements: Vec<(String, Zeroizing<String>)>,
    pub(super) hits: usize,
}

#[derive(Clone, Copy, Eq, Ord, PartialEq, PartialOrd)]
enum Kind {
    User,
    Password,
    Key,
    Connection,
    Private,
}

impl Kind {
    fn label(self) -> &'static str {
        match self {
            Self::User => "USER",
            Self::Password => "PASSWORD",
            Self::Key => "KEY",
            Self::Connection => "CONNECTION",
            Self::Private => "PRIVATE",
        }
    }

    fn parse(label: &str) -> Result<Self, String> {
        match label {
            "USER" => Ok(Self::User),
            "PASSWORD" => Ok(Self::Password),
            "KEY" => Ok(Self::Key),
            "CONNECTION" => Ok(Self::Connection),
            "PRIVATE" => Ok(Self::Private),
            _ => Err("脱敏类别无效".into()),
        }
    }
}

struct Span {
    range: Range<usize>,
    kind: Kind,
}

#[derive(Default)]
struct Matches {
    spans: Vec<Span>,
    inspected: usize,
}

impl Matches {
    fn inspect(&mut self) -> Result<(), String> {
        self.inspected += 1;
        if self.inspected > MAX_MATCHES {
            return Err(OVERLOAD.into());
        }
        Ok(())
    }

    fn add(&mut self, range: Range<usize>, kind: Kind) -> Result<(), String> {
        self.inspect()?;
        if !range.is_empty() {
            self.spans.push(Span { range, kind });
        }
        Ok(())
    }

    fn merged(mut self) -> Vec<Span> {
        self.spans.sort_unstable_by_key(|span| span.range.start);
        let mut merged: Vec<Span> = Vec::new();
        let mut longest = 0;
        for span in self.spans {
            if let Some(last) = merged.last_mut() {
                if span.range.start < last.range.end {
                    if (span.range.len(), span.kind) > (longest, last.kind) {
                        longest = span.range.len();
                        last.kind = span.kind;
                    }
                    last.range.end = last.range.end.max(span.range.end);
                    continue;
                }
            }
            longest = span.range.len();
            merged.push(span);
        }
        merged
    }
}

fn username_boundary(text: &str, range: &Range<usize>) -> bool {
    let bytes = text.as_bytes();
    let word = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'_';
    !(range.start > 0 && word(bytes[range.start - 1]) && word(bytes[range.start])
        || range.end < bytes.len() && word(bytes[range.end - 1]) && word(bytes[range.end]))
}

fn saved_values<'a>(
    known: &[(&'a str, &str)],
    text_len: usize,
) -> Result<HashMap<&'a str, Kind>, String> {
    if known.len() > MAX_VALUES {
        return Err("已保存的值过多，请减少后重试".into());
    }
    let mut remaining = MAX_KNOWN;
    let mut values = HashMap::new();
    for &(value, label) in known {
        remaining = remaining
            .checked_sub(value.len())
            .ok_or("已保存的值总量超过 4 MiB，请减少后重试")?;
        let kind = Kind::parse(label)?;
        if !value.is_empty() && value.len() <= text_len {
            let entry = values.entry(value).or_insert(kind);
            *entry = kind.max(*entry);
        }
    }
    Ok(values)
}

fn find_saved(
    text: &str,
    values: &HashMap<&str, Kind>,
    matches: &mut Matches,
) -> Result<(), String> {
    let mut patterns: Vec<_> = values.iter().map(|(&value, &kind)| (value, kind)).collect();
    patterns.sort_unstable_by_key(|(value, _)| value.len());
    let mut pending = patterns.as_slice();
    while !pending.is_empty() {
        let mut bytes = pending[0].0.len();
        let mut count = 1;
        while count < pending.len() && bytes + pending[count].0.len() <= BATCH_BYTES {
            bytes += pending[count].0.len();
            count += 1;
        }
        let (batch, rest) = pending.split_at(count);
        pending = rest;
        let matcher = AhoCorasick::builder()
            .kind(Some(AhoCorasickKind::NoncontiguousNFA))
            .build(batch.iter().map(|(value, _)| value.as_bytes()))
            .map_err(|_| OVERLOAD)?;
        for found in matcher.find_overlapping_iter(text) {
            let kind = batch[found.pattern().as_usize()].1;
            let range = found.range();
            if kind == Kind::User && !username_boundary(text, &range) {
                matches.inspect()?;
                continue;
            }
            matches.add(range, kind)?;
        }
    }
    Ok(())
}

fn placeholder(kind: Kind, used: &mut HashSet<String>) -> String {
    loop {
        let token = format!("{{{{{}_{}}}}}", kind.label(), Uuid::new_v4().simple());
        if used.insert(token.clone()) {
            return token;
        }
    }
}

pub(super) fn mask(text: &str, known: &[(&str, &str)], detect: bool) -> Result<Masked, String> {
    if text.len() > MAX_TEXT {
        return Err("待脱敏文本超过 256 KiB，请缩短后重试".into());
    }
    let values = saved_values(known, text.len())?;
    let mut matches = Matches::default();
    find_saved(text, &values, &mut matches)?;
    if detect {
        let first_detected = matches.spans.len();
        detect::collect(text, &mut matches)?;
        fields::collect(text, &mut matches)?;
        let mut repeated = HashMap::new();
        let mut budget = MAX_KNOWN;
        for span in &matches.spans[first_detected..] {
            let literal = &text[span.range.clone()];
            if literal.len() >= 4 && !values.contains_key(literal) {
                budget = budget.checked_sub(literal.len()).ok_or(OVERLOAD)?;
                repeated.entry(literal).or_insert(span.kind);
            }
        }
        find_saved(text, &repeated, &mut matches)?;
    }

    let mut result = Masked {
        text: String::with_capacity(text.len()),
        replacements: Vec::new(),
        hits: 0,
    };
    let protected: Vec<_> = PLACEHOLDER.find_iter(text).collect();
    let mut used = protected
        .iter()
        .map(|item| item.as_str().to_owned())
        .collect();
    let mut indices = HashMap::new();
    let mut cursor = 0;
    let mut replace = |range: Range<usize>, kind: Kind| -> Result<(), String> {
        if range.is_empty() {
            return Ok(());
        }
        if result.hits == MAX_HITS {
            return Err(OVERLOAD.into());
        }
        let original = &text[range.clone()];
        let index = *indices.entry(original).or_insert_with(|| {
            let kind = values.get(original).copied().unwrap_or(kind);
            let token = placeholder(kind, &mut used);
            let index = result.replacements.len();
            result
                .replacements
                .push((token, Zeroizing::new(original.to_owned())));
            index
        });
        result.text.push_str(&text[cursor..range.start]);
        result.text.push_str(&result.replacements[index].0);
        result.hits += 1;
        cursor = range.end;
        Ok(())
    };
    for span in matches.merged() {
        let mut start = span.range.start;
        let first = protected.partition_point(|item| item.end() <= start);
        for item in &protected[first..] {
            if item.start() >= span.range.end {
                break;
            }
            replace(start..item.start(), span.kind)?;
            start = item.end();
        }
        replace(start..span.range.end, span.kind)?;
    }
    result.text.push_str(&text[cursor..]);
    Ok(result)
}

pub(super) fn selection(text: &str, selected: &str) -> Result<Masked, String> {
    if selected.trim().is_empty() || selected.contains('\0') || PLACEHOLDER.is_match(selected) {
        return Err("请选择需要隐藏的文字，不要包含已有占位符".into());
    }
    let result = mask(text, &[(selected, "PRIVATE")], false)?;
    if result.hits == 0 {
        return Err("未选中可替换的文字，请重新选择".into());
    }
    Ok(result)
}
