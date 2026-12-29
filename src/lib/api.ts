import { invoke } from '@tauri-apps/api/core';

import type {
  DeleteResult,
  NoteDocument,
  NoteSummary,
  RenameResult,
  RestoreResult,
  SaveResult,
  SpaceInfo,
  TrashEntrySummary,
  UiState,
  VaultInfo,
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

  listTrash: () => invoke<TrashEntrySummary[]>('list_trash'),
  restoreTrash: (entryId: string) => invoke<RestoreResult>('restore_trash', { entryId }),
  emptyTrash: () => invoke<void>('empty_trash'),

  getUiState: () => invoke<UiState>('get_ui_state'),
  setUiState: (ui: UiState) => invoke<UiState>('set_ui_state', { ui }),
};
