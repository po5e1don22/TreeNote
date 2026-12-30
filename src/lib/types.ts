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
  headingFont: string;
  centeredContent: boolean;
  sidebarCollapsed: boolean;
  propertiesCollapsed: boolean;
}

export interface EditorSettings {
  autosaveDelayMs: number;
  defaultMode: 'edit' | 'read';
}

export interface FilesSettings {
  attachmentMode: 'ask' | 'copy' | 'link';
  deduplicateAttachments: boolean;
}

export interface BackupSettings {
  directory: string | null;
}

export interface VaultSettings {
  appearance: AppearanceSettings;
  editor: EditorSettings;
  files: FilesSettings;
  backup: BackupSettings;
}

export interface AppSettings {
  openLastVault: boolean;
  useGlobalAppearance: boolean;
  globalPalette: string;
  globalHeadingFont: string;
  globalEditorFontSize: number;
}

export const DEFAULT_SETTINGS: VaultSettings = {
  appearance: {
    palette: 'primary',
    editorFontSize: 15,
    coloredFormatting: true,
    headingFont: 'sans',
    centeredContent: true,
    sidebarCollapsed: false,
    propertiesCollapsed: false,
  },
  editor: {
    autosaveDelayMs: 700,
    defaultMode: 'edit',
  },
  files: {
    attachmentMode: 'ask',
    deduplicateAttachments: true,
  },
  backup: {
    directory: null,
  },
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  openLastVault: true,
  useGlobalAppearance: false,
  globalPalette: 'primary',
  globalHeadingFont: 'sans',
  globalEditorFontSize: 15,
};

export const THEME_PRESETS: Array<{
  id: string;
  name: string;
  description: string;
  swatches: [string, string, string];
}> = [
  {
    id: 'primary',
    name: 'Янтарная',
    description: 'Тёплая Primary — как в Obsidian',
    swatches: ['#28231e', '#302a24', '#d9a65a'],
  },
  {
    id: 'midnight',
    name: 'Полночная',
    description: 'Глубокий синий, спокойный контраст',
    swatches: ['#0e1014', '#151922', '#d9a65a'],
  },
  {
    id: 'forest',
    name: 'Лесная',
    description: 'Тёмно-зелёная с мягким мятным акцентом',
    swatches: ['#16201b', '#1c2922', '#8fbf7a'],
  },
  {
    id: 'plum',
    name: 'Сливовая',
    description: 'Тёмно-сливовая с розово-лиловым акцентом',
    swatches: ['#211a24', '#2a2130', '#d59ac8'],
  },
];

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
  pinned: boolean;
  groupId: string | null;
  favorite: boolean;
  excerpt: string;
  markdownPreview: string;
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

export interface BackupInfo {
  path: string;
  fileName: string;
  sizeBytes: number;
  createdAt: number;
  vaultName: string;
  spaces: string[];
  noteCount: number;
  fileCount: number;
}

export interface RestoredBackup {
  path: string;
  name: string;
  spaces: string[];
  noteCount: number;
  fileCount: number;
}

export interface BackupEntry {
  fileName: string;
  path: string;
  sizeBytes: number;
  modifiedAt: number;
  noteCount: number | null;
  fileCount: number | null;
  vaultName: string | null;
}
