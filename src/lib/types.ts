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
  icon: string | null;
}

export interface AppearanceSettings {
  palette: string;
  editorFontSize: number;
  coloredFormatting: boolean;
  codeBlockStyle: string;
  headingFont: string;
  centeredContent: boolean;
  sidebarCollapsed: boolean;
  propertiesCollapsed: boolean;
}

export interface VaultSettings {
  appearance: AppearanceSettings;
}

export const DEFAULT_SETTINGS: VaultSettings = {
  appearance: {
    palette: 'primary',
    editorFontSize: 15,
    coloredFormatting: true,
    codeBlockStyle: 'obsidian',
    headingFont: 'sans',
    centeredContent: true,
    sidebarCollapsed: false,
    propertiesCollapsed: false,
  },
};

export interface NoteSummary {
  path: string;
  title: string;
  parent: string | null;
  order: number;
  color: string | null;
  collapsed: boolean;
  expanded: boolean;
  width: number | null;
  height: number | null;
  x: number | null;
  y: number | null;
  groupId: string | null;
  favorite: boolean;
  excerpt: string;
  preview: string;
  modifiedAt: number;
}

export interface GroupMeta {
  id: string;
  label: string;
  color: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CardPosition {
  path: string;
  x: number;
  y: number;
}

export interface LinkInfo {
  source: string;
  target: string;
  embedded: boolean;
}

export interface FavoriteNoteInfo {
  spaceId: string;
  spaceName: string;
  path: string;
  title: string;
}

export interface TabState {
  id: string;
  kind: 'space' | 'note' | 'branch';
  spaceId: string;
  notePath: string | null;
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
  tabs: TabState[];
  activeTabId: string | null;
}

export interface SyncReport {
  changed: boolean;
  spacesChanged: boolean;
  notesChanged: number;
}

export interface AttachmentInfo {
  name: string;
  path: string;
  absolutePath: string;
  copied: boolean;
  deduplicated: boolean;
  size: number;
  markdown: string;
}

export interface SearchHit {
  spaceId: string;
  spaceName: string;
  path: string;
  title: string;
  kind: 'title' | 'content' | 'tag';
  score: number;
  snippet: string;
  /** Диапазоны подсветки в символах строки snippet. */
  highlights: Array<[number, number]>;
  modifiedAt: number;
}

export interface TagInfo {
  tag: string;
  count: number;
}
