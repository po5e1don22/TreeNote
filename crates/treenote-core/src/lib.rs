//! Ядро TreeNote.
//!
//! Здесь живёт вся логика, не зависящая от окна и Tauri: работа с хранилищем
//! (обычные Markdown-файлы и служебная папка `.treenote/`), пересобираемый
//! SQLite-индекс, поиск, вложения, резервные копии и (позже) шифрование.
//!
//! Крейт тестируется без запуска приложения. Модули добавляются по мере
//! прохождения этапов дорожной карты (см. `docs/ROADMAP.md`).

/// Версия ядра из `Cargo.toml`.
pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_matches_package_version() {
        assert_eq!(version(), "0.1.0");
    }
}
