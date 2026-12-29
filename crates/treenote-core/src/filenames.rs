use std::collections::HashSet;
use std::fs;
use std::path::Path;

use crate::error::{CoreError, Result};

/// Заголовок по умолчанию, если после очистки ничего не осталось.
pub const DEFAULT_TITLE: &str = "Без названия";

/// Максимальная длина заголовка (в символах, не в байтах).
const MAX_TITLE_CHARS: usize = 120;

const RESERVED_WINDOWS_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Превращает произвольный заголовок в безопасное имя файла или папки.
///
/// - запрещённые в Windows символы и управляющие символы заменяются пробелами;
/// - пробелы схлопываются, края очищаются от пробелов и точек;
/// - зарезервированные имена Windows (`CON`, `NUL`, `COM1`…) получают префикс `_`;
/// - пустой результат заменяется на «Без названия»; длина ограничивается.
pub fn sanitize_title(raw: &str) -> String {
    let replaced: String = raw
        .chars()
        .map(|ch| match ch {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => ' ',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();

    let collapsed = replaced.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim_matches([' ', '.']);

    let mut title: String = trimmed.chars().take(MAX_TITLE_CHARS).collect();
    title = title.trim_end_matches([' ', '.']).to_string();

    if title.is_empty() {
        return DEFAULT_TITLE.to_string();
    }
    if is_reserved_windows_name(&title) {
        title = format!("_{title}");
    }
    title
}

fn is_reserved_windows_name(title: &str) -> bool {
    let upper = title.to_uppercase();
    let base = upper.split('.').next().unwrap_or(upper.as_str());
    RESERVED_WINDOWS_NAMES.contains(&base)
}

/// Подбирает свободный заголовок среди файлов `.md` в папке.
///
/// `ignore_stem` исключает из проверки одну заметку (для переименования её самой).
/// Сравнение без учёта регистра, чтобы имена не конфликтовали на Windows.
pub fn unique_note_title(dir: &Path, desired: &str, ignore_stem: Option<&str>) -> Result<String> {
    let taken = existing_names_lowercase(dir, ignore_stem.map(|s| format!("{s}.md")))?;

    let first = format!("{desired}.md");
    if !taken.contains(&first.to_lowercase()) {
        return Ok(desired.to_string());
    }
    for n in 2..10_000 {
        let candidate = format!("{desired} ({n})");
        if !taken.contains(&format!("{candidate}.md").to_lowercase()) {
            return Ok(candidate);
        }
    }
    Err(CoreError::InvalidInput(format!(
        "не удалось подобрать свободное имя для «{desired}»"
    )))
}

/// Подбирает свободное имя папки (пространства) в корне хранилища.
pub fn unique_folder_name(root: &Path, desired: &str) -> Result<String> {
    let taken = existing_names_lowercase(root, None)?;
    if !taken.contains(&desired.to_lowercase()) {
        return Ok(desired.to_string());
    }
    for n in 2..10_000 {
        let candidate = format!("{desired} ({n})");
        if !taken.contains(&candidate.to_lowercase()) {
            return Ok(candidate);
        }
    }
    Err(CoreError::InvalidInput(format!(
        "не удалось подобрать свободное имя папки для «{desired}»"
    )))
}

/// Подбирает свободное имя папки, не учитывая одну существующую (для переименования).
pub fn unique_folder_name_excluding(
    root: &Path,
    desired: &str,
    ignore_name: &str,
) -> Result<String> {
    let taken = existing_names_lowercase(root, Some(ignore_name.to_string()))?;
    if !taken.contains(&desired.to_lowercase()) {
        return Ok(desired.to_string());
    }
    for n in 2..10_000 {
        let candidate = format!("{desired} ({n})");
        if !taken.contains(&candidate.to_lowercase()) {
            return Ok(candidate);
        }
    }
    Err(CoreError::InvalidInput(format!(
        "не удалось подобрать свободное имя папки для «{desired}»"
    )))
}

fn existing_names_lowercase(dir: &Path, ignore_file: Option<String>) -> Result<HashSet<String>> {
    let mut names = HashSet::new();
    if !dir.exists() {
        return Ok(names);
    }
    let ignore_lower = ignore_file.map(|name| name.to_lowercase());
    let entries = fs::read_dir(dir).map_err(|e| CoreError::io(dir, e))?;
    for entry in entries {
        let entry = entry.map_err(|e| CoreError::io(dir, e))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let lower = name.to_lowercase();
        if ignore_lower.as_deref() == Some(lower.as_str()) {
            continue;
        }
        names.insert(lower);
    }
    Ok(names)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_forbidden_characters_and_whitespace() {
        assert_eq!(sanitize_title("  Что/как: «идея»?  "), "Что как «идея»");
        assert_eq!(sanitize_title("a\\b*c?d\"e<f>g|h"), "a b c d e f g h");
        assert_eq!(sanitize_title("Строка\nс\tтабом"), "Строка с табом");
        assert_eq!(sanitize_title("...точки и пробелы...  "), "точки и пробелы");
    }

    #[test]
    fn falls_back_to_default_and_handles_reserved_names() {
        assert_eq!(sanitize_title(""), DEFAULT_TITLE);
        assert_eq!(sanitize_title(" /:*? "), DEFAULT_TITLE);
        assert_eq!(sanitize_title("CON"), "_CON");
        assert_eq!(sanitize_title("nul.txt"), "_nul.txt");
        assert_eq!(sanitize_title("COM1"), "_COM1");
        assert_eq!(sanitize_title("Console"), "Console");
    }

    #[test]
    fn limits_length_without_breaking_utf8() {
        let long = "я".repeat(300);
        let title = sanitize_title(&long);
        assert_eq!(title.chars().count(), MAX_TITLE_CHARS);
    }

    #[test]
    fn picks_unique_names_case_insensitively() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("Идея.md"), "").unwrap();
        fs::write(dir.path().join("idea (2).md"), "").unwrap();

        assert_eq!(
            unique_note_title(dir.path(), "Новая", None).unwrap(),
            "Новая"
        );
        assert_eq!(
            unique_note_title(dir.path(), "Идея", None).unwrap(),
            "Идея (2)"
        );
        // Свободное имя (другой регистр и без номера) занимается как есть.
        assert_eq!(unique_note_title(dir.path(), "IDEA", None).unwrap(), "IDEA");
        // Если занято и оно, берётся следующий свободный номер.
        fs::write(dir.path().join("IDEA.md"), "").unwrap();
        assert_eq!(
            unique_note_title(dir.path(), "idea", None).unwrap(),
            "idea (3)"
        );
        assert_eq!(
            unique_note_title(dir.path(), "Идея", Some("Идея")).unwrap(),
            "Идея"
        );
    }

    #[test]
    fn picks_unique_folder_names() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("Работа")).unwrap();
        assert_eq!(
            unique_folder_name(dir.path(), "Работа").unwrap(),
            "Работа (2)"
        );
        assert_eq!(unique_folder_name(dir.path(), "Дом").unwrap(), "Дом");
    }
}
