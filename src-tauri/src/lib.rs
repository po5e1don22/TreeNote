//! Оболочка Tauri: окно, регистрация команд и плагинов.
//! Вся бизнес-логика находится в крейте `treenote-core`.

/// Версия Rust-ядра — используется интерфейсом для проверки IPC.
#[tauri::command]
fn core_version() -> &'static str {
    treenote_core::version()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![core_version])
        .run(tauri::generate_context!())
        .expect("не удалось запустить TreeNote");
}
