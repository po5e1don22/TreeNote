//! Резервные копии хранилища: экспорт и восстановление zip-архивов с манифестом.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::error::{CoreError, Result};
use crate::filenames::{sanitize_title, unique_folder_name};
use crate::model::{BackupEntry, BackupInfo, BackupManifest, RestoredBackup};
use crate::util::file_mtime_ms;
use crate::util::now_ms;

const MANIFEST_NAME: &str = "treenote-backup.json";
const BACKUP_FORMAT: &str = "treenote-backup";
const BACKUP_VERSION: u32 = 1;

fn zip_error(context: &str, error: impl std::fmt::Display) -> CoreError {
    CoreError::InvalidInput(format!("{context}: {error}"))
}

fn zip_name(relative: &Path) -> String {
    relative
        .components()
        .filter_map(|component| match component {
            Component::Normal(value) => Some(value.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
        .replace('\\', "/")
}

fn collect_space_files(root: &Path, dir: &Path, files: &mut Vec<(PathBuf, PathBuf)>) -> Result<()> {
    let mut entries: Vec<PathBuf> = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| CoreError::io(dir, e))? {
        let entry = entry.map_err(|e| CoreError::io(dir, e))?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name.ends_with(".tmp") {
            continue;
        }
        let metadata = fs::symlink_metadata(&path).map_err(|e| CoreError::io(&path, e))?;
        if metadata.file_type().is_symlink() {
            continue;
        }
        entries.push(path);
    }
    entries.sort();
    for path in entries {
        let metadata = fs::symlink_metadata(&path).map_err(|e| CoreError::io(&path, e))?;
        if metadata.is_dir() {
            collect_space_files(root, &path, files)?;
        } else if metadata.is_file() {
            let relative = path
                .strip_prefix(root)
                .map_err(|_| CoreError::Data("не удалось вычислить путь файла".into()))?
                .to_path_buf();
            files.push((path, relative));
        }
    }
    Ok(())
}

/// Создаёт zip-архив хранилища: пространства с заметками и вложениями, метаданные
/// `.treenote/` (настройки, раскладка, пространства) и манифест. Корзина и индекс не входят.
pub fn create_backup(root: &Path, vault_name: &str, destination: &Path) -> Result<BackupInfo> {
    let root = fs::canonicalize(root).map_err(|e| CoreError::io(root, e))?;
    let parent = destination.parent().ok_or_else(|| {
        CoreError::InvalidInput(format!(
            "у пути резервной копии нет родительской папки: {}",
            destination.display()
        ))
    })?;
    fs::create_dir_all(parent).map_err(|e| CoreError::io(parent, e))?;

    let mut spaces: Vec<String> = Vec::new();
    let mut files: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut root_entries: Vec<PathBuf> = Vec::new();
    for entry in fs::read_dir(&root).map_err(|e| CoreError::io(&root, e))? {
        let entry = entry.map_err(|e| CoreError::io(&root, e))?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let metadata = fs::symlink_metadata(&path).map_err(|e| CoreError::io(&path, e))?;
        if metadata.is_dir() {
            spaces.push(name);
            root_entries.push(path);
        }
    }
    spaces.sort();
    root_entries.sort();
    for space_dir in &root_entries {
        collect_space_files(&root, space_dir, &mut files)?;
    }

    // Служебные метаданные, необходимые для восстановления настроек и раскладки.
    let meta_dir = root.join(".treenote");
    for name in ["vault.json", "settings.json", "ui.json"] {
        let path = meta_dir.join(name);
        if path.is_file() {
            files.push((path, PathBuf::from(".treenote").join(name)));
        }
    }
    let spaces_meta_dir = meta_dir.join("spaces");
    if spaces_meta_dir.is_dir() {
        for entry in
            fs::read_dir(&spaces_meta_dir).map_err(|e| CoreError::io(&spaces_meta_dir, e))?
        {
            let entry = entry.map_err(|e| CoreError::io(&spaces_meta_dir, e))?;
            let path = entry.path();
            if path.is_file() && path.extension().and_then(|e| e.to_str()) == Some("json") {
                let name = entry.file_name();
                files.push((path, PathBuf::from(".treenote/spaces").join(name)));
            }
        }
    }
    files.sort_by_key(|a| zip_name(&a.1));

    let note_count = files
        .iter()
        .filter(|(_, relative)| {
            let name = relative.to_string_lossy().to_lowercase();
            name.ends_with(".md")
        })
        .count();
    let created_at = now_ms();
    let manifest = BackupManifest {
        format: BACKUP_FORMAT.to_string(),
        version: BACKUP_VERSION,
        created_at,
        vault_name: vault_name.to_string(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        spaces: spaces.clone(),
        note_count,
        file_count: files.len(),
    };

    let file_name = destination
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "treenote-backup.zip".to_string());
    let temp_path = parent.join(format!(".{file_name}.tmp-{}", Uuid::new_v4()));
    let result = (|| -> Result<()> {
        let file = File::create(&temp_path).map_err(|e| CoreError::io(&temp_path, e))?;
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .unix_permissions(0o644);
        writer
            .start_file(MANIFEST_NAME, options)
            .map_err(|e| zip_error("не удалось записать манифест", e))?;
        writer
            .write_all(serde_json::to_vec_pretty(&manifest)?.as_slice())
            .map_err(|e| CoreError::io(&temp_path, e))?;
        for (path, relative) in &files {
            writer
                .start_file(zip_name(relative), options)
                .map_err(|e| zip_error("не удалось добавить файл в архив", e))?;
            let mut source = File::open(path).map_err(|e| CoreError::io(path, e))?;
            std::io::copy(&mut source, &mut writer).map_err(|e| CoreError::io(&temp_path, e))?;
        }
        let file = writer
            .finish()
            .map_err(|e| zip_error("не удалось завершить архив", e))?;
        file.sync_all().map_err(|e| CoreError::io(&temp_path, e))?;
        drop(file);
        fs::rename(&temp_path, destination).map_err(|e| CoreError::io(destination, e))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    result?;

    let size_bytes = fs::metadata(destination)
        .map_err(|e| CoreError::io(destination, e))?
        .len();
    Ok(BackupInfo {
        path: destination.display().to_string(),
        file_name,
        size_bytes,
        created_at,
        vault_name: vault_name.to_string(),
        spaces,
        note_count,
        file_count: files.len(),
    })
}

/// Допустимый путь внутри восстанавливаемого хранилища (защита от path traversal).
fn validate_entry_path(path: &Path, raw_name: &str) -> Result<()> {
    if raw_name.contains('\\') {
        return Err(CoreError::InvalidInput(format!(
            "некорректный путь в архиве: {raw_name}"
        )));
    }
    let components: Vec<&std::ffi::OsStr> = path
        .components()
        .filter_map(|c| match c {
            Component::Normal(value) => Some(value),
            _ => None,
        })
        .collect();
    if components.is_empty() || components.len() != path.components().count() {
        return Err(CoreError::InvalidInput(format!(
            "некорректный путь в архиве: {raw_name}"
        )));
    }
    let first = components[0].to_string_lossy();
    if first == ".treenote" {
        let name = components
            .iter()
            .map(|component| component.to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/");
        let allowed = matches!(
            name.as_str(),
            ".treenote/vault.json" | ".treenote/settings.json" | ".treenote/ui.json"
        ) || (name.starts_with(".treenote/spaces/")
            && name.ends_with(".json")
            && name.matches('/').count() == 2);
        if !allowed {
            return Err(CoreError::InvalidInput(format!(
                "недопустимый служебный путь в архиве: {raw_name}"
            )));
        }
    } else if first.starts_with('.') {
        return Err(CoreError::InvalidInput(format!(
            "недопустимый скрытый путь в архиве: {raw_name}"
        )));
    }
    Ok(())
}

/// Восстанавливает хранилище из zip-архива в новую папку внутри `target_parent`.
/// Сначала распаковывает во временную папку и проверяет манифест и пути.
pub fn restore_backup(archive_path: &Path, target_parent: &Path) -> Result<RestoredBackup> {
    let file = File::open(archive_path).map_err(|e| CoreError::io(archive_path, e))?;
    let mut archive =
        ZipArchive::new(file).map_err(|e| zip_error("не удалось открыть архив", e))?;

    let manifest: BackupManifest = {
        let mut manifest_file = archive
            .by_name(MANIFEST_NAME)
            .map_err(|_| CoreError::InvalidInput("в архиве нет манифеста TreeNote".into()))?;
        if manifest_file.size() > 1024 * 1024 {
            return Err(CoreError::InvalidInput(
                "манифест архива слишком большой".into(),
            ));
        }
        let mut text = String::new();
        manifest_file
            .read_to_string(&mut text)
            .map_err(|e| CoreError::InvalidInput(format!("не удалось прочитать манифест: {e}")))?;
        serde_json::from_str(&text)
            .map_err(|e| CoreError::InvalidInput(format!("некорректный манифест архива: {e}")))?
    };
    if manifest.format != BACKUP_FORMAT {
        return Err(CoreError::InvalidInput(
            "это не резервная копия TreeNote".into(),
        ));
    }
    if manifest.version != BACKUP_VERSION {
        return Err(CoreError::InvalidInput(format!(
            "неподдерживаемая версия резервной копии: {}",
            manifest.version
        )));
    }

    let mut entries: Vec<(usize, PathBuf)> = Vec::new();
    let mut has_vault_meta = false;
    for index in 0..archive.len() {
        let file = archive
            .by_index(index)
            .map_err(|e| zip_error("не удалось прочитать архив", e))?;
        let raw_name = file.name().to_string();
        if raw_name == MANIFEST_NAME || raw_name.ends_with('/') {
            continue;
        }
        if let Some(mode) = file.unix_mode() {
            if mode & 0o170000 == 0o120000 {
                return Err(CoreError::InvalidInput(format!(
                    "символические ссылки в архиве не поддерживаются: {raw_name}"
                )));
            }
        }
        let enclosed = file
            .enclosed_name()
            .ok_or_else(|| {
                CoreError::InvalidInput(format!("некорректный путь в архиве: {raw_name}"))
            })?
            .to_path_buf();
        validate_entry_path(&enclosed, &raw_name)?;
        if enclosed == Path::new(".treenote/vault.json") {
            has_vault_meta = true;
        }
        entries.push((index, enclosed));
    }
    if !has_vault_meta {
        return Err(CoreError::InvalidInput(
            "в архиве отсутствуют метаданные хранилища".into(),
        ));
    }

    fs::create_dir_all(target_parent).map_err(|e| CoreError::io(target_parent, e))?;
    let desired_name = sanitize_title(&manifest.vault_name);
    let folder_name = unique_folder_name(target_parent, &desired_name)?;
    let final_dir = target_parent.join(&folder_name);
    let temp_dir = target_parent.join(format!(".treenote-restore-{}", Uuid::new_v4()));
    fs::create_dir_all(&temp_dir).map_err(|e| CoreError::io(&temp_dir, e))?;

    let result = (|| -> Result<()> {
        for (index, relative) in &entries {
            let mut file = archive
                .by_index(*index)
                .map_err(|e| zip_error("не удалось прочитать файл архива", e))?;
            let out_path = temp_dir.join(relative);
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|e| CoreError::io(parent, e))?;
            }
            let mut out = File::create(&out_path).map_err(|e| CoreError::io(&out_path, e))?;
            std::io::copy(&mut file, &mut out).map_err(|e| CoreError::io(&out_path, e))?;
            out.sync_all().map_err(|e| CoreError::io(&out_path, e))?;
        }
        fs::rename(&temp_dir, &final_dir).map_err(|e| CoreError::io(&final_dir, e))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&temp_dir);
    }
    result?;

    Ok(RestoredBackup {
        path: final_dir.display().to_string(),
        name: folder_name,
        spaces: manifest.spaces,
        note_count: manifest.note_count,
        file_count: manifest.file_count,
    })
}

/// Папка резервных копий по умолчанию: рядом с хранилищем.
pub fn default_backup_directory(root: &Path) -> PathBuf {
    let canonical = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let parent = canonical.parent().unwrap_or(&canonical);
    let name = canonical
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("TreeNote");
    parent.join("TreeNote Backups").join(name)
}

/// Создаёт копию в папке копий с именем по текущей дате и времени.
pub fn create_backup_in_dir(root: &Path, vault_name: &str, directory: &Path) -> Result<BackupInfo> {
    fs::create_dir_all(directory).map_err(|e| CoreError::io(directory, e))?;
    let stamp = chrono::Local::now().format("%Y-%m-%d-%H%M%S");
    let base = format!("treenote-backup-{stamp}");
    let mut destination = directory.join(format!("{base}.zip"));
    let mut suffix = 2;
    while destination.exists() {
        destination = directory.join(format!("{base}-{suffix}.zip"));
        suffix += 1;
    }
    create_backup(root, vault_name, &destination)
}

/// Список zip-копий в папке (новые сверху) с данными из манифеста.
pub fn list_backups(directory: &Path) -> Result<Vec<BackupEntry>> {
    if !directory.is_dir() {
        return Ok(Vec::new());
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(directory).map_err(|e| CoreError::io(directory, e))? {
        let entry = entry.map_err(|e| CoreError::io(directory, e))?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.to_lowercase().ends_with(".zip") {
            continue;
        }
        let metadata = fs::metadata(&path).map_err(|e| CoreError::io(&path, e))?;
        let manifest = File::open(&path)
            .ok()
            .and_then(|file| ZipArchive::new(file).ok())
            .and_then(|mut archive| {
                let mut text = String::new();
                archive
                    .by_name(MANIFEST_NAME)
                    .ok()?
                    .read_to_string(&mut text)
                    .ok()?;
                serde_json::from_str::<BackupManifest>(&text).ok()
            });
        entries.push(BackupEntry {
            file_name: name,
            path: path.display().to_string(),
            size_bytes: metadata.len(),
            modified_at: file_mtime_ms(&path),
            note_count: manifest.as_ref().map(|m| m.note_count),
            file_count: manifest.as_ref().map(|m| m.file_count),
            vault_name: manifest.map(|m| m.vault_name),
        });
    }
    entries.sort_by_key(|entry| std::cmp::Reverse(entry.modified_at));
    Ok(entries)
}

/// Удаляет копию, только если она лежит непосредственно в папке копий.
pub fn delete_backup(directory: &Path, path: &Path) -> Result<()> {
    let dir_canonical = fs::canonicalize(directory).map_err(|e| CoreError::io(directory, e))?;
    let file_canonical = fs::canonicalize(path).map_err(|e| CoreError::io(path, e))?;
    if file_canonical.parent() != Some(dir_canonical.as_path()) {
        return Err(CoreError::InvalidInput(
            "файл не находится в папке резервных копий".into(),
        ));
    }
    if !file_canonical.is_file()
        || !file_canonical
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("zip"))
            .unwrap_or(false)
    {
        return Err(CoreError::InvalidInput(
            "удалить можно только zip-файл резервной копии".into(),
        ));
    }
    fs::remove_file(&file_canonical).map_err(|e| CoreError::io(&file_canonical, e))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let file = File::create(path).unwrap();
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, bytes) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap();
    }

    fn manifest_bytes() -> Vec<u8> {
        serde_json::to_vec(&BackupManifest {
            format: BACKUP_FORMAT.into(),
            version: BACKUP_VERSION,
            created_at: 1,
            vault_name: "Test".into(),
            app_version: "0.1.0".into(),
            spaces: vec!["Work".into()],
            note_count: 0,
            file_count: 0,
        })
        .unwrap()
    }

    #[test]
    fn rejects_path_traversal_and_invalid_manifest() {
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("evil.zip");
        build_zip(
            &archive,
            &[
                (MANIFEST_NAME, &manifest_bytes()),
                (".treenote/vault.json", b"{}"),
                ("../evil.txt", b"evil"),
            ],
        );
        let target = tempfile::tempdir().unwrap();
        let error = restore_backup(&archive, target.path()).unwrap_err();
        assert!(error.to_string().contains("некорректный путь"));
        assert!(!target.path().join("evil.txt").exists());
        assert!(!target.path().join("evil").exists());

        let no_manifest = dir.path().join("no-manifest.zip");
        build_zip(&no_manifest, &[("Work/a.md", b"hi")]);
        assert!(restore_backup(&no_manifest, target.path()).is_err());

        let bad_manifest = dir.path().join("bad-manifest.zip");
        build_zip(
            &bad_manifest,
            &[
                (MANIFEST_NAME, b"{\"format\":\"other\",\"version\":1}"),
                (".treenote/vault.json", b"{}"),
            ],
        );
        assert!(restore_backup(&bad_manifest, target.path()).is_err());
    }
}
