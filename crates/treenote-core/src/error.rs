use std::path::Path;

use thiserror::Error;

/// Ошибки ядра. В интерфейс попадают в виде человекочитаемой строки.
#[derive(Debug, Error)]
pub enum CoreError {
    #[error("не найдено: {0}")]
    NotFound(String),

    #[error("некорректное значение: {0}")]
    InvalidInput(String),

    #[error("хранилище не открыто")]
    VaultNotOpen,

    #[error("ошибка доступа к файлу {path}: {source}")]
    Io {
        path: String,
        #[source]
        source: std::io::Error,
    },

    #[error("ошибка индекса: {0}")]
    Index(String),

    #[error("ошибка служебных данных: {0}")]
    Data(String),
}

pub type Result<T> = std::result::Result<T, CoreError>;

impl CoreError {
    pub fn io(path: impl AsRef<Path>, source: std::io::Error) -> Self {
        Self::Io {
            path: path.as_ref().display().to_string(),
            source,
        }
    }
}

impl From<rusqlite::Error> for CoreError {
    fn from(value: rusqlite::Error) -> Self {
        Self::Index(value.to_string())
    }
}

impl From<serde_json::Error> for CoreError {
    fn from(value: serde_json::Error) -> Self {
        Self::Data(value.to_string())
    }
}
