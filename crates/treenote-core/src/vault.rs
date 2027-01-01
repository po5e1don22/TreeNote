//! Хранилище: обычные Markdown-файлы в папках пространств и служебные данные
//! в `.treenote/`. Источник правды — файлы; метаданные и индекс лишь дополняют их.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{CoreError, Result};
use crate::filenames::{
    sanitize_title, unique_folder_name, unique_folder_name_excluding, unique_note_title,
};
use crate::index::{Index, IndexedNote};
use crate::markdown::{plain_text, rename_wikilinks};
use crate::model::*;
use crate::util::{
    conflict_timestamp, file_mtime_ms, hash_bytes, make_excerpt, now_ms, read_text_lossy,
    write_atomic,
};

const APP_DIR: &str = ".treenote";
const SPACES_DIR: &str = "spaces";
const TRASH_DIR: &str = "trash";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultFile {
    id: String,
    #[serde(default)]
    created_at: i64,
    #[serde(default = "default_format_version")]
    format_version: u32,
}

fn default_format_version() -> u32 {
    1
}

/// Открытое хранилище.
pub struct Vault {
    root: PathBuf,
    meta_dir: PathBuf,
    id: String,
    spaces: Vec<SpaceMeta>,
    ui: UiState,
    settings: VaultSettings,
    index: Index,
}

impl Vault {
    // ───────────────────────── Открытие и общие сведения ─────────────────────────

    /// Открывает хранилище в папке `path` (создаёт папку и служебные файлы при необходимости).
    pub fn open(path: &Path) -> Result<Self> {
        if path.exists() && !path.is_dir() {
            return Err(CoreError::InvalidInput(format!(
                "путь не является папкой: {}",
                path.display()
            )));
        }
        fs::create_dir_all(path).map_err(|e| CoreError::io(path, e))?;
        let root = fs::canonicalize(path).map_err(|e| CoreError::io(path, e))?;
        let meta_dir = root.join(APP_DIR);
        fs::create_dir_all(meta_dir.join(SPACES_DIR))
            .map_err(|e| CoreError::io(meta_dir.join(SPACES_DIR), e))?;
        fs::create_dir_all(meta_dir.join(TRASH_DIR))
            .map_err(|e| CoreError::io(meta_dir.join(TRASH_DIR), e))?;

        let vault_file_path = meta_dir.join("vault.json");
        let vault_file: VaultFile = if vault_file_path.exists() {
            serde_json::from_str(&read_text_lossy(&vault_file_path)?)?
        } else {
            let file = VaultFile {
                id: Uuid::new_v4().to_string(),
                created_at: now_ms(),
                format_version: 1,
            };
            write_atomic(&vault_file_path, &serde_json::to_vec_pretty(&file)?)?;
            file
        };

        let ui_path = meta_dir.join("ui.json");
        let ui: UiState = if ui_path.exists() {
            serde_json::from_str(&read_text_lossy(&ui_path)?).unwrap_or_default()
        } else {
            UiState::default()
        };

        let settings_path = meta_dir.join("settings.json");
        let settings: VaultSettings = if settings_path.exists() {
            serde_json::from_str(&read_text_lossy(&settings_path)?).unwrap_or_default()
        } else {
            VaultSettings::default()
        };

        let index = Index::open(&meta_dir.join("index.db"))?;
        let mut vault = Self {
            root,
            meta_dir,
            id: vault_file.id,
            spaces: Vec::new(),
            ui,
            settings,
            index,
        };
        vault.sync_from_disk()?;
        Ok(vault)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn info(&self) -> VaultInfo {
        let name = self
            .root
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("TreeNote")
            .to_string();
        VaultInfo {
            id: self.id.clone(),
            name,
            path: self.root.display().to_string(),
            space_count: self.spaces.len(),
            note_count: self.spaces.iter().map(|s| s.notes.len()).sum(),
        }
    }

    // ───────────────────────── Сверка с диском ─────────────────────────

    /// Приводит метаданные и индекс в соответствие с файлами на диске.
    ///
    /// Вызывается при открытии хранилища и наблюдателем за файлами. Возвращает
    /// отчёт о том, изменилось ли что-нибудь (собственные записи приложения
    /// изменений не дают — хеши в индексе уже актуальны).
    pub fn sync_from_disk(&mut self) -> Result<SyncReport> {
        let mut report = SyncReport::default();
        let mut any_change = false;

        // Загружаем метаданные пространств с диска.
        let mut known: HashMap<String, SpaceMeta> = HashMap::new();
        let spaces_dir = self.meta_dir.join(SPACES_DIR);
        if spaces_dir.is_dir() {
            for entry in fs::read_dir(&spaces_dir).map_err(|e| CoreError::io(&spaces_dir, e))? {
                let entry = entry.map_err(|e| CoreError::io(&spaces_dir, e))?;
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) != Some("json") {
                    continue;
                }
                let text = read_text_lossy(&path)?;
                if let Ok(meta) = serde_json::from_str::<SpaceMeta>(&text) {
                    known.insert(meta.id.clone(), meta);
                }
            }
        }
        let mut next_position = known
            .values()
            .map(|s| s.position)
            .max()
            .map(|m| m + 1)
            .unwrap_or(0);

        // Сканируем папки-пространства в корне хранилища.
        let mut folders: Vec<String> = Vec::new();
        for entry in fs::read_dir(&self.root).map_err(|e| CoreError::io(&self.root, e))? {
            let entry = entry.map_err(|e| CoreError::io(&self.root, e))?;
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name.eq_ignore_ascii_case("backups") || !path.is_dir() {
                continue;
            }
            folders.push(name);
        }
        folders.sort();

        let mut active: Vec<SpaceMeta> = Vec::new();
        for folder in folders {
            let matched = known
                .values()
                .find(|meta| meta.name == folder)
                .map(|meta| meta.id.clone());
            let mut meta = match matched {
                Some(id) => known.remove(&id).expect("метаданные найдены выше"),
                None => {
                    let now = now_ms();
                    report.spaces_changed = true;
                    any_change = true;
                    let meta = SpaceMeta {
                        id: Uuid::new_v4().to_string(),
                        name: folder.clone(),
                        position: next_position,
                        created_at: now,
                        updated_at: now,
                        notes: BTreeMap::new(),
                        groups: Vec::new(),
                        icon: None,
                    };
                    next_position += 1;
                    Self::write_space_meta(&self.meta_dir, &meta)?;
                    self.index.upsert_space(&meta.id, &meta.name)?;
                    meta
                }
            };

            let changed = self.reconcile_space(&mut meta)?;
            if changed {
                any_change = true;
                report.notes_changed += 1;
            }
            active.push(meta);
        }

        // Пространства, чьи папки исчезли с диска.
        for (_, meta) in known {
            let _ = fs::remove_file(
                self.meta_dir
                    .join(SPACES_DIR)
                    .join(format!("{}.json", meta.id)),
            );
            self.index.delete_space(&meta.id)?;
            report.spaces_changed = true;
            any_change = true;
        }

        Self::sort_spaces(&mut active);
        let spaces_changed = active.len() != self.spaces.len()
            || active
                .iter()
                .zip(self.spaces.iter())
                .any(|(a, b)| a.id != b.id || a.name != b.name || a.notes.len() != b.notes.len());
        if spaces_changed {
            report.spaces_changed = true;
            any_change = true;
        }
        self.spaces = active;

        // Активная заметка могла исчезнуть.
        let active_note_valid = match (&self.ui.active_space_id, &self.ui.active_note_path) {
            (Some(space_id), Some(path)) => self
                .spaces
                .iter()
                .find(|s| &s.id == space_id)
                .map(|s| s.notes.contains_key(path))
                .unwrap_or(false),
            _ => true,
        };
        if !active_note_valid {
            self.ui.active_note_path = None;
            let _ = self.save_ui();
        }

        report.changed = any_change;
        Ok(report)
    }

    /// Сверяет одну папку пространства с его метаданными и индексом.
    /// Возвращает true, если что-то изменилось.
    fn reconcile_space(&mut self, space: &mut SpaceMeta) -> Result<bool> {
        let mut changed = false;
        let mut meta_dirty = false;
        let dir = self.root.join(&space.name);
        self.index.upsert_space(&space.id, &space.name)?;

        let mut disk_notes: Vec<String> = Vec::new();
        if dir.is_dir() {
            for entry in fs::read_dir(&dir).map_err(|e| CoreError::io(&dir, e))? {
                let entry = entry.map_err(|e| CoreError::io(&dir, e))?;
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.starts_with('.') || !path.is_file() {
                    continue;
                }
                let is_md = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("md"))
                    .unwrap_or(false);
                if is_md {
                    disk_notes.push(name);
                }
            }
        }
        disk_notes.sort();
        let disk_set: HashSet<String> = disk_notes.iter().cloned().collect();

        // Заметки, файлы которых исчезли.
        let removed: Vec<String> = space
            .notes
            .keys()
            .filter(|path| !disk_set.contains(*path))
            .cloned()
            .collect();
        for path in removed {
            space.notes.remove(&path);
            self.index.delete_note(&space.id, &path)?;
            changed = true;
            meta_dirty = true;
        }

        // Новые файлы.
        for path in &disk_notes {
            if !space.notes.contains_key(path) {
                let order = next_order(&space.notes, None);
                space.notes.insert(
                    path.clone(),
                    NoteMeta {
                        order,
                        ..Default::default()
                    },
                );
                changed = true;
                meta_dirty = true;
            }
        }

        // Родители, которых больше нет (или цикл), и ссылки на несуществующие группы.
        break_bad_parents(&mut space.notes, &mut meta_dirty, &mut changed);
        if sanitize_groups(space) {
            meta_dirty = true;
            changed = true;
        }

        // Актуализируем индекс по хешам файлов.
        for path in &disk_notes {
            let full = dir.join(path);
            let bytes = fs::read(&full).map_err(|e| CoreError::io(&full, e))?;
            let hash = hash_bytes(&bytes);
            let title = note_title(path);
            let fresh = match self.index.get_note(&space.id, path)? {
                Some(existing) => existing.content_hash != hash || existing.title != title,
                None => true,
            };
            if fresh {
                let content = String::from_utf8_lossy(&bytes).into_owned();
                let plain = plain_text(&content);
                let note = IndexedNote {
                    title,
                    excerpt: make_excerpt(&plain),
                    markdown_preview: crate::markdown::markdown_preview(&content),
                    plain_text: plain,
                    content_hash: hash,
                    size: bytes.len() as i64,
                    modified_at: file_mtime_ms(&full),
                };
                self.index.upsert_note(&space.id, path, &note)?;
                changed = true;
            }
        }

        if meta_dirty {
            space.updated_at = now_ms();
            Self::write_space_meta(&self.meta_dir, space)?;
        }
        Ok(changed)
    }

    // ───────────────────────── Пространства ─────────────────────────

    pub fn list_spaces(&self) -> Vec<SpaceInfo> {
        self.spaces
            .iter()
            .map(|s| SpaceInfo {
                id: s.id.clone(),
                name: s.name.clone(),
                position: s.position,
                note_count: s.notes.len(),
                icon: s.icon.clone(),
            })
            .collect()
    }

    pub fn create_space(&mut self, raw_name: &str) -> Result<SpaceInfo> {
        let desired = sanitize_title(raw_name);
        if desired.eq_ignore_ascii_case("backups") {
            return Err(CoreError::InvalidInput(
                "имя «backups» зарезервировано для папки резервных копий".into(),
            ));
        }
        let name = unique_folder_name(&self.root, &desired)?;
        let dir = self.root.join(&name);
        fs::create_dir_all(&dir).map_err(|e| CoreError::io(&dir, e))?;

        let position = self
            .spaces
            .iter()
            .map(|s| s.position)
            .max()
            .map(|m| m + 1)
            .unwrap_or(0);
        let now = now_ms();
        let meta = SpaceMeta {
            id: Uuid::new_v4().to_string(),
            name: name.clone(),
            position,
            created_at: now,
            updated_at: now,
            notes: BTreeMap::new(),
            groups: Vec::new(),
            icon: None,
        };
        Self::write_space_meta(&self.meta_dir, &meta)?;
        self.index.upsert_space(&meta.id, &meta.name)?;
        let info = SpaceInfo {
            id: meta.id.clone(),
            name: meta.name.clone(),
            position: meta.position,
            note_count: 0,
            icon: None,
        };
        self.spaces.push(meta);
        Self::sort_spaces(&mut self.spaces);
        Ok(info)
    }

    pub fn rename_space(&mut self, space_id: &str, raw_name: &str) -> Result<SpaceInfo> {
        let idx = self.space_index(space_id)?;
        let old_name = self.spaces[idx].name.clone();
        let desired = sanitize_title(raw_name);
        if desired.eq_ignore_ascii_case("backups") && desired != old_name {
            return Err(CoreError::InvalidInput(
                "имя «backups» зарезервировано для папки резервных копий".into(),
            ));
        }
        let new_name = if desired == old_name {
            old_name.clone()
        } else {
            unique_folder_name_excluding(&self.root, &desired, &old_name)?
        };

        if new_name != old_name {
            let from = self.root.join(&old_name);
            let to = self.root.join(&new_name);
            rename_path(&from, &to)?;
            let space = &mut self.spaces[idx];
            space.name = new_name.clone();
            space.updated_at = now_ms();
            self.index.upsert_space(&space.id, &space.name)?;
            Self::write_space_meta(&self.meta_dir, space)?;
            Self::sort_spaces(&mut self.spaces);
        }
        let space = self.space_by_id(space_id)?;
        Ok(SpaceInfo {
            id: space.id.clone(),
            name: space.name.clone(),
            position: space.position,
            note_count: space.notes.len(),
            icon: space.icon.clone(),
        })
    }

    /// Удаляет пространство в корзину (папка целиком переносится в `.treenote/trash/`).
    pub fn delete_space(&mut self, space_id: &str) -> Result<DeleteResult> {
        let idx = self.space_index(space_id)?;
        let meta = self.spaces[idx].clone();
        let entry_id = Uuid::new_v4().to_string();
        let entry_dir = self.meta_dir.join(TRASH_DIR).join(&entry_id);
        let files_dir = entry_dir.join("files");
        fs::create_dir_all(&entry_dir).map_err(|e| CoreError::io(&entry_dir, e))?;

        let src_dir = self.root.join(&meta.name);
        if src_dir.exists() {
            fs::rename(&src_dir, &files_dir).map_err(|e| CoreError::io(&src_dir, e))?;
        } else {
            fs::create_dir_all(&files_dir).map_err(|e| CoreError::io(&files_dir, e))?;
        }

        let entry = TrashEntry {
            id: entry_id.clone(),
            kind: "space".to_string(),
            label: meta.name.clone(),
            created_at: now_ms(),
            space_id: Some(meta.id.clone()),
            space_name: Some(meta.name.clone()),
            note_count: meta.notes.len(),
            notes: Vec::new(),
            space_meta: Some(meta.clone()),
        };
        write_atomic(
            &entry_dir.join("entry.json"),
            &serde_json::to_vec_pretty(&entry)?,
        )?;

        self.index.delete_space(&meta.id)?;
        let _ = fs::remove_file(
            self.meta_dir
                .join(SPACES_DIR)
                .join(format!("{}.json", meta.id)),
        );
        self.spaces.remove(idx);
        let tabs_before = self.ui.tabs.len();
        self.ui.tabs.retain(|tab| tab.space_id != space_id);
        if self.ui.tabs.len() != tabs_before {
            self.fix_active_tab();
        }
        if self.ui.active_space_id.as_deref() == Some(space_id) {
            self.ui.active_space_id = None;
            self.ui.active_note_path = None;
        }
        let _ = self.save_ui();
        Ok(DeleteResult {
            entry_id,
            deleted_count: meta.notes.len(),
        })
    }

    // ───────────────────────── Заметки ─────────────────────────

    pub fn list_notes(&self, space_id: &str) -> Result<Vec<NoteSummary>> {
        let space = self.space_by_id(space_id)?;
        let mut notes: Vec<NoteSummary> = space
            .notes
            .keys()
            .map(|path| self.note_summary(space_id, path))
            .collect::<Result<_>>()?;
        notes.sort_by(|a, b| {
            a.parent
                .cmp(&b.parent)
                .then_with(|| a.order.cmp(&b.order))
                .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
        });
        Ok(notes)
    }

    pub fn create_note(
        &mut self,
        space_id: &str,
        raw_title: &str,
        parent: Option<String>,
    ) -> Result<NoteSummary> {
        let idx = self.space_index(space_id)?;
        if let Some(parent_path) = &parent {
            if !self.spaces[idx].notes.contains_key(parent_path) {
                return Err(CoreError::NotFound(format!(
                    "родительская заметка {parent_path}"
                )));
            }
        }
        let dir = self.root.join(&self.spaces[idx].name);
        fs::create_dir_all(&dir).map_err(|e| CoreError::io(&dir, e))?;

        let desired = sanitize_title(raw_title);
        let title = unique_note_title(&dir, &desired, None)?;
        let path = format!("{title}.md");
        let full = dir.join(&path);
        write_atomic(&full, b"")?;

        let order = next_order(&self.spaces[idx].notes, parent.as_deref());
        let space_id_owned = self.spaces[idx].id.clone();
        let note = IndexedNote {
            title,
            plain_text: String::new(),
            excerpt: String::new(),
            markdown_preview: String::new(),
            content_hash: hash_bytes(b""),
            size: 0,
            modified_at: now_ms(),
        };
        self.index.upsert_note(&space_id_owned, &path, &note)?;

        let space = &mut self.spaces[idx];
        space.notes.insert(
            path.clone(),
            NoteMeta {
                parent,
                order,
                ..Default::default()
            },
        );
        space.updated_at = now_ms();
        Self::write_space_meta(&self.meta_dir, space)?;

        self.note_summary(space_id, &path)
    }

    pub fn get_note(&self, space_id: &str, path: &str) -> Result<NoteDocument> {
        validate_note_path(path)?;
        let space = self.space_by_id(space_id)?;
        if !space.notes.contains_key(path) {
            return Err(CoreError::NotFound(format!("заметка {path}")));
        }
        let full = self.root.join(&space.name).join(path);
        let bytes = read_file_bytes(&full, path)?;
        let content = String::from_utf8_lossy(&bytes).into_owned();
        Ok(NoteDocument {
            path: path.to_string(),
            title: note_title(path),
            content,
            base_hash: hash_bytes(&bytes),
            modified_at: file_mtime_ms(&full),
        })
    }

    /// Сохраняет содержимое заметки. Если файл на диске изменился относительно
    /// `base_hash`, версия с диска сначала сохраняется как конфликтная копия.
    pub fn save_note(
        &mut self,
        space_id: &str,
        path: &str,
        content: &str,
        base_hash: Option<&str>,
    ) -> Result<SaveResult> {
        validate_note_path(path)?;
        let idx = self.space_index(space_id)?;
        if !self.spaces[idx].notes.contains_key(path) {
            return Err(CoreError::NotFound(format!("заметка {path}")));
        }
        let dir = self.root.join(&self.spaces[idx].name);
        let full = dir.join(path);
        if !full.is_file() {
            return Err(CoreError::NotFound(format!("файл заметки {path}")));
        }

        let current_bytes = fs::read(&full).map_err(|e| CoreError::io(&full, e))?;
        let current_hash = hash_bytes(&current_bytes);
        let mut conflict_path: Option<String> = None;

        if let Some(base) = base_hash {
            if base != current_hash {
                let title = note_title(path);
                let conflict_desired = format!("{title} (конфликт {})", conflict_timestamp());
                let conflict_title = unique_note_title(&dir, &conflict_desired, None)?;
                let conflict_rel = format!("{conflict_title}.md");
                let conflict_full = dir.join(&conflict_rel);
                write_atomic(&conflict_full, &current_bytes)?;
                let conflict_text = String::from_utf8_lossy(&current_bytes).into_owned();
                let mtime = file_mtime_ms(&conflict_full);
                self.index_note_content(space_id, &conflict_rel, &conflict_text, mtime)?;
                let order = next_order(&self.spaces[idx].notes, None);
                let space = &mut self.spaces[idx];
                space.notes.insert(
                    conflict_rel.clone(),
                    NoteMeta {
                        order,
                        ..Default::default()
                    },
                );
                space.updated_at = now_ms();
                Self::write_space_meta(&self.meta_dir, space)?;
                conflict_path = Some(conflict_rel);
            }
        }

        write_atomic(&full, content.as_bytes())?;
        let modified_at = file_mtime_ms(&full);
        self.index_note_content(space_id, path, content, modified_at)?;
        self.spaces[idx].updated_at = now_ms();
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])?;

        let note = self.note_summary(space_id, path)?;
        Ok(SaveResult {
            note,
            base_hash: hash_bytes(content.as_bytes()),
            modified_at,
            conflict_path,
        })
    }

    /// Переименовывает заметку (заголовок = имя файла): переименовывает файл,
    /// переносит метаданные, обновляет родительские ссылки и вики-ссылки во всех
    /// заметках пространства.
    pub fn rename_note(
        &mut self,
        space_id: &str,
        path: &str,
        raw_new_title: &str,
    ) -> Result<RenameResult> {
        validate_note_path(path)?;
        let idx = self.space_index(space_id)?;
        if !self.spaces[idx].notes.contains_key(path) {
            return Err(CoreError::NotFound(format!("заметка {path}")));
        }
        let dir = self.root.join(&self.spaces[idx].name);
        let old_title = note_title(path);
        let desired = sanitize_title(raw_new_title);
        let new_title = unique_note_title(&dir, &desired, Some(&old_title))?;
        let new_path = format!("{new_title}.md");

        if new_path == path {
            return Ok(RenameResult {
                note: self.get_note(space_id, path)?,
                updated_links: 0,
            });
        }

        let old_full = dir.join(path);
        let new_full = dir.join(&new_path);
        fs::rename(&old_full, &new_full).map_err(|e| CoreError::io(&old_full, e))?;

        {
            let space = &mut self.spaces[idx];
            let meta = space
                .notes
                .remove(path)
                .ok_or_else(|| CoreError::NotFound(format!("заметка {path}")))?;
            space.notes.insert(new_path.clone(), meta);
            let keys: Vec<String> = space.notes.keys().cloned().collect();
            for key in keys {
                if let Some(entry) = space.notes.get_mut(&key) {
                    if entry.parent.as_deref() == Some(path) {
                        entry.parent = Some(new_path.clone());
                    }
                }
            }
            space.updated_at = now_ms();
        }
        self.index.delete_note(space_id, path)?;

        // Обновляем вики-ссылки во всех заметках пространства (включая саму переименованную).
        let mut updated_links = 0usize;
        let note_paths: Vec<String> = self.spaces[idx].notes.keys().cloned().collect();
        for note_path in &note_paths {
            let full = dir.join(note_path);
            let Ok(text) = read_text_lossy(&full) else {
                continue;
            };
            let (updated, count) = rename_wikilinks(&text, &old_title, &new_title);
            let final_text = if count > 0 {
                write_atomic(&full, updated.as_bytes())?;
                updated_links += count;
                updated
            } else {
                text
            };
            let mtime = file_mtime_ms(&full);
            self.index_note_content(space_id, note_path, &final_text, mtime)?;
        }

        self.spaces[idx].updated_at = now_ms();
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])?;

        for tab in &mut self.ui.tabs {
            if tab.space_id == space_id && tab.note_path.as_deref() == Some(path) {
                tab.note_path = Some(new_path.clone());
            }
        }
        if self.ui.active_space_id.as_deref() == Some(space_id)
            && self.ui.active_note_path.as_deref() == Some(path)
        {
            self.ui.active_note_path = Some(new_path.clone());
        }
        let _ = self.save_ui();

        let note = self.get_note(space_id, &new_path)?;
        Ok(RenameResult {
            note,
            updated_links,
        })
    }

    /// Удаляет заметку вместе с поддеревом потомков в корзину.
    pub fn delete_note(&mut self, space_id: &str, path: &str) -> Result<DeleteResult> {
        validate_note_path(path)?;
        let idx = self.space_index(space_id)?;
        if !self.spaces[idx].notes.contains_key(path) {
            return Err(CoreError::NotFound(format!("заметка {path}")));
        }

        let mut to_delete: BTreeSet<String> = BTreeSet::new();
        to_delete.insert(path.to_string());
        loop {
            let mut added = false;
            let keys: Vec<String> = self.spaces[idx].notes.keys().cloned().collect();
            for key in keys {
                if to_delete.contains(&key) {
                    continue;
                }
                if let Some(parent) = &self.spaces[idx].notes[&key].parent {
                    if to_delete.contains(parent) {
                        to_delete.insert(key);
                        added = true;
                    }
                }
            }
            if !added {
                break;
            }
        }

        let entry_id = Uuid::new_v4().to_string();
        let entry_dir = self.meta_dir.join(TRASH_DIR).join(&entry_id);
        let files_dir = entry_dir.join("files");
        fs::create_dir_all(&files_dir).map_err(|e| CoreError::io(&files_dir, e))?;

        let dir = self.root.join(&self.spaces[idx].name);
        let space_name = self.spaces[idx].name.clone();
        let mut trashed = Vec::new();
        let mut deleted_paths: Vec<String> = Vec::new();
        for p in &to_delete {
            let meta = self.spaces[idx].notes.get(p).cloned().unwrap_or_default();
            let src = dir.join(p);
            let dst = files_dir.join(p);
            if src.is_file() {
                fs::rename(&src, &dst).map_err(|e| CoreError::io(&src, e))?;
            }
            trashed.push(TrashedNote {
                path: p.clone(),
                meta,
            });
            deleted_paths.push(p.clone());
        }

        let entry = TrashEntry {
            id: entry_id.clone(),
            kind: "notes".to_string(),
            label: note_title(path),
            created_at: now_ms(),
            space_id: Some(space_id.to_string()),
            space_name: Some(space_name),
            note_count: trashed.len(),
            notes: trashed,
            space_meta: None,
        };
        write_atomic(
            &entry_dir.join("entry.json"),
            &serde_json::to_vec_pretty(&entry)?,
        )?;

        {
            let space = &mut self.spaces[idx];
            for p in &deleted_paths {
                space.notes.remove(p);
            }
            space.updated_at = now_ms();
        }
        for p in &deleted_paths {
            self.index.delete_note(space_id, p)?;
        }
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])?;

        let tabs_before = self.ui.tabs.len();
        self.ui.tabs.retain(|tab| {
            !(tab.space_id == space_id
                && tab
                    .note_path
                    .as_deref()
                    .map(|p| to_delete.contains(p))
                    .unwrap_or(false))
        });
        if self.ui.tabs.len() != tabs_before {
            self.fix_active_tab();
        }
        if self.ui.active_space_id.as_deref() == Some(space_id) {
            if let Some(active) = &self.ui.active_note_path {
                if to_delete.contains(active) {
                    self.ui.active_note_path = None;
                }
            }
        }
        let _ = self.save_ui();

        Ok(DeleteResult {
            entry_id,
            deleted_count: deleted_paths.len(),
        })
    }

    // ───────────────────────── Корзина ─────────────────────────

    pub fn list_trash(&self) -> Result<Vec<TrashEntrySummary>> {
        let trash_dir = self.meta_dir.join(TRASH_DIR);
        let mut entries = Vec::new();
        if trash_dir.is_dir() {
            for entry in fs::read_dir(&trash_dir).map_err(|e| CoreError::io(&trash_dir, e))? {
                let entry = entry.map_err(|e| CoreError::io(&trash_dir, e))?;
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                let entry_file = path.join("entry.json");
                if !entry_file.is_file() {
                    continue;
                }
                let Ok(trash_entry) =
                    serde_json::from_str::<TrashEntry>(&read_text_lossy(&entry_file)?)
                else {
                    continue;
                };
                entries.push(TrashEntrySummary {
                    id: trash_entry.id,
                    kind: trash_entry.kind,
                    label: trash_entry.label,
                    created_at: trash_entry.created_at,
                    count: trash_entry.note_count,
                });
            }
        }
        entries.sort_by_key(|entry| std::cmp::Reverse(entry.created_at));
        Ok(entries)
    }

    pub fn restore_trash(&mut self, entry_id: &str) -> Result<RestoreResult> {
        if entry_id.contains('/') || entry_id.contains('\\') || entry_id.starts_with('.') {
            return Err(CoreError::InvalidInput(format!(
                "некорректный идентификатор записи корзины: {entry_id}"
            )));
        }
        let entry_dir = self.meta_dir.join(TRASH_DIR).join(entry_id);
        let entry_file = entry_dir.join("entry.json");
        if !entry_file.is_file() {
            return Err(CoreError::NotFound(format!("запись корзины {entry_id}")));
        }
        let entry: TrashEntry = serde_json::from_str(&read_text_lossy(&entry_file)?)?;
        match entry.kind.as_str() {
            "space" => self.restore_space_entry(&entry, &entry_dir),
            "notes" => self.restore_notes_entry(&entry, &entry_dir),
            other => Err(CoreError::Data(format!(
                "неизвестный тип записи корзины: {other}"
            ))),
        }
    }

    fn restore_space_entry(
        &mut self,
        entry: &TrashEntry,
        entry_dir: &Path,
    ) -> Result<RestoreResult> {
        let base_name = entry
            .space_meta
            .as_ref()
            .map(|m| m.name.clone())
            .or_else(|| entry.space_name.clone())
            .unwrap_or_else(|| "Пространство".to_string());
        let folder_name = unique_folder_name(&self.root, &base_name)?;
        let target = self.root.join(&folder_name);
        let files = entry_dir.join("files");
        if files.is_dir() {
            fs::rename(&files, &target).map_err(|e| CoreError::io(&files, e))?;
        } else {
            fs::create_dir_all(&target).map_err(|e| CoreError::io(&target, e))?;
        }

        let now = now_ms();
        let mut meta = entry.space_meta.clone().unwrap_or_else(|| SpaceMeta {
            id: entry
                .space_id
                .clone()
                .unwrap_or_else(|| Uuid::new_v4().to_string()),
            name: folder_name.clone(),
            position: 0,
            created_at: now,
            updated_at: now,
            notes: BTreeMap::new(),
            groups: Vec::new(),
            icon: None,
        });
        if self.spaces.iter().any(|s| s.id == meta.id) {
            meta.id = Uuid::new_v4().to_string();
        }
        meta.name = folder_name.clone();
        meta.position = self
            .spaces
            .iter()
            .map(|s| s.position)
            .max()
            .map(|m| m + 1)
            .unwrap_or(0);
        meta.updated_at = now;
        let restored_id = meta.id.clone();

        Self::write_space_meta(&self.meta_dir, &meta)?;
        self.spaces.push(meta);
        // Полная сверка восстановит соответствие заметок и индекса.
        self.sync_from_disk()?;
        fs::remove_dir_all(entry_dir).map_err(|e| CoreError::io(entry_dir, e))?;

        let restored = self
            .spaces
            .iter()
            .find(|s| s.id == restored_id)
            .map(|s| s.notes.len())
            .unwrap_or(0);
        Ok(RestoreResult {
            space_id: Some(restored_id),
            space_name: Some(folder_name),
            restored,
        })
    }

    fn restore_notes_entry(
        &mut self,
        entry: &TrashEntry,
        entry_dir: &Path,
    ) -> Result<RestoreResult> {
        let space_id = entry
            .space_id
            .clone()
            .ok_or_else(|| CoreError::Data("в записи корзины не указано пространство".into()))?;
        let idx = self.space_index(&space_id).map_err(|_| {
            CoreError::InvalidInput(
                "Пространство, из которого были удалены эти заметки, больше не существует".into(),
            )
        })?;
        let dir = self.root.join(&self.spaces[idx].name);
        fs::create_dir_all(&dir).map_err(|e| CoreError::io(&dir, e))?;
        let files = entry_dir.join("files");

        // Переносим файлы, подбирая свободные имена (на случай конфликтов).
        let mut mapping: BTreeMap<String, String> = BTreeMap::new();
        for item in &entry.notes {
            let src = files.join(&item.path);
            if !src.is_file() {
                continue;
            }
            let old_title = note_title(&item.path);
            let new_title = unique_note_title(&dir, &old_title, None)?;
            let new_path = format!("{new_title}.md");
            fs::rename(&src, dir.join(&new_path)).map_err(|e| CoreError::io(&src, e))?;
            mapping.insert(item.path.clone(), new_path);
        }

        // Восстанавливаем метаданные с учётом новых путей.
        {
            let space = &mut self.spaces[idx];
            for item in &entry.notes {
                let Some(new_path) = mapping.get(&item.path).cloned() else {
                    continue;
                };
                let parent = match &item.meta.parent {
                    Some(old_parent) => mapping.get(old_parent).cloned().or_else(|| {
                        if space.notes.contains_key(old_parent) {
                            Some(old_parent.clone())
                        } else {
                            None
                        }
                    }),
                    None => None,
                };
                let order = next_order(&space.notes, parent.as_deref());
                let mut meta = item.meta.clone();
                meta.parent = parent;
                meta.order = order;
                space.notes.insert(new_path, meta);
            }
            space.updated_at = now_ms();
        }

        let restored_paths: Vec<String> = mapping.values().cloned().collect();
        sanitize_groups(&mut self.spaces[idx]);
        let mut indexed = Vec::new();
        for path in &restored_paths {
            let full = dir.join(path);
            let text = read_text_lossy(&full)?;
            indexed.push((path.clone(), text, file_mtime_ms(&full)));
        }
        for (path, text, mtime) in indexed {
            self.index_note_content(&space_id, &path, &text, mtime)?;
        }
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])?;
        fs::remove_dir_all(entry_dir).map_err(|e| CoreError::io(entry_dir, e))?;

        let space_name = self.spaces[idx].name.clone();
        Ok(RestoreResult {
            space_id: Some(space_id),
            space_name: Some(space_name),
            restored: restored_paths.len(),
        })
    }

    pub fn empty_trash(&mut self) -> Result<()> {
        let trash_dir = self.meta_dir.join(TRASH_DIR);
        if !trash_dir.is_dir() {
            return Ok(());
        }
        for entry in fs::read_dir(&trash_dir).map_err(|e| CoreError::io(&trash_dir, e))? {
            let entry = entry.map_err(|e| CoreError::io(&trash_dir, e))?;
            let path = entry.path();
            if path.is_dir() {
                fs::remove_dir_all(&path).map_err(|e| CoreError::io(&path, e))?;
            } else {
                let _ = fs::remove_file(&path);
            }
        }
        Ok(())
    }

    // ───────────────────────── Состояние интерфейса ─────────────────────────

    pub fn ui_state(&self) -> UiState {
        self.ui.clone()
    }

    pub fn set_ui_state(&mut self, mut ui: UiState) -> Result<UiState> {
        let valid_space = ui
            .active_space_id
            .as_deref()
            .and_then(|id| self.spaces.iter().find(|s| s.id == id));
        match valid_space {
            Some(space) => {
                ui.active_space_id = Some(space.id.clone());
                if let Some(path) = &ui.active_note_path {
                    if !space.notes.contains_key(path) {
                        ui.active_note_path = None;
                    }
                }
            }
            None => {
                ui.active_space_id = None;
                ui.active_note_path = None;
            }
        }

        // Вкладки: оставляем только ссылающиеся на существующие пространства и заметки.
        let mut seen_ids: HashSet<String> = HashSet::new();
        let mut valid_tabs: Vec<TabState> = Vec::new();
        for tab in ui.tabs.drain(..) {
            if tab.id.is_empty() || !seen_ids.insert(tab.id.clone()) {
                continue;
            }
            let Some(space) = self.spaces.iter().find(|s| s.id == tab.space_id) else {
                continue;
            };
            match tab.kind.as_str() {
                "space" => valid_tabs.push(TabState {
                    note_path: None,
                    ..tab
                }),
                "note" | "branch" => {
                    let exists = tab
                        .note_path
                        .as_deref()
                        .map(|p| space.notes.contains_key(p))
                        .unwrap_or(false);
                    if exists {
                        valid_tabs.push(tab);
                    }
                }
                _ => {}
            }
        }
        ui.tabs = valid_tabs;
        if let Some(active) = &ui.active_tab_id {
            if !ui.tabs.iter().any(|tab| &tab.id == active) {
                ui.active_tab_id = None;
            }
        }
        if ui.active_tab_id.is_none() {
            ui.active_tab_id = ui.tabs.first().map(|tab| tab.id.clone());
        }

        self.ui = ui.clone();
        self.save_ui()?;
        Ok(ui)
    }

    // ───────────────────────── Раскладка, цвета, избранное ─────────────────────────

    // ───────────────────────── Настройки и иконки пространств ─────────────────────────

    pub fn settings(&self) -> VaultSettings {
        self.settings.clone()
    }

    /// Сохраняет настройки, приводя значения к допустимым диапазонам.
    pub fn set_settings(&mut self, mut settings: VaultSettings) -> Result<VaultSettings> {
        let appearance = &mut settings.appearance;
        if !PALETTES.contains(&appearance.palette.as_str()) {
            appearance.palette = "primary".to_string();
        }
        if !appearance.editor_font_size.is_finite() {
            appearance.editor_font_size = 15.0;
        }
        appearance.editor_font_size = appearance.editor_font_size.clamp(13.0, 28.0);
        appearance.heading_font = match appearance.heading_font.as_str() {
            "sans" | "serif" => appearance.heading_font.clone(),
            _ => "sans".to_string(),
        };
        settings.editor.autosave_delay_ms = settings.editor.autosave_delay_ms.clamp(200, 5000);
        settings.editor.default_mode = match settings.editor.default_mode.as_str() {
            "edit" | "read" => settings.editor.default_mode.clone(),
            _ => "edit".to_string(),
        };
        settings.files.attachment_mode = match settings.files.attachment_mode.as_str() {
            "ask" | "copy" | "link" => settings.files.attachment_mode.clone(),
            _ => "ask".to_string(),
        };
        settings.backup.directory = settings
            .backup
            .directory
            .take()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        write_atomic(
            &self.meta_dir.join("settings.json"),
            &serde_json::to_vec_pretty(&settings)?,
        )?;
        self.settings = settings.clone();
        Ok(settings)
    }

    /// Назначает или сбрасывает иконку пространства (имя иконки lucide или эмодзи).
    pub fn set_space_icon(&mut self, space_id: &str, icon: Option<String>) -> Result<SpaceInfo> {
        let icon = match icon {
            None => None,
            Some(raw) => {
                let trimmed = raw.trim().to_string();
                if trimmed.is_empty() {
                    None
                } else if trimmed.chars().count() > 32 || trimmed.chars().any(|c| c.is_control()) {
                    return Err(CoreError::InvalidInput(
                        "некорректная иконка пространства".to_string(),
                    ));
                } else {
                    Some(trimmed)
                }
            }
        };
        let idx = self.space_index(space_id)?;
        {
            let space = &mut self.spaces[idx];
            space.icon = icon;
            space.updated_at = now_ms();
        }
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])?;
        let space = &self.spaces[idx];
        Ok(SpaceInfo {
            id: space.id.clone(),
            name: space.name.clone(),
            position: space.position,
            note_count: space.notes.len(),
            icon: space.icon.clone(),
        })
    }

    pub fn list_groups(&self, space_id: &str) -> Result<Vec<GroupMeta>> {
        Ok(self.space_by_id(space_id)?.groups.clone())
    }

    pub fn set_note_color(
        &mut self,
        space_id: &str,
        path: &str,
        color: Option<String>,
    ) -> Result<()> {
        let color = normalize_color(color)?;
        self.update_note_meta(space_id, path, move |meta| {
            meta.color = color;
            Ok(())
        })
    }

    pub fn set_note_collapsed(
        &mut self,
        space_id: &str,
        path: &str,
        collapsed: bool,
    ) -> Result<()> {
        self.update_note_meta(space_id, path, move |meta| {
            meta.collapsed = collapsed;
            Ok(())
        })
    }

    pub fn set_note_expanded(&mut self, space_id: &str, path: &str, expanded: bool) -> Result<()> {
        // Пользовательский размер сохраняется между сворачиванием и разворачиванием.
        self.update_note_meta(space_id, path, move |meta| {
            meta.expanded = expanded;
            Ok(())
        })
    }

    pub fn set_note_size(
        &mut self,
        space_id: &str,
        path: &str,
        width: Option<f64>,
        height: Option<f64>,
    ) -> Result<()> {
        let width = validate_dimension(width, "ширина", 180.0, 2400.0)?;
        let height = validate_dimension(height, "высота", 60.0, 2400.0)?;
        self.update_note_meta(space_id, path, move |meta| {
            meta.width = width;
            meta.height = height;
            Ok(())
        })
    }

    /// Пакетно сохраняет ручные позиции карточек.
    pub fn set_note_positions(
        &mut self,
        space_id: &str,
        positions: Vec<CardPosition>,
    ) -> Result<()> {
        let idx = self.space_index(space_id)?;
        for position in &positions {
            if !self.spaces[idx].notes.contains_key(&position.path) {
                return Err(CoreError::NotFound(format!("заметка {}", position.path)));
            }
            validate_coordinate(position.x, "x")?;
            validate_coordinate(position.y, "y")?;
        }
        {
            let space = &mut self.spaces[idx];
            for position in positions {
                if let Some(meta) = space.notes.get_mut(&position.path) {
                    meta.x = Some(position.x);
                    meta.y = Some(position.y);
                }
            }
            space.updated_at = now_ms();
        }
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])
    }

    /// Закрепляет или открепляет карточку. При закреплении сохраняется позиция x/y;
    /// при откреплении ручная позиция сбрасывается и карточка возвращается в авто-раскладку.
    pub fn set_note_pinned(
        &mut self,
        space_id: &str,
        path: &str,
        pinned: bool,
        x: Option<f64>,
        y: Option<f64>,
    ) -> Result<()> {
        if pinned {
            let x = x.ok_or_else(|| CoreError::InvalidInput("не задана координата x".into()))?;
            let y = y.ok_or_else(|| CoreError::InvalidInput("не задана координата y".into()))?;
            validate_coordinate(x, "x")?;
            validate_coordinate(y, "y")?;
            self.update_note_meta(space_id, path, move |meta| {
                meta.pinned = true;
                meta.x = Some(x);
                meta.y = Some(y);
                Ok(())
            })
        } else {
            self.update_note_meta(space_id, path, |meta| {
                meta.pinned = false;
                meta.x = None;
                meta.y = None;
                Ok(())
            })
        }
    }

    /// Открепляет карточку: сбрасывает ручную позицию (карточка возвращается в авто-раскладку).
    pub fn unpin_note(&mut self, space_id: &str, path: &str) -> Result<()> {
        self.set_note_pinned(space_id, path, false, None, None)
    }

    /// Авто-раскладка: очищает ручные позиции незакреплённых карточек (закреплённые остаются).
    pub fn reset_unpinned_layout(&mut self, space_id: &str) -> Result<()> {
        let idx = self.space_index(space_id)?;
        {
            let space = &mut self.spaces[idx];
            for meta in space.notes.values_mut() {
                if !meta.pinned {
                    meta.x = None;
                    meta.y = None;
                }
            }
            space.updated_at = now_ms();
        }
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])
    }

    /// Полная авто-раскладка: снимает все закрепления и ручные позиции (группы и размеры остаются).
    pub fn reset_layout(&mut self, space_id: &str) -> Result<()> {
        let idx = self.space_index(space_id)?;
        {
            let space = &mut self.spaces[idx];
            for meta in space.notes.values_mut() {
                meta.x = None;
                meta.y = None;
                meta.pinned = false;
            }
            space.updated_at = now_ms();
        }
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])
    }

    /// Переключает избранное и возвращает новое значение.
    pub fn toggle_favorite(&mut self, space_id: &str, path: &str) -> Result<bool> {
        let idx = self.space_index(space_id)?;
        let favorite = {
            let space = &mut self.spaces[idx];
            let meta = space
                .notes
                .get_mut(path)
                .ok_or_else(|| CoreError::NotFound(format!("заметка {path}")))?;
            meta.favorite = !meta.favorite;
            space.updated_at = now_ms();
            meta.favorite
        };
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])?;
        Ok(favorite)
    }

    pub fn list_favorites(&self) -> Vec<FavoriteNoteInfo> {
        let mut favorites = Vec::new();
        for space in &self.spaces {
            for (path, meta) in &space.notes {
                if meta.favorite {
                    favorites.push(FavoriteNoteInfo {
                        space_id: space.id.clone(),
                        space_name: space.name.clone(),
                        path: path.clone(),
                        title: note_title(path),
                    });
                }
            }
        }
        favorites.sort_by(|a, b| {
            a.space_name
                .to_lowercase()
                .cmp(&b.space_name.to_lowercase())
                .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
        });
        favorites
    }

    /// Разрешённые вики-ссылки пространства (для пунктирных рёбер графа).
    pub fn list_links(&self, space_id: &str) -> Result<Vec<LinkInfo>> {
        let space = self.space_by_id(space_id)?;
        let dir = self.root.join(&space.name);
        // Заголовок в нижнем регистре → путь; при совпадении берём первую по алфавиту.
        let mut by_title: BTreeMap<String, String> = BTreeMap::new();
        for path in space.notes.keys() {
            by_title
                .entry(note_title(path).to_lowercase())
                .or_insert_with(|| path.clone());
        }
        let mut links: Vec<LinkInfo> = Vec::new();
        for path in space.notes.keys() {
            let full = dir.join(path);
            let Ok(content) = read_text_lossy(&full) else {
                continue;
            };
            for link in crate::markdown::wiki_links(&content) {
                let Some(target) = by_title.get(&link.target.to_lowercase()) else {
                    continue;
                };
                if target == path {
                    continue;
                }
                links.push(LinkInfo {
                    source: path.clone(),
                    target: target.clone(),
                    embedded: link.embedded,
                });
            }
        }
        links.sort_by(|a, b| {
            a.source
                .cmp(&b.source)
                .then_with(|| a.target.cmp(&b.target))
                .then_with(|| a.embedded.cmp(&b.embedded))
        });
        links.dedup_by(|a, b| {
            a.source == b.source && a.target == b.target && a.embedded == b.embedded
        });
        Ok(links)
    }

    // ───────────────────────── Дублирование и перемещение ─────────────────────────

    /// Создаёт копию заметки сразу после неё среди соседей.
    pub fn duplicate_note(&mut self, space_id: &str, path: &str) -> Result<NoteSummary> {
        validate_note_path(path)?;
        let idx = self.space_index(space_id)?;
        let source_meta = self.spaces[idx]
            .notes
            .get(path)
            .cloned()
            .ok_or_else(|| CoreError::NotFound(format!("заметка {path}")))?;
        let dir = self.root.join(&self.spaces[idx].name);
        let desired = format!("{} (копия)", note_title(path));
        let new_title = unique_note_title(&dir, &desired, None)?;
        let new_path = format!("{new_title}.md");
        let bytes = read_file_bytes(&dir.join(path), path)?;
        write_atomic(&dir.join(&new_path), &bytes)?;
        let content = String::from_utf8_lossy(&bytes).into_owned();
        let mtime = file_mtime_ms(&dir.join(&new_path));
        self.index_note_content(space_id, &new_path, &content, mtime)?;

        let group_exists = source_meta
            .group_id
            .as_ref()
            .map(|group_id| self.spaces[idx].groups.iter().any(|g| &g.id == group_id))
            .unwrap_or(false);
        {
            let space = &mut self.spaces[idx];
            let insert_order = source_meta.order.saturating_add(1);
            for (key, meta) in space.notes.iter_mut() {
                if key != path && meta.parent == source_meta.parent && meta.order >= insert_order {
                    meta.order = meta.order.saturating_add(1);
                }
            }
            space.notes.insert(
                new_path.clone(),
                NoteMeta {
                    parent: source_meta.parent.clone(),
                    order: insert_order,
                    color: source_meta.color.clone(),
                    collapsed: false,
                    expanded: source_meta.expanded,
                    width: source_meta.width,
                    height: source_meta.height,
                    x: None,
                    y: None,
                    pinned: false,
                    group_id: if group_exists {
                        source_meta.group_id.clone()
                    } else {
                        None
                    },
                    favorite: false,
                },
            );
            space.updated_at = now_ms();
        }
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])?;
        self.note_summary(space_id, &new_path)
    }

    /// Перемещает заметку к другому родителю и/или меняет порядок среди соседей.
    pub fn move_note(
        &mut self,
        space_id: &str,
        path: &str,
        new_parent: Option<String>,
        index: Option<i64>,
    ) -> Result<NoteSummary> {
        validate_note_path(path)?;
        let idx = self.space_index(space_id)?;
        if !self.spaces[idx].notes.contains_key(path) {
            return Err(CoreError::NotFound(format!("заметка {path}")));
        }
        if let Some(parent) = &new_parent {
            if parent == path {
                return Err(CoreError::InvalidInput(
                    "нельзя сделать заметку родителем самой себя".into(),
                ));
            }
            if !self.spaces[idx].notes.contains_key(parent) {
                return Err(CoreError::NotFound(format!("заметка {parent}")));
            }
            // Проверяем, что новый родитель не находится внутри поддерева перемещаемой заметки.
            let mut cursor = Some(parent.clone());
            while let Some(current) = cursor {
                if current == path {
                    return Err(CoreError::InvalidInput(
                        "нельзя переместить заметку внутрь её собственного поддерева".into(),
                    ));
                }
                cursor = self.spaces[idx]
                    .notes
                    .get(&current)
                    .and_then(|meta| meta.parent.clone());
            }
        }

        {
            let space = &mut self.spaces[idx];
            let old_parent = space.notes[path].parent.clone();
            let mut keys: Vec<String> = space.notes.keys().cloned().collect();

            // Убираем заметку из списка старых соседей и перенумеровываем их.
            keys.retain(|key| key != path);
            let mut old_siblings: Vec<String> = keys
                .iter()
                .filter(|key| space.notes[*key].parent == old_parent)
                .cloned()
                .collect();
            old_siblings.sort_by(|a, b| {
                space.notes[a]
                    .order
                    .cmp(&space.notes[b].order)
                    .then_with(|| a.cmp(b))
            });
            for (i, key) in old_siblings.iter().enumerate() {
                space.notes.get_mut(key).expect("ключ из списка").order = i as i64;
            }

            // Вставляем в список новых соседей.
            let mut new_siblings: Vec<String> = keys
                .iter()
                .filter(|key| space.notes[*key].parent == new_parent)
                .cloned()
                .collect();
            new_siblings.sort_by(|a, b| {
                space.notes[a]
                    .order
                    .cmp(&space.notes[b].order)
                    .then_with(|| a.cmp(b))
            });
            // Всё перемещаемое поддерево: незакреплённые карточки встают
            // по авто-раскладке на новом месте, закреплённые сохраняют позицию.
            let mut subtree: Vec<String> = vec![path.to_string()];
            let mut cursor = 0;
            while cursor < subtree.len() {
                let current = subtree[cursor].clone();
                cursor += 1;
                for (key, meta) in space.notes.iter() {
                    if meta.parent.as_deref() == Some(current.as_str()) && !subtree.contains(key) {
                        subtree.push(key.clone());
                    }
                }
            }

            let insert_at = index
                .map(|i| i.clamp(0, new_siblings.len() as i64) as usize)
                .unwrap_or(new_siblings.len());
            new_siblings.insert(insert_at, path.to_string());
            for (i, key) in new_siblings.iter().enumerate() {
                let meta = space.notes.get_mut(key).expect("ключ из списка");
                meta.order = i as i64;
                if key == path {
                    meta.parent = new_parent.clone();
                    meta.order = i as i64;
                }
            }
            for key in &subtree {
                if let Some(meta) = space.notes.get_mut(key) {
                    if !meta.pinned {
                        meta.x = None;
                        meta.y = None;
                    }
                }
            }
            space.updated_at = now_ms();
        }
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])?;
        self.note_summary(space_id, path)
    }

    // ───────────────────────── Группы ─────────────────────────

    #[allow(clippy::too_many_arguments)]
    pub fn create_group(
        &mut self,
        space_id: &str,
        raw_label: &str,
        color: Option<String>,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        members: Vec<String>,
    ) -> Result<GroupMeta> {
        let color = normalize_color(color)?;
        let label = normalize_group_label(raw_label);
        validate_rect(x, y, width, height)?;
        let idx = self.space_index(space_id)?;
        for member in &members {
            if !self.spaces[idx].notes.contains_key(member) {
                return Err(CoreError::NotFound(format!("заметка {member}")));
            }
        }
        let group = GroupMeta {
            id: Uuid::new_v4().to_string(),
            label,
            color,
            x,
            y,
            width,
            height,
        };
        {
            let space = &mut self.spaces[idx];
            space.groups.push(group.clone());
            for member in &members {
                if let Some(meta) = space.notes.get_mut(member) {
                    meta.group_id = Some(group.id.clone());
                }
            }
            space.updated_at = now_ms();
        }
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])?;
        Ok(group)
    }

    pub fn set_group_rect(
        &mut self,
        space_id: &str,
        group_id: &str,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    ) -> Result<()> {
        validate_rect(x, y, width, height)?;
        let idx = self.space_index(space_id)?;
        {
            let space = &mut self.spaces[idx];
            let group = space
                .groups
                .iter_mut()
                .find(|g| g.id == group_id)
                .ok_or_else(|| CoreError::NotFound(format!("группа {group_id}")))?;
            group.x = x;
            group.y = y;
            group.width = width;
            group.height = height;
            space.updated_at = now_ms();
        }
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])
    }

    pub fn rename_group(&mut self, space_id: &str, group_id: &str, raw_label: &str) -> Result<()> {
        let label = normalize_group_label(raw_label);
        let idx = self.space_index(space_id)?;
        {
            let space = &mut self.spaces[idx];
            let group = space
                .groups
                .iter_mut()
                .find(|g| g.id == group_id)
                .ok_or_else(|| CoreError::NotFound(format!("группа {group_id}")))?;
            group.label = label;
            space.updated_at = now_ms();
        }
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])
    }

    pub fn set_group_color(
        &mut self,
        space_id: &str,
        group_id: &str,
        color: Option<String>,
    ) -> Result<()> {
        let color = normalize_color(color)?;
        let idx = self.space_index(space_id)?;
        {
            let space = &mut self.spaces[idx];
            let group = space
                .groups
                .iter_mut()
                .find(|g| g.id == group_id)
                .ok_or_else(|| CoreError::NotFound(format!("группа {group_id}")))?;
            group.color = color;
            space.updated_at = now_ms();
        }
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])
    }

    /// Добавляет карточки в группу (при необходимости переносит их из других групп).
    pub fn add_cards_to_group(
        &mut self,
        space_id: &str,
        group_id: &str,
        members: Vec<String>,
    ) -> Result<()> {
        let idx = self.space_index(space_id)?;
        if !self.spaces[idx].groups.iter().any(|g| g.id == group_id) {
            return Err(CoreError::NotFound(format!("группа {group_id}")));
        }
        for member in &members {
            if !self.spaces[idx].notes.contains_key(member) {
                return Err(CoreError::NotFound(format!("заметка {member}")));
            }
        }
        {
            let space = &mut self.spaces[idx];
            for member in members {
                if let Some(meta) = space.notes.get_mut(&member) {
                    meta.group_id = Some(group_id.to_string());
                }
            }
            space.updated_at = now_ms();
        }
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])
    }

    pub fn remove_card_from_group(&mut self, space_id: &str, path: &str) -> Result<()> {
        self.update_note_meta(space_id, path, |meta| {
            meta.group_id = None;
            Ok(())
        })
    }

    /// Удаляет группу; карточки остаются на месте.
    pub fn delete_group(&mut self, space_id: &str, group_id: &str) -> Result<()> {
        let idx = self.space_index(space_id)?;
        {
            let space = &mut self.spaces[idx];
            let before = space.groups.len();
            space.groups.retain(|group| group.id != group_id);
            if space.groups.len() == before {
                return Err(CoreError::NotFound(format!("группа {group_id}")));
            }
            for meta in space.notes.values_mut() {
                if meta.group_id.as_deref() == Some(group_id) {
                    meta.group_id = None;
                }
            }
            space.updated_at = now_ms();
        }
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])
    }

    // ───────────────────────── Резервные копии ─────────────────────────

    /// Создаёт резервную копию всего хранилища в zip-архив.
    pub fn create_backup(&self, destination: &Path) -> Result<BackupInfo> {
        crate::backup::create_backup(&self.root, &self.info().name, destination)
    }

    /// Эффективная папка для сохранения резервных копий (настройка или по умолчанию).
    pub fn backup_directory(&self) -> PathBuf {
        self.settings
            .backup
            .directory
            .as_deref()
            .map(PathBuf::from)
            .unwrap_or_else(|| crate::backup::default_backup_directory(&self.root))
    }

    /// Создаёт копию в папке копий с автоматическим именем.
    pub fn create_backup_default(&self) -> Result<BackupInfo> {
        crate::backup::create_backup_in_dir(&self.root, &self.info().name, &self.backup_directory())
    }

    /// Список существующих резервных копий в папке копий.
    pub fn list_backups(&self) -> Result<Vec<BackupEntry>> {
        crate::backup::list_backups(&self.backup_directory())
    }

    /// Удаляет резервную копию из папки копий.
    pub fn delete_backup(&self, path: &str) -> Result<()> {
        crate::backup::delete_backup(&self.backup_directory(), Path::new(path))
    }

    // ───────────────────────── Поиск и теги ─────────────────────────

    /// Поиск по заголовкам (нечётко) и содержимому (полнотекстово, со стеммингом).
    /// Если запрос начинается с `#`, ищет заметки с указанным тегом.
    pub fn search_vault(&self, query: &str, space_id: Option<&str>) -> Result<Vec<SearchHit>> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        if let Some(tag) = trimmed.strip_prefix('#') {
            if !tag.trim().is_empty() && !tag.chars().any(char::is_whitespace) {
                return self.notes_by_tag(tag, space_id);
            }
        }
        let q_lower = trimmed.to_lowercase();
        let stems = crate::search::stem_tokens(trimmed);
        let mut merged: HashMap<(String, String), SearchHit> = HashMap::new();

        for (sid, path, title, modified_at) in self.index.list_titles(space_id)? {
            if let Some(score) = crate::search::fuzzy_title_score(&q_lower, &title) {
                let space_name = self
                    .spaces
                    .iter()
                    .find(|space| space.id == sid)
                    .map(|space| space.name.clone())
                    .unwrap_or_default();
                let indexed = self.index.get_note(&sid, &path)?;
                let (snippet, highlights) = indexed
                    .as_ref()
                    .map(|note| crate::search::make_snippet(&note.plain_text, &stems))
                    .unwrap_or_default();
                merged.insert(
                    (sid.clone(), path.clone()),
                    SearchHit {
                        space_id: sid,
                        space_name,
                        path,
                        title,
                        kind: "title".to_string(),
                        score,
                        snippet,
                        highlights,
                        modified_at,
                    },
                );
            }
        }

        if !stems.is_empty() {
            let match_query = stems
                .iter()
                .map(|stem| format!("{stem}*"))
                .collect::<Vec<_>>()
                .join(" AND ");
            let rows = self.index.search_fts(&match_query, space_id)?;
            for (rank, (sid, path, title, plain_text)) in rows.into_iter().enumerate() {
                let space_name = self
                    .spaces
                    .iter()
                    .find(|space| space.id == sid)
                    .map(|space| space.name.clone())
                    .unwrap_or_default();
                let (snippet, highlights) = crate::search::make_snippet(&plain_text, &stems);
                let content_score = 78.0 - rank as f64 * 0.15;
                let modified_at = self
                    .index
                    .get_note(&sid, &path)?
                    .map(|note| note.modified_at)
                    .unwrap_or(0);
                if let Some(existing) = merged.get_mut(&(sid.clone(), path.clone())) {
                    existing.score = existing.score.max(content_score) + 15.0;
                    if existing.snippet.is_empty() {
                        existing.snippet = snippet;
                        existing.highlights = highlights;
                    }
                } else {
                    merged.insert(
                        (sid.clone(), path.clone()),
                        SearchHit {
                            space_id: sid,
                            space_name,
                            path,
                            title,
                            kind: "content".to_string(),
                            score: content_score,
                            snippet,
                            highlights,
                            modified_at,
                        },
                    );
                }
            }
        }

        let mut hits: Vec<SearchHit> = merged.into_values().collect();
        hits.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.modified_at.cmp(&a.modified_at))
        });
        hits.truncate(60);
        Ok(hits)
    }

    /// Заметки с указанным тегом (из frontmatter `tags` или текст `#тег`).
    pub fn notes_by_tag(&self, raw_tag: &str, space_id: Option<&str>) -> Result<Vec<SearchHit>> {
        let Some(tag) = crate::search::normalize_tag_filter(raw_tag) else {
            return Ok(Vec::new());
        };
        let stems = crate::search::stem_tokens(&tag);
        let mut hits = Vec::new();
        for space in &self.spaces {
            if let Some(filter) = space_id {
                if space.id.as_str() != filter {
                    continue;
                }
            }
            for path in space.notes.keys() {
                let full = self.root.join(&space.name).join(path);
                let Ok(content) = read_text_lossy(&full) else {
                    continue;
                };
                if !crate::search::extract_tags(&content)
                    .iter()
                    .any(|item| item == &tag)
                {
                    continue;
                }
                let indexed = self.index.get_note(&space.id, path)?;
                let plain_text = indexed
                    .as_ref()
                    .map(|note| note.plain_text.as_str())
                    .unwrap_or("");
                let (snippet, highlights) = crate::search::make_snippet(plain_text, &stems);
                hits.push(SearchHit {
                    space_id: space.id.clone(),
                    space_name: space.name.clone(),
                    path: path.clone(),
                    title: note_title(path),
                    kind: "tag".to_string(),
                    score: 1.0,
                    snippet,
                    highlights,
                    modified_at: indexed.map(|note| note.modified_at).unwrap_or(0),
                });
            }
        }
        hits.sort_by_key(|hit| std::cmp::Reverse(hit.modified_at));
        Ok(hits)
    }

    /// Все теги хранилища (или одного пространства) с количеством заметок.
    pub fn list_tags(&self, space_id: Option<&str>) -> Result<Vec<TagInfo>> {
        let mut counts: BTreeMap<String, usize> = BTreeMap::new();
        for space in &self.spaces {
            if let Some(filter) = space_id {
                if space.id.as_str() != filter {
                    continue;
                }
            }
            for path in space.notes.keys() {
                let full = self.root.join(&space.name).join(path);
                let Ok(content) = read_text_lossy(&full) else {
                    continue;
                };
                for tag in crate::search::extract_tags(&content) {
                    *counts.entry(tag).or_insert(0) += 1;
                }
            }
        }
        let mut tags: Vec<TagInfo> = counts
            .into_iter()
            .map(|(tag, count)| TagInfo { tag, count })
            .collect();
        tags.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.tag.cmp(&b.tag)));
        Ok(tags)
    }

    // ───────────────────────── Вложения ─────────────────────────

    /// Импортирует файл как вложение пространства.
    ///
    /// При `copy = true` файл копируется в `<пространство>/attachments/` с дедупликацией
    /// по SHA-256; при `copy = false` в заметку подключается исходный файл без копирования.
    pub fn import_attachment(
        &mut self,
        space_id: &str,
        source_path: &str,
        copy: bool,
    ) -> Result<AttachmentInfo> {
        let source = Path::new(source_path);
        if !source.is_file() {
            return Err(CoreError::NotFound(format!(
                "файл вложения {}",
                source.display()
            )));
        }
        let source = fs::canonicalize(source).map_err(|e| CoreError::io(source, e))?;
        let bytes = fs::read(&source).map_err(|e| CoreError::io(&source, e))?;
        let raw_name = source
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("вложение");
        if !copy {
            return Ok(Self::linked_attachment(
                &source,
                raw_name,
                bytes.len() as u64,
            ));
        }
        self.save_attachment_bytes_inner(space_id, raw_name, &bytes)
    }

    /// Сохраняет переданные байты (например, изображение из буфера обмена) в `attachments/`.
    pub fn save_attachment_bytes(
        &mut self,
        space_id: &str,
        file_name: &str,
        bytes: &[u8],
    ) -> Result<AttachmentInfo> {
        self.save_attachment_bytes_inner(space_id, file_name, bytes)
    }

    /// Удаляет неиспользуемые вложения из `attachments/` пространства.
    /// Возвращает количество удалённых файлов.
    pub fn cleanup_unused_attachments(&mut self, space_id: &str) -> Result<usize> {
        let idx = self.space_index(space_id)?;
        let space_dir = self.root.join(&self.spaces[idx].name);
        let attachments_dir = space_dir.join("attachments");
        if !attachments_dir.is_dir() {
            return Ok(0);
        }
        let mut notes_text = String::new();
        for entry in fs::read_dir(&space_dir).map_err(|e| CoreError::io(&space_dir, e))? {
            let entry = entry.map_err(|e| CoreError::io(&space_dir, e))?;
            let path = entry.path();
            if path.is_dir() {
                continue;
            }
            if path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_lowercase())
                == Some("md".into())
            {
                notes_text.push_str(&read_text_lossy(&path)?);
                notes_text.push('\n');
            }
        }
        let mut removed = 0usize;
        for entry in
            fs::read_dir(&attachments_dir).map_err(|e| CoreError::io(&attachments_dir, e))?
        {
            let entry = entry.map_err(|e| CoreError::io(&attachments_dir, e))?;
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if notes_text.contains(&name) {
                continue;
            }
            fs::remove_file(&path).map_err(|e| CoreError::io(&path, e))?;
            removed += 1;
        }
        self.spaces[idx].updated_at = now_ms();
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])?;
        Ok(removed)
    }

    fn save_attachment_bytes_inner(
        &mut self,
        space_id: &str,
        raw_name: &str,
        bytes: &[u8],
    ) -> Result<AttachmentInfo> {
        let idx = self.space_index(space_id)?;
        let space_dir = self.root.join(&self.spaces[idx].name);
        let attachments_dir = space_dir.join("attachments");
        fs::create_dir_all(&attachments_dir).map_err(|e| CoreError::io(&attachments_dir, e))?;
        let hash = hash_bytes(bytes);
        let deduplicate = self.settings.files.deduplicate_attachments;
        let mut existing_names: HashSet<String> = HashSet::new();
        if let Ok(entries) = fs::read_dir(&attachments_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                if deduplicate {
                    if let Ok(existing) = fs::read(&path) {
                        if existing.len() == bytes.len() && hash_bytes(&existing) == hash {
                            return Ok(Self::copied_attachment(
                                &space_dir,
                                &name,
                                true,
                                bytes.len() as u64,
                            ));
                        }
                    }
                }
                existing_names.insert(name.to_lowercase());
            }
        }
        let name = unique_attachment_name(&existing_names, raw_name);
        let target = attachments_dir.join(&name);
        write_atomic(&target, bytes)?;
        Ok(Self::copied_attachment(
            &space_dir,
            &name,
            false,
            bytes.len() as u64,
        ))
    }

    fn copied_attachment(
        space_dir: &Path,
        name: &str,
        deduplicated: bool,
        size: u64,
    ) -> AttachmentInfo {
        let path = format!("attachments/{name}");
        let absolute = space_dir.join("attachments").join(name);
        AttachmentInfo {
            name: name.to_string(),
            path,
            absolute_path: absolute.display().to_string(),
            copied: true,
            deduplicated,
            size,
            markdown: attachment_markdown(name, &absolute, true),
        }
    }

    fn linked_attachment(source: &Path, name: &str, size: u64) -> AttachmentInfo {
        AttachmentInfo {
            name: name.to_string(),
            path: source.display().to_string(),
            absolute_path: source.display().to_string(),
            copied: false,
            deduplicated: false,
            size,
            markdown: attachment_markdown(name, source, false),
        }
    }

    fn update_note_meta<F>(&mut self, space_id: &str, path: &str, update: F) -> Result<()>
    where
        F: FnOnce(&mut NoteMeta) -> Result<()>,
    {
        let idx = self.space_index(space_id)?;
        {
            let space = &mut self.spaces[idx];
            let meta = space
                .notes
                .get_mut(path)
                .ok_or_else(|| CoreError::NotFound(format!("заметка {path}")))?;
            update(meta)?;
            space.updated_at = now_ms();
        }
        Self::write_space_meta(&self.meta_dir, &self.spaces[idx])
    }

    fn fix_active_tab(&mut self) {
        if let Some(active) = &self.ui.active_tab_id {
            if !self.ui.tabs.iter().any(|tab| &tab.id == active) {
                self.ui.active_tab_id = self.ui.tabs.first().map(|tab| tab.id.clone());
            }
        }
        if self.ui.active_tab_id.is_none() {
            self.ui.active_tab_id = self.ui.tabs.first().map(|tab| tab.id.clone());
        }
    }

    // ───────────────────────── Внутренние помощники ─────────────────────────

    fn index_note_content(
        &mut self,
        space_id: &str,
        path: &str,
        content: &str,
        modified_at: i64,
    ) -> Result<()> {
        let plain = plain_text(content);
        let note = IndexedNote {
            title: note_title(path),
            excerpt: make_excerpt(&plain),
            markdown_preview: crate::markdown::markdown_preview(content),
            plain_text: plain,
            content_hash: hash_bytes(content.as_bytes()),
            size: content.len() as i64,
            modified_at,
        };
        self.index.upsert_note(space_id, path, &note)
    }

    fn space_index(&self, space_id: &str) -> Result<usize> {
        self.spaces
            .iter()
            .position(|s| s.id == space_id)
            .ok_or_else(|| CoreError::NotFound(format!("пространство {space_id}")))
    }

    fn space_by_id(&self, space_id: &str) -> Result<&SpaceMeta> {
        self.spaces
            .iter()
            .find(|s| s.id == space_id)
            .ok_or_else(|| CoreError::NotFound(format!("пространство {space_id}")))
    }

    fn note_summary(&self, space_id: &str, path: &str) -> Result<NoteSummary> {
        let space = self.space_by_id(space_id)?;
        let meta = space.notes.get(path).cloned().unwrap_or_default();
        let indexed = self.index.get_note(space_id, path)?;
        let preview = indexed
            .as_ref()
            .map(|n| n.plain_text.chars().take(1200).collect::<String>())
            .unwrap_or_default();
        Ok(NoteSummary {
            path: path.to_string(),
            title: note_title(path),
            parent: meta.parent,
            order: meta.order,
            color: meta.color,
            collapsed: meta.collapsed,
            expanded: meta.expanded,
            width: meta.width,
            height: meta.height,
            x: meta.x,
            y: meta.y,
            pinned: meta.pinned,
            group_id: meta.group_id,
            favorite: meta.favorite,
            excerpt: indexed
                .as_ref()
                .map(|n| n.excerpt.clone())
                .unwrap_or_default(),
            markdown_preview: indexed
                .as_ref()
                .map(|n| n.markdown_preview.clone())
                .unwrap_or_default(),
            preview,
            modified_at: indexed.map(|n| n.modified_at).unwrap_or(0),
        })
    }

    fn write_space_meta(meta_dir: &Path, space: &SpaceMeta) -> Result<()> {
        let path = meta_dir.join(SPACES_DIR).join(format!("{}.json", space.id));
        write_atomic(&path, &serde_json::to_vec_pretty(space)?)
    }

    fn save_ui(&self) -> Result<()> {
        write_atomic(
            &self.meta_dir.join("ui.json"),
            &serde_json::to_vec_pretty(&self.ui)?,
        )
    }

    fn sort_spaces(spaces: &mut [SpaceMeta]) {
        spaces.sort_by(|a, b| {
            a.position
                .cmp(&b.position)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
    }
}

// ───────────────────────── Свободные помощники ─────────────────────────

/// Ключи палитры цветов для карточек и групп.
pub const PALETTE: &[&str] = &[
    "amber", "red", "orange", "green", "teal", "blue", "violet", "pink",
];

fn normalize_color(color: Option<String>) -> Result<Option<String>> {
    match color {
        None => Ok(None),
        Some(raw) => {
            let key = raw.trim().to_lowercase();
            if key.is_empty() {
                return Ok(None);
            }
            if PALETTE.contains(&key.as_str()) {
                Ok(Some(key))
            } else {
                Err(CoreError::InvalidInput(format!(
                    "неизвестный цвет «{raw}»; допустимы: {}",
                    PALETTE.join(", ")
                )))
            }
        }
    }
}

fn validate_coordinate(value: f64, name: &str) -> Result<()> {
    if value.is_finite() && value.abs() <= 1_000_000.0 {
        Ok(())
    } else {
        Err(CoreError::InvalidInput(format!(
            "некорректная координата {name}: {value}"
        )))
    }
}

fn validate_dimension(value: Option<f64>, name: &str, min: f64, max: f64) -> Result<Option<f64>> {
    match value {
        None => Ok(None),
        Some(v) if v.is_finite() && (min..=max).contains(&v) => Ok(Some(v)),
        Some(v) => Err(CoreError::InvalidInput(format!(
            "некорректная {name} карточки: {v} (допустимо от {min} до {max})"
        ))),
    }
}

fn validate_rect(x: f64, y: f64, width: f64, height: f64) -> Result<()> {
    validate_coordinate(x, "x")?;
    validate_coordinate(y, "y")?;
    if !width.is_finite() || !(40.0..=100_000.0).contains(&width) {
        return Err(CoreError::InvalidInput(format!(
            "некорректная ширина группы: {width}"
        )));
    }
    if !height.is_finite() || !(40.0..=100_000.0).contains(&height) {
        return Err(CoreError::InvalidInput(format!(
            "некорректная высота группы: {height}"
        )));
    }
    Ok(())
}

fn normalize_group_label(raw: &str) -> String {
    let label = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if label.is_empty() {
        "Группа".to_string()
    } else {
        label.chars().take(80).collect()
    }
}

/// Убирает ссылки на несуществующие группы; возвращает true, если что-то изменилось.
fn sanitize_groups(space: &mut SpaceMeta) -> bool {
    let group_ids: HashSet<String> = space.groups.iter().map(|g| g.id.clone()).collect();
    let mut changed = false;
    for meta in space.notes.values_mut() {
        if let Some(group_id) = &meta.group_id {
            if !group_ids.contains(group_id) {
                meta.group_id = None;
                changed = true;
            }
        }
    }
    // Убираем группы-дубликаты с одинаковым id (на случай ручной правки файла).
    let mut seen: HashSet<String> = HashSet::new();
    let before = space.groups.len();
    space.groups.retain(|group| seen.insert(group.id.clone()));
    changed || space.groups.len() != before
}

/// Заголовок заметки = имя файла без расширения (в том числе `.MD`).
pub fn note_title(path: &str) -> String {
    Path::new(path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(path)
        .to_string()
}

fn is_image_file(name: &str) -> bool {
    let lower = name.to_lowercase();
    [
        ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".avif",
    ]
    .iter()
    .any(|ext| lower.ends_with(ext))
}

fn attachment_markdown(name: &str, absolute_or_target: &Path, copied: bool) -> String {
    if is_image_file(name) {
        if copied {
            format!("![[{name}]]")
        } else {
            let path = absolute_or_target.display().to_string().replace('\\', "/");
            let encoded = path
                .split('/')
                .map(|part| part.replace(' ', "%20"))
                .collect::<Vec<_>>()
                .join("/");
            format!("![]({encoded})")
        }
    } else if copied {
        format!("[{name}](attachments/{name})")
    } else {
        format!("[{name}]({})", absolute_or_target.display())
    }
}

fn sanitize_attachment_name(raw: &str) -> String {
    let path = Path::new(raw);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(sanitize_title)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "вложение".to_string());
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| {
            s.chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .take(12)
                .collect::<String>()
                .to_lowercase()
        })
        .filter(|s| !s.is_empty());
    match ext {
        Some(ext) => format!("{stem}.{ext}"),
        None => stem,
    }
}

fn unique_attachment_name(existing: &HashSet<String>, raw_name: &str) -> String {
    let sanitized = sanitize_attachment_name(raw_name);
    if !existing.contains(&sanitized.to_lowercase()) {
        return sanitized;
    }
    let path = Path::new(&sanitized);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("вложение");
    let ext = path.extension().and_then(|s| s.to_str());
    for n in 2..10_000 {
        let candidate = match ext {
            Some(ext) => format!("{stem}-{n}.{ext}"),
            None => format!("{stem}-{n}"),
        };
        if !existing.contains(&candidate.to_lowercase()) {
            return candidate;
        }
    }
    sanitized
}

fn validate_note_path(path: &str) -> Result<()> {
    let valid = !path.is_empty()
        && !path.starts_with('.')
        && !path.contains('/')
        && !path.contains('\\')
        && path.to_lowercase().ends_with(".md");
    if valid {
        Ok(())
    } else {
        Err(CoreError::InvalidInput(format!(
            "некорректный путь заметки: {path}"
        )))
    }
}

fn next_order(notes: &BTreeMap<String, NoteMeta>, parent: Option<&str>) -> i64 {
    notes
        .values()
        .filter(|meta| meta.parent.as_deref() == parent)
        .map(|meta| meta.order)
        .max()
        .map(|m| m + 1)
        .unwrap_or(0)
}

/// Сбрасывает родителя у заметок, чей родитель исчез или образует цикл.
fn break_bad_parents(notes: &mut BTreeMap<String, NoteMeta>, dirty: &mut bool, changed: &mut bool) {
    let keys: Vec<String> = notes.keys().cloned().collect();
    for key in keys {
        let bad = match notes.get(&key).and_then(|m| m.parent.clone()) {
            None => false,
            Some(parent) => {
                if parent == key || !notes.contains_key(&parent) {
                    true
                } else {
                    // проверка цикла: идём вверх по цепочке родителей
                    let mut seen: HashSet<String> = HashSet::new();
                    seen.insert(key.clone());
                    let mut current = parent.clone();
                    let mut cycle = false;
                    loop {
                        if !seen.insert(current.clone()) {
                            cycle = true;
                            break;
                        }
                        match notes.get(&current).and_then(|m| m.parent.clone()) {
                            Some(next) => current = next,
                            None => break,
                        }
                    }
                    cycle
                }
            }
        };
        if bad {
            let order = next_order(notes, None);
            if let Some(meta) = notes.get_mut(&key) {
                meta.parent = None;
                meta.order = order;
            }
            *dirty = true;
            *changed = true;
        }
    }
}

/// Переименование пути с обходом ограничения Windows на смену регистра.
fn rename_path(from: &Path, to: &Path) -> Result<()> {
    if from == to {
        return Ok(());
    }
    let same_case_insensitive = from
        .file_name()
        .zip(to.file_name())
        .map(|(a, b)| a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase())
        .unwrap_or(false);
    if same_case_insensitive {
        let parent = from
            .parent()
            .ok_or_else(|| CoreError::InvalidInput("нет родительской папки".into()))?;
        let temp = parent.join(format!(".rename-{}", Uuid::new_v4()));
        fs::rename(from, &temp).map_err(|e| CoreError::io(from, e))?;
        if let Err(error) = fs::rename(&temp, to) {
            let _ = fs::rename(&temp, from);
            return Err(CoreError::io(to, error));
        }
        Ok(())
    } else {
        fs::rename(from, to).map_err(|e| CoreError::io(from, e))
    }
}

fn read_file_bytes(path: &Path, display: &str) -> Result<Vec<u8>> {
    match fs::read(path) {
        Ok(bytes) => Ok(bytes),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err(CoreError::NotFound(format!("файл заметки {display}")))
        }
        Err(error) => Err(CoreError::io(path, error)),
    }
}
