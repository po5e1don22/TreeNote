use std::fs;
use std::path::Path;

use treenote_core::error::CoreError;
use treenote_core::model::UiState;
use treenote_core::Vault;

fn open_vault(dir: &Path) -> Vault {
    Vault::open(dir).unwrap()
}

#[test]
fn open_creates_service_files_and_discovers_folders_as_spaces() {
    let dir = tempfile::tempdir().unwrap();
    let work = dir.path().join("Работа");
    fs::create_dir_all(&work).unwrap();
    fs::write(work.join("План.md"), "# План\nТекст с **жирным**").unwrap();
    fs::create_dir_all(dir.path().join(".скрытая")).unwrap();
    fs::write(dir.path().join("заметка-в-корне.md"), "не пространство").unwrap();

    let vault = open_vault(dir.path());
    let spaces = vault.list_spaces();
    assert_eq!(spaces.len(), 1);
    assert_eq!(spaces[0].name, "Работа");
    assert_eq!(spaces[0].note_count, 1);

    let notes = vault.list_notes(&spaces[0].id).unwrap();
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].title, "План");
    assert_eq!(notes[0].path, "План.md");
    assert!(notes[0].excerpt.contains("План Текст с жирным"));

    // Файл заметки не изменился.
    assert_eq!(
        fs::read_to_string(work.join("План.md")).unwrap(),
        "# План\nТекст с **жирным**"
    );

    // Служебные файлы на месте.
    assert!(dir.path().join(".treenote/vault.json").is_file());
    assert!(dir.path().join(".treenote/index.db").is_file());
    let space_meta = dir
        .path()
        .join(".treenote/spaces")
        .join(format!("{}.json", spaces[0].id));
    assert!(space_meta.is_file());

    // Повторное открытие сохраняет идентификаторы.
    let vault_id = vault.info().id;
    drop(vault);
    let reopened = open_vault(dir.path());
    assert_eq!(reopened.info().id, vault_id);
    assert_eq!(reopened.list_spaces()[0].id, spaces[0].id);
    assert_eq!(reopened.list_spaces()[0].name, "Работа");
}

#[test]
fn spaces_can_be_created_renamed_and_deleted_to_trash() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());

    let work = vault.create_space("Работа").unwrap();
    let duplicate = vault.create_space("работа").unwrap();
    assert_eq!(duplicate.name, "работа (2)");
    assert!(dir.path().join("Работа").is_dir());
    assert!(dir.path().join("работа (2)").is_dir());

    let odd = vault.create_space("Плохое/имя: с*символами").unwrap();
    assert_eq!(odd.name, "Плохое имя с символами");

    let note = vault.create_note(&work.id, "План", None).unwrap();
    let doc = vault.get_note(&work.id, &note.path).unwrap();
    vault
        .save_note(&work.id, &note.path, "# План\nТекст", Some(&doc.base_hash))
        .unwrap();

    // Переименование пространства переносит папку и сохраняет заметки.
    let renamed = vault.rename_space(&work.id, "Дела").unwrap();
    assert_eq!(renamed.name, "Дела");
    assert!(!dir.path().join("Работа").exists());
    assert!(dir.path().join("Дела").join("План.md").is_file());
    let doc = vault.get_note(&work.id, "План.md").unwrap();
    assert_eq!(doc.content, "# План\nТекст");

    // Удаление в корзину.
    let deleted = vault.delete_space(&work.id).unwrap();
    assert_eq!(deleted.deleted_count, 1);
    assert!(!dir.path().join("Дела").exists());
    assert_eq!(vault.list_spaces().len(), 2);
    let trash = vault.list_trash().unwrap();
    assert_eq!(trash.len(), 1);
    assert_eq!(trash[0].kind, "space");
    assert_eq!(trash[0].label, "Дела");
    assert_eq!(trash[0].count, 1);

    // Восстановление возвращает пространство с тем же id и содержимым.
    let restored = vault.restore_trash(&deleted.entry_id).unwrap();
    assert_eq!(restored.space_id.as_deref(), Some(work.id.as_str()));
    assert_eq!(restored.space_name.as_deref(), Some("Дела"));
    assert_eq!(restored.restored, 1);
    assert!(vault.list_trash().unwrap().is_empty());
    let doc = vault.get_note(&work.id, "План.md").unwrap();
    assert_eq!(doc.content, "# План\nТекст");

    // Очистка корзины удаляет записи безвозвратно.
    let deleted_again = vault.delete_space(&work.id).unwrap();
    assert_eq!(vault.list_trash().unwrap().len(), 1);
    vault.empty_trash().unwrap();
    assert!(vault.list_trash().unwrap().is_empty());
    assert!(!dir
        .path()
        .join(".treenote/trash")
        .join(&deleted_again.entry_id)
        .exists());
}

#[test]
fn notes_crud_sanitizes_names_and_preserves_frontmatter() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());
    let space = vault.create_space("Inbox").unwrap();

    let first = vault.create_note(&space.id, "Моя заметка", None).unwrap();
    assert_eq!(first.path, "Моя заметка.md");
    assert_eq!(first.title, "Моя заметка");
    let second = vault.create_note(&space.id, "Моя заметка", None).unwrap();
    assert_eq!(second.path, "Моя заметка (2).md");

    let child = vault
        .create_note(&space.id, "Что/как?", Some("Моя заметка.md".into()))
        .unwrap();
    assert_eq!(child.path, "Что как.md");
    assert_eq!(child.parent.as_deref(), Some("Моя заметка.md"));
    assert!(dir.path().join("Inbox").join("Что как.md").is_file());

    let content = "---\ntags: [идеи, работа]\naliases: [Мысль]\ncustom: 42\n---\n\n# Заголовок\nТекст с **жирным**.\n";
    let doc = vault.get_note(&space.id, &child.path).unwrap();
    let saved = vault
        .save_note(&space.id, &child.path, content, Some(&doc.base_hash))
        .unwrap();
    assert!(saved.conflict_path.is_none());
    assert!(saved.note.excerpt.contains("Заголовок Текст с жирным"));
    assert_eq!(saved.base_hash.len(), 64);

    // Содержимое и frontmatter сохранены в файле без изменений.
    assert_eq!(
        fs::read_to_string(dir.path().join("Inbox").join("Что как.md")).unwrap(),
        content
    );

    // Повторное открытие хранилища сохраняет всё.
    drop(vault);
    let mut vault = open_vault(dir.path());
    let doc = vault.get_note(&space.id, "Что как.md").unwrap();
    assert_eq!(doc.content, content);
    assert_eq!(doc.title, "Что как");
    let notes = vault.list_notes(&space.id).unwrap();
    let child_summary = notes.iter().find(|n| n.path == "Что как.md").unwrap();
    assert_eq!(child_summary.parent.as_deref(), Some("Моя заметка.md"));

    // Удаление родителя забирает поддерево в корзину; одноимённая соседка остаётся.
    let deleted = vault.delete_note(&space.id, "Моя заметка.md").unwrap();
    assert_eq!(deleted.deleted_count, 2);
    let remaining = vault.list_notes(&space.id).unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].path, "Моя заметка (2).md");
    assert!(!dir.path().join("Inbox").join("Моя заметка.md").exists());
    assert!(!dir.path().join("Inbox").join("Что как.md").exists());
    assert!(dir.path().join("Inbox").join("Моя заметка (2).md").exists());

    // Восстановление возвращает оба файла и связь родитель → потомок.
    let restored = vault.restore_trash(&deleted.entry_id).unwrap();
    assert_eq!(restored.restored, 2);
    let notes = vault.list_notes(&space.id).unwrap();
    assert_eq!(notes.len(), 3);
    let child_summary = notes.iter().find(|n| n.path == "Что как.md").unwrap();
    assert_eq!(child_summary.parent.as_deref(), Some("Моя заметка.md"));
    let doc = vault.get_note(&space.id, "Что как.md").unwrap();
    assert_eq!(doc.content, content);
    assert!(vault.list_trash().unwrap().is_empty());
}

#[test]
fn save_conflict_creates_conflict_copy_and_keeps_both_versions() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());
    let space = vault.create_space("Inbox").unwrap();
    let note = vault.create_note(&space.id, "Черновик", None).unwrap();
    let doc = vault.get_note(&space.id, &note.path).unwrap();

    // Кто-то изменил файл на диске, пока редактор держал старую версию.
    let full = dir.path().join("Inbox").join("Черновик.md");
    fs::write(&full, "внешняя версия").unwrap();

    let saved = vault
        .save_note(
            &space.id,
            &note.path,
            "версия редактора",
            Some(&doc.base_hash),
        )
        .unwrap();
    let conflict = saved.conflict_path.expect("ожидалась конфликтная копия");
    assert!(conflict.contains("конфликт"));
    assert_eq!(fs::read_to_string(&full).unwrap(), "версия редактора");
    assert_eq!(
        fs::read_to_string(dir.path().join("Inbox").join(&conflict)).unwrap(),
        "внешняя версия"
    );

    // Обе версии видны среди заметок, ни одна не потеряна.
    let notes = vault.list_notes(&space.id).unwrap();
    assert_eq!(notes.len(), 2);
    let conflict_summary = notes.iter().find(|n| n.path == conflict).unwrap();
    assert!(conflict_summary.excerpt.contains("внешняя версия"));
    let main_summary = notes.iter().find(|n| n.path == note.path).unwrap();
    assert!(main_summary.excerpt.contains("версия редактора"));

    // Обычное сохранение с актуальным хешем конфликта не создаёт.
    let again = vault
        .save_note(&space.id, &note.path, "ещё правка", Some(&saved.base_hash))
        .unwrap();
    assert!(again.conflict_path.is_none());
    assert_eq!(vault.list_notes(&space.id).unwrap().len(), 2);
}

#[test]
fn rename_note_renames_file_updates_children_and_wikilinks() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());
    let space = vault.create_space("Inbox").unwrap();

    let parent = vault.create_note(&space.id, "Идеи", None).unwrap();
    let child = vault
        .create_note(&space.id, "Дочерняя", Some(parent.path.clone()))
        .unwrap();
    let links = vault.create_note(&space.id, "Ссылки", None).unwrap();
    let links_content =
        "См. [[Идеи]], [[идеи|мысли]], [[Идеи#Цели|цели]] и ![[Идеи]].\n`[[Идеи]]` не менять.\n";
    let links_doc = vault.get_note(&space.id, &links.path).unwrap();
    vault
        .save_note(
            &space.id,
            &links.path,
            links_content,
            Some(&links_doc.base_hash),
        )
        .unwrap();

    let result = vault
        .rename_note(&space.id, &parent.path, "Замыслы")
        .unwrap();
    assert_eq!(result.note.path, "Замыслы.md");
    assert_eq!(result.note.title, "Замыслы");
    assert_eq!(result.updated_links, 4);

    assert!(!dir.path().join("Inbox/Идеи.md").exists());
    assert!(dir.path().join("Inbox/Замыслы.md").is_file());
    let updated = fs::read_to_string(dir.path().join("Inbox/Ссылки.md")).unwrap();
    assert_eq!(
        updated,
        "См. [[Замыслы]], [[Замыслы|мысли]], [[Замыслы#Цели|цели]] и ![[Замыслы]].\n`[[Идеи]]` не менять.\n"
    );

    // Дочерняя заметка указывает на нового родителя.
    let notes = vault.list_notes(&space.id).unwrap();
    let child_summary = notes.iter().find(|n| n.path == child.path).unwrap();
    assert_eq!(child_summary.parent.as_deref(), Some("Замыслы.md"));
    assert!(notes.iter().any(|n| n.path == "Замыслы.md"));
    assert!(!notes.iter().any(|n| n.path == "Идеи.md"));

    // Конфликт имён при переименовании разрешается суффиксом.
    let collision = vault
        .rename_note(&space.id, "Замыслы.md", "Ссылки")
        .unwrap();
    assert_eq!(collision.note.path, "Ссылки (2).md");
    // Заметка «Ссылки» ссылалась на переименованную — ссылки обновились и в ней.
    assert_eq!(collision.updated_links, 4);
    let updated = fs::read_to_string(dir.path().join("Inbox/Ссылки.md")).unwrap();
    assert!(updated.contains("[[Ссылки (2)]]"));
    assert!(updated.contains("[[Ссылки (2)#Цели|цели]]"));

    // Запрещённые символы очищаются.
    let sanitized = vault
        .rename_note(&space.id, "Ссылки (2).md", "Новое/имя?")
        .unwrap();
    assert_eq!(sanitized.note.path, "Новое имя.md");
    assert!(dir.path().join("Inbox/Новое имя.md").is_file());
}

#[test]
fn external_changes_are_detected_and_reconciled() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());
    let space = vault.create_space("Inbox").unwrap();
    let first = vault.create_note(&space.id, "Первая", None).unwrap();
    let second = vault
        .create_note(&space.id, "Вторая", Some(first.path.clone()))
        .unwrap();
    vault.create_note(&space.id, "Третья", None).unwrap();
    let doc = vault.get_note(&space.id, &first.path).unwrap();
    vault
        .save_note(
            &space.id,
            &first.path,
            "# Первая\nисходный текст",
            Some(&doc.base_hash),
        )
        .unwrap();

    let inbox = dir.path().join("Inbox");
    // Внешние правки: изменили, удалили, добавили; служебные файлы не в счёт.
    fs::write(inbox.join("Первая.md"), "# Первая\nвнешнее изменение").unwrap();
    fs::remove_file(inbox.join(&second.path)).unwrap();
    fs::write(inbox.join("Новая.md"), "# Новая\nсвежий текст").unwrap();
    fs::create_dir_all(inbox.join("attachments")).unwrap();
    fs::write(inbox.join("attachments/pic.png"), [1u8, 2, 3]).unwrap();
    fs::write(inbox.join(".скрытая.md"), "игнорируется").unwrap();

    let report = vault.sync_from_disk().unwrap();
    assert!(report.changed);
    assert!(report.notes_changed >= 1);

    let notes = vault.list_notes(&space.id).unwrap();
    let paths: Vec<&str> = notes.iter().map(|n| n.path.as_str()).collect();
    assert!(paths.contains(&"Первая.md"));
    assert!(paths.contains(&"Новая.md"));
    assert!(paths.contains(&"Третья.md"));
    assert!(!paths.contains(&"Вторая.md"));
    assert!(!paths.contains(&".скрытая.md"));
    let first_summary = notes.iter().find(|n| n.path == "Первая.md").unwrap();
    assert!(first_summary.excerpt.contains("внешнее изменение"));
    let new_summary = notes.iter().find(|n| n.path == "Новая.md").unwrap();
    assert_eq!(new_summary.parent, None);

    // Повторная сверка без изменений ничего не сообщает.
    let quiet = vault.sync_from_disk().unwrap();
    assert!(!quiet.changed);
    assert_eq!(quiet.notes_changed, 0);

    // Состояние сохранилось для следующего запуска.
    drop(vault);
    let mut vault = open_vault(dir.path());
    let notes = vault.list_notes(&space.id).unwrap();
    assert_eq!(notes.len(), 3);

    // Внешнее удаление папки пространства.
    fs::remove_dir_all(&inbox).unwrap();
    let report = vault.sync_from_disk().unwrap();
    assert!(report.changed);
    assert!(report.spaces_changed);
    assert!(vault.list_spaces().is_empty());

    // Папка появилась снова — пространство обнаруживается заново.
    fs::create_dir_all(&inbox).unwrap();
    fs::write(inbox.join("Возвращение.md"), "снова здесь").unwrap();
    let report = vault.sync_from_disk().unwrap();
    assert!(report.spaces_changed);
    let spaces = vault.list_spaces();
    assert_eq!(spaces.len(), 1);
    assert_eq!(spaces[0].note_count, 1);
    assert_eq!(
        vault.list_notes(&spaces[0].id).unwrap()[0].title,
        "Возвращение"
    );
}

#[test]
fn index_is_disposable_and_service_loss_does_not_touch_notes() {
    let dir = tempfile::tempdir().unwrap();
    let content = "# Важное\nНе потерять этот текст.";
    {
        let mut vault = open_vault(dir.path());
        let space = vault.create_space("Inbox").unwrap();
        let note = vault.create_note(&space.id, "Важное", None).unwrap();
        let doc = vault.get_note(&space.id, &note.path).unwrap();
        vault
            .save_note(&space.id, &note.path, content, Some(&doc.base_hash))
            .unwrap();
    }

    // Удалили индекс — он пересобирается.
    for suffix in ["", "-wal", "-shm"] {
        let _ = fs::remove_file(dir.path().join(format!(".treenote/index.db{suffix}")));
    }
    let vault = open_vault(dir.path());
    let space = vault.list_spaces().into_iter().next().unwrap();
    let notes = vault.list_notes(&space.id).unwrap();
    assert_eq!(notes.len(), 1);
    assert!(notes[0].excerpt.contains("Не потерять этот текст"));
    assert_eq!(
        vault.get_note(&space.id, "Важное.md").unwrap().content,
        content
    );

    // Повреждённый индекс заменяется новым.
    drop(vault);
    fs::write(dir.path().join(".treenote/index.db"), "это не база данных").unwrap();
    let vault = open_vault(dir.path());
    let space = vault.list_spaces().into_iter().next().unwrap();
    assert!(vault.list_notes(&space.id).unwrap()[0]
        .excerpt
        .contains("Не потерять"));

    // Полная потеря служебной папки: заметки на месте, хранилище оживает.
    drop(vault);
    fs::remove_dir_all(dir.path().join(".treenote")).unwrap();
    let vault = open_vault(dir.path());
    let spaces = vault.list_spaces();
    assert_eq!(spaces.len(), 1);
    assert_eq!(spaces[0].name, "Inbox");
    assert_eq!(vault.list_notes(&spaces[0].id).unwrap().len(), 1);
    assert_eq!(
        fs::read_to_string(dir.path().join("Inbox/Важное.md")).unwrap(),
        content
    );
}

#[test]
fn restore_after_trash_and_name_collision_keeps_subtree_together() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());
    let space = vault.create_space("Inbox").unwrap();
    let parent = vault.create_note(&space.id, "План", None).unwrap();
    let child = vault
        .create_note(&space.id, "Шаги", Some(parent.path.clone()))
        .unwrap();
    let child_doc = vault.get_note(&space.id, &child.path).unwrap();
    vault
        .save_note(
            &space.id,
            &child.path,
            "1. Первый шаг",
            Some(&child_doc.base_hash),
        )
        .unwrap();

    let deleted = vault.delete_note(&space.id, &parent.path).unwrap();
    assert_eq!(deleted.deleted_count, 2);

    // Пока заметки в корзине, создаём новую с тем же именем.
    let replacement = vault.create_note(&space.id, "План", None).unwrap();
    assert_eq!(replacement.path, "План.md");

    let restored = vault.restore_trash(&deleted.entry_id).unwrap();
    assert_eq!(restored.restored, 2);

    let notes = vault.list_notes(&space.id).unwrap();
    assert_eq!(notes.len(), 3);
    let restored_parent = notes
        .iter()
        .find(|n| n.path == "План (2).md")
        .expect("восстановленная заметка получила свободное имя");
    assert_eq!(restored_parent.title, "План (2)");
    let restored_child = notes.iter().find(|n| n.path == "Шаги.md").unwrap();
    assert_eq!(restored_child.parent.as_deref(), Some("План (2).md"));
    assert_eq!(
        vault.get_note(&space.id, "Шаги.md").unwrap().content,
        "1. Первый шаг"
    );

    // Восстановление заметок в удалённое пространство даёт понятную ошибку.
    vault.delete_space(&space.id).unwrap();
    let Err(error) = vault.restore_trash(&deleted.entry_id) else {
        panic!("ожидалась ошибка");
    };
    assert!(matches!(error, CoreError::NotFound(_)));
}

#[test]
fn ui_state_is_validated_and_persisted() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());
    let space = vault.create_space("Inbox").unwrap();
    let note = vault.create_note(&space.id, "Заметка", None).unwrap();

    let saved = vault
        .set_ui_state(UiState {
            active_space_id: Some(space.id.clone()),
            active_note_path: Some(note.path.clone()),
        })
        .unwrap();
    assert_eq!(saved.active_note_path.as_deref(), Some("Заметка.md"));
    assert!(dir.path().join(".treenote/ui.json").is_file());

    // Несуществующая заметка сбрасывается, пространство остаётся.
    let sanitized = vault
        .set_ui_state(UiState {
            active_space_id: Some(space.id.clone()),
            active_note_path: Some("Нет такой.md".into()),
        })
        .unwrap();
    assert_eq!(
        sanitized.active_space_id.as_deref(),
        Some(space.id.as_str())
    );
    assert_eq!(sanitized.active_note_path, None);

    // Несуществующее пространство сбрасывает всё.
    let cleared = vault
        .set_ui_state(UiState {
            active_space_id: Some("нет-такого".into()),
            active_note_path: Some(note.path.clone()),
        })
        .unwrap();
    assert_eq!(cleared, UiState::default());

    vault
        .set_ui_state(UiState {
            active_space_id: Some(space.id.clone()),
            active_note_path: Some(note.path.clone()),
        })
        .unwrap();
    drop(vault);
    let reopened = open_vault(dir.path());
    assert_eq!(
        reopened.ui_state(),
        UiState {
            active_space_id: Some(space.id),
            active_note_path: Some("Заметка.md".into()),
        }
    );
}

#[test]
fn invalid_paths_and_missing_targets_are_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());
    let space = vault.create_space("Inbox").unwrap();
    let note = vault.create_note(&space.id, "Заметка", None).unwrap();

    for bad in [
        "../secret.md",
        "папка/заметка.md",
        ".скрытая.md",
        "без расширения",
    ] {
        let error = vault.save_note(&space.id, bad, "x", None).unwrap_err();
        assert!(matches!(error, CoreError::InvalidInput(_)), "путь {bad}");
    }

    let error = vault
        .create_note(&space.id, "Дочерняя", Some("Нет родителя.md".into()))
        .unwrap_err();
    assert!(matches!(error, CoreError::NotFound(_)));

    let error = vault.get_note(&space.id, "Нет такой.md").unwrap_err();
    assert!(matches!(error, CoreError::NotFound(_)));

    // Сохранение в удалённый с диска файл не пересоздаёт его молча.
    fs::remove_file(dir.path().join("Inbox").join(&note.path)).unwrap();
    let error = vault
        .save_note(&space.id, &note.path, "текст", None)
        .unwrap_err();
    assert!(matches!(error, CoreError::NotFound(_)));
}
