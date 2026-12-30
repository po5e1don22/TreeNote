//! Разбор Markdown-заметок: frontmatter, вики-ссылки, извлечение текста.
//!
//! Полноценный рендер и Live Preview появятся на этапе редактора; здесь —
//! только то, что нужно хранилищу и индексу.

/// Возвращает тело заметки без YAML-frontmatter (если он есть в начале файла).
pub fn body_without_frontmatter(content: &str) -> &str {
    let rest = match content
        .strip_prefix("---\r\n")
        .or_else(|| content.strip_prefix("---\n"))
    {
        Some(rest) => rest,
        None => return content,
    };

    let mut offset = content.len() - rest.len();
    for line in rest.split_inclusive('\n') {
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed == "---" || trimmed == "..." {
            return &content[offset + line.len()..];
        }
        offset += line.len();
    }
    content
}

/// Вики-ссылка `[[Цель]]`, `[[Цель|алиас]]`, `[[Цель#Раздел]]` или встраивание `![[…]]`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WikiLink {
    pub target: String,
    pub embedded: bool,
}

/// Все вики-ссылки заметки (вне блоков кода и инлайн-кода).
pub fn wiki_links(content: &str) -> Vec<WikiLink> {
    let mut links = Vec::new();
    for_each_wikilink(content, |inner, embedded| {
        let before_alias = inner.split('|').next().unwrap_or(inner);
        let target = before_alias
            .split('#')
            .next()
            .unwrap_or(before_alias)
            .trim();
        if !target.is_empty() {
            links.push(WikiLink {
                target: target.to_string(),
                embedded,
            });
        }
        None
    });
    links
}

/// Заменяет цель вики-ссылок `old_title` на `new_title`, сохраняя `#раздел`,
/// `|алиас`, `!` встраивания и пробелы вокруг цели. Возвращает новый текст и
/// число заменённых ссылок.
pub fn rename_wikilinks(content: &str, old_title: &str, new_title: &str) -> (String, usize) {
    let old_lower = old_title.to_lowercase();
    for_each_wikilink(content, |inner, _embedded| {
        let (before_alias, alias_part) = match inner.find('|') {
            Some(pos) => (&inner[..pos], &inner[pos..]),
            None => (inner, ""),
        };
        let (target, heading_part) = match before_alias.find('#') {
            Some(pos) => (&before_alias[..pos], &before_alias[pos..]),
            None => (before_alias, ""),
        };
        let trimmed = target.trim();
        if trimmed.is_empty() || trimmed.to_lowercase() != old_lower {
            return None;
        }
        let leading = &target[..target.len() - target.trim_start().len()];
        let trailing = &target[trimmed.len() + leading.len()..];
        Some(format!(
            "{leading}{new_title}{trailing}{heading_part}{alias_part}"
        ))
    })
}

/// Проходит по вики-ссылкам вне кода. Для каждой ссылки вызывает `transform`;
/// `Some(новая_внутренность)` заменяет содержимое между `[[` и `]]`.
fn for_each_wikilink<F>(content: &str, mut transform: F) -> (String, usize)
where
    F: FnMut(&str, bool) -> Option<String>,
{
    let mut out = String::with_capacity(content.len());
    let mut replaced = 0usize;
    let mut in_fence = false;

    for line in content.split_inclusive('\n') {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            out.push_str(line);
            continue;
        }
        if in_fence {
            out.push_str(line);
            continue;
        }

        let (line_body, line_ending) = match line.strip_suffix('\n') {
            Some(body) => (body, "\n"),
            None => (line, ""),
        };
        for (index, segment) in line_body.split('`').enumerate() {
            if index > 0 {
                out.push('`');
            }
            if index % 2 == 1 {
                out.push_str(segment);
                continue;
            }
            let mut rest = segment;
            while let Some(start) = rest.find("[[") {
                let Some(end_rel) = rest[start + 2..].find("]]") else {
                    break;
                };
                let end = start + 2 + end_rel;
                out.push_str(&rest[..start]);
                let embedded = out.ends_with('!');
                let inner = &rest[start + 2..end];
                match transform(inner, embedded) {
                    Some(new_inner) => {
                        out.push_str("[[");
                        out.push_str(&new_inner);
                        out.push_str("]]");
                        replaced += 1;
                    }
                    None => out.push_str(&rest[start..end + 2]),
                }
                rest = &rest[end + 2..];
            }
            out.push_str(rest);
        }
        out.push_str(line_ending);
    }

    (out, replaced)
}

/// Текст заметки без разметки — для индекса и фрагментов.
pub fn plain_text(content: &str) -> String {
    let body = body_without_frontmatter(content);
    let mut chunks: Vec<String> = Vec::new();
    let mut in_fence = false;

    for raw in body.lines() {
        let trimmed_start = raw.trim_start();
        if trimmed_start.starts_with("```") || trimmed_start.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            let code = raw.trim();
            if !code.is_empty() {
                chunks.push(code.to_string());
            }
            continue;
        }
        let trimmed_line = raw.trim();
        let is_table_separator = trimmed_line.starts_with('|')
            && trimmed_line.ends_with('|')
            && trimmed_line
                .chars()
                .all(|ch| matches!(ch, '|' | '-' | ':' | ' '));
        if is_table_separator {
            continue;
        }
        let inline = strip_inline(raw);
        let without_prefix = strip_block_prefix(&inline);
        let text = without_prefix.trim();
        if !text.is_empty() {
            chunks.push(text.to_string());
        }
    }
    chunks.join(" ")
}

/// Короткий исходный Markdown-фрагмент заметки для превью на карточке графа.
pub fn markdown_preview(content: &str) -> String {
    let body = body_without_frontmatter(content).trim_start_matches(['\r', '\n']);
    let mut out = String::new();
    let mut chars = 0usize;
    let mut in_fence = false;
    for line in body.lines() {
        let line_len = line.chars().count();
        if !out.is_empty() && chars + line_len + 1 > 700 {
            break;
        }
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
        }
        out.push_str(line);
        out.push('\n');
        chars += line_len + 1;
    }
    if in_fence {
        out.push_str("```\n");
    }
    out.trim_end().to_string()
}

fn strip_inline(line: &str) -> String {
    let mut text = line.to_string();
    text = replace_markdown_links(&text);
    text = wikilinks_as_display_text(&text);
    text = strip_html_tags(&text);
    text.chars()
        .filter(|ch| !matches!(ch, '*' | '_' | '~' | '`' | '=' | '|'))
        .collect()
}

/// `![alt](url)` → `alt`, `[text](url)` → `text`.
fn replace_markdown_links(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(open) = rest.find('[') {
        let is_image = rest[..open].ends_with('!');
        let Some(close_rel) = rest[open..].find(']') else {
            break;
        };
        let close = open + close_rel;
        let after = &rest[close..];
        if let Some(paren_rel) = after.find('(') {
            let between = &after[..paren_rel];
            if between == "]" || (between.starts_with(']') && between[1..].trim().is_empty()) {
                let label = &rest[open + 1..close];
                if is_image {
                    out.push_str(&rest[..open]);
                    // убираем восклицательный знак перед картинкой
                    if out.ends_with('!') {
                        out.pop();
                    }
                    out.push_str(label);
                } else {
                    out.push_str(&rest[..open]);
                    out.push_str(label);
                }
                if let Some(end_paren) = after.find(')') {
                    rest = &after[end_paren + 1..];
                    continue;
                }
            }
        }
        // не ссылка — переносим символ '[' и идём дальше
        out.push_str(&rest[..open + 1]);
        rest = &rest[open + 1..];
    }
    out.push_str(rest);
    out
}

fn wikilinks_as_display_text(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(start) = rest.find("[[") {
        let Some(end_rel) = rest[start + 2..].find("]]") else {
            break;
        };
        let end = start + 2 + end_rel;
        out.push_str(&rest[..start]);
        let inner = &rest[start + 2..end];
        let (before_alias, alias) = match inner.find('|') {
            Some(pos) => (&inner[..pos], Some(inner[pos + 1..].trim())),
            None => (inner, None),
        };
        let display = match alias {
            Some(alias) if !alias.is_empty() => alias.to_string(),
            _ => {
                let target = before_alias.split('#').next().unwrap_or("").trim();
                if target.is_empty() {
                    before_alias.trim_start_matches('#').trim().to_string()
                } else {
                    target.to_string()
                }
            }
        };
        out.push_str(&display);
        rest = &rest[end + 2..];
    }
    out.push_str(rest);
    out
}

fn strip_html_tags(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut in_tag = false;
    for ch in line.chars() {
        match ch {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn strip_block_prefix(line: &str) -> String {
    let mut s = line.trim_start();
    loop {
        let before = s;
        if let Some(rest) = s.strip_prefix('>') {
            s = rest.trim_start();
        }
        if s.starts_with('#') {
            s = s.trim_start_matches('#').trim_start();
        }
        if let Some(rest) = s
            .strip_prefix("- ")
            .or_else(|| s.strip_prefix("* "))
            .or_else(|| s.strip_prefix("+ "))
        {
            s = rest;
        } else if let Some(rest) = strip_ordered_marker(s) {
            s = rest;
        }
        if let Some(rest) = s
            .strip_prefix("[ ] ")
            .or_else(|| s.strip_prefix("[x] "))
            .or_else(|| s.strip_prefix("[X] "))
        {
            s = rest;
        }
        if s == before {
            break;
        }
    }
    let is_hr = s.len() >= 3
        && s.chars().all(|c| matches!(c, '-' | '*' | '_' | ' '))
        && s.chars().any(|c| matches!(c, '-' | '*' | '_'));
    if is_hr {
        return String::new();
    }
    s.to_string()
}

fn strip_ordered_marker(s: &str) -> Option<&str> {
    let digits_len = s.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits_len == 0 {
        return None;
    }
    let rest = &s[digits_len..];
    rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_yaml_frontmatter_only_at_start() {
        let with_fm = "---\ntags: [идеи]\n---\n# Заголовок\nТекст";
        assert_eq!(body_without_frontmatter(with_fm), "# Заголовок\nТекст");
        let without_fm = "# Заголовок\n---\nТекст";
        assert_eq!(body_without_frontmatter(without_fm), without_fm);
        let unterminated = "---\ntags: [идеи]\nТекст";
        assert_eq!(body_without_frontmatter(unterminated), unterminated);
    }

    #[test]
    fn extracts_wikilinks_and_ignores_code() {
        let text =
            "Ссылка [[Идеи]] и [[Проект|план]], раздел [[Идеи#Цели]], вложение ![[Схема.png]]\n\
                    `[[В коде]]`\n```\n[[В блоке]]\n```\n#тег [[ ]]";
        let links = wiki_links(text);
        let targets: Vec<(&str, bool)> = links
            .iter()
            .map(|l| (l.target.as_str(), l.embedded))
            .collect();
        assert_eq!(
            targets,
            vec![
                ("Идеи", false),
                ("Проект", false),
                ("Идеи", false),
                ("Схема.png", true)
            ]
        );
    }

    #[test]
    fn renames_wikilinks_preserving_alias_heading_and_embed() {
        let text = "См. [[Идеи]], [[идеи|мысли]], [[Идеи#Цели|цели]], ![[Идеи]]. Не трогать: [[Идеи2]], `[[Идеи]]`";
        let (updated, count) = rename_wikilinks(text, "Идеи", "Замыслы");
        assert_eq!(count, 4);
        assert_eq!(
            updated,
            "См. [[Замыслы]], [[Замыслы|мысли]], [[Замыслы#Цели|цели]], ![[Замыслы]]. Не трогать: [[Идеи2]], `[[Идеи]]`"
        );
    }

    #[test]
    fn extracts_plain_text_from_markdown() {
        let content = "---\ntags: [x]\n---\n# Заголовок\n\nТекст с **жирным**, *курсивом* и [[Ссылкой|алиасом]].\n\
                       - пункт списка\n- [ ] задача\n1. нумерованный\n> цитата\n\n![Схема](attachments/a.png) и [сайт](https://example.com)\n\n```rust\nfn main() {}\n```";
        let text = plain_text(content);
        assert!(text.contains("Заголовок"));
        assert!(text.contains("Текст с жирным, курсивом и алиасом."));
        assert!(text.contains("пункт списка"));
        assert!(text.contains("задача"));
        assert!(text.contains("нумерованный"));
        assert!(text.contains("цитата"));
        assert!(text.contains("Схема и сайт"));
        assert!(text.contains("fn main() {}"));
        assert!(!text.contains("tags"));
        assert!(!text.contains("**"));
    }
}
