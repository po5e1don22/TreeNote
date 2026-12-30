//! Поиск по заметкам: стемминг русских и английских словоформ, нечёткий поиск
//! по заголовкам, фрагменты с подсветкой и извлечение тегов.

use std::collections::BTreeSet;

use crate::markdown::body_without_frontmatter;

/// Стеммер для русских и английских словоформ (упрощённый Snowball-подход).
pub fn stem_word(word: &str) -> String {
    let lower = word.to_lowercase();
    let chars: Vec<char> = lower.chars().collect();
    if chars.len() <= 2 {
        return lower;
    }
    let has_cyrillic = chars.iter().any(|c| ('а'..='я').contains(c) || *c == 'ё');
    if has_cyrillic {
        stem_russian(&lower)
    } else {
        stem_english(&lower)
    }
}

const RU_ENDINGS: &[&str] = &[
    "иями",
    "ями",
    "ами",
    "ией",
    "иям",
    "ием",
    "иях",
    "ость",
    "ению",
    "ения",
    "ания",
    "ового",
    "его",
    "ого",
    "ому",
    "ему",
    "ыми",
    "ими",
    "ую",
    "юю",
    "ая",
    "яя",
    "ое",
    "ее",
    "ие",
    "ые",
    "ой",
    "ый",
    "ий",
    "ов",
    "ев",
    "ей",
    "ом",
    "ем",
    "им",
    "ым",
    "их",
    "ых",
    "ах",
    "ях",
    "ть",
    "ти",
    "чь",
    "шь",
    "ет",
    "ут",
    "ют",
    "ат",
    "ят",
    "ит",
    "ал",
    "ил",
    "ел",
    "ол",
    "ла",
    "ло",
    "ли",
    "а",
    "о",
    "у",
    "ы",
    "и",
    "е",
    "я",
    "ю",
    "ь",
    "й",
];

fn stem_russian(word: &str) -> String {
    let mut stem: Vec<char> = word.chars().collect();
    for _ in 0..3 {
        let mut stripped = false;
        for ending in RU_ENDINGS {
            let suffix: Vec<char> = ending.chars().collect();
            if stem.len() > suffix.len() + 1 && stem.ends_with(&suffix) {
                stem.truncate(stem.len() - suffix.len());
                stripped = true;
                break;
            }
        }
        if !stripped {
            break;
        }
    }
    // Беглая гласная: «заметок» → «заметк», «замочек» → «замочк».
    if stem.len() > 3 && (stem.ends_with(&['о', 'к']) || stem.ends_with(&['е', 'к'])) {
        let pos = stem.len() - 2;
        stem.remove(pos);
    }
    if stem.is_empty() {
        word.to_string()
    } else {
        stem.into_iter().collect()
    }
}

fn stem_english(word: &str) -> String {
    let mut stem = word.to_string();
    let suffixes: &[&str] = &[
        "ational", "ization", "fulness", "ousness", "iveness", "ement", "ments", "ness", "tion",
        "sion", "able", "ible", "ings", "ing", "edly", "ed", "ly", "ies", "es", "s",
    ];
    for _ in 0..2 {
        let mut stripped = false;
        if stem.ends_with("ies") && stem.chars().count() > 4 {
            stem.truncate(stem.len() - 3);
            stem.push('y');
            stripped = true;
        } else {
            for suffix in suffixes {
                if stem.len() > suffix.len() + 1 && stem.ends_with(suffix) {
                    stem.truncate(stem.len() - suffix.len());
                    stripped = true;
                    break;
                }
            }
        }
        if !stripped {
            break;
        }
    }
    if stem.ends_with('e') && stem.chars().count() > 3 {
        stem.pop();
    }
    if stem.is_empty() {
        word.to_string()
    } else {
        stem
    }
}

/// Токенизирует текст в слова (Unicode-буквы и цифры) и возвращает стемы.
pub fn stem_tokens(text: &str) -> Vec<String> {
    token_ranges(text)
        .into_iter()
        .map(|(word, _, _)| stem_word(&word))
        .filter(|stem| !stem.is_empty())
        .collect()
}

/// Слово + диапазон в символах (не байтах) исходной строки.
fn token_ranges(text: &str) -> Vec<(String, usize, usize)> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut start = 0usize;
    for (idx, ch) in text.chars().enumerate() {
        if ch.is_alphanumeric() {
            if current.is_empty() {
                start = idx;
            }
            current.push(ch);
        } else if !current.is_empty() {
            out.push((std::mem::take(&mut current), start, idx));
        }
    }
    if !current.is_empty() {
        let len = text.chars().count();
        out.push((current, start, len));
    }
    out
}

/// Текст, подготовленный для FTS5: стемы заголовка и тела через пробел.
pub fn stemmed_index_text(title: &str, plain_text: &str) -> String {
    let mut tokens = stem_tokens(title);
    tokens.extend(stem_tokens(plain_text));
    tokens.join(" ")
}

fn stem_matches(word_stem: &str, query_stems: &[String]) -> bool {
    query_stems
        .iter()
        .any(|q| word_stem == q || word_stem.starts_with(q) || q.starts_with(word_stem))
}

/// Фрагмент текста вокруг первого совпадения и диапазоны подсветки (в символах).
pub fn make_snippet(text: &str, query_stems: &[String]) -> (String, Vec<[usize; 2]>) {
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() {
        return (String::new(), Vec::new());
    }
    let words = token_ranges(text);
    let first_match = words.iter().find_map(|(word, start, _end)| {
        let stem = stem_word(word);
        if stem_matches(&stem, query_stems) {
            Some(*start)
        } else {
            None
        }
    });
    let max_chars = 170usize;
    let match_pos = first_match.unwrap_or(0);
    let mut start = match_pos.saturating_sub(60);
    let mut end = (start + max_chars).min(chars.len());
    if end == chars.len() && start > 0 {
        start = chars.len().saturating_sub(max_chars);
    }
    // Не режем слова на границах фрагмента.
    if start > 0 {
        while start < end && !chars[start].is_whitespace() {
            start += 1;
        }
    }
    if end < chars.len() {
        while end > start && !chars[end - 1].is_whitespace() {
            end -= 1;
        }
    }
    let leading_ellipsis = start > 0;
    let trailing_ellipsis = end < chars.len();
    let mut snippet: String = chars[start..end].iter().collect();
    let trimmed = snippet.trim().to_string();
    let leading_trim = snippet.chars().count() - snippet.trim_start().chars().count();
    snippet = trimmed;
    if leading_ellipsis {
        snippet = format!("…{snippet}");
    }
    if trailing_ellipsis {
        snippet.push('…');
    }
    let offset = leading_trim + usize::from(leading_ellipsis);
    let mut highlights = Vec::new();
    for (word, word_start, word_end) in token_ranges(&snippet) {
        let stem = stem_word(&word);
        if stem_matches(&stem, query_stems) {
            highlights.push([word_start, word_end]);
        }
    }
    let _ = offset;
    (snippet, highlights)
}

/// Нечёткий поиск по заголовку: подстрока, подпоследовательность, опечатки.
pub fn fuzzy_title_score(query: &str, title: &str) -> Option<f64> {
    let q = query.trim().to_lowercase();
    let t = title.trim().to_lowercase();
    if q.is_empty() || t.is_empty() {
        return None;
    }
    if t == q {
        return Some(120.0);
    }
    if t.starts_with(&q) {
        return Some(105.0 - (t.chars().count().saturating_sub(q.chars().count()) as f64) * 0.25);
    }
    if let Some(pos) = t.find(&q) {
        return Some(90.0 - pos as f64 * 0.15 - t.chars().count() as f64 * 0.1);
    }
    let q_chars: Vec<char> = q.chars().collect();
    let t_chars: Vec<char> = t.chars().collect();
    if q_chars.len() >= 2 && is_subsequence(&q_chars, &t_chars) {
        return Some(55.0 + (q_chars.len() as f64 / t_chars.len() as f64) * 15.0);
    }
    let max_dist = (q_chars.len() / 3).max(1) + 1;
    let mut best = usize::MAX;
    let min_len = q_chars.len().saturating_sub(1).max(1);
    let max_len = (q_chars.len() + 1).min(t_chars.len());
    for window_len in min_len..=max_len {
        if window_len > t_chars.len() {
            break;
        }
        for start in 0..=(t_chars.len() - window_len) {
            let distance = damerau_levenshtein(&q_chars, &t_chars[start..start + window_len]);
            if distance < best {
                best = distance;
            }
            if best == 0 {
                break;
            }
        }
        if best == 0 {
            break;
        }
    }
    if best <= max_dist {
        let similarity = 1.0 - (best as f64 / q_chars.len().max(1) as f64);
        Some(45.0 + similarity * 35.0 - t_chars.len() as f64 * 0.2)
    } else {
        None
    }
}

fn is_subsequence(needle: &[char], haystack: &[char]) -> bool {
    let mut pos = 0usize;
    for ch in haystack {
        if pos < needle.len() && *ch == needle[pos] {
            pos += 1;
        }
    }
    pos == needle.len()
}

fn damerau_levenshtein(a: &[char], b: &[char]) -> usize {
    let n = a.len();
    let m = b.len();
    let mut table = vec![vec![0usize; m + 1]; n + 1];
    for (i, row) in table.iter_mut().enumerate() {
        row[0] = i;
    }
    for (j, cell) in table[0].iter_mut().enumerate() {
        *cell = j;
    }
    for i in 1..=n {
        for j in 1..=m {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            let mut value = (table[i - 1][j] + 1)
                .min(table[i][j - 1] + 1)
                .min(table[i - 1][j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                value = value.min(table[i - 2][j - 2] + 1);
            }
            table[i][j] = value;
        }
    }
    table[n][m]
}

fn normalize_tag(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('#').trim();
    let tag: String = trimmed
        .chars()
        .filter(|ch| ch.is_alphanumeric() || matches!(ch, '_' | '-' | '/'))
        .collect();
    let tag = tag.trim_matches(['/', '-']).to_lowercase();
    if tag.is_empty() {
        None
    } else {
        Some(tag)
    }
}

fn parse_tag_values(raw: &str) -> Vec<String> {
    let value = raw.trim();
    if value.is_empty() {
        return Vec::new();
    }
    let inner = value
        .strip_prefix('[')
        .and_then(|v| v.strip_suffix(']'))
        .unwrap_or(value);
    inner
        .split(',')
        .filter_map(|part| normalize_tag(part.trim_matches(['"', '\'', ' '])))
        .collect()
}

/// Теги заметки: из frontmatter (`tags`/`tag`) и из текста `#тег` вне кода.
pub fn extract_tags(content: &str) -> Vec<String> {
    let mut tags = BTreeSet::new();
    let lines: Vec<&str> = content.lines().collect();
    if lines.first().map(|line| line.trim_end()) == Some("---") {
        let mut close = None;
        for (idx, line) in lines.iter().enumerate().skip(1) {
            let trimmed = line.trim_end();
            if trimmed == "---" || trimmed == "..." {
                close = Some(idx);
                break;
            }
        }
        if let Some(close) = close {
            let mut in_tags_list = false;
            for line in &lines[1..close] {
                let trimmed = line.trim();
                if let Some(rest) = trimmed
                    .strip_prefix("tags:")
                    .or_else(|| trimmed.strip_prefix("Tags:"))
                {
                    in_tags_list = rest.trim().is_empty();
                    for tag in parse_tag_values(rest) {
                        tags.insert(tag);
                    }
                    continue;
                }
                if in_tags_list {
                    if let Some(item) = trimmed.strip_prefix('-') {
                        if let Some(tag) = normalize_tag(item) {
                            tags.insert(tag);
                        }
                    } else if !trimmed.is_empty() {
                        in_tags_list = false;
                    }
                }
            }
            let body = body_without_frontmatter(content);
            collect_inline_tags(body, &mut tags);
            return tags.into_iter().collect();
        }
    }
    collect_inline_tags(content, &mut tags);
    tags.into_iter().collect()
}

fn collect_inline_tags(content: &str, tags: &mut BTreeSet<String>) {
    let mut in_fence = false;
    for line in content.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let chars: Vec<char> = line.chars().collect();
        let mut in_code = false;
        let mut idx = 0usize;
        while idx < chars.len() {
            let ch = chars[idx];
            if ch == '`' {
                in_code = !in_code;
                idx += 1;
                continue;
            }
            if ch == '#' && !in_code {
                let prev_ok = idx == 0 || {
                    let prev = chars[idx - 1];
                    !prev.is_alphanumeric() && prev != '_' && prev != '#' && prev != '\\'
                };
                let next = chars.get(idx + 1).copied();
                if prev_ok && next.is_some_and(|c| c.is_alphanumeric() || c == '_') {
                    let start = idx + 1;
                    let mut end = start;
                    while end < chars.len()
                        && (chars[end].is_alphanumeric() || matches!(chars[end], '_' | '-' | '/'))
                    {
                        end += 1;
                    }
                    let mut raw: String = chars[start..end].iter().collect();
                    while raw.ends_with('/') || raw.ends_with('-') {
                        raw.pop();
                    }
                    if let Some(tag) = normalize_tag(&raw) {
                        tags.insert(tag);
                    }
                    idx = end;
                    continue;
                }
            }
            idx += 1;
        }
    }
}

pub fn normalize_tag_filter(raw: &str) -> Option<String> {
    normalize_tag(raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stems_russian_and_english_word_forms() {
        let forms = ["заметка", "заметки", "заметками", "заметок"];
        let stems: Vec<String> = forms.iter().map(|w| stem_word(w)).collect();
        assert!(stems.iter().all(|s| s == &stems[0]), "stems: {stems:?}");
        assert_eq!(stem_word("проект"), stem_word("проекты"));
        assert_eq!(stem_word("читать"), stem_word("читает"));
        assert_eq!(stem_word("notes"), stem_word("note"));
        assert_eq!(stem_word("working"), stem_word("work"));
    }

    #[test]
    fn extracts_tags_from_frontmatter_and_text() {
        let content = "---\ntags: [Работа, #идеи]\n---\n# Заголовок\nТекст #проект и `#не-тег`\n```\n#код\n```\n#работа/дела";
        let tags = extract_tags(content);
        assert!(tags.contains(&"работа".to_string()));
        assert!(tags.contains(&"идеи".to_string()));
        assert!(tags.contains(&"проект".to_string()));
        assert!(tags.contains(&"работа/дела".to_string()));
        assert!(!tags.contains(&"не-тег".to_string()));
        assert!(!tags.contains(&"код".to_string()));
        assert!(!tags.contains(&"заголовок".to_string()));
    }

    #[test]
    fn fuzzy_title_matches_typos_and_subsequences() {
        assert!(fuzzy_title_score("заметка", "Заметка").unwrap() > 100.0);
        assert!(fuzzy_title_score("зметка", "Заметка").is_some());
        assert!(fuzzy_title_score("змтк", "Заметка").is_some());
        assert!(fuzzy_title_score("смтк", "Заметка").is_some());
        assert!(fuzzy_title_score("абракадабра", "Заметка").is_none());
    }

    #[test]
    fn snippet_highlights_matching_word_forms() {
        let text =
            "Первая строка. Здесь есть заметка про проекты и ещё немного текста для контекста.";
        let stems = stem_tokens("заметки");
        let (snippet, highlights) = make_snippet(text, &stems);
        assert!(snippet.contains("заметка"));
        assert!(!highlights.is_empty());
        let chars: Vec<char> = snippet.chars().collect();
        let word: String = chars[highlights[0][0]..highlights[0][1]].iter().collect();
        assert_eq!(word.to_lowercase(), "заметка");
    }
}
