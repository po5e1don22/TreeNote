//! Наблюдение за файлами хранилища.
//!
//! Ядро только сообщает, что в хранилище что-то поменялось; сверку с диском
//! выполняет вызывающая сторона (в приложении — фоновый поток Tauri).

use std::path::{Component, Path};
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};

use crate::error::{CoreError, Result};

/// Активный наблюдатель за папкой хранилища. Пока объект жив, события собираются.
pub struct VaultWatcher {
    _watcher: RecommendedWatcher,
    rx: Receiver<()>,
}

impl VaultWatcher {
    pub fn start(root: &Path) -> Result<Self> {
        let (tx, rx) = mpsc::channel::<()>();
        let root_for_filter = root.to_path_buf();

        let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            let Ok(event) = res else {
                return;
            };
            let relevant = event.paths.iter().any(|path| {
                let relative = path.strip_prefix(&root_for_filter).unwrap_or(path);
                !is_service_relative(relative)
            });
            if relevant {
                let _ = tx.send(());
            }
        })
        .map_err(|e| CoreError::Data(format!("не удалось запустить наблюдение за файлами: {e}")))?;

        watcher.watch(root, RecursiveMode::Recursive).map_err(|e| {
            CoreError::Data(format!(
                "не удалось наблюдать за папкой {}: {e}",
                root.display()
            ))
        })?;

        Ok(Self {
            _watcher: watcher,
            rx,
        })
    }

    /// Ждёт события не дольше `timeout`. `false` — событий не было.
    pub fn wait(&self, timeout: Duration) -> bool {
        matches!(self.rx.recv_timeout(timeout), Ok(()))
    }

    /// Поглощает события, приходящие чаще, чем раз в `quiet` (склейка серии).
    pub fn drain(&self, quiet: Duration) {
        while self.rx.recv_timeout(quiet).is_ok() {}
    }
}

/// Служебные пути, изменения в которых не требуют сверки: `.treenote/`,
/// папки вложений, скрытые и временные файлы.
fn is_service_relative(relative: &Path) -> bool {
    relative.components().any(|component| match component {
        Component::Normal(name) => {
            let name = name.to_string_lossy();
            name == ".treenote" || name == "attachments" || name.starts_with('.')
        }
        _ => false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_changes_in_vault_but_ignores_service_files() {
        let dir = tempfile::tempdir().unwrap();
        let watcher = VaultWatcher::start(dir.path()).unwrap();

        // Служебная папка игнорируется.
        std::fs::create_dir_all(dir.path().join(".treenote")).unwrap();
        std::fs::write(dir.path().join(".treenote").join("ui.json"), "{}").unwrap();
        assert!(!watcher.wait(Duration::from_millis(300)));

        // Изменение заметки — обнаруживается.
        std::fs::write(dir.path().join("Заметка.md"), "привет").unwrap();
        assert!(watcher.wait(Duration::from_secs(3)));
    }
}
