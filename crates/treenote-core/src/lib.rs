//! Ядро TreeNote.
//!
//! Здесь живёт вся логика, не зависящая от окна и Tauri: работа с хранилищем
//! (обычные Markdown-файлы и служебная папка `.treenote/`), пересобираемый
//! SQLite-индекс, поиск, вложения, резервные копии и (позже) шифрование.
//!
//! Крейт тестируется без запуска приложения. Модули добавляются по мере
//! прохождения этапов дорожной карты (см. `docs/ROADMAP.md`).

pub mod backend;
pub mod backup;
pub mod config;
pub mod error;
pub mod filenames;
pub mod index;
pub mod markdown;
pub mod model;
pub mod search;
pub mod util;
pub mod vault;
pub mod watcher;

pub use backend::Backend;
pub use error::{CoreError, Result};
pub use vault::Vault;

/// Версия ядра из `Cargo.toml`.
pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_matches_package_version() {
        assert_eq!(version(), "0.2.0");
    }
}
