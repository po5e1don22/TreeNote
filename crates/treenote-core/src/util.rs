use std::fs;
use std::io::Write;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::error::{CoreError, Result};

/// Текущее время в миллисекундах Unix.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Время последнего изменения файла в миллисекундах Unix (0, если недоступно).
pub fn file_mtime_ms(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// SHA-256 содержимого в шестнадцатеричном виде.
pub fn hash_bytes(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Атомарная запись: временный файл рядом → сброс на диск → переименование.
/// При ошибке временный файл удаляется, целевой файл не повреждается.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().ok_or_else(|| {
        CoreError::InvalidInput(format!("у пути нет родительской папки: {}", path.display()))
    })?;
    fs::create_dir_all(parent).map_err(|e| CoreError::io(parent, e))?;

    let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let tmp = parent.join(format!(".{file_name}.tmp-{}", Uuid::new_v4()));

    let result = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, path)?;
        Ok(())
    })();

    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map_err(|e| CoreError::io(path, e))
}

/// Читает файл как UTF-8; некорректные байты заменяются, чтобы не терять заметку.
pub fn read_text_lossy(path: &Path) -> Result<String> {
    let bytes = fs::read(path).map_err(|e| CoreError::io(path, e))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Короткий фрагмент текста для превью карточки.
pub fn make_excerpt(text: &str) -> String {
    const LIMIT: usize = 160;
    let normalized = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.chars().count() <= LIMIT {
        return normalized;
    }
    let mut short: String = normalized.chars().take(LIMIT).collect();
    short.push('…');
    short
}

/// Метка времени для имени конфликтной копии, например `2026-12-29 23-55-01`.
pub fn conflict_timestamp() -> String {
    chrono::Local::now().format("%Y-%m-%d %H-%M-%S").to_string()
}
