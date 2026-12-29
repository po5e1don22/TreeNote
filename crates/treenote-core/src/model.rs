use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// Данные заметки в метаданных пространства (`.treenote/spaces/<id>.json`).
///
/// Ключ в карте заметок — путь файла относительно папки пространства (`Идеи.md`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NoteMeta {
    #[serde(default)]
    pub parent: Option<String>,
    #[serde(default)]
    pub order: i64,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub collapsed: bool,
    #[serde(default)]
    pub expanded: bool,
}

/// Метаданные пространства: имя, порядок и всё, что относится к раскладке заметок.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceMeta {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub position: i64,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub notes: BTreeMap<String, NoteMeta>,
}

/// Состояние интерфейса, которое переживает перезапуск (`.treenote/ui.json`).
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UiState {
    #[serde(default)]
    pub active_space_id: Option<String>,
    #[serde(default)]
    pub active_note_path: Option<String>,
}

/// Сведения о хранилище для интерфейса.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultInfo {
    pub id: String,
    pub name: String,
    pub path: String,
    pub space_count: usize,
    pub note_count: usize,
}

/// Недавнее хранилище с признаком доступности на диске.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentVaultView {
    pub path: String,
    pub name: String,
    pub last_opened_at: i64,
    pub exists: bool,
}

/// Ответ на запрос состояния хранилища при запуске.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub vault: Option<VaultInfo>,
    pub recent: Vec<RecentVaultView>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceInfo {
    pub id: String,
    pub name: String,
    pub position: i64,
    pub note_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSummary {
    pub path: String,
    pub title: String,
    pub parent: Option<String>,
    pub order: i64,
    pub color: Option<String>,
    pub excerpt: String,
    pub modified_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDocument {
    pub path: String,
    pub title: String,
    pub content: String,
    pub base_hash: String,
    pub modified_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveResult {
    pub note: NoteSummary,
    pub base_hash: String,
    pub modified_at: i64,
    pub conflict_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameResult {
    pub note: NoteDocument,
    pub updated_links: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteResult {
    pub entry_id: String,
    pub deleted_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashEntrySummary {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub created_at: i64,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub space_id: Option<String>,
    pub space_name: Option<String>,
    pub restored: usize,
}

/// Итог сверки хранилища с диском (для наблюдателя за файлами).
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub changed: bool,
    pub spaces_changed: bool,
    pub notes_changed: usize,
}

/// Запись о заметке, удалённой в корзину.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashedNote {
    pub path: String,
    pub meta: NoteMeta,
}

/// Содержимое `entry.json` в папке корзины.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashEntry {
    pub id: String,
    /// `notes` — удалённые заметки (с поддеревом), `space` — удалённое пространство.
    pub kind: String,
    pub label: String,
    pub created_at: i64,
    #[serde(default)]
    pub space_id: Option<String>,
    #[serde(default)]
    pub space_name: Option<String>,
    #[serde(default)]
    pub note_count: usize,
    #[serde(default)]
    pub notes: Vec<TrashedNote>,
    #[serde(default)]
    pub space_meta: Option<SpaceMeta>,
}
