use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// Данные заметки в метаданных пространства (`.treenote/spaces/<id>.json`).
///
/// Ключ в карте заметок — путь файла относительно папки пространства (`Идеи.md`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NoteMeta {
    /// Родительская заметка в дереве (`None` — корень пространства).
    #[serde(default)]
    pub parent: Option<String>,
    /// Порядок среди соседей (чем меньше, тем выше).
    #[serde(default)]
    pub order: i64,
    /// Ключ цвета из палитры (`amber`, `red`, …).
    #[serde(default)]
    pub color: Option<String>,
    /// Ветка свёрнута на графе (потомки скрыты).
    #[serde(default)]
    pub collapsed: bool,
    /// Карточка развёрнута (показывает содержимое).
    #[serde(default)]
    pub expanded: bool,
    /// Ширина карточки в мировых координатах (если задана вручную).
    #[serde(default)]
    pub width: Option<f64>,
    /// Высота карточки в мировых координатах (если задана вручную).
    #[serde(default)]
    pub height: Option<f64>,
    /// Ручная позиция карточки на графе.
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
    /// Карточка явно закреплена пользователем (позиция x/y сохраняется при авто-раскладке).
    #[serde(default)]
    pub pinned: bool,
    /// Группа, в которую входит карточка.
    #[serde(default)]
    pub group_id: Option<String>,
    /// Избранная заметка (показывается в боковой панели).
    #[serde(default)]
    pub favorite: bool,
}

/// Группа-контейнер на графе (на иерархию и файлы не влияет).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GroupMeta {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub color: Option<String>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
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
    #[serde(default)]
    pub groups: Vec<GroupMeta>,
    /// Иконка пространства: имя иконки lucide или эмодзи.
    #[serde(default)]
    pub icon: Option<String>,
}

/// Вкладка рабочего пространства: граф пространства или редактор заметки.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TabState {
    pub id: String,
    /// `space` — граф пространства, `note` — редактор заметки, `branch` — ветка (заметка с потомками).
    pub kind: String,
    pub space_id: String,
    #[serde(default)]
    pub note_path: Option<String>,
}

/// Состояние интерфейса, которое переживает перезапуск (`.treenote/ui.json`).
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UiState {
    #[serde(default)]
    pub active_space_id: Option<String>,
    #[serde(default)]
    pub active_note_path: Option<String>,
    #[serde(default)]
    pub tabs: Vec<TabState>,
    #[serde(default)]
    pub active_tab_id: Option<String>,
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
    pub icon: Option<String>,
}

/// Настройки оформления хранилища (`.treenote/settings.json`).
pub const PALETTES: &[&str] = &["primary", "midnight", "forest", "plum"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppearanceSettings {
    #[serde(default = "default_palette")]
    pub palette: String,
    #[serde(default = "default_editor_font_size")]
    pub editor_font_size: f64,
    #[serde(default = "default_true")]
    pub colored_formatting: bool,
    #[serde(default = "default_heading_font")]
    pub heading_font: String,
    #[serde(default = "default_true")]
    pub centered_content: bool,
    #[serde(default)]
    pub sidebar_collapsed: bool,
    #[serde(default)]
    pub properties_collapsed: bool,
}

fn default_palette() -> String {
    "primary".to_string()
}
fn default_editor_font_size() -> f64 {
    15.0
}
fn default_true() -> bool {
    true
}
fn default_heading_font() -> String {
    "sans".to_string()
}
fn default_autosave_delay() -> u32 {
    700
}
fn default_editor_mode() -> String {
    "edit".to_string()
}
fn default_attachment_mode() -> String {
    "ask".to_string()
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            palette: default_palette(),
            editor_font_size: default_editor_font_size(),
            colored_formatting: true,
            heading_font: default_heading_font(),
            centered_content: true,
            sidebar_collapsed: false,
            properties_collapsed: false,
        }
    }
}

/// Настройки редактора (на хранилище).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EditorSettings {
    #[serde(default = "default_autosave_delay")]
    pub autosave_delay_ms: u32,
    /// `edit` или `read` — режим, в котором открывается заметка.
    #[serde(default = "default_editor_mode")]
    pub default_mode: String,
}

impl Default for EditorSettings {
    fn default() -> Self {
        Self {
            autosave_delay_ms: default_autosave_delay(),
            default_mode: default_editor_mode(),
        }
    }
}

/// Настройки файлов и вложений (на хранилище).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FilesSettings {
    /// `ask` — спрашивать при вложении, `copy` — копировать, `link` — без копирования.
    #[serde(default = "default_attachment_mode")]
    pub attachment_mode: String,
    #[serde(default = "default_true")]
    pub deduplicate_attachments: bool,
}

impl Default for FilesSettings {
    fn default() -> Self {
        Self {
            attachment_mode: default_attachment_mode(),
            deduplicate_attachments: true,
        }
    }
}

/// Настройки резервного копирования (на хранилище).
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackupSettings {
    /// Папка для сохранения копий; `None` — папка по умолчанию рядом с хранилищем.
    #[serde(default)]
    pub directory: Option<String>,
}

/// Настройки хранилища целиком.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VaultSettings {
    #[serde(default)]
    pub appearance: AppearanceSettings,
    #[serde(default)]
    pub editor: EditorSettings,
    #[serde(default)]
    pub files: FilesSettings,
    #[serde(default)]
    pub backup: BackupSettings,
}

/// Настройки приложения (общие для всех хранилищ, хранятся в конфиге приложения).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_true")]
    pub open_last_vault: bool,
    /// Использовать палитру и шрифты из глобальных настроек во всех хранилищах.
    #[serde(default)]
    pub use_global_appearance: bool,
    #[serde(default = "default_palette")]
    pub global_palette: String,
    #[serde(default = "default_heading_font")]
    pub global_heading_font: String,
    #[serde(default = "default_editor_font_size")]
    pub global_editor_font_size: f64,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            open_last_vault: true,
            use_global_appearance: false,
            global_palette: default_palette(),
            global_heading_font: default_heading_font(),
            global_editor_font_size: default_editor_font_size(),
        }
    }
}

impl AppSettings {
    /// Приводит значения к допустимым диапазонам.
    pub fn normalized(mut self) -> Self {
        if !PALETTES.contains(&self.global_palette.as_str()) {
            self.global_palette = default_palette();
        }
        if !matches!(self.global_heading_font.as_str(), "sans" | "serif") {
            self.global_heading_font = default_heading_font();
        }
        if !self.global_editor_font_size.is_finite() {
            self.global_editor_font_size = default_editor_font_size();
        }
        self.global_editor_font_size = self.global_editor_font_size.clamp(13.0, 28.0);
        self
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSummary {
    pub path: String,
    pub title: String,
    pub parent: Option<String>,
    pub order: i64,
    pub color: Option<String>,
    pub collapsed: bool,
    pub expanded: bool,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub pinned: bool,
    pub group_id: Option<String>,
    pub favorite: bool,
    pub excerpt: String,
    /// Исходный Markdown-фрагмент заметки для компактного форматированного превью карточки.
    pub markdown_preview: String,
    /// Текст заметки без разметки (начало) — для развёрнутой карточки на графе.
    pub preview: String,
    pub modified_at: i64,
}

/// Позиция карточки для пакетного сохранения (перетаскивание, группы).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardPosition {
    pub path: String,
    pub x: f64,
    pub y: f64,
}

/// Разрешённая связь-вики-ссылка между заметками пространства.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinkInfo {
    pub source: String,
    pub target: String,
    pub embedded: bool,
}

/// Избранная заметка для боковой панели.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteNoteInfo {
    pub space_id: String,
    pub space_name: String,
    pub path: String,
    pub title: String,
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

/// Результат импорта вложения в пространство.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentInfo {
    /// Имя файла вложения.
    pub name: String,
    /// Путь относительно папки пространства (`attachments/имя`) или абсолютный путь
    /// для режима «подключить без копирования».
    pub path: String,
    /// Абсолютный путь к файлу на диске.
    pub absolute_path: String,
    /// Файл скопирован в `attachments/` пространства.
    pub copied: bool,
    /// Найден уже существующий файл с тем же содержимым (дедупликация SHA-256).
    pub deduplicated: bool,
    /// Размер файла в байтах.
    pub size: u64,
    /// Готовая Markdown-вставка для заметки.
    pub markdown: String,
}

/// Результат поиска по заметкам (заголовок или содержимое).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub space_id: String,
    pub space_name: String,
    pub path: String,
    pub title: String,
    /// `title` | `content` | `tag`
    pub kind: String,
    pub score: f64,
    pub snippet: String,
    /// Диапазоны подсветки в символах строки `snippet`: [начало, конец).
    pub highlights: Vec<[usize; 2]>,
    pub modified_at: i64,
}

/// Тег и число заметок с ним.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagInfo {
    pub tag: String,
    pub count: usize,
}

/// Манифест резервной копии хранилища (файл `treenote-backup.json` в zip-архиве).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub format: String,
    pub version: u32,
    pub created_at: i64,
    pub vault_name: String,
    pub app_version: String,
    pub spaces: Vec<String>,
    pub note_count: usize,
    pub file_count: usize,
}

/// Результат создания резервной копии.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub created_at: i64,
    pub vault_name: String,
    pub spaces: Vec<String>,
    pub note_count: usize,
    pub file_count: usize,
}

/// Результат восстановления хранилища из резервной копии.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoredBackup {
    pub path: String,
    pub name: String,
    pub spaces: Vec<String>,
    pub note_count: usize,
    pub file_count: usize,
}

/// Запись о существующей резервной копии в папке копий.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    pub file_name: String,
    pub path: String,
    pub size_bytes: u64,
    pub modified_at: i64,
    pub note_count: Option<usize>,
    pub file_count: Option<usize>,
    pub vault_name: Option<String>,
}
