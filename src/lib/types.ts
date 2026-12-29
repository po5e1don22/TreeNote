export interface VaultInfo {
  id: string;
  name: string;
  path: string;
  spaceCount: number;
  noteCount: number;
}

export interface RecentVault {
  path: string;
  name: string;
  lastOpenedAt: number;
  exists: boolean;
}

export interface VaultStatus {
  vault: VaultInfo | null;
  recent: RecentVault[];
}

export interface SpaceInfo {
  id: string;
  name: string;
  position: number;
  noteCount: number;
}

export interface NoteSummary {
  path: string;
  title: string;
  parent: string | null;
  order: number;
  color: string | null;
  excerpt: string;
  modifiedAt: number;
}

export interface NoteDocument {
  path: string;
  title: string;
  content: string;
  baseHash: string;
  modifiedAt: number;
}

export interface SaveResult {
  note: NoteSummary;
  baseHash: string;
  modifiedAt: number;
  conflictPath: string | null;
}

export interface RenameResult {
  note: NoteDocument;
  updatedLinks: number;
}

export interface DeleteResult {
  entryId: string;
  deletedCount: number;
}

export interface TrashEntrySummary {
  id: string;
  kind: 'notes' | 'space';
  label: string;
  createdAt: number;
  count: number;
}

export interface RestoreResult {
  spaceId: string | null;
  spaceName: string | null;
  restored: number;
}

export interface UiState {
  activeSpaceId: string | null;
  activeNotePath: string | null;
}

export interface SyncReport {
  changed: boolean;
  spacesChanged: boolean;
  notesChanged: number;
}
