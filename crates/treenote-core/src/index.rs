//! Пересобираемый SQLite-индекс хранилища (`.treenote/index.db`).
//!
//! Индекс — производные данные: его можно удалить или повредить, приложение
//! пересоберёт его из файлов. Здесь хранятся извлечённый текст, хеши файлов
//! и полнотекстовый индекс FTS5 (используется поиском на этапе 4).

use std::fs;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use crate::error::{CoreError, Result};
use crate::search::stemmed_index_text;

pub const SCHEMA_VERSION: i64 = 3;

/// Строка индекса с данными одной заметки.
#[derive(Debug, Clone)]
pub struct IndexedNote {
    pub title: String,
    pub plain_text: String,
    pub excerpt: String,
    pub markdown_preview: String,
    pub content_hash: String,
    pub size: i64,
    pub modified_at: i64,
}

pub struct Index {
    conn: Connection,
}

impl Index {
    /// Открывает индекс. Повреждённый файл индекса удаляется и создаётся заново.
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| CoreError::io(parent, e))?;
        }
        match Self::try_open(path) {
            Ok(index) => Ok(index),
            Err(_) => {
                let _ = fs::remove_file(path);
                for suffix in ["-wal", "-shm"] {
                    let _ = fs::remove_file(format!("{}{suffix}", path.display()));
                }
                Self::try_open(path)
            }
        }
    }

    fn try_open(path: &Path) -> Result<Self> {
        let conn = Connection::open(path)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let index = Self { conn };
        index.ensure_schema()?;
        Ok(index)
    }

    fn ensure_schema(&self) -> Result<()> {
        let version: i64 = self
            .conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if version != SCHEMA_VERSION {
            self.conn.execute_batch(
                "DROP TABLE IF EXISTS notes_fts;
                 DROP TABLE IF EXISTS notes;
                 DROP TABLE IF EXISTS spaces;",
            )?;
            self.conn.execute_batch(
                "CREATE TABLE spaces (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL
                 );
                 CREATE TABLE notes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    space_id TEXT NOT NULL,
                    path TEXT NOT NULL,
                    title TEXT NOT NULL,
                    plain_text TEXT NOT NULL DEFAULT '',
                    excerpt TEXT NOT NULL DEFAULT '',
                    markdown_preview TEXT NOT NULL DEFAULT '',
                    content_hash TEXT NOT NULL,
                    size INTEGER NOT NULL DEFAULT 0,
                    modified_at INTEGER NOT NULL DEFAULT 0,
                    UNIQUE(space_id, path)
                 );
                 CREATE INDEX notes_space_idx ON notes(space_id);
                 CREATE VIRTUAL TABLE notes_fts USING fts5(
                    space_id UNINDEXED,
                    path UNINDEXED,
                    title,
                    body,
                    tokenize = 'unicode61 remove_diacritics 2'
                 );",
            )?;
            self.conn
                .pragma_update(None, "user_version", SCHEMA_VERSION)?;
        }
        Ok(())
    }

    pub fn clear(&mut self) -> Result<()> {
        self.conn.execute_batch(
            "DELETE FROM notes_fts;
             DELETE FROM notes;
             DELETE FROM spaces;",
        )?;
        Ok(())
    }

    pub fn upsert_space(&mut self, id: &str, name: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO spaces(id, name) VALUES (?1, ?2)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name",
            params![id, name],
        )?;
        Ok(())
    }

    /// Удаляет пространство и все его заметки из индекса.
    pub fn delete_space(&mut self, space_id: &str) -> Result<()> {
        let tx = self.conn.transaction()?;
        let mut stmt = tx.prepare("SELECT id FROM notes WHERE space_id = ?1")?;
        let row_ids: Vec<i64> = stmt
            .query_map(params![space_id], |row| row.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        drop(stmt);
        for row_id in row_ids {
            tx.execute("DELETE FROM notes_fts WHERE rowid = ?1", params![row_id])?;
        }
        tx.execute("DELETE FROM notes WHERE space_id = ?1", params![space_id])?;
        tx.execute("DELETE FROM spaces WHERE id = ?1", params![space_id])?;
        tx.commit()?;
        Ok(())
    }

    /// Добавляет или обновляет заметку в индексе (включая FTS).
    pub fn upsert_note(&mut self, space_id: &str, path: &str, note: &IndexedNote) -> Result<()> {
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO notes(space_id, path, title, plain_text, excerpt, markdown_preview, content_hash, size, modified_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(space_id, path) DO UPDATE SET
                title = excluded.title,
                plain_text = excluded.plain_text,
                excerpt = excluded.excerpt,
                markdown_preview = excluded.markdown_preview,
                content_hash = excluded.content_hash,
                size = excluded.size,
                modified_at = excluded.modified_at",
            params![
                space_id,
                path,
                note.title,
                note.plain_text,
                note.excerpt,
                note.markdown_preview,
                note.content_hash,
                note.size,
                note.modified_at
            ],
        )?;
        let row_id: i64 = tx.query_row(
            "SELECT id FROM notes WHERE space_id = ?1 AND path = ?2",
            params![space_id, path],
            |row| row.get(0),
        )?;
        tx.execute("DELETE FROM notes_fts WHERE rowid = ?1", params![row_id])?;
        let stemmed_body = stemmed_index_text(&note.title, &note.plain_text);
        tx.execute(
            "INSERT INTO notes_fts(rowid, space_id, path, title, body) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![row_id, space_id, path, note.title, stemmed_body],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn delete_note(&mut self, space_id: &str, path: &str) -> Result<()> {
        let tx = self.conn.transaction()?;
        let row_id: Option<i64> = tx
            .query_row(
                "SELECT id FROM notes WHERE space_id = ?1 AND path = ?2",
                params![space_id, path],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(row_id) = row_id {
            tx.execute("DELETE FROM notes_fts WHERE rowid = ?1", params![row_id])?;
            tx.execute("DELETE FROM notes WHERE id = ?1", params![row_id])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn get_note(&self, space_id: &str, path: &str) -> Result<Option<IndexedNote>> {
        let note = self
            .conn
            .query_row(
                "SELECT title, plain_text, excerpt, markdown_preview, content_hash, size, modified_at
                 FROM notes WHERE space_id = ?1 AND path = ?2",
                params![space_id, path],
                |row| {
                    Ok(IndexedNote {
                        title: row.get(0)?,
                        plain_text: row.get(1)?,
                        excerpt: row.get(2)?,
                        markdown_preview: row.get(3)?,
                        content_hash: row.get(4)?,
                        size: row.get(5)?,
                        modified_at: row.get(6)?,
                    })
                },
            )
            .optional()?;
        Ok(note)
    }

    /// Полнотекстовый поиск по стеммированному FTS5-индексу.
    /// Возвращает (space_id, path, title, plain_text), отсортированные по релевантности.
    pub fn search_fts(
        &self,
        match_query: &str,
        space_id: Option<&str>,
    ) -> Result<Vec<(String, String, String, String)>> {
        if match_query.trim().is_empty() {
            return Ok(Vec::new());
        }
        let mut stmt = self.conn.prepare(
            "SELECT n.space_id, n.path, n.title, n.plain_text
             FROM notes_fts f
             JOIN notes n ON n.id = f.rowid
             WHERE notes_fts MATCH ?1
               AND (?2 IS NULL OR n.space_id = ?2)
             ORDER BY bm25(notes_fts), n.modified_at DESC
             LIMIT 100",
        )?;
        let rows = stmt.query_map(params![match_query, space_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Список всех заголовков и путей для нечёткого поиска (с опциональным фильтром).
    pub fn list_titles(
        &self,
        space_id: Option<&str>,
    ) -> Result<Vec<(String, String, String, i64)>> {
        let mut stmt = self.conn.prepare(
            "SELECT space_id, path, title, modified_at
             FROM notes
             WHERE (?1 IS NULL OR space_id = ?1)",
        )?;
        let rows = stmt.query_map(params![space_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn note_count(&self) -> Result<usize> {
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM notes", [], |row| row.get(0))?;
        Ok(count as usize)
    }
}
