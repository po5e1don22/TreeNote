import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Command,
  FilePlus,
  FileText,
  FolderOpen,
  GitBranch,
  Image as ImageIcon,
  LayoutGrid,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Search as SearchIcon,
  Settings,
  Star,
  Trash2,
  X,
} from 'lucide-react';

import { open } from '@tauri-apps/plugin-dialog';

import { ConfirmDialog, type ConfirmRequest } from '../../components/ConfirmDialog';
import { Modal, primaryButtonClass } from '../../components/Modal';
import { PromptDialog, type PromptRequest } from '../../components/PromptDialog';
import { ThemeToggle } from '../../components/ThemeToggle';
import { GraphView, type GraphHandle } from '../graph/GraphView';
import { api } from '../../lib/api';
import { applyAppearance } from '../../lib/appearance';
import { errorMessage } from '../../lib/format';
import { flushAllEditors } from '../../lib/saveFlush';
import { SPACE_ICONS } from '../../lib/spaceIconData';
import { SpaceIcon } from '../../lib/spaceIcons';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_SETTINGS,
  type AppSettings,
  type FavoriteNoteInfo,
  type RecentVault,
  type SpaceInfo,
  type TabState,
  type VaultInfo,
  type VaultSettings,
} from '../../lib/types';
import { BranchView } from './BranchView';
import { CommandPalette, type PaletteCommand } from './CommandPalette';
import { NoteEditor } from './NoteEditor';
import { SearchDialog } from './SearchDialog';
import { SettingsDialog, type SettingsSaveState } from './SettingsDialog';
import { TrashDialog } from './TrashDialog';
import { VaultSwitcher } from './VaultSwitcher';

function newTabId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function noteTitleFromPath(path: string | null): string {
  if (!path) {
    return 'Заметка';
  }
  return path.replace(/\.md$/i, '');
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} Б`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} КБ`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} МБ`;
}

interface TabMenuState {
  x: number;
  y: number;
  tabId: string;
}

function mergeAppearance(settings: VaultSettings, appSettings: AppSettings): VaultSettings {
  if (!appSettings.useGlobalAppearance) {
    return settings;
  }
  return {
    ...settings,
    appearance: {
      ...settings.appearance,
      palette: appSettings.globalPalette,
      headingFont: appSettings.globalHeadingFont,
      editorFontSize: appSettings.globalEditorFontSize,
    },
  };
}

interface WorkspaceScreenProps {
  vault: VaultInfo;
  recent: RecentVault[];
  refreshToken: number;
  onSwitchVault: (path: string) => Promise<void>;
}

/** Рабочее пространство: сайдбар, вкладки, граф и редактор заметок. */
export function WorkspaceScreen({
  vault,
  recent,
  refreshToken,
  onSwitchVault,
}: WorkspaceScreenProps) {
  const [spaces, setSpaces] = useState<SpaceInfo[]>([]);
  const [favorites, setFavorites] = useState<FavoriteNoteInfo[]>([]);
  const [settings, setSettings] = useState<VaultSettings>(DEFAULT_SETTINGS);
  const [appSettings, setAppSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [settingsSaveState, setSettingsSaveState] = useState<SettingsSaveState>('idle');
  const [tabs, setTabs] = useState<TabState[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [dataVersion, setDataVersion] = useState(0);

  const [prompt, setPrompt] = useState<PromptRequest | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchInitialQuery, setSearchInitialQuery] = useState('');
  const [pendingGraphFocus, setPendingGraphFocus] = useState<{
    spaceId: string;
    path: string;
  } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [iconPickerSpaceId, setIconPickerSpaceId] = useState<string | null>(null);
  const [tabMenu, setTabMenu] = useState<TabMenuState | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const tabsRef = useRef<TabState[]>([]);
  const activeTabIdRef = useRef<string | null>(null);
  const didInitRef = useRef(false);
  const graphRef = useRef<GraphHandle | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), 5000);
  }, []);

  const bumpData = useCallback(() => {
    setDataVersion((version) => version + 1);
  }, []);

  const effectiveSettings = useMemo(
    () => mergeAppearance(settings, appSettings),
    [settings, appSettings],
  );

  useEffect(() => {
    applyAppearance(effectiveSettings);
  }, [effectiveSettings]);

  const updateSettings = useCallback(
    (next: VaultSettings) => {
      setSettings(next);
      const syncGlobal =
        appSettings.useGlobalAppearance &&
        (next.appearance.palette !== appSettings.globalPalette ||
          next.appearance.headingFont !== appSettings.globalHeadingFont ||
          next.appearance.editorFontSize !== appSettings.globalEditorFontSize);
      const nextApp = syncGlobal
        ? {
            ...appSettings,
            globalPalette: next.appearance.palette,
            globalHeadingFont: next.appearance.headingFont,
            globalEditorFontSize: next.appearance.editorFontSize,
          }
        : appSettings;
      if (syncGlobal) {
        setAppSettings(nextApp);
      }
      applyAppearance(mergeAppearance(next, nextApp));
      setSettingsSaveState('saving');
      void Promise.all([
        api.setSettings(next),
        syncGlobal ? api.setAppSettings(nextApp) : Promise.resolve(nextApp),
      ])
        .then(([savedVault, savedApp]) => {
          setSettings(savedVault);
          setAppSettings(savedApp);
          applyAppearance(mergeAppearance(savedVault, savedApp));
          setSettingsSaveState('saved');
        })
        .catch((caught: unknown) => {
          setSettingsSaveState('error');
          showToast(errorMessage(caught));
        });
    },
    [appSettings, showToast],
  );

  const updateAppSettings = useCallback(
    (next: AppSettings) => {
      let adjusted = next;
      if (next.useGlobalAppearance && !appSettings.useGlobalAppearance) {
        adjusted = {
          ...next,
          globalPalette: settings.appearance.palette,
          globalHeadingFont: settings.appearance.headingFont,
          globalEditorFontSize: settings.appearance.editorFontSize,
        };
      }
      setAppSettings(adjusted);
      applyAppearance(mergeAppearance(settings, adjusted));
      setSettingsSaveState('saving');
      void api
        .setAppSettings(adjusted)
        .then((saved) => {
          setAppSettings(saved);
          applyAppearance(mergeAppearance(settings, saved));
          setSettingsSaveState('saved');
        })
        .catch((caught: unknown) => {
          setSettingsSaveState('error');
          showToast(errorMessage(caught));
        });
    },
    [appSettings, settings, showToast],
  );

  const cleanupAttachments = useCallback(async () => {
    const list = await api.listSpaces();
    let removed = 0;
    for (const space of list) {
      removed += await api.cleanupUnusedAttachments(space.id);
    }
    bumpData();
    return removed > 0
      ? `Удалено неиспользуемых вложений: ${removed}`
      : 'Неиспользуемых вложений нет';
  }, [bumpData]);

  const createBackup = useCallback(async () => {
    await flushAllEditors();
    const info = await api.createBackup();
    return `Копия сохранена: ${info.fileName} · ${formatBytes(info.sizeBytes)} · заметок: ${info.noteCount}`;
  }, []);

  const restoreBackup = useCallback(
    async (archivePath?: string) => {
      let archive = archivePath;
      if (!archive) {
        const selected = await open({
          title: 'Выбрать резервную копию',
          multiple: false,
          directory: false,
          filters: [{ name: 'Архив TreeNote', extensions: ['zip'] }],
        });
        if (typeof selected !== 'string') {
          return 'Восстановление отменено';
        }
        archive = selected;
      }
      await flushAllEditors();
      const restored = await api.restoreBackup(archive, null);
      await onSwitchVault(restored.path);
      return `Хранилище восстановлено: ${restored.path}`;
    },
    [onSwitchVault],
  );

  const handlePickSpaceIcon = async (space: SpaceInfo, icon: string | null) => {
    try {
      const updated = await api.setSpaceIcon(space.id, icon);
      setSpaces((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setIconPickerSpaceId(null);
    } catch (caught) {
      showToast(errorMessage(caught));
    }
  };

  useEffect(
    () => () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    },
    [],
  );

  // ───────────── Вкладки и состояние интерфейса ─────────────

  const persistTabs = useCallback(
    async (nextTabs: TabState[], nextActiveId: string | null) => {
      tabsRef.current = nextTabs;
      activeTabIdRef.current = nextActiveId;
      setTabs(nextTabs);
      setActiveTabId(nextActiveId);
      const active = nextTabs.find((tab) => tab.id === nextActiveId) ?? null;
      try {
        const sanitized = await api.setUiState({
          activeSpaceId: active?.spaceId ?? null,
          activeNotePath: active?.kind === 'note' ? active.notePath : null,
          tabs: nextTabs,
          activeTabId: nextActiveId,
        });
        tabsRef.current = sanitized.tabs;
        activeTabIdRef.current = sanitized.activeTabId;
        setTabs(sanitized.tabs);
        setActiveTabId(sanitized.activeTabId);
      } catch (caught) {
        showToast(errorMessage(caught));
      }
    },
    [showToast],
  );

  const openSpaceTab = useCallback(
    async (spaceId: string) => {
      const existing = tabsRef.current.find(
        (tab) => tab.kind === 'space' && tab.spaceId === spaceId,
      );
      if (existing) {
        await persistTabs(tabsRef.current, existing.id);
        return;
      }
      const tab: TabState = { id: newTabId(), kind: 'space', spaceId, notePath: null };
      await persistTabs([...tabsRef.current, tab], tab.id);
    },
    [persistTabs],
  );

  const openNoteTab = useCallback(
    async (spaceId: string, path: string) => {
      const existing = tabsRef.current.find(
        (tab) => tab.kind === 'note' && tab.spaceId === spaceId && tab.notePath === path,
      );
      if (existing) {
        await persistTabs(tabsRef.current, existing.id);
        return;
      }
      const tab: TabState = {
        id: newTabId(),
        kind: 'note',
        spaceId,
        notePath: path,
      };
      await persistTabs([...tabsRef.current, tab], tab.id);
    },
    [persistTabs],
  );

  const openBranchTab = useCallback(
    async (spaceId: string, path: string) => {
      const existing = tabsRef.current.find(
        (tab) => tab.kind === 'branch' && tab.spaceId === spaceId && tab.notePath === path,
      );
      if (existing) {
        await persistTabs(tabsRef.current, existing.id);
        return;
      }
      const tab: TabState = {
        id: newTabId(),
        kind: 'branch',
        spaceId,
        notePath: path,
      };
      await persistTabs([...tabsRef.current, tab], tab.id);
    },
    [persistTabs],
  );

  const closeTab = useCallback(
    async (tabId: string) => {
      await flushAllEditors();
      const current = tabsRef.current;
      const index = current.findIndex((tab) => tab.id === tabId);
      if (index === -1) {
        return;
      }
      const nextTabs = current.filter((tab) => tab.id !== tabId);
      let nextActive = activeTabIdRef.current;
      if (nextActive === tabId) {
        const neighbor = nextTabs[Math.min(index, nextTabs.length - 1)] ?? null;
        nextActive = neighbor?.id ?? null;
      }
      await persistTabs(nextTabs, nextActive);
    },
    [persistTabs],
  );

  const closeOtherTabs = useCallback(
    async (tabId: string) => {
      await flushAllEditors();
      const keep = tabsRef.current.filter((tab) => tab.id === tabId);
      await persistTabs(keep, keep[0]?.id ?? null);
    },
    [persistTabs],
  );

  const closeTabsToRight = useCallback(
    async (tabId: string) => {
      await flushAllEditors();
      const current = tabsRef.current;
      const index = current.findIndex((tab) => tab.id === tabId);
      if (index === -1) {
        return;
      }
      const nextTabs = current.slice(0, index + 1);
      const nextActive = nextTabs.some((tab) => tab.id === activeTabIdRef.current)
        ? activeTabIdRef.current
        : tabId;
      await persistTabs(nextTabs, nextActive);
    },
    [persistTabs],
  );

  const moveTab = useCallback(
    (fromId: string, toId: string) => {
      if (fromId === toId) {
        return;
      }
      const current = [...tabsRef.current];
      const fromIndex = current.findIndex((tab) => tab.id === fromId);
      const toIndex = current.findIndex((tab) => tab.id === toId);
      if (fromIndex === -1 || toIndex === -1) {
        return;
      }
      const [moved] = current.splice(fromIndex, 1);
      current.splice(toIndex, 0, moved);
      void persistTabs(current, activeTabIdRef.current);
    },
    [persistTabs],
  );

  const handleNoteRenamed = useCallback(
    (tabId: string, newPath: string) => {
      const next = tabsRef.current.map((tab) =>
        tab.id === tabId ? { ...tab, notePath: newPath } : tab,
      );
      void persistTabs(next, activeTabIdRef.current);
    },
    [persistTabs],
  );

  const handleRenamedInSpace = useCallback(
    (spaceId: string, oldPath: string, newPath: string) => {
      const next = tabsRef.current.map((tab) =>
        tab.spaceId === spaceId && tab.notePath === oldPath ? { ...tab, notePath: newPath } : tab,
      );
      void persistTabs(next, activeTabIdRef.current);
    },
    [persistTabs],
  );

  // ───────────── Начальная загрузка ─────────────

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [spaceList, favList, rawUi, loadedSettings, loadedAppSettings] = await Promise.all([
          api.listSpaces(),
          api.listFavorites(),
          api.getUiState(),
          api.getSettings(),
          api.getAppSettings(),
        ]);
        if (cancelled) {
          return;
        }
        let state = await api.setUiState(rawUi);
        if (state.tabs.length === 0 && spaceList.length > 0) {
          const preferred =
            spaceList.find((space) => space.id === rawUi.activeSpaceId) ?? spaceList[0];
          const tab: TabState = {
            id: newTabId(),
            kind: 'space',
            spaceId: preferred.id,
            notePath: null,
          };
          state = await api.setUiState({
            activeSpaceId: preferred.id,
            activeNotePath: null,
            tabs: [tab],
            activeTabId: tab.id,
          });
        }
        if (cancelled) {
          return;
        }
        setSpaces(spaceList);
        setFavorites(favList);
        setSettings(loadedSettings);
        setAppSettings(loadedAppSettings);
        applyAppearance(mergeAppearance(loadedSettings, loadedAppSettings));
        tabsRef.current = state.tabs;
        activeTabIdRef.current = state.activeTabId;
        setTabs(state.tabs);
        setActiveTabId(state.activeTabId);
        didInitRef.current = true;
      } catch (caught) {
        if (!cancelled) {
          showToast(errorMessage(caught));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  // Счётчики пространств и избранное обновляются после любых изменений.
  useEffect(() => {
    if (!didInitRef.current) {
      return undefined;
    }
    let cancelled = false;
    Promise.all([api.listSpaces(), api.listFavorites()])
      .then(([spaceList, favList]) => {
        if (!cancelled) {
          setSpaces(spaceList);
          setFavorites(favList);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [dataVersion]);

  // Внешние изменения файлов: обновляем списки и закрываем вкладки исчезнувших заметок.
  useEffect(() => {
    if (refreshToken === 0 || !didInitRef.current) {
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const [spaceList, favList, ui] = await Promise.all([
          api.listSpaces(),
          api.listFavorites(),
          api.getUiState(),
        ]);
        const sanitized = await api.setUiState(ui);
        if (cancelled) {
          return;
        }
        setSpaces(spaceList);
        setFavorites(favList);
        if (
          JSON.stringify(sanitized.tabs) !== JSON.stringify(tabsRef.current) ||
          sanitized.activeTabId !== activeTabIdRef.current
        ) {
          tabsRef.current = sanitized.tabs;
          activeTabIdRef.current = sanitized.activeTabId;
          setTabs(sanitized.tabs);
          setActiveTabId(sanitized.activeTabId);
        }
      } catch {
        // не критично: следующее событие или действие повторит попытку
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  // ───────────── Действия с пространствами ─────────────

  const openCreateSpace = () => {
    setPrompt({
      title: 'Новое пространство',
      label: 'Название пространства',
      submitLabel: 'Создать',
      onSubmit: async (name) => {
        const created = await api.createSpace(name);
        await openSpaceTab(created.id);
        bumpData();
      },
    });
  };

  const openRenameSpace = (space: SpaceInfo) => {
    setPrompt({
      title: 'Переименовать пространство',
      label: 'Название пространства',
      initialValue: space.name,
      submitLabel: 'Сохранить',
      onSubmit: async (name) => {
        await api.renameSpace(space.id, name);
        bumpData();
      },
    });
  };

  const openDeleteSpace = (space: SpaceInfo) => {
    setConfirm({
      title: 'Удалить пространство?',
      message: `Пространство «${space.name}» вместе со всеми заметками и вложениями будет перемещено в корзину. Его можно будет восстановить.`,
      confirmLabel: 'Удалить',
      onConfirm: async () => {
        await flushAllEditors();
        await api.deleteSpace(space.id);
        const remainingTabs = tabsRef.current.filter((tab) => tab.spaceId !== space.id);
        const remainingSpaces = spaces.filter((item) => item.id !== space.id);
        if (remainingTabs.length === 0 && remainingSpaces.length > 0) {
          const tab: TabState = {
            id: newTabId(),
            kind: 'space',
            spaceId: remainingSpaces[0].id,
            notePath: null,
          };
          await persistTabs([tab], tab.id);
        } else {
          const active = activeTabIdRef.current;
          const nextActive = remainingTabs.some((tab) => tab.id === active)
            ? active
            : (remainingTabs[remainingTabs.length - 1]?.id ?? null);
          await persistTabs(remainingTabs, nextActive);
        }
        bumpData();
      },
    });
  };

  const handleSwitchVault = async (path: string) => {
    await flushAllEditors();
    await onSwitchVault(path);
  };

  const openWorkspaceSearch = useCallback((query = '') => {
    setSearchInitialQuery(query);
    setSearchOpen(true);
  }, []);

  const openNoteSearch = useCallback(
    (tag: string) => {
      openWorkspaceSearch(`#${tag.replace(/^#/, '')}`);
    },
    [openWorkspaceSearch],
  );

  // ───────────── Горячие клавиши и палитра ─────────────

  const actionsRef = useRef({
    togglePalette: () => {},
    newGraphTab: () => {},
    closeActiveTab: () => {},
    openSearch: () => {},
  });
  useEffect(() => {
    actionsRef.current = {
      togglePalette: () => setPaletteOpen((open) => !open),
      openSearch: () => openWorkspaceSearch(''),
      newGraphTab: () => {
        const active = tabsRef.current.find((tab) => tab.id === activeTabIdRef.current);
        if (active) {
          void openSpaceTab(active.spaceId);
        }
      },
      closeActiveTab: () => {
        const id = activeTabIdRef.current;
        if (id) {
          void closeTab(id);
        }
      },
    };
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.altKey) {
        return;
      }
      if (event.code === 'KeyF' && event.shiftKey) {
        event.preventDefault();
        actionsRef.current.openSearch();
      } else if (event.code === 'KeyP') {
        event.preventDefault();
        actionsRef.current.togglePalette();
      } else if (event.code === 'KeyT') {
        event.preventDefault();
        actionsRef.current.newGraphTab();
      } else if (event.code === 'KeyW') {
        event.preventDefault();
        actionsRef.current.closeActiveTab();
      } else if (event.code === 'Comma' && !event.shiftKey) {
        event.preventDefault();
        setSettingsOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Закрытие меню вкладки.
  useEffect(() => {
    if (!tabMenu) {
      return undefined;
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-tab-menu]')) {
        return;
      }
      setTabMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setTabMenu(null);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [tabMenu]);

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? null,
    [tabs, activeTabId],
  );
  const activeSpace = useMemo(
    () => spaces.find((space) => space.id === activeTab?.spaceId) ?? null,
    [spaces, activeTab],
  );

  const commands: PaletteCommand[] = useMemo(() => {
    const list: PaletteCommand[] = [];
    if (activeTab?.kind === 'space') {
      list.push(
        {
          id: 'new-note',
          title: 'Новая заметка',
          hint: 'Ctrl+N',
          run: () => graphRef.current?.createNote(null),
        },
        {
          id: 'new-child',
          title: 'Дочерняя заметка',
          hint: 'Ctrl+Shift+N',
          run: () => graphRef.current?.createChild(),
        },
        {
          id: 'group',
          title: 'Сгруппировать выбранные карточки',
          hint: 'Ctrl+G',
          run: () => graphRef.current?.groupSelected(),
        },
        {
          id: 'open-selected',
          title: 'Открыть выбранную заметку',
          hint: 'Enter',
          run: () => graphRef.current?.openSelected(),
        },
        {
          id: 'open-branch',
          title: 'Открыть ветку выбранной заметки',
          run: () => graphRef.current?.openBranch(),
        },
        {
          id: 'auto-layout',
          title: 'Авто-раскладка графа',
          run: () => graphRef.current?.autoLayout(),
        },
        {
          id: 'unpin-all',
          title: 'Снять все закрепления карточек',
          run: () => graphRef.current?.unpinAll(),
        },
        {
          id: 'collapse-all',
          title: 'Свернуть все ветки',
          run: () => graphRef.current?.collapseAll(),
        },
        {
          id: 'expand-all',
          title: 'Развернуть все ветки',
          run: () => graphRef.current?.expandAll(),
        },
        {
          id: 'focus-branch',
          title: 'Сфокусироваться на выбранной ветке',
          run: () => graphRef.current?.focusSelectedBranch(),
        },
        {
          id: 'fit',
          title: 'Показать весь граф',
          run: () => graphRef.current?.fitView(),
        },
      );
    }
    list.push({
      id: 'workspace-search',
      title: 'Поиск по хранилищу',
      hint: 'Ctrl+Shift+F',
      run: () => openWorkspaceSearch(''),
    });
    list.push({
      id: 'create-backup',
      title: 'Создать резервную копию…',
      run: () => {
        void createBackup()
          .then((message) => showToast(message))
          .catch((caught: unknown) => showToast(errorMessage(caught)));
      },
    });
    list.push({
      id: 'restore-backup',
      title: 'Восстановить из резервной копии…',
      run: () => {
        void restoreBackup()
          .then((message) => showToast(message))
          .catch((caught: unknown) => showToast(errorMessage(caught)));
      },
    });
    if (activeTab) {
      list.push(
        {
          id: 'new-graph-tab',
          title: 'Новая вкладка графа',
          hint: 'Ctrl+T',
          run: () => void openSpaceTab(activeTab.spaceId),
        },
        {
          id: 'close-tab',
          title: 'Закрыть вкладку',
          hint: 'Ctrl+W',
          run: () => void closeTab(activeTab.id),
        },
      );
    }
    if (activeSpace) {
      list.push({
        id: 'cleanup-attachments',
        title: 'Очистить неиспользуемые вложения',
        run: () => {
          void api
            .cleanupUnusedAttachments(activeSpace.id)
            .then((removed) =>
              showToast(
                removed > 0
                  ? `Удалено неиспользуемых вложений: ${removed}`
                  : 'Неиспользуемых вложений нет',
              ),
            )
            .catch((caught: unknown) => showToast(errorMessage(caught)));
        },
      });
    }
    list.push({ id: 'trash', title: 'Открыть корзину', run: () => setTrashOpen(true) });
    list.push({ id: 'settings', title: 'Настройки оформления', run: () => setSettingsOpen(true) });
    return list;
  }, [
    activeTab,
    activeSpace,
    openSpaceTab,
    closeTab,
    showToast,
    openWorkspaceSearch,
    createBackup,
    restoreBackup,
  ]);

  const tabTitle = (tab: TabState) => {
    if (tab.kind === 'note') {
      return noteTitleFromPath(tab.notePath);
    }
    if (tab.kind === 'branch') {
      return `Ветка · ${noteTitleFromPath(tab.notePath)}`;
    }
    return spaces.find((space) => space.id === tab.spaceId)?.name ?? 'Граф';
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-canvas text-ink">
      <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-line px-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
            <GitBranch size={15} aria-hidden />
          </span>
          <button
            type="button"
            onClick={() => setSwitcherOpen(true)}
            title={vault.path}
            className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 text-sm font-medium transition-colors hover:bg-line/40"
          >
            <FolderOpen size={14} className="shrink-0 text-muted" aria-hidden />
            <span className="truncate">{vault.name}</span>
          </button>
          {activeSpace && (
            <>
              <span className="text-muted/50" aria-hidden>
                /
              </span>
              <span className="truncate text-xs text-muted">{activeSpace.name}</span>
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => openWorkspaceSearch('')}
            title="Поиск по хранилищу (Ctrl+Shift+F)"
            className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-muted transition-colors hover:bg-line/40 hover:text-ink"
          >
            <SearchIcon size={14} aria-hidden />
            Поиск
            <kbd className="rounded border border-line px-1 py-0.5 font-mono text-[10px]">
              Ctrl+Shift+F
            </kbd>
          </button>
          <button
            type="button"
            onClick={() => setTrashOpen(true)}
            className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-muted transition-colors hover:bg-line/40 hover:text-ink"
          >
            <Trash2 size={15} aria-hidden />
            Корзина
          </button>
          <ThemeToggle />
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Сайдбар */}
        {settings.appearance.sidebarCollapsed ? (
          <aside className="flex w-14 shrink-0 flex-col items-center gap-1 border-r border-line bg-panel/30 py-3">
            <button
              type="button"
              onClick={() =>
                updateSettings({
                  ...settings,
                  appearance: { ...settings.appearance, sidebarCollapsed: false },
                })
              }
              title="Показать панель"
              aria-label="Показать боковую панель"
              className="mb-1 rounded-lg p-2 text-muted transition-colors hover:bg-line/50 hover:text-ink"
            >
              <PanelLeftOpen size={16} aria-hidden />
            </button>
            <div className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto">
              {spaces.map((space) => {
                const isActive = activeTab?.spaceId === space.id && activeTab.kind === 'space';
                return (
                  <button
                    key={space.id}
                    type="button"
                    onClick={() => void openSpaceTab(space.id)}
                    title={space.name}
                    aria-label={`Открыть пространство «${space.name}»`}
                    className={`flex size-9 items-center justify-center rounded-xl transition-colors ${
                      isActive
                        ? 'bg-accent-soft text-accent'
                        : 'text-muted hover:bg-line/40 hover:text-ink'
                    }`}
                  >
                    <SpaceIcon icon={space.icon} size={17} />
                  </button>
                );
              })}
            </div>
            <div className="flex flex-col items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  updateSettings({
                    ...settings,
                    appearance: { ...settings.appearance, sidebarCollapsed: false },
                  })
                }
                title="Избранные заметки"
                aria-label="Избранные заметки"
                className="flex size-9 items-center justify-center rounded-xl text-muted transition-colors hover:bg-line/40 hover:text-accent"
              >
                <Star size={16} aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                title="Команды (Ctrl+P)"
                aria-label="Команды (Ctrl+P)"
                className="flex size-9 items-center justify-center rounded-xl text-muted transition-colors hover:bg-line/40 hover:text-ink"
              >
                <Command size={16} aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                title="Настройки (Ctrl+,)"
                aria-label="Настройки (Ctrl+,)"
                className="flex size-9 items-center justify-center rounded-xl text-muted transition-colors hover:bg-line/40 hover:text-ink"
              >
                <Settings size={16} aria-hidden />
              </button>
            </div>
          </aside>
        ) : (
          <aside className="flex w-60 shrink-0 flex-col border-r border-line bg-panel/30">
            <div className="flex items-center justify-between px-4 pt-4 pb-2">
              <h2 className="text-[11px] font-medium tracking-[0.16em] text-muted uppercase">
                Пространства
              </h2>
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() =>
                    updateSettings({
                      ...settings,
                      appearance: { ...settings.appearance, sidebarCollapsed: true },
                    })
                  }
                  title="Свернуть панель"
                  aria-label="Свернуть боковую панель"
                  className="rounded-md p-1 text-muted transition-colors hover:bg-line/50 hover:text-ink"
                >
                  <PanelLeftClose size={15} aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={openCreateSpace}
                  title="Новое пространство"
                  aria-label="Новое пространство"
                  className="rounded-md p-1 text-muted transition-colors hover:bg-line/50 hover:text-ink"
                >
                  <Plus size={15} aria-hidden />
                </button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
              {spaces.length === 0 ? (
                <p className="px-2 py-3 text-xs leading-relaxed text-muted">
                  Пространств пока нет. Создайте первое — это папка внутри хранилища.
                </p>
              ) : (
                <ul className="space-y-0.5">
                  {spaces.map((space) => {
                    const isActive = activeTab?.spaceId === space.id && activeTab.kind === 'space';
                    const inSpace = activeTab?.spaceId === space.id;
                    return (
                      <li
                        key={space.id}
                        className={`group flex items-center gap-0.5 rounded-lg pr-1 transition-colors ${
                          isActive
                            ? 'bg-accent-soft text-ink'
                            : inSpace
                              ? 'bg-line/30 text-ink'
                              : 'text-muted hover:bg-line/30 hover:text-ink'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => void openSpaceTab(space.id)}
                          className="min-w-0 flex-1 px-3 py-2 text-left"
                        >
                          <span className="flex items-center justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-2">
                              <SpaceIcon
                                icon={space.icon}
                                size={15}
                                className="shrink-0 text-muted"
                              />
                              <span className="truncate text-sm font-medium">{space.name}</span>
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-muted">
                              {space.noteCount}
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setIconPickerSpaceId(space.id)}
                          title="Иконка пространства"
                          aria-label={`Выбрать иконку пространства «${space.name}»`}
                          className="rounded-md p-1 text-muted opacity-0 transition hover:bg-line/60 hover:text-ink group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <ImageIcon size={13} aria-hidden />
                        </button>
                        <button
                          type="button"
                          onClick={() => openRenameSpace(space)}
                          title="Переименовать пространство"
                          aria-label={`Переименовать пространство «${space.name}»`}
                          className="rounded-md p-1 text-muted opacity-0 transition hover:bg-line/60 hover:text-ink group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <Pencil size={13} aria-hidden />
                        </button>
                        <button
                          type="button"
                          onClick={() => openDeleteSpace(space)}
                          title="Удалить пространство в корзину"
                          aria-label={`Удалить пространство «${space.name}» в корзину`}
                          className="rounded-md p-1 text-muted opacity-0 transition hover:bg-line/60 hover:text-red-300 group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <Trash2 size={13} aria-hidden />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="flex items-center gap-1.5 border-t border-line px-4 pt-3 pb-2">
              <Star size={12} className="text-muted" aria-hidden />
              <h2 className="text-[11px] font-medium tracking-[0.16em] text-muted uppercase">
                Избранное
              </h2>
            </div>
            <div className="max-h-56 min-h-0 overflow-y-auto px-2 pb-3">
              {favorites.length === 0 ? (
                <p className="px-2 pb-1 text-[11px] leading-relaxed text-muted">
                  Отмечайте заметки звёздочкой на графе или в редакторе.
                </p>
              ) : (
                <ul className="space-y-0.5">
                  {favorites.map((favorite) => (
                    <li key={`${favorite.spaceId}:${favorite.path}`}>
                      <button
                        type="button"
                        onClick={() => void openNoteTab(favorite.spaceId, favorite.path)}
                        className="w-full rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-line/30"
                      >
                        <span className="block truncate text-xs text-ink">{favorite.title}</span>
                        <span className="block truncate text-[10px] text-muted">
                          {favorite.spaceName}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="border-t border-line px-3 py-2">
              <div className="flex flex-col gap-0.5">
                <button
                  type="button"
                  onClick={() => setPaletteOpen(true)}
                  title="Команды (Ctrl+P)"
                  aria-label="Команды (Ctrl+P)"
                  className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-xs text-muted transition-colors hover:bg-line/50 hover:text-ink"
                >
                  <Command size={15} className="shrink-0" aria-hidden />
                  <span className="flex-1 text-left">Команды</span>
                  <kbd className="rounded border border-line px-1 py-0.5 font-mono text-[10px]">
                    Ctrl+P
                  </kbd>
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  title="Настройки (Ctrl+,)"
                  aria-label="Настройки (Ctrl+,)"
                  className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-xs text-muted transition-colors hover:bg-line/50 hover:text-ink"
                >
                  <Settings size={15} className="shrink-0" aria-hidden />
                  <span className="flex-1 text-left">Настройки</span>
                  <kbd className="rounded border border-line px-1 py-0.5 font-mono text-[10px]">
                    Ctrl+,
                  </kbd>
                </button>
              </div>
              <div className="px-1 pt-1.5 font-mono text-[10px] text-muted">
                {spaces.length} пр. · {spaces.reduce((sum, space) => sum + space.noteCount, 0)} зам.
              </div>
            </div>
          </aside>
        )}

        {/* Вкладки и содержимое */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-end gap-0.5 overflow-x-auto border-b border-line bg-panel/20 px-2 pt-1.5">
            {tabs.map((tab) => {
              const isActive = tab.id === activeTabId;
              return (
                <div
                  key={tab.id}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData('text/tab-id', tab.id);
                    event.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    event.preventDefault();
                    const from = event.dataTransfer.getData('text/tab-id');
                    if (from) {
                      moveTab(from, tab.id);
                    }
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setTabMenu({ x: event.clientX, y: event.clientY, tabId: tab.id });
                  }}
                  className={`group flex shrink-0 items-center gap-1.5 rounded-t-lg border-x border-t px-2.5 py-1.5 text-xs transition-colors ${
                    isActive
                      ? 'border-line bg-canvas text-ink'
                      : 'border-transparent text-muted hover:bg-line/30 hover:text-ink'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void persistTabs(tabsRef.current, tab.id)}
                    className="flex max-w-48 items-center gap-1.5"
                  >
                    {tab.kind === 'space' ? (
                      <LayoutGrid size={12} className="shrink-0 text-muted" aria-hidden />
                    ) : tab.kind === 'branch' ? (
                      <GitBranch size={12} className="shrink-0 text-muted" aria-hidden />
                    ) : (
                      <FileText size={12} className="shrink-0 text-muted" aria-hidden />
                    )}
                    <span className="truncate">{tabTitle(tab)}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void closeTab(tab.id)}
                    title="Закрыть вкладку"
                    aria-label={`Закрыть вкладку «${tabTitle(tab)}»`}
                    className="rounded p-0.5 text-muted opacity-50 transition hover:bg-line/60 hover:text-ink group-hover:opacity-100"
                  >
                    <X size={12} aria-hidden />
                  </button>
                </div>
              );
            })}
            {activeTab && (
              <button
                type="button"
                onClick={() => void openSpaceTab(activeTab.spaceId)}
                title="Новая вкладка графа (Ctrl+T)"
                aria-label="Новая вкладка графа"
                className="mb-1 ml-1 rounded-md p-1 text-muted transition-colors hover:bg-line/50 hover:text-ink"
              >
                <Plus size={13} aria-hidden />
              </button>
            )}
          </div>

          <main className="relative min-h-0 flex-1 overflow-hidden">
            {activeTab?.kind === 'space' && (
              <GraphView
                key={activeTab.id}
                spaceId={activeTab.spaceId}
                spaceDir={
                  activeSpace
                    ? `${vault.path.replace(/[\\/]+$/, '')}${
                        vault.path.includes('\\') && !vault.path.includes('/') ? '\\' : '/'
                      }${activeSpace.name}`
                    : ''
                }
                revision={dataVersion}
                refreshToken={refreshToken}
                handleRef={graphRef}
                onOpenNote={(spaceId, path) => void openNoteTab(spaceId, path)}
                onOpenBranch={(spaceId, path) => void openBranchTab(spaceId, path)}
                onRenamed={(oldPath, newPath) =>
                  handleRenamedInSpace(activeTab.spaceId, oldPath, newPath)
                }
                focusPath={
                  pendingGraphFocus?.spaceId === activeTab.spaceId ? pendingGraphFocus.path : null
                }
                onFocusHandled={() => setPendingGraphFocus(null)}
                onToast={showToast}
                onChanged={bumpData}
              />
            )}
            {activeTab?.kind === 'note' && activeTab.notePath && (
              <NoteEditor
                key={activeTab.id}
                tabId={activeTab.id}
                spaceId={activeTab.spaceId}
                path={activeTab.notePath}
                revision={dataVersion}
                refreshToken={refreshToken}
                onRenamed={(newPath) => handleNoteRenamed(activeTab.id, newPath)}
                onDeleted={() => void closeTab(activeTab.id)}
                onOpenGraph={() => void openSpaceTab(activeTab.spaceId)}
                onOpenNote={(spaceId, path) => void openNoteTab(spaceId, path)}
                onOpenTag={openNoteSearch}
                onToast={showToast}
                onChanged={bumpData}
                spaceDir={
                  activeSpace
                    ? `${vault.path.replace(/[\\/]+$/, '')}${
                        vault.path.includes('\\') && !vault.path.includes('/') ? '\\' : '/'
                      }${activeSpace.name}`
                    : ''
                }
                propertiesCollapsed={effectiveSettings.appearance.propertiesCollapsed}
                onTogglePropertiesCollapsed={() =>
                  updateSettings({
                    ...settings,
                    appearance: {
                      ...settings.appearance,
                      propertiesCollapsed: !settings.appearance.propertiesCollapsed,
                    },
                  })
                }
                defaultMode={effectiveSettings.editor.defaultMode}
                autosaveDelayMs={effectiveSettings.editor.autosaveDelayMs}
                attachmentMode={effectiveSettings.files.attachmentMode}
              />
            )}
            {activeTab?.kind === 'branch' && activeTab.notePath && (
              <BranchView
                key={activeTab.id}
                tabId={activeTab.id}
                spaceId={activeTab.spaceId}
                rootPath={activeTab.notePath}
                revision={dataVersion}
                refreshToken={refreshToken}
                autosaveDelayMs={effectiveSettings.editor.autosaveDelayMs}
                onOpenNote={(spaceId, path) => void openNoteTab(spaceId, path)}
                onToast={showToast}
                onChanged={bumpData}
              />
            )}
            {!activeTab && (
              <div className="flex h-full flex-col items-center justify-center px-6 text-center">
                <FilePlus className="text-muted/60" size={26} aria-hidden />
                <p className="mt-3 text-sm text-muted">
                  {spaces.length === 0
                    ? 'Создайте пространство слева, чтобы начать'
                    : 'Нет открытых вкладок'}
                </p>
                {spaces.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void openSpaceTab(spaces[0].id)}
                    className="mt-4 inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs text-muted transition-colors hover:border-accent/50 hover:text-ink"
                  >
                    <LayoutGrid size={14} aria-hidden />
                    Открыть граф
                  </button>
                )}
              </div>
            )}
          </main>
        </div>
      </div>

      {/* Меню вкладки */}
      {tabMenu && (
        <div
          data-tab-menu
          className="fixed z-[70] w-52 rounded-xl border border-line bg-panel p-1.5 text-ink shadow-2xl"
          style={{
            left: Math.max(8, Math.min(tabMenu.x, window.innerWidth - 220)),
            top: Math.max(8, Math.min(tabMenu.y, window.innerHeight - 170)),
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          {[
            {
              label: 'Закрыть',
              run: () => void closeTab(tabMenu.tabId),
            },
            {
              label: 'Закрыть другие',
              run: () => void closeOtherTabs(tabMenu.tabId),
            },
            {
              label: 'Закрыть справа',
              run: () => void closeTabsToRight(tabMenu.tabId),
            },
          ].map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => {
                setTabMenu(null);
                item.run();
              }}
              className="flex w-full rounded-lg px-2.5 py-1.5 text-left text-xs text-ink transition-colors hover:bg-line/50"
            >
              {item.label}
            </button>
          ))}
        </div>
      )}

      {toast && (
        <div
          role="status"
          className="fixed bottom-5 left-1/2 z-[90] max-w-lg -translate-x-1/2 rounded-xl border border-line bg-panel px-4 py-2.5 text-center text-sm shadow-2xl"
        >
          {toast}
        </div>
      )}

      {prompt && <PromptDialog request={prompt} onClose={() => setPrompt(null)} />}
      {confirm && <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />}
      {trashOpen && (
        <TrashDialog
          refreshToken={refreshToken}
          onClose={() => setTrashOpen(false)}
          onChanged={bumpData}
        />
      )}
      {switcherOpen && (
        <VaultSwitcher
          current={vault}
          recent={recent}
          onClose={() => setSwitcherOpen(false)}
          onOpen={handleSwitchVault}
        />
      )}
      {searchOpen && (
        <SearchDialog
          initialQuery={searchInitialQuery}
          onClose={() => setSearchOpen(false)}
          onOpenNote={(spaceId, path) => {
            void openNoteTab(spaceId, path);
          }}
          onShowOnGraph={(spaceId, path) => {
            setPendingGraphFocus({ spaceId, path });
            void openSpaceTab(spaceId);
          }}
        />
      )}
      {paletteOpen && <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />}
      {settingsOpen && (
        <SettingsDialog
          settings={effectiveSettings}
          appSettings={appSettings}
          onChange={updateSettings}
          onAppSettingsChange={updateAppSettings}
          onCleanupAttachments={cleanupAttachments}
          onCreateBackup={createBackup}
          onRestoreBackup={restoreBackup}
          saveState={settingsSaveState}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {iconPickerSpaceId &&
        (() => {
          const space = spaces.find((item) => item.id === iconPickerSpaceId);
          return space ? (
            <SpaceIconDialog
              space={space}
              onClose={() => setIconPickerSpaceId(null)}
              onPick={(icon) => void handlePickSpaceIcon(space, icon)}
            />
          ) : null;
        })()}
    </div>
  );
}

function SpaceIconDialog({
  space,
  onClose,
  onPick,
}: {
  space: SpaceInfo;
  onClose: () => void;
  onPick: (icon: string | null) => void;
}) {
  const [emoji, setEmoji] = useState(
    space.icon && !SPACE_ICONS.some((item) => item.name === space.icon) ? space.icon : '',
  );
  return (
    <Modal title={`Иконка пространства «${space.name}»`} onClose={onClose} widthClass="max-w-md">
      <div className="space-y-4">
        <div className="grid grid-cols-6 gap-1.5">
          {SPACE_ICONS.map((item) => {
            const IconComponent = item.icon;
            const active = space.icon === item.name;
            return (
              <button
                key={item.name}
                type="button"
                title={item.label}
                aria-label={item.label}
                onClick={() => onPick(item.name)}
                className={`flex size-10 items-center justify-center rounded-xl border transition-colors ${
                  active
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-line text-muted hover:border-accent/40 hover:text-ink'
                }`}
              >
                <IconComponent size={17} aria-hidden />
              </button>
            );
          })}
          <button
            type="button"
            title="Без иконки"
            aria-label="Без иконки"
            onClick={() => onPick(null)}
            className={`flex size-10 items-center justify-center rounded-xl border text-xs transition-colors ${
              !space.icon
                ? 'border-accent bg-accent-soft text-accent'
                : 'border-line text-muted hover:border-accent/40 hover:text-ink'
            }`}
          >
            —
          </button>
        </div>
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            onPick(emoji.trim() || null);
          }}
        >
          <input
            value={emoji}
            onChange={(event) => setEmoji(event.target.value)}
            maxLength={8}
            placeholder="Или эмодзи: 📚"
            aria-label="Эмодзи для иконки пространства"
            className="min-w-0 flex-1 rounded-xl border border-line bg-canvas px-3 py-2 text-sm outline-none focus:border-accent/70"
          />
          <button type="submit" className={primaryButtonClass}>
            Сохранить
          </button>
        </form>
      </div>
    </Modal>
  );
}
