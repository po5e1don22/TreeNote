//! Оболочка Tauri: окно, команды и фоновое наблюдение за файлами.
//! Вся бизнес-логика находится в крейте `treenote-core`.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, State};
use treenote_core::error::CoreError;
use treenote_core::model::*;
use treenote_core::watcher::VaultWatcher;
use treenote_core::Backend;

struct AppState {
    backend: Arc<Mutex<Backend>>,
    watcher_stop: Mutex<Option<Arc<AtomicBool>>>,
}

/// Версия Rust-ядра — используется интерфейсом для проверки IPC.
#[tauri::command]
fn core_version() -> &'static str {
    treenote_core::version()
}

/// Предлагаемый путь для нового хранилища (`~/TreeNote`).
#[tauri::command]
fn suggested_vault_path(app: AppHandle) -> Result<String, String> {
    let home = app
        .path()
        .home_dir()
        .map_err(|e| format!("не удалось определить домашнюю папку: {e}"))?;
    Ok(home.join("TreeNote").display().to_string())
}

// ───────────────────────── Вспомогательные обёртки ─────────────────────────

fn lock_backend(
    backend: &Arc<Mutex<Backend>>,
) -> Result<std::sync::MutexGuard<'_, Backend>, CoreError> {
    backend
        .lock()
        .map_err(|_| CoreError::Data("внутренняя ошибка состояния хранилища".into()))
}

async fn run_blocking<T, F>(task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, CoreError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|e| format!("внутренняя ошибка выполнения: {e}"))?
        .map_err(|e| e.to_string())
}

async fn with_backend<T, F>(state: State<'_, AppState>, task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&mut Backend) -> Result<T, CoreError> + Send + 'static,
{
    let backend = state.backend.clone();
    run_blocking(move || {
        let mut guard = lock_backend(&backend)?;
        task(&mut guard)
    })
    .await
}

// ───────────────────────── Наблюдение за файлами ─────────────────────────

fn spawn_vault_watcher(
    app: AppHandle,
    backend: Arc<Mutex<Backend>>,
    root: PathBuf,
    stop: Arc<AtomicBool>,
) {
    std::thread::spawn(move || {
        let Ok(watcher) = VaultWatcher::start(&root) else {
            return;
        };
        while !stop.load(Ordering::Relaxed) {
            if !watcher.wait(Duration::from_millis(400)) {
                continue;
            }
            watcher.drain(Duration::from_millis(250));
            if stop.load(Ordering::Relaxed) {
                break;
            }
            let report = {
                let Ok(mut guard) = backend.lock() else {
                    break;
                };
                if guard.active_root().as_deref() != Some(root.as_path()) {
                    None
                } else {
                    guard.sync_active_vault().ok()
                }
            };
            if let Some(report) = report {
                if report.changed {
                    let _ = app.emit("vault-changed", &report);
                }
            }
        }
    });
}

fn restart_watcher(app: AppHandle, state: &AppState, root: PathBuf) {
    let stop = Arc::new(AtomicBool::new(false));
    if let Ok(mut guard) = state.watcher_stop.lock() {
        if let Some(previous) = guard.replace(stop.clone()) {
            previous.store(true, Ordering::Relaxed);
        }
    }
    spawn_vault_watcher(app, state.backend.clone(), root, stop);
}

// ───────────────────────── Команды хранилища ─────────────────────────

#[tauri::command]
async fn vault_status(state: State<'_, AppState>) -> Result<VaultStatus, String> {
    let result = state.backend.clone();
    run_blocking(move || Ok(lock_backend(&result)?.status())).await
}

#[tauri::command]
async fn open_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<VaultInfo, String> {
    let backend = state.backend.clone();
    let (info, root) = run_blocking(move || {
        let mut guard = lock_backend(&backend)?;
        let info = guard.open_vault(Path::new(&path))?;
        let root = guard.active_root().ok_or(CoreError::VaultNotOpen)?;
        Ok((info, root))
    })
    .await?;
    restart_watcher(app, &state, root);
    Ok(info)
}

#[tauri::command]
async fn list_spaces(state: State<'_, AppState>) -> Result<Vec<SpaceInfo>, String> {
    with_backend(state, |backend| Ok(backend.vault()?.list_spaces())).await
}

#[tauri::command]
async fn create_space(state: State<'_, AppState>, name: String) -> Result<SpaceInfo, String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.create_space(&name)
    })
    .await
}

#[tauri::command]
async fn rename_space(
    state: State<'_, AppState>,
    space_id: String,
    new_name: String,
) -> Result<SpaceInfo, String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.rename_space(&space_id, &new_name)
    })
    .await
}

#[tauri::command]
async fn delete_space(
    state: State<'_, AppState>,
    space_id: String,
) -> Result<DeleteResult, String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.delete_space(&space_id)
    })
    .await
}

#[tauri::command]
async fn list_notes(
    state: State<'_, AppState>,
    space_id: String,
) -> Result<Vec<NoteSummary>, String> {
    with_backend(state, move |backend| backend.vault()?.list_notes(&space_id)).await
}

#[tauri::command]
async fn create_note(
    state: State<'_, AppState>,
    space_id: String,
    title: String,
    parent: Option<String>,
) -> Result<NoteSummary, String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.create_note(&space_id, &title, parent)
    })
    .await
}

#[tauri::command]
async fn get_note(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
) -> Result<NoteDocument, String> {
    with_backend(state, move |backend| {
        backend.vault()?.get_note(&space_id, &path)
    })
    .await
}

#[tauri::command]
async fn save_note(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    content: String,
    base_hash: Option<String>,
) -> Result<SaveResult, String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .save_note(&space_id, &path, &content, base_hash.as_deref())
    })
    .await
}

#[tauri::command]
async fn rename_note(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    new_title: String,
) -> Result<RenameResult, String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .rename_note(&space_id, &path, &new_title)
    })
    .await
}

#[tauri::command]
async fn delete_note(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
) -> Result<DeleteResult, String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.delete_note(&space_id, &path)
    })
    .await
}

#[tauri::command]
async fn list_trash(state: State<'_, AppState>) -> Result<Vec<TrashEntrySummary>, String> {
    with_backend(state, |backend| backend.vault()?.list_trash()).await
}

#[tauri::command]
async fn restore_trash(
    state: State<'_, AppState>,
    entry_id: String,
) -> Result<RestoreResult, String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.restore_trash(&entry_id)
    })
    .await
}

#[tauri::command]
async fn empty_trash(state: State<'_, AppState>) -> Result<(), String> {
    with_backend(state, |backend| backend.vault_mut()?.empty_trash()).await
}

#[tauri::command]
async fn get_ui_state(state: State<'_, AppState>) -> Result<UiState, String> {
    with_backend(state, |backend| Ok(backend.vault()?.ui_state())).await
}

#[tauri::command]
async fn set_ui_state(state: State<'_, AppState>, ui: UiState) -> Result<UiState, String> {
    with_backend(state, move |backend| backend.vault_mut()?.set_ui_state(ui)).await
}

#[tauri::command]
async fn list_groups(
    state: State<'_, AppState>,
    space_id: String,
) -> Result<Vec<GroupMeta>, String> {
    with_backend(state, move |backend| {
        backend.vault()?.list_groups(&space_id)
    })
    .await
}

#[tauri::command]
async fn set_note_color(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    color: Option<String>,
) -> Result<(), String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.set_note_color(&space_id, &path, color)
    })
    .await
}

#[tauri::command]
async fn set_note_collapsed(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    collapsed: bool,
) -> Result<(), String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .set_note_collapsed(&space_id, &path, collapsed)
    })
    .await
}

#[tauri::command]
async fn set_note_expanded(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    expanded: bool,
) -> Result<(), String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .set_note_expanded(&space_id, &path, expanded)
    })
    .await
}

#[tauri::command]
async fn set_note_size(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<(), String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .set_note_size(&space_id, &path, width, height)
    })
    .await
}

#[tauri::command]
async fn set_note_positions(
    state: State<'_, AppState>,
    space_id: String,
    positions: Vec<CardPosition>,
) -> Result<(), String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .set_note_positions(&space_id, positions)
    })
    .await
}

#[tauri::command]
async fn set_note_pinned(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    pinned: bool,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<(), String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .set_note_pinned(&space_id, &path, pinned, x, y)
    })
    .await
}

#[tauri::command]
async fn reset_unpinned_layout(state: State<'_, AppState>, space_id: String) -> Result<(), String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.reset_unpinned_layout(&space_id)
    })
    .await
}

#[tauri::command]
async fn unpin_note(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
) -> Result<(), String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.unpin_note(&space_id, &path)
    })
    .await
}

#[tauri::command]
async fn reset_layout(state: State<'_, AppState>, space_id: String) -> Result<(), String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.reset_layout(&space_id)
    })
    .await
}

#[tauri::command]
async fn toggle_favorite(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
) -> Result<bool, String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.toggle_favorite(&space_id, &path)
    })
    .await
}

#[tauri::command]
async fn list_favorites(state: State<'_, AppState>) -> Result<Vec<FavoriteNoteInfo>, String> {
    with_backend(state, |backend| Ok(backend.vault()?.list_favorites())).await
}

#[tauri::command]
async fn list_links(state: State<'_, AppState>, space_id: String) -> Result<Vec<LinkInfo>, String> {
    with_backend(state, move |backend| backend.vault()?.list_links(&space_id)).await
}

#[tauri::command]
async fn duplicate_note(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
) -> Result<NoteSummary, String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.duplicate_note(&space_id, &path)
    })
    .await
}

#[tauri::command]
async fn move_note(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    new_parent: Option<String>,
    index: Option<i64>,
) -> Result<NoteSummary, String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .move_note(&space_id, &path, new_parent, index)
    })
    .await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn create_group(
    state: State<'_, AppState>,
    space_id: String,
    label: String,
    color: Option<String>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    members: Vec<String>,
) -> Result<GroupMeta, String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .create_group(&space_id, &label, color, x, y, width, height, members)
    })
    .await
}

#[tauri::command]
async fn set_group_rect(
    state: State<'_, AppState>,
    space_id: String,
    group_id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .set_group_rect(&space_id, &group_id, x, y, width, height)
    })
    .await
}

#[tauri::command]
async fn rename_group(
    state: State<'_, AppState>,
    space_id: String,
    group_id: String,
    label: String,
) -> Result<(), String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .rename_group(&space_id, &group_id, &label)
    })
    .await
}

#[tauri::command]
async fn set_group_color(
    state: State<'_, AppState>,
    space_id: String,
    group_id: String,
    color: Option<String>,
) -> Result<(), String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .set_group_color(&space_id, &group_id, color)
    })
    .await
}

#[tauri::command]
async fn add_cards_to_group(
    state: State<'_, AppState>,
    space_id: String,
    group_id: String,
    members: Vec<String>,
) -> Result<(), String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .add_cards_to_group(&space_id, &group_id, members)
    })
    .await
}

#[tauri::command]
async fn remove_card_from_group(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
) -> Result<(), String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .remove_card_from_group(&space_id, &path)
    })
    .await
}

#[tauri::command]
async fn delete_group(
    state: State<'_, AppState>,
    space_id: String,
    group_id: String,
) -> Result<(), String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.delete_group(&space_id, &group_id)
    })
    .await
}

#[tauri::command]
async fn get_settings(state: State<'_, AppState>) -> Result<VaultSettings, String> {
    with_backend(state, |backend| Ok(backend.vault()?.settings())).await
}

#[tauri::command]
async fn set_settings(
    state: State<'_, AppState>,
    settings: VaultSettings,
) -> Result<VaultSettings, String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.set_settings(settings)
    })
    .await
}

#[tauri::command]
async fn get_app_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    with_backend(state, |backend| Ok(backend.app_settings())).await
}

#[tauri::command]
async fn set_app_settings(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    with_backend(state, move |backend| backend.set_app_settings(settings)).await
}

#[tauri::command]
async fn set_space_icon(
    state: State<'_, AppState>,
    space_id: String,
    icon: Option<String>,
) -> Result<SpaceInfo, String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.set_space_icon(&space_id, icon)
    })
    .await
}

#[tauri::command]
async fn import_attachment(
    state: State<'_, AppState>,
    space_id: String,
    source_path: String,
    copy: bool,
) -> Result<AttachmentInfo, String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .import_attachment(&space_id, &source_path, copy)
    })
    .await
}

#[tauri::command]
async fn save_attachment_bytes(
    state: State<'_, AppState>,
    space_id: String,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<AttachmentInfo, String> {
    with_backend(state, move |backend| {
        backend
            .vault_mut()?
            .save_attachment_bytes(&space_id, &file_name, &bytes)
    })
    .await
}

#[tauri::command]
async fn cleanup_unused_attachments(
    state: State<'_, AppState>,
    space_id: String,
) -> Result<usize, String> {
    with_backend(state, move |backend| {
        backend.vault_mut()?.cleanup_unused_attachments(&space_id)
    })
    .await
}

#[tauri::command]
async fn search_vault(
    state: State<'_, AppState>,
    query: String,
    space_id: Option<String>,
) -> Result<Vec<SearchHit>, String> {
    with_backend(state, move |backend| {
        backend.vault()?.search_vault(&query, space_id.as_deref())
    })
    .await
}

#[tauri::command]
async fn notes_by_tag(
    state: State<'_, AppState>,
    tag: String,
    space_id: Option<String>,
) -> Result<Vec<SearchHit>, String> {
    with_backend(state, move |backend| {
        backend.vault()?.notes_by_tag(&tag, space_id.as_deref())
    })
    .await
}

#[tauri::command]
async fn list_tags(
    state: State<'_, AppState>,
    space_id: Option<String>,
) -> Result<Vec<TagInfo>, String> {
    with_backend(state, move |backend| {
        backend.vault()?.list_tags(space_id.as_deref())
    })
    .await
}

#[tauri::command]
async fn create_backup(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<BackupInfo, String> {
    with_backend(state, move |backend| match path {
        Some(path) => backend.vault()?.create_backup(std::path::Path::new(&path)),
        None => backend.vault()?.create_backup_default(),
    })
    .await
}

#[tauri::command]
async fn get_backup_directory(state: State<'_, AppState>) -> Result<String, String> {
    with_backend(state, |backend| {
        Ok(backend.vault()?.backup_directory().display().to_string())
    })
    .await
}

#[tauri::command]
async fn list_backups(state: State<'_, AppState>) -> Result<Vec<BackupEntry>, String> {
    with_backend(state, |backend| backend.vault()?.list_backups()).await
}

#[tauri::command]
async fn delete_backup(state: State<'_, AppState>, path: String) -> Result<(), String> {
    with_backend(state, move |backend| backend.vault()?.delete_backup(&path)).await
}

#[tauri::command]
async fn restore_backup(
    state: State<'_, AppState>,
    archive_path: String,
    target_dir: Option<String>,
) -> Result<RestoredBackup, String> {
    with_backend(state, move |backend| {
        let target = match target_dir {
            Some(dir) => std::path::PathBuf::from(dir),
            None => backend
                .vault()?
                .root()
                .parent()
                .ok_or_else(|| {
                    CoreError::InvalidInput(
                        "не удалось определить папку рядом с текущим хранилищем".into(),
                    )
                })?
                .to_path_buf(),
        };
        treenote_core::backup::restore_backup(std::path::Path::new(&archive_path), &target)
    })
    .await
}

/// Открывает папку или файл в системном файловом менеджере единообразно для всех кнопок.
fn open_in_file_manager_blocking(path: &Path, create_dir: bool) -> Result<(), String> {
    if create_dir && !path.exists() {
        std::fs::create_dir_all(path)
            .map_err(|e| format!("не удалось создать папку {}: {e}", path.display()))?;
    }
    if !path.exists() {
        return Err(format!("путь не найден: {}", path.display()));
    }
    #[cfg(target_os = "linux")]
    {
        let directory = if path.is_dir() {
            path.to_path_buf()
        } else {
            path.parent().unwrap_or(path).to_path_buf()
        };
        let candidates = [
            "thunar",
            "dolphin",
            "nautilus",
            "nemo",
            "caja",
            "pcmanfm",
            "pcmanfm-qt",
        ];
        for binary in candidates {
            let mut command = std::process::Command::new(binary);
            if path.is_file() && matches!(binary, "dolphin" | "nautilus") {
                command.arg("--select").arg(path);
            } else {
                command.arg(&directory);
            }
            match command.spawn() {
                Ok(_) => return Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => {
                    return Err(format!("не удалось открыть проводник ({binary}): {error}"));
                }
            }
        }
        std::process::Command::new("xdg-open")
            .arg(&directory)
            .spawn()
            .map_err(|e| format!("не удалось открыть проводник: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        let mut command = std::process::Command::new("explorer.exe");
        if path.is_file() {
            command.arg(format!("/select,{}", path.display()));
        } else {
            command.arg(path);
        }
        command
            .spawn()
            .map_err(|e| format!("не удалось открыть проводник: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let mut command = std::process::Command::new("open");
        if path.is_file() {
            command.arg("-R").arg(path);
        } else {
            command.arg(path);
        }
        command
            .spawn()
            .map_err(|e| format!("не удалось открыть Finder: {e}"))?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    Err("открытие проводника не поддерживается на этой платформе".to_string())
}

/// Открывает внешнюю ссылку в браузере пользователя.
///
/// На Linux сначала используется настроенная пользователем переменная `BROWSER`
/// (например, скрипт выбора браузера с профилем), затем `xdg-open`. Это сохраняет
/// привычный браузер и его профиль/учётную запись.
fn open_external_url_blocking(url: &str) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://") || url.starts_with("mailto:")) {
        return Err("поддерживаются только http(s)- и mailto-ссылки".to_string());
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(browser) = std::env::var("BROWSER") {
            if !browser.trim().is_empty() {
                match std::process::Command::new("sh")
                    .arg("-c")
                    .arg("exec $BROWSER \"$1\"")
                    .arg("sh")
                    .arg(url)
                    .spawn()
                {
                    Ok(_) => return Ok(()),
                    Err(_) => {
                        // Если команда из BROWSER недоступна, пробуем системный xdg-open.
                    }
                }
            }
        }
        std::process::Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("не удалось открыть ссылку: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", url])
            .spawn()
            .map_err(|e| format!("не удалось открыть ссылку: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("не удалось открыть ссылку: {e}"))?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    Err("открытие ссылок не поддерживается на этой платформе".to_string())
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    run_blocking(move || open_external_url_blocking(&url).map_err(CoreError::InvalidInput)).await
}

#[tauri::command]
async fn open_in_file_manager(path: String, create: Option<bool>) -> Result<(), String> {
    run_blocking(move || {
        open_in_file_manager_blocking(Path::new(&path), create.unwrap_or(false))
            .map_err(CoreError::InvalidInput)
    })
    .await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let backend = Backend::new(config_dir)?;
            let initial_root = backend.active_root();
            let backend = Arc::new(Mutex::new(backend));
            app.manage(AppState {
                backend: backend.clone(),
                watcher_stop: Mutex::new(None),
            });
            if let Some(root) = initial_root {
                let state = app.state::<AppState>();
                restart_watcher(app.handle().clone(), &state, root);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            core_version,
            suggested_vault_path,
            vault_status,
            open_vault,
            list_spaces,
            create_space,
            rename_space,
            delete_space,
            list_notes,
            create_note,
            get_note,
            save_note,
            rename_note,
            delete_note,
            list_trash,
            restore_trash,
            empty_trash,
            get_ui_state,
            set_ui_state,
            list_groups,
            set_note_color,
            set_note_collapsed,
            set_note_expanded,
            set_note_size,
            set_note_positions,
            unpin_note,
            set_note_pinned,
            reset_unpinned_layout,
            reset_layout,
            toggle_favorite,
            list_favorites,
            list_links,
            duplicate_note,
            move_note,
            create_group,
            set_group_rect,
            rename_group,
            set_group_color,
            add_cards_to_group,
            remove_card_from_group,
            delete_group,
            get_settings,
            set_settings,
            set_space_icon,
            get_app_settings,
            set_app_settings,
            create_backup,
            restore_backup,
            get_backup_directory,
            list_backups,
            delete_backup,
            open_in_file_manager,
            open_external_url,
            import_attachment,
            save_attachment_bytes,
            cleanup_unused_attachments,
            search_vault,
            notes_by_tag,
            list_tags
        ])
        .run(tauri::generate_context!())
        .expect("не удалось запустить TreeNote");
}
