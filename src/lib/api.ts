import { invoke } from '@tauri-apps/api/core';
import { openUrl as openExternalUrl } from '@tauri-apps/plugin-opener';

import type {
  AppSettings,
  AttachmentInfo,
  BackupEntry,
  BackupInfo,
  CardPosition,
  DeleteResult,
  FavoriteNoteInfo,
  GroupMeta,
  LinkInfo,
  NoteDocument,
  NoteSummary,
  RenameResult,
  RestoredBackup,
  RestoreResult,
  SaveResult,
  SearchHit,
  TagInfo,
  SpaceInfo,
  TrashEntrySummary,
  UiState,
  VaultInfo,
  VaultSettings,
  VaultStatus,
} from './types';

/**
 * Единственное место вызова Tauri-команд из фронтенда.
 * Команды ядра возвращают типизированные данные; ошибки приходят строками.
 */
export const api = {
  coreVersion: () => invoke<string>('core_version'),
  suggestedVaultPath: () => invoke<string>('suggested_vault_path'),

  vaultStatus: () => invoke<VaultStatus>('vault_status'),
  openVault: (path: string) => invoke<VaultInfo>('open_vault', { path }),

  listSpaces: () => invoke<SpaceInfo[]>('list_spaces'),
  createSpace: (name: string) => invoke<SpaceInfo>('create_space', { name }),
  renameSpace: (spaceId: string, newName: string) =>
    invoke<SpaceInfo>('rename_space', { spaceId, newName }),
  deleteSpace: (spaceId: string) => invoke<DeleteResult>('delete_space', { spaceId }),
  setSpaceIcon: (spaceId: string, icon: string | null) =>
    invoke<SpaceInfo>('set_space_icon', { spaceId, icon }),

  getSettings: () => invoke<VaultSettings>('get_settings'),
  setSettings: (settings: VaultSettings) => invoke<VaultSettings>('set_settings', { settings }),
  getAppSettings: () => invoke<AppSettings>('get_app_settings'),
  setAppSettings: (settings: AppSettings) => invoke<AppSettings>('set_app_settings', { settings }),

  listNotes: (spaceId: string) => invoke<NoteSummary[]>('list_notes', { spaceId }),
  createNote: (spaceId: string, title: string, parent: string | null = null) =>
    invoke<NoteSummary>('create_note', { spaceId, title, parent }),
  getNote: (spaceId: string, path: string) => invoke<NoteDocument>('get_note', { spaceId, path }),
  saveNote: (spaceId: string, path: string, content: string, baseHash: string | null) =>
    invoke<SaveResult>('save_note', { spaceId, path, content, baseHash }),
  renameNote: (spaceId: string, path: string, newTitle: string) =>
    invoke<RenameResult>('rename_note', { spaceId, path, newTitle }),
  deleteNote: (spaceId: string, path: string) =>
    invoke<DeleteResult>('delete_note', { spaceId, path }),

  listGroups: (spaceId: string) => invoke<GroupMeta[]>('list_groups', { spaceId }),
  setNoteColor: (spaceId: string, path: string, color: string | null) =>
    invoke<void>('set_note_color', { spaceId, path, color }),
  setNoteCollapsed: (spaceId: string, path: string, collapsed: boolean) =>
    invoke<void>('set_note_collapsed', { spaceId, path, collapsed }),
  setNoteExpanded: (spaceId: string, path: string, expanded: boolean) =>
    invoke<void>('set_note_expanded', { spaceId, path, expanded }),
  setNoteSize: (spaceId: string, path: string, width: number | null, height: number | null) =>
    invoke<void>('set_note_size', { spaceId, path, width, height }),
  setNotePositions: (spaceId: string, positions: CardPosition[]) =>
    invoke<void>('set_note_positions', { spaceId, positions }),
  unpinNote: (spaceId: string, path: string) => invoke<void>('unpin_note', { spaceId, path }),
  setNotePinned: (
    spaceId: string,
    path: string,
    pinned: boolean,
    x: number | null = null,
    y: number | null = null,
  ) => invoke<void>('set_note_pinned', { spaceId, path, pinned, x, y }),
  resetUnpinnedLayout: (spaceId: string) => invoke<void>('reset_unpinned_layout', { spaceId }),
  resetLayout: (spaceId: string) => invoke<void>('reset_layout', { spaceId }),
  toggleFavorite: (spaceId: string, path: string) =>
    invoke<boolean>('toggle_favorite', { spaceId, path }),
  listFavorites: () => invoke<FavoriteNoteInfo[]>('list_favorites'),
  listLinks: (spaceId: string) => invoke<LinkInfo[]>('list_links', { spaceId }),
  duplicateNote: (spaceId: string, path: string) =>
    invoke<NoteSummary>('duplicate_note', { spaceId, path }),
  moveNote: (spaceId: string, path: string, newParent: string | null, index: number | null) =>
    invoke<NoteSummary>('move_note', { spaceId, path, newParent, index }),

  createGroup: (
    spaceId: string,
    group: {
      label: string;
      color: string | null;
      x: number;
      y: number;
      width: number;
      height: number;
      members: string[];
    },
  ) => invoke<GroupMeta>('create_group', { spaceId, ...group }),
  setGroupRect: (
    spaceId: string,
    groupId: string,
    rect: { x: number; y: number; width: number; height: number },
  ) => invoke<void>('set_group_rect', { spaceId, groupId, ...rect }),
  renameGroup: (spaceId: string, groupId: string, label: string) =>
    invoke<void>('rename_group', { spaceId, groupId, label }),
  setGroupColor: (spaceId: string, groupId: string, color: string | null) =>
    invoke<void>('set_group_color', { spaceId, groupId, color }),
  addCardsToGroup: (spaceId: string, groupId: string, members: string[]) =>
    invoke<void>('add_cards_to_group', { spaceId, groupId, members }),
  removeCardFromGroup: (spaceId: string, path: string) =>
    invoke<void>('remove_card_from_group', { spaceId, path }),
  deleteGroup: (spaceId: string, groupId: string) =>
    invoke<void>('delete_group', { spaceId, groupId }),

  listTrash: () => invoke<TrashEntrySummary[]>('list_trash'),
  restoreTrash: (entryId: string) => invoke<RestoreResult>('restore_trash', { entryId }),
  emptyTrash: () => invoke<void>('empty_trash'),

  getUiState: () => invoke<UiState>('get_ui_state'),
  setUiState: (ui: UiState) => invoke<UiState>('set_ui_state', { ui }),

  importAttachment: (spaceId: string, sourcePath: string, copy: boolean) =>
    invoke<AttachmentInfo>('import_attachment', { spaceId, sourcePath, copy }),
  saveAttachmentBytes: (spaceId: string, fileName: string, bytes: number[]) =>
    invoke<AttachmentInfo>('save_attachment_bytes', { spaceId, fileName, bytes }),
  cleanupUnusedAttachments: (spaceId: string) =>
    invoke<number>('cleanup_unused_attachments', { spaceId }),

  searchVault: (query: string, spaceId: string | null = null) =>
    invoke<SearchHit[]>('search_vault', { query, spaceId }),
  notesByTag: (tag: string, spaceId: string | null = null) =>
    invoke<SearchHit[]>('notes_by_tag', { tag, spaceId }),
  listTags: (spaceId: string | null = null) => invoke<TagInfo[]>('list_tags', { spaceId }),

  createBackup: (path: string | null = null) => invoke<BackupInfo>('create_backup', { path }),
  getBackupDirectory: () => invoke<string>('get_backup_directory'),
  listBackups: () => invoke<BackupEntry[]>('list_backups'),
  deleteBackup: (path: string) => invoke<void>('delete_backup', { path }),
  restoreBackup: (archivePath: string, targetDir: string | null = null) =>
    invoke<RestoredBackup>('restore_backup', { archivePath, targetDir }),
  openInFileManager: (path: string, create = false) =>
    invoke<void>('open_in_file_manager', { path, create }),

  /** Открывает внешнюю ссылку в системном браузере. */
  openUrl: (url: string) => openExternalUrl(url),
};
