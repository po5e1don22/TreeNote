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
            set_ui_state
        ])
        .run(tauri::generate_context!())
        .expect("не удалось запустить TreeNote");
}
