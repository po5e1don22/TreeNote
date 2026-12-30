//! Состояние приложения поверх ядра: конфигурация, недавние хранилища,
//! текущее открытое хранилище. Не зависит от Tauri и тестируется отдельно.

use std::path::{Path, PathBuf};

use crate::config::AppConfig;
use crate::error::{CoreError, Result};
use crate::model::{AppSettings, RecentVaultView, SyncReport, VaultInfo, VaultStatus};
use crate::util::now_ms;
use crate::vault::Vault;

pub struct Backend {
    config_dir: PathBuf,
    config: AppConfig,
    vault: Option<Vault>,
}

impl Backend {
    /// Загружает конфигурацию и автоматически открывает последнее хранилище,
    /// если его папка ещё существует.
    pub fn new(config_dir: PathBuf) -> Result<Self> {
        let config = AppConfig::load(&config_dir)?;
        let mut backend = Self {
            config_dir,
            config,
            vault: None,
        };
        if backend.config.settings.open_last_vault {
            if let Some(last) = backend.config.last_vault_path.clone() {
                let path = PathBuf::from(&last);
                if path.is_dir() {
                    if let Ok(vault) = Vault::open(&path) {
                        backend.vault = Some(vault);
                    }
                }
            }
        }
        Ok(backend)
    }

    pub fn status(&self) -> VaultStatus {
        let recent = self
            .config
            .recent_vaults
            .iter()
            .map(|vault| RecentVaultView {
                path: vault.path.clone(),
                name: vault.name.clone(),
                last_opened_at: vault.last_opened_at,
                exists: Path::new(&vault.path).is_dir(),
            })
            .collect();
        VaultStatus {
            vault: self.vault.as_ref().map(Vault::info),
            recent,
        }
    }

    /// Открывает (или создаёт) хранилище в папке `path` и запоминает его.
    pub fn open_vault(&mut self, path: &Path) -> Result<VaultInfo> {
        let vault = Vault::open(path)?;
        let info = vault.info();
        let canonical = vault.root().display().to_string();
        self.config.remember_vault(&canonical, &info.name, now_ms());
        self.config.save(&self.config_dir)?;
        self.vault = Some(vault);
        Ok(info)
    }

    /// Путь к папке активного хранилища (для наблюдателя за файлами).
    pub fn active_root(&self) -> Option<PathBuf> {
        self.vault.as_ref().map(|vault| vault.root().to_path_buf())
    }

    /// Сверяет активное хранилище с диском (вызывается наблюдателем).
    pub fn sync_active_vault(&mut self) -> Result<SyncReport> {
        self.vault_mut()?.sync_from_disk()
    }

    /// Общие настройки приложения.
    pub fn app_settings(&self) -> AppSettings {
        self.config.settings.clone().normalized()
    }

    /// Сохраняет общие настройки приложения (валидирует значения).
    pub fn set_app_settings(&mut self, settings: AppSettings) -> Result<AppSettings> {
        let normalized = settings.normalized();
        self.config.settings = normalized.clone();
        self.config.save(&self.config_dir)?;
        Ok(normalized)
    }

    pub fn vault(&self) -> Result<&Vault> {
        self.vault.as_ref().ok_or(CoreError::VaultNotOpen)
    }

    pub fn vault_mut(&mut self) -> Result<&mut Vault> {
        self.vault.as_mut().ok_or(CoreError::VaultNotOpen)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_vault_remembers_recent_and_reopens_on_restart() {
        let config_dir = tempfile::tempdir().unwrap();
        let vault_parent = tempfile::tempdir().unwrap();
        let vault_path = vault_parent.path().join("Мои заметки");

        let mut backend = Backend::new(config_dir.path().to_path_buf()).unwrap();
        assert!(backend.status().vault.is_none());

        let info = backend.open_vault(&vault_path).unwrap();
        assert_eq!(info.name, "Мои заметки");
        assert!(vault_path.join(".treenote").join("vault.json").is_file());

        let status = backend.status();
        assert_eq!(status.recent.len(), 1);
        assert!(status.recent[0].exists);

        // «Перезапуск»: новый Backend с той же папкой конфигурации.
        let restarted = Backend::new(config_dir.path().to_path_buf()).unwrap();
        let status = restarted.status();
        assert_eq!(status.vault.unwrap().path, info.path);
        assert_eq!(status.recent.len(), 1);
    }

    #[test]
    fn app_settings_are_validated_persisted_and_control_auto_open() {
        let config_dir = tempfile::tempdir().unwrap();
        let vault_parent = tempfile::tempdir().unwrap();
        let vault_path = vault_parent.path().join("Настройки");

        let mut backend = Backend::new(config_dir.path().to_path_buf()).unwrap();
        backend.open_vault(&vault_path).unwrap();
        let defaults = backend.app_settings();
        assert!(defaults.open_last_vault);
        assert!(!defaults.use_global_appearance);
        assert_eq!(defaults.global_palette, "primary");
        assert_eq!(defaults.global_editor_font_size, 15.0);

        let updated = backend
            .set_app_settings(AppSettings {
                open_last_vault: false,
                use_global_appearance: true,
                global_palette: "forest".into(),
                global_heading_font: "serif".into(),
                global_editor_font_size: 99.0,
            })
            .unwrap();
        assert!(!updated.open_last_vault);
        assert!(updated.use_global_appearance);
        assert_eq!(updated.global_palette, "forest");
        assert_eq!(updated.global_heading_font, "serif");
        assert_eq!(updated.global_editor_font_size, 28.0);

        // С выключенным автозапуском хранилище не открывается само.
        drop(backend);
        let mut restarted = Backend::new(config_dir.path().to_path_buf()).unwrap();
        assert!(restarted.status().vault.is_none());
        let loaded = restarted.app_settings();
        assert!(loaded.use_global_appearance);
        assert_eq!(loaded.global_palette, "forest");

        // Включаем автозапуск обратно — последнее хранилище открывается.
        restarted
            .set_app_settings(AppSettings {
                open_last_vault: true,
                ..loaded
            })
            .unwrap();
        drop(restarted);
        let reopened = Backend::new(config_dir.path().to_path_buf()).unwrap();
        assert!(reopened.status().vault.is_some());
    }

    #[test]
    fn marks_missing_recent_vaults_as_unavailable() {
        let config_dir = tempfile::tempdir().unwrap();
        let vault_parent = tempfile::tempdir().unwrap();
        let vault_path = vault_parent.path().join("Временное");

        let mut backend = Backend::new(config_dir.path().to_path_buf()).unwrap();
        backend.open_vault(&vault_path).unwrap();
        // Сначала закрываем хранилище: Windows не даёт удалить папку, пока открыт индекс.
        drop(backend);
        std::fs::remove_dir_all(&vault_path).unwrap();

        let restarted = Backend::new(config_dir.path().to_path_buf()).unwrap();
        let status = restarted.status();
        assert!(status.vault.is_none());
        assert!(!status.recent[0].exists);
    }

    #[test]
    fn opening_a_file_as_vault_fails_with_clear_error() {
        let config_dir = tempfile::tempdir().unwrap();
        let file = tempfile::NamedTempFile::new().unwrap();
        let mut backend = Backend::new(config_dir.path().to_path_buf()).unwrap();
        let error = backend.open_vault(file.path()).unwrap_err();
        assert!(matches!(error, CoreError::InvalidInput(_)));
    }
}
