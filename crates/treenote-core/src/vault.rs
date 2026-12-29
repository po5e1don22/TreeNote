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

        let index = Index::open(&meta_dir.join("index.db"))?;
        let mut vault = Self {
            root,
            meta_dir,
            id: vault_file.id,
            spaces: Vec::new(),
            ui,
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
            if name.starts_with('.') || !path.is_dir() {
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

        // Родители, которых больше нет (или цикл).
        break_bad_parents(&mut space.notes, &mut meta_dirty, &mut changed);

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
            })
            .collect()
    }

    pub fn create_space(&mut self, raw_name: &str) -> Result<SpaceInfo> {
        let desired = sanitize_title(raw_name);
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
        };
        Self::write_space_meta(&self.meta_dir, &meta)?;
        self.index.upsert_space(&meta.id, &meta.name)?;
        let info = SpaceInfo {
            id: meta.id.clone(),
            name: meta.name.clone(),
            position: meta.position,
            note_count: 0,
        };
        self.spaces.push(meta);
        Self::sort_spaces(&mut self.spaces);
        Ok(info)
    }

    pub fn rename_space(&mut self, space_id: &str, raw_name: &str) -> Result<SpaceInfo> {
        let idx = self.space_index(space_id)?;
        let old_name = self.spaces[idx].name.clone();
        let desired = sanitize_title(raw_name);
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
        if self.ui.active_space_id.as_deref() == Some(space_id) {
            self.ui.active_space_id = None;
            self.ui.active_note_path = None;
            let _ = self.save_ui();
        }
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

        if self.ui.active_space_id.as_deref() == Some(space_id)
            && self.ui.active_note_path.as_deref() == Some(path)
        {
            self.ui.active_note_path = Some(new_path.clone());
            let _ = self.save_ui();
        }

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

        if self.ui.active_space_id.as_deref() == Some(space_id) {
            if let Some(active) = &self.ui.active_note_path {
                if to_delete.contains(active) {
                    self.ui.active_note_path = None;
                    let _ = self.save_ui();
                }
            }
        }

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
        self.ui = ui.clone();
        self.save_ui()?;
        Ok(ui)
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
        Ok(NoteSummary {
            path: path.to_string(),
            title: note_title(path),
            parent: meta.parent,
            order: meta.order,
            color: meta.color,
            excerpt: indexed
                .as_ref()
                .map(|n| n.excerpt.clone())
                .unwrap_or_default(),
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

/// Заголовок заметки = имя файла без расширения (в том числе `.MD`).
pub fn note_title(path: &str) -> String {
    Path::new(path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(path)
        .to_string()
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
