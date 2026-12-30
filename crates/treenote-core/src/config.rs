use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::model::AppSettings;
use crate::util::{read_text_lossy, write_atomic};

const MAX_RECENT_VAULTS: usize = 10;

/// Недавно открытое хранилище.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecentVault {
    pub path: String,
    pub name: String,
    #[serde(default)]
    pub last_opened_at: i64,
}

/// Конфигурация приложения (хранится в системной папке настроек, не в хранилище).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    #[serde(default)]
    pub last_vault_path: Option<String>,
    #[serde(default)]
    pub recent_vaults: Vec<RecentVault>,
    #[serde(default)]
    pub settings: AppSettings,
}

impl AppConfig {
    pub fn load(config_dir: &Path) -> Result<Self> {
        let path = config_dir.join("config.json");
        if !path.exists() {
            return Ok(Self::default());
        }
        let text = read_text_lossy(&path)?;
        Ok(serde_json::from_str(&text).unwrap_or_default())
    }

    pub fn save(&self, config_dir: &Path) -> Result<()> {
        let path = config_dir.join("config.json");
        let json = serde_json::to_vec_pretty(self)?;
        write_atomic(&path, &json)
    }

    /// Запоминает хранилище как последнее и добавляет его в начало списка недавних.
    pub fn remember_vault(&mut self, path: &str, name: &str, now: i64) {
        self.recent_vaults
            .retain(|vault| !same_path(&vault.path, path));
        self.recent_vaults.insert(
            0,
            RecentVault {
                path: path.to_string(),
                name: name.to_string(),
                last_opened_at: now,
            },
        );
        self.recent_vaults.truncate(MAX_RECENT_VAULTS);
        self.last_vault_path = Some(path.to_string());
    }
}

fn same_path(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembers_vaults_most_recent_first_without_duplicates() {
        let mut config = AppConfig::default();
        config.remember_vault("/tmp/a", "A", 1);
        config.remember_vault("/tmp/b", "B", 2);
        config.remember_vault("/tmp/a", "A", 3);

        let paths: Vec<&str> = config
            .recent_vaults
            .iter()
            .map(|v| v.path.as_str())
            .collect();
        assert_eq!(paths, vec!["/tmp/a", "/tmp/b"]);
        assert_eq!(config.last_vault_path.as_deref(), Some("/tmp/a"));
        assert_eq!(config.recent_vaults[0].last_opened_at, 3);
    }

    #[test]
    fn round_trips_through_disk() {
        let dir = tempfile::tempdir().unwrap();
        let mut config = AppConfig::default();
        config.remember_vault("/tmp/vault", "Хранилище", 42);
        config.save(dir.path()).unwrap();

        let loaded = AppConfig::load(dir.path()).unwrap();
        assert_eq!(loaded.recent_vaults, config.recent_vaults);
        assert_eq!(loaded.last_vault_path, config.last_vault_path);
    }

    #[test]
    fn missing_or_broken_config_falls_back_to_defaults() {
        let dir = tempfile::tempdir().unwrap();
        assert!(AppConfig::load(dir.path())
            .unwrap()
            .recent_vaults
            .is_empty());
        std::fs::write(dir.path().join("config.json"), "{не json").unwrap();
        assert!(AppConfig::load(dir.path())
            .unwrap()
            .recent_vaults
            .is_empty());
    }
}
