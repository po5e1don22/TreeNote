use std::fs;
use std::path::Path;

use treenote_core::error::CoreError;
use treenote_core::model::{CardPosition, TabState, UiState};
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

    let ui = |space: Option<String>, note: Option<String>| UiState {
        active_space_id: space,
        active_note_path: note,
        ..UiState::default()
    };

    let saved = vault
        .set_ui_state(ui(Some(space.id.clone()), Some(note.path.clone())))
        .unwrap();
    assert_eq!(saved.active_note_path.as_deref(), Some("Заметка.md"));
    assert!(dir.path().join(".treenote/ui.json").is_file());

    // Несуществующая заметка сбрасывается, пространство остаётся.
    let sanitized = vault
        .set_ui_state(ui(Some(space.id.clone()), Some("Нет такой.md".into())))
        .unwrap();
    assert_eq!(
        sanitized.active_space_id.as_deref(),
        Some(space.id.as_str())
    );
    assert_eq!(sanitized.active_note_path, None);

    // Несуществующее пространство сбрасывает всё.
    let cleared = vault
        .set_ui_state(ui(Some("нет-такого".into()), Some(note.path.clone())))
        .unwrap();
    assert_eq!(cleared, UiState::default());

    vault
        .set_ui_state(ui(Some(space.id.clone()), Some(note.path.clone())))
        .unwrap();
    drop(vault);
    let reopened = open_vault(dir.path());
    assert_eq!(
        reopened.ui_state(),
        UiState {
            active_space_id: Some(space.id),
            active_note_path: Some("Заметка.md".into()),
            ..UiState::default()
        }
    );
}

#[test]
fn layout_metadata_groups_favorites_and_links_work() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());
    let space = vault.create_space("Inbox").unwrap();
    let a = vault.create_note(&space.id, "Альфа", None).unwrap();
    let b = vault.create_note(&space.id, "Бета", None).unwrap();
    let c = vault
        .create_note(&space.id, "Гамма", Some(a.path.clone()))
        .unwrap();

    // Цвета: ключи палитры, None сбрасывает; мусор отклоняется.
    vault
        .set_note_color(&space.id, &a.path, Some("amber".into()))
        .unwrap();
    assert!(vault
        .set_note_color(&space.id, &a.path, Some("neon".into()))
        .is_err());
    vault.set_note_color(&space.id, &a.path, None).unwrap();

    // Свёрнутость, развёрнутость, размеры и позиции.
    vault.set_note_collapsed(&space.id, &c.path, true).unwrap();
    vault.set_note_expanded(&space.id, &b.path, true).unwrap();
    vault
        .set_note_size(&space.id, &b.path, Some(420.0), Some(360.0))
        .unwrap();
    assert!(vault
        .set_note_size(&space.id, &b.path, Some(f64::NAN), None)
        .is_err());
    vault
        .set_note_positions(
            &space.id,
            vec![
                CardPosition {
                    path: a.path.clone(),
                    x: 10.0,
                    y: 20.0,
                },
                CardPosition {
                    path: b.path.clone(),
                    x: 300.0,
                    y: -40.0,
                },
            ],
        )
        .unwrap();
    assert!(vault
        .set_note_positions(
            &space.id,
            vec![CardPosition {
                path: "нет.md".into(),
                x: 0.0,
                y: 0.0
            }]
        )
        .is_err());

    // Свёрнутая карточка сохраняет пользовательские размеры для следующего разворачивания.
    vault.set_note_expanded(&space.id, &b.path, false).unwrap();

    let notes = vault.list_notes(&space.id).unwrap();
    let alpha = notes.iter().find(|n| n.path == a.path).unwrap();
    assert_eq!((alpha.x, alpha.y), (Some(10.0), Some(20.0)));
    assert_eq!(alpha.color, None);
    let beta = notes.iter().find(|n| n.path == b.path).unwrap();
    assert!(!beta.expanded);
    assert_eq!((beta.width, beta.height), (Some(420.0), Some(360.0)));
    assert_eq!((beta.x, beta.y), (Some(300.0), Some(-40.0)));
    let gamma = notes.iter().find(|n| n.path == c.path).unwrap();
    assert!(gamma.collapsed);

    // Группы: создание, состав, переименование, цвет, размер, удаление.
    let group = vault
        .create_group(
            &space.id,
            "  Важное  ",
            Some("blue".into()),
            0.0,
            0.0,
            400.0,
            300.0,
            vec![a.path.clone(), b.path.clone()],
        )
        .unwrap();
    assert_eq!(group.label, "Важное");
    vault
        .set_group_rect(&space.id, &group.id, 10.0, 10.0, 500.0, 320.0)
        .unwrap();
    vault.rename_group(&space.id, &group.id, "Срочное").unwrap();
    vault
        .set_group_color(&space.id, &group.id, Some("red".into()))
        .unwrap();
    vault
        .add_cards_to_group(&space.id, &group.id, vec![c.path.clone()])
        .unwrap();
    vault.remove_card_from_group(&space.id, &c.path).unwrap();

    let groups = vault.list_groups(&space.id).unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].label, "Срочное");
    assert_eq!(groups[0].color.as_deref(), Some("red"));
    assert_eq!((groups[0].x, groups[0].width), (10.0, 500.0));
    let members: Vec<Option<String>> = vault
        .list_notes(&space.id)
        .unwrap()
        .into_iter()
        .map(|n| n.group_id)
        .collect();
    assert_eq!(members.iter().filter(|m| m.is_some()).count(), 2);

    // Удаление группы не трогает карточки.
    vault.delete_group(&space.id, &group.id).unwrap();
    assert!(vault.list_groups(&space.id).unwrap().is_empty());
    assert!(vault
        .list_notes(&space.id)
        .unwrap()
        .iter()
        .all(|n| n.group_id.is_none()));
    assert!(vault.delete_group(&space.id, &group.id).is_err());

    // Избранное.
    assert!(vault.toggle_favorite(&space.id, &a.path).unwrap());
    let favorites = vault.list_favorites();
    assert_eq!(favorites.len(), 1);
    assert_eq!(favorites[0].title, "Альфа");
    assert!(!vault.toggle_favorite(&space.id, &a.path).unwrap());
    assert!(vault.list_favorites().is_empty());

    // Вики-ссылки: разрешаются по заголовку без учёта регистра, самоссылки и неизвестные пропускаются.
    let d = vault.create_note(&space.id, "Ссылки", None).unwrap();
    let doc = vault.get_note(&space.id, &d.path).unwrap();
    vault
        .save_note(
            &space.id,
            &d.path,
            "См. [[альфа]], [[Альфа|он же]], ![[Бета]] и [[Неизвестно]] и [[Ссылки]].",
            Some(&doc.base_hash),
        )
        .unwrap();
    // Две ссылки на одну цель схлопываются в одно ребро.
    let links = vault.list_links(&space.id).unwrap();
    assert_eq!(links.len(), 2);
    assert!(links.iter().any(|l| l.target == a.path && !l.embedded));
    assert!(links.iter().any(|l| l.target == b.path && l.embedded));
    assert!(links.iter().all(|l| l.source == d.path));

    // Явное закрепление сохраняет позицию, открепление сбрасывает только её.
    vault
        .set_note_pinned(&space.id, &b.path, true, Some(300.0), Some(200.0))
        .unwrap();
    assert!(
        vault
            .list_notes(&space.id)
            .unwrap()
            .iter()
            .find(|n| n.path == b.path)
            .unwrap()
            .pinned
    );
    vault.reset_unpinned_layout(&space.id).unwrap();
    let after_reset = vault.list_notes(&space.id).unwrap();
    assert!(after_reset
        .iter()
        .find(|n| n.path == a.path)
        .unwrap()
        .x
        .is_none());
    assert_eq!(
        after_reset.iter().find(|n| n.path == b.path).unwrap().x,
        Some(300.0)
    );
    vault.unpin_note(&space.id, &b.path).unwrap();
    vault
        .set_note_positions(
            &space.id,
            vec![CardPosition {
                path: b.path.clone(),
                x: 40.0,
                y: 50.0,
            }],
        )
        .unwrap();
    vault
        .set_note_positions(
            &space.id,
            vec![CardPosition {
                path: a.path.clone(),
                x: 10.0,
                y: 20.0,
            }],
        )
        .unwrap();
    vault.unpin_note(&space.id, &a.path).unwrap();
    let after_unpin = vault.list_notes(&space.id).unwrap();
    assert!(after_unpin
        .iter()
        .find(|n| n.path == a.path)
        .unwrap()
        .x
        .is_none());
    assert!(after_unpin
        .iter()
        .find(|n| n.path == b.path)
        .unwrap()
        .x
        .is_some());

    // Авто-раскладка очищает ручные позиции, но не трогает размеры и группы.
    vault.reset_layout(&space.id).unwrap();
    assert!(vault
        .list_notes(&space.id)
        .unwrap()
        .iter()
        .all(|n| n.x.is_none() && n.y.is_none()));
}

#[test]
fn duplicate_and_move_note_keep_tree_consistent() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());
    let space = vault.create_space("Inbox").unwrap();
    let root_a = vault.create_note(&space.id, "Корень А", None).unwrap();
    let root_b = vault.create_note(&space.id, "Корень Б", None).unwrap();
    let child = vault
        .create_note(&space.id, "Ребёнок", Some(root_a.path.clone()))
        .unwrap();
    let grandchild = vault
        .create_note(&space.id, "Внук", Some(child.path.clone()))
        .unwrap();

    // Дубликат встаёт сразу после оригинала и копирует содержимое.
    let doc = vault.get_note(&space.id, &root_a.path).unwrap();
    vault
        .save_note(
            &space.id,
            &root_a.path,
            "текст для копии",
            Some(&doc.base_hash),
        )
        .unwrap();
    let copy = vault.duplicate_note(&space.id, &root_a.path).unwrap();
    assert_eq!(copy.title, "Корень А (копия)");
    assert_eq!(copy.parent, None);
    assert_eq!(
        vault.get_note(&space.id, &copy.path).unwrap().content,
        "текст для копии"
    );
    let notes = vault.list_notes(&space.id).unwrap();
    let root_order = |path: &str| notes.iter().find(|n| n.path == path).unwrap().order;
    assert!(root_order(&copy.path) > root_order(&root_a.path));
    assert!(root_order(&copy.path) < root_order(&root_b.path));
    assert_eq!(copy.x, None);

    // Перемещение: нельзя внутрь собственного поддерева или к самому себе.
    assert!(vault
        .move_note(&space.id, &root_a.path, Some(grandchild.path.clone()), None)
        .is_err());
    assert!(vault
        .move_note(&space.id, &root_a.path, Some(root_a.path.clone()), None)
        .is_err());
    assert!(vault
        .move_note(&space.id, &root_a.path, Some("нет.md".into()), None)
        .is_err());

    // Перемещение ребёнка в корень и смена порядка среди соседей.
    vault
        .move_note(&space.id, &child.path, None, Some(0))
        .unwrap();
    let notes = vault.list_notes(&space.id).unwrap();
    let child_meta = notes.iter().find(|n| n.path == child.path).unwrap();
    assert_eq!(child_meta.parent, None);
    assert_eq!(child_meta.order, 0);
    // Внук остался под своим родителем.
    let grandchild_meta = notes.iter().find(|n| n.path == grandchild.path).unwrap();
    assert_eq!(grandchild_meta.parent.as_deref(), Some(child.path.as_str()));

    // Перемещение в конец списка корня.
    vault
        .move_note(&space.id, &root_a.path, None, None)
        .unwrap();
    let notes = vault.list_notes(&space.id).unwrap();
    let root_orders: Vec<i64> = {
        let mut roots: Vec<&treenote_core::model::NoteSummary> =
            notes.iter().filter(|n| n.parent.is_none()).collect();
        roots.sort_by_key(|n| n.order);
        roots.iter().map(|n| n.order).collect()
    };
    assert_eq!(root_orders, vec![0, 1, 2, 3]);
}

#[test]
fn tabs_in_ui_state_are_validated_and_updated_on_rename_and_delete() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());
    let space = vault.create_space("Inbox").unwrap();
    let other = vault.create_space("Работа").unwrap();
    let note = vault.create_note(&space.id, "Заметка", None).unwrap();

    let tabs = vec![
        TabState {
            id: "t1".into(),
            kind: "space".into(),
            space_id: space.id.clone(),
            note_path: None,
        },
        TabState {
            id: "t2".into(),
            kind: "note".into(),
            space_id: space.id.clone(),
            note_path: Some(note.path.clone()),
        },
        TabState {
            id: "t3".into(),
            kind: "note".into(),
            space_id: space.id.clone(),
            note_path: Some("Нет.md".into()),
        },
        TabState {
            id: "t4".into(),
            kind: "space".into(),
            space_id: "нет-пространства".into(),
            note_path: None,
        },
        TabState {
            id: "t1".into(),
            kind: "note".into(),
            space_id: other.id.clone(),
            note_path: None,
        },
    ];
    let saved = vault
        .set_ui_state(UiState {
            tabs,
            active_tab_id: Some("t2".into()),
            ..UiState::default()
        })
        .unwrap();
    assert_eq!(saved.tabs.len(), 2);
    assert_eq!(saved.active_tab_id.as_deref(), Some("t2"));

    // Переименование заметки обновляет путь во вкладке.
    vault
        .rename_note(&space.id, &note.path, "Новое имя")
        .unwrap();
    let state = vault.ui_state();
    let note_tab = state.tabs.iter().find(|t| t.id == "t2").unwrap();
    assert_eq!(note_tab.note_path.as_deref(), Some("Новое имя.md"));

    // Удаление заметки закрывает её вкладку, активной становится оставшаяся.
    vault.delete_note(&space.id, "Новое имя.md").unwrap();
    let state = vault.ui_state();
    assert_eq!(state.tabs.len(), 1);
    assert_eq!(state.tabs[0].id, "t1");
    assert_eq!(state.active_tab_id.as_deref(), Some("t1"));

    // Удаление пространства закрывает все его вкладки.
    vault.delete_space(&space.id).unwrap();
    let state = vault.ui_state();
    assert!(state.tabs.is_empty());
    assert_eq!(state.active_tab_id, None);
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

#[test]
fn settings_and_space_icons_are_validated_and_persisted() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());
    let space = vault.create_space("Inbox").unwrap();
    assert_eq!(space.icon, None);

    // Иконка пространства: установка, сохранение, сброс, валидация.
    let updated = vault
        .set_space_icon(&space.id, Some("  star  ".into()))
        .unwrap();
    assert_eq!(updated.icon.as_deref(), Some("star"));
    assert_eq!(vault.list_spaces()[0].icon.as_deref(), Some("star"));
    assert!(vault
        .set_space_icon(&space.id, Some("x".repeat(40)))
        .is_err());
    let cleared = vault.set_space_icon(&space.id, Some("   ".into())).unwrap();
    assert_eq!(cleared.icon, None);
    vault
        .set_space_icon(&space.id, Some("book-open".into()))
        .unwrap();

    // Настройки по умолчанию.
    let defaults = vault.settings();
    assert_eq!(defaults.appearance.palette, "primary");
    assert_eq!(defaults.appearance.editor_font_size, 15.0);
    assert!(defaults.appearance.colored_formatting);
    assert_eq!(defaults.appearance.heading_font, "sans");

    // Некорректные значения приводятся к допустимым.
    let mut settings = defaults.clone();
    settings.appearance.palette = "neon".into();
    settings.appearance.editor_font_size = 999.0;
    settings.appearance.heading_font = "comic".into();
    settings.appearance.colored_formatting = false;
    settings.appearance.sidebar_collapsed = true;
    let saved = vault.set_settings(settings).unwrap();
    assert_eq!(saved.appearance.palette, "primary");
    assert_eq!(saved.appearance.editor_font_size, 28.0);
    assert_eq!(saved.appearance.heading_font, "sans");
    assert!(!saved.appearance.colored_formatting);
    assert!(saved.appearance.sidebar_collapsed);
    assert_eq!(defaults.editor.autosave_delay_ms, 700);
    assert_eq!(defaults.editor.default_mode, "edit");
    assert_eq!(defaults.files.attachment_mode, "ask");
    assert!(defaults.files.deduplicate_attachments);
    let mut edited = saved.clone();
    edited.editor.autosave_delay_ms = 10_000;
    edited.editor.default_mode = "weird".into();
    edited.files.attachment_mode = "teleport".into();
    let normalized = vault.set_settings(edited).unwrap();
    assert_eq!(normalized.editor.autosave_delay_ms, 5000);
    assert_eq!(normalized.editor.default_mode, "edit");
    assert_eq!(normalized.files.attachment_mode, "ask");

    let mut midnight = saved.clone();
    midnight.appearance.palette = "midnight".into();
    midnight.appearance.editor_font_size = 22.0;
    midnight.appearance.heading_font = "serif".into();
    midnight.appearance.palette = "forest".into();
    midnight.files.attachment_mode = "copy".into();
    vault.set_settings(midnight.clone()).unwrap();

    // Всё сохраняется после повторного открытия.
    drop(vault);
    let reopened = open_vault(dir.path());
    assert_eq!(reopened.settings(), midnight);
    assert_eq!(reopened.list_spaces()[0].icon.as_deref(), Some("book-open"));
}

#[test]
fn attachments_copy_dedupe_link_without_copy_and_cleanup() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());
    let space = vault.create_space("Inbox").unwrap();

    let source_dir = tempfile::tempdir().unwrap();
    let source = source_dir.path().join("Картинка.png");
    fs::write(&source, b"fake-png-bytes").unwrap();
    let source_path = source.display().to_string();

    // Копирование в attachments/ с дедупликацией по SHA-256.
    let first = vault
        .import_attachment(&space.id, &source_path, true)
        .unwrap();
    assert!(first.copied);
    assert!(!first.deduplicated);
    assert_eq!(first.name, "Картинка.png");
    assert_eq!(first.path, "attachments/Картинка.png");
    assert!(first.markdown.contains("![[Картинка.png]]"));
    assert!(dir.path().join("Inbox/attachments/Картинка.png").is_file());

    let duplicate = vault
        .import_attachment(&space.id, &source_path, true)
        .unwrap();
    assert!(duplicate.deduplicated);
    assert_eq!(duplicate.name, first.name);

    // Другое содержимое с тем же именем получает суффикс.
    let other_source = source_dir.path().join("other").join("Картинка.png");
    fs::create_dir_all(other_source.parent().unwrap()).unwrap();
    fs::write(&other_source, b"different-bytes").unwrap();
    let other = vault
        .import_attachment(&space.id, &other_source.display().to_string(), true)
        .unwrap();
    assert_eq!(other.name, "Картинка-2.png");

    // Подключение без копирования не создаёт файл в attachments/.
    let linked_dir = tempfile::tempdir().unwrap();
    let linked_file = linked_dir.path().join("linked image.png");
    fs::write(&linked_file, b"linked-bytes").unwrap();
    let linked = vault
        .import_attachment(&space.id, &linked_file.display().to_string(), false)
        .unwrap();
    assert!(!linked.copied);
    assert!(!linked.deduplicated);
    assert!(linked.markdown.contains("linked%20image.png"));
    assert_eq!(
        fs::read_dir(dir.path().join("Inbox/attachments"))
            .unwrap()
            .count(),
        2
    );

    // Байты из буфера обмена сохраняются как вложение.
    let pasted = vault
        .save_attachment_bytes(&space.id, "image.png", b"clipboard-image")
        .unwrap();
    assert!(pasted.copied);
    assert_eq!(pasted.name, "image.png");

    // Очистка неиспользуемых вложений: упомянутая в заметке остаётся.
    let note = vault.create_note(&space.id, "Заметка", None).unwrap();
    vault
        .save_note(&space.id, &note.path, "Текст\n![[Картинка.png]]\n", None)
        .unwrap();
    let removed = vault.cleanup_unused_attachments(&space.id).unwrap();
    assert_eq!(removed, 2);
    assert!(dir.path().join("Inbox/attachments/Картинка.png").is_file());
    assert!(!dir.path().join("Inbox/attachments/Картинка-2.png").exists());
    assert!(!dir.path().join("Inbox/attachments/image.png").exists());
}

#[test]
fn search_finds_word_forms_titles_across_spaces_and_tags() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());
    let space_a = vault.create_space("Работа").unwrap();
    let space_b = vault.create_space("Личное").unwrap();

    let note_a = vault
        .create_note(&space_a.id, "Заметка о проекте", None)
        .unwrap();
    vault
        .save_note(
            &space_a.id,
            &note_a.path,
            "---\ntags: [работа, идеи]\n---\n# Заголовок\n\nЗдесь описаны заметки и проекты. #важное\n",
            None,
        )
        .unwrap();
    let note_b = vault.create_note(&space_b.id, "Дневник", None).unwrap();
    vault
        .save_note(
            &space_b.id,
            &note_b.path,
            "Сегодня думал про заметку и новый проект. #идеи\n",
            None,
        )
        .unwrap();

    // Словоформа запроса «заметк» находит «заметки» и «заметку» в обоих пространствах.
    let hits = vault.search_vault("заметк", None).unwrap();
    let paths: Vec<&str> = hits.iter().map(|hit| hit.path.as_str()).collect();
    assert!(paths.contains(&note_a.path.as_str()));
    assert!(paths.contains(&note_b.path.as_str()));
    // Заголовочное совпадение выше по рангу.
    assert_eq!(hits[0].path, note_a.path);
    assert!(hits[0].snippet.contains("заметк"));

    // Фильтр по пространству.
    let scoped = vault.search_vault("проект", Some(&space_b.id)).unwrap();
    assert_eq!(scoped.len(), 1);
    assert_eq!(scoped[0].space_name, "Личное");

    // Нечёткий поиск по заголовку с опечаткой.
    let fuzzy = vault.search_vault("зметка", Some(&space_a.id)).unwrap();
    assert!(fuzzy
        .iter()
        .any(|hit| hit.path == note_a.path && hit.kind == "title"));

    // Теги из frontmatter и текста.
    let tags = vault.list_tags(None).unwrap();
    let tag_names: Vec<&str> = tags.iter().map(|tag| tag.tag.as_str()).collect();
    assert!(tag_names.contains(&"работа"));
    assert!(tag_names.contains(&"идеи"));
    assert!(tag_names.contains(&"важное"));

    let by_tag = vault.search_vault("#идеи", None).unwrap();
    assert_eq!(by_tag.len(), 2);
    let scoped_tag = vault.notes_by_tag("работа", Some(&space_a.id)).unwrap();
    assert_eq!(scoped_tag.len(), 1);
    assert_eq!(scoped_tag[0].path, note_a.path);
}

#[test]
fn backup_export_and_restore_round_trip_keeps_notes_attachments_and_settings() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());
    let space = vault.create_space("Работа").unwrap();
    let note = vault.create_note(&space.id, "Заметка", None).unwrap();
    vault
        .save_note(
            &space.id,
            &note.path,
            "---\ntags: [бэкап]\n---\n# Заметка\n\nТекст для копии. #тег\n",
            None,
        )
        .unwrap();
    let pasted = vault
        .save_attachment_bytes(&space.id, "file.png", b"attachment-bytes")
        .unwrap();
    assert!(pasted.copied);
    let mut settings = vault.settings();
    settings.appearance.palette = "forest".into();
    vault.set_settings(settings.clone()).unwrap();

    let backup_dir = tempfile::tempdir().unwrap();
    let archive = backup_dir.path().join("backup.zip");
    let info = vault.create_backup(&archive).unwrap();
    assert!(archive.is_file());
    assert_eq!(info.note_count, 1);
    assert_eq!(info.spaces, vec!["Работа".to_string()]);
    assert!(info.size_bytes > 0);

    let restore_parent = tempfile::tempdir().unwrap();
    let restored = treenote_core::backup::restore_backup(&archive, restore_parent.path()).unwrap();
    assert_eq!(
        restored.name,
        dir.path()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .trim_start_matches('.')
    );
    let restored_root = std::path::PathBuf::from(&restored.path);
    assert!(restored_root.join("Работа/Заметка.md").is_file());
    assert!(restored_root.join("Работа/attachments/file.png").is_file());
    assert!(!restored_root.join(".treenote/index.db").exists());
    assert!(restored_root.join(".treenote/settings.json").is_file());

    let restored_vault = open_vault(&restored_root);
    assert_eq!(restored_vault.settings(), settings);
    let restored_space = restored_vault
        .list_spaces()
        .into_iter()
        .find(|s| s.name == "Работа")
        .unwrap();
    let doc = restored_vault
        .get_note(&restored_space.id, "Заметка.md")
        .unwrap();
    assert!(doc.content.contains("Текст для копии."));

    // Повторное восстановление в ту же папку создаёт новую папку с суффиксом.
    let second = treenote_core::backup::restore_backup(&archive, restore_parent.path()).unwrap();
    assert_ne!(second.path, restored.path);

    // Папка копий по умолчанию и пользовательская папка со списком/удалением.
    let default_dir = vault.backup_directory();
    assert_eq!(
        default_dir,
        dir.path().canonicalize().unwrap().join("backups")
    );
    let custom_parent = tempfile::tempdir().unwrap();
    let custom_dir = custom_parent.path().join("My backups");
    let mut with_dir = vault.settings();
    with_dir.backup.directory = Some(format!("  {}  ", custom_dir.display()));
    vault.set_settings(with_dir).unwrap();
    assert_eq!(
        vault.settings().backup.directory.as_deref(),
        Some(custom_dir.display().to_string().as_str())
    );

    let created = vault.create_backup_default().unwrap();
    assert!(custom_dir.is_dir());
    assert!(created
        .path
        .starts_with(custom_dir.display().to_string().as_str()));
    let list = vault.list_backups().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].note_count, Some(1));
    assert_eq!(
        list[0].vault_name.as_deref(),
        Some(dir.path().file_name().unwrap().to_string_lossy().as_ref())
    );

    // Нельзя удалить файл вне папки копий.
    let outside = custom_parent.path().join("outside.zip");
    fs::write(&outside, b"not a backup").unwrap();
    assert!(vault.delete_backup(&outside.display().to_string()).is_err());
    vault.delete_backup(&created.path).unwrap();
    assert!(vault.list_backups().unwrap().is_empty());

    // Пустая строка сбрасывает папку к значению по умолчанию.
    let mut cleared = vault.settings();
    cleared.backup.directory = Some("   ".into());
    vault.set_settings(cleared).unwrap();
    assert_eq!(vault.settings().backup.directory, None);

    // Копия по умолчанию лежит в <хранилище>/backups и эта папка не считается пространством.
    let default_copy = vault.create_backup_default().unwrap();
    assert!(std::path::Path::new(&default_copy.path)
        .starts_with(dir.path().canonicalize().unwrap().join("backups")));
    drop(vault);
    let reopened_after_backup = open_vault(dir.path());
    let space_names: Vec<String> = reopened_after_backup
        .list_spaces()
        .into_iter()
        .map(|space| space.name)
        .collect();
    assert_eq!(space_names, vec!["Работа".to_string()]);
}

#[test]
fn move_note_clears_unpinned_positions_but_keeps_pinned_in_subtree() {
    let dir = tempfile::tempdir().unwrap();
    let mut vault = open_vault(dir.path());
    let space = vault.create_space("Inbox").unwrap();
    let parent = vault.create_note(&space.id, "Родитель", None).unwrap();
    let child = vault
        .create_note(&space.id, "Ребёнок", Some(parent.path.clone()))
        .unwrap();
    let grandchild = vault
        .create_note(&space.id, "Внук", Some(child.path.clone()))
        .unwrap();
    let new_parent = vault
        .create_note(&space.id, "Новый родитель", None)
        .unwrap();

    vault
        .set_note_pinned(&space.id, &parent.path, true, Some(500.0), Some(400.0))
        .unwrap();
    vault
        .set_note_positions(
            &space.id,
            vec![
                CardPosition {
                    path: child.path.clone(),
                    x: 700.0,
                    y: 300.0,
                },
                CardPosition {
                    path: grandchild.path.clone(),
                    x: 900.0,
                    y: 200.0,
                },
            ],
        )
        .unwrap();
    vault
        .set_note_pinned(&space.id, &grandchild.path, true, Some(900.0), Some(200.0))
        .unwrap();

    vault
        .move_note(&space.id, &parent.path, Some(new_parent.path.clone()), None)
        .unwrap();
    let notes = vault.list_notes(&space.id).unwrap();
    let moved = notes.iter().find(|n| n.path == parent.path).unwrap();
    assert_eq!(moved.parent.as_deref(), Some(new_parent.path.as_str()));
    assert!(moved.pinned);
    assert_eq!((moved.x, moved.y), (Some(500.0), Some(400.0)));
    let moved_child = notes.iter().find(|n| n.path == child.path).unwrap();
    assert_eq!((moved_child.x, moved_child.y), (None, None));
    let moved_grandchild = notes.iter().find(|n| n.path == grandchild.path).unwrap();
    assert_eq!(
        (moved_grandchild.x, moved_grandchild.y),
        (Some(900.0), Some(200.0))
    );
}
