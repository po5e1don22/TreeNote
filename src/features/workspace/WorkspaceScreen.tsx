import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { FilePlus, FolderOpen, GitBranch, Pencil, Plus, Trash2 } from 'lucide-react';

import { ConfirmDialog, type ConfirmRequest } from '../../components/ConfirmDialog';
import { PromptDialog, type PromptRequest } from '../../components/PromptDialog';
import { ThemeToggle } from '../../components/ThemeToggle';
import { api } from '../../lib/api';
import { errorMessage } from '../../lib/format';
import { orderNotesForDisplay } from '../../lib/noteTree';
import type { NoteDocument, NoteSummary, RecentVault, SpaceInfo, VaultInfo } from '../../lib/types';
import { TrashDialog } from './TrashDialog';
import { VaultSwitcher } from './VaultSwitcher';

type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

const SAVE_LABELS: Record<SaveState, string> = {
  idle: '',
  dirty: 'Есть изменения',
  saving: 'Сохранение…',
  saved: 'Сохранено',
  error: 'Ошибка сохранения',
};

const SAVE_CLASSES: Record<SaveState, string> = {
  idle: 'text-muted',
  dirty: 'text-muted',
  saving: 'text-muted',
  saved: 'text-accent',
  error: 'text-red-400',
};

const AUTOSAVE_DELAY_MS = 700;

interface WorkspaceScreenProps {
  vault: VaultInfo;
  recent: RecentVault[];
  refreshToken: number;
  onSwitchVault: (path: string) => Promise<void>;
}

/** Заметки, входящие в поддерево указанной (включая её саму). */
function collectSubtree(notes: NoteSummary[], rootPath: string): Set<string> {
  const result = new Set<string>([rootPath]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const note of notes) {
      if (note.parent !== null && result.has(note.parent) && !result.has(note.path)) {
        result.add(note.path);
        changed = true;
      }
    }
  }
  return result;
}

/** Основной экран этапа 1: пространства, заметки, редактор, корзина. */
export function WorkspaceScreen({
  vault,
  recent,
  refreshToken,
  onSwitchVault,
}: WorkspaceScreenProps) {
  const [spaces, setSpaces] = useState<SpaceInfo[]>([]);
  const [activeSpaceId, setActiveSpaceId] = useState<string | null>(null);
  // Заметки хранятся вместе с id пространства: при переключении старое не мелькает.
  const [notesData, setNotesData] = useState<{ spaceId: string; items: NoteSummary[] } | null>(
    null,
  );
  const [activeNote, setActiveNote] = useState<NoteDocument | null>(null);
  const [content, setContent] = useState('');
  const [titleDraft, setTitleDraft] = useState('');
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [dataVersion, setDataVersion] = useState(0);

  const [prompt, setPrompt] = useState<PromptRequest | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Состояние координатора сохранения живёт в refs, чтобы таймеры и асинхронные
  // обработчики всегда видели актуальные значения.
  const contentRef = useRef('');
  const baseHashRef = useRef<string | null>(null);
  const activeNoteRef = useRef<NoteDocument | null>(null);
  const activeSpaceRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const skipRenameRef = useRef(false);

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

  // ───────────── Сохранение и загрузка заметки ─────────────

  const flushSave = useCallback(async (): Promise<void> => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    let failed = false;
    for (;;) {
      if (savingRef.current && inFlightRef.current) {
        await inFlightRef.current;
      }
      if (!dirtyRef.current || failed) {
        break;
      }
      const doc = activeNoteRef.current;
      const spaceId = activeSpaceRef.current;
      if (!doc || !spaceId) {
        break;
      }
      const text = contentRef.current;
      const base = baseHashRef.current;
      dirtyRef.current = false;
      savingRef.current = true;
      setSaveState('saving');

      const run = (async () => {
        try {
          const result = await api.saveNote(spaceId, doc.path, text, base);
          if (activeNoteRef.current === doc) {
            baseHashRef.current = result.baseHash;
            if (contentRef.current !== text) {
              dirtyRef.current = true;
            }
            setSaveState(dirtyRef.current ? 'dirty' : 'saved');
          }
          if (result.conflictPath) {
            showToast(
              `Файл изменился на диске. Сохранена конфликтная копия: ${result.conflictPath}`,
            );
          }
          bumpData();
        } catch (caught) {
          if (activeNoteRef.current === doc) {
            dirtyRef.current = true;
            setSaveState('error');
          }
          failed = true;
          showToast(`Не удалось сохранить «${doc.title}»: ${errorMessage(caught)}`);
        } finally {
          savingRef.current = false;
        }
      })();
      inFlightRef.current = run;
      await run;
    }
  }, [bumpData, showToast]);

  const openNote = useCallback(
    async (spaceId: string, path: string) => {
      try {
        const doc = await api.getNote(spaceId, path);
        activeNoteRef.current = doc;
        activeSpaceRef.current = spaceId;
        baseHashRef.current = doc.baseHash;
        contentRef.current = doc.content;
        dirtyRef.current = false;
        setActiveNote(doc);
        setContent(doc.content);
        setTitleDraft(doc.title);
        setSaveState('idle');
        void api.setUiState({ activeSpaceId: spaceId, activeNotePath: doc.path }).catch(() => {});
      } catch (caught) {
        showToast(errorMessage(caught));
        bumpData();
      }
    },
    [bumpData, showToast],
  );

  const selectNote = useCallback(
    async (spaceId: string, path: string) => {
      if (activeNoteRef.current?.path === path && activeSpaceRef.current === spaceId) {
        return;
      }
      await flushSave();
      if (dirtyRef.current) {
        return;
      }
      await openNote(spaceId, path);
    },
    [flushSave, openNote],
  );

  const selectSpace = useCallback(
    async (spaceId: string) => {
      if (spaceId === activeSpaceRef.current) {
        return;
      }
      await flushSave();
      if (dirtyRef.current) {
        return;
      }
      activeNoteRef.current = null;
      baseHashRef.current = null;
      contentRef.current = '';
      dirtyRef.current = false;
      setActiveNote(null);
      setContent('');
      setTitleDraft('');
      setSaveState('idle');
      setActiveSpaceId(spaceId);
      activeSpaceRef.current = spaceId;
      void api.setUiState({ activeSpaceId: spaceId, activeNotePath: null }).catch(() => {});
    },
    [flushSave],
  );

  const handleContentChange = (value: string) => {
    contentRef.current = value;
    setContent(value);
    dirtyRef.current = true;
    setSaveState('dirty');
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void flushSave();
    }, AUTOSAVE_DELAY_MS);
  };

  const commitRename = useCallback(async () => {
    const doc = activeNoteRef.current;
    const spaceId = activeSpaceRef.current;
    if (!doc || !spaceId) {
      return;
    }
    const desired = titleDraft.trim();
    if (!desired || desired === doc.title) {
      setTitleDraft(doc.title);
      return;
    }
    await flushSave();
    if (dirtyRef.current) {
      setTitleDraft(doc.title);
      showToast('Не удалось сохранить заметку — переименование отменено');
      return;
    }
    try {
      const result = await api.renameNote(spaceId, doc.path, desired);
      if (activeNoteRef.current?.path === doc.path) {
        activeNoteRef.current = result.note;
        baseHashRef.current = result.note.baseHash;
        contentRef.current = result.note.content;
        dirtyRef.current = false;
        setActiveNote(result.note);
        setContent(result.note.content);
        setTitleDraft(result.note.title);
        setSaveState('idle');
        if (result.note.path !== doc.path) {
          void api
            .setUiState({ activeSpaceId: spaceId, activeNotePath: result.note.path })
            .catch(() => {});
        }
      }
      if (result.updatedLinks > 0) {
        showToast(`Ссылки на заметку обновлены: ${result.updatedLinks}`);
      }
      bumpData();
    } catch (caught) {
      showToast(errorMessage(caught));
      setTitleDraft(doc.title);
    }
  }, [bumpData, flushSave, showToast, titleDraft]);

  // ───────────── Загрузка данных и реакция на внешние изменения ─────────────

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [spaceList, ui] = await Promise.all([api.listSpaces(), api.getUiState()]);
        if (cancelled) {
          return;
        }
        setSpaces(spaceList);
        setActiveSpaceId((current) => {
          if (current && spaceList.some((space) => space.id === current)) {
            return current;
          }
          const preferred =
            spaceList.find((space) => space.id === ui.activeSpaceId) ?? spaceList[0];
          return preferred ? preferred.id : null;
        });
      } catch (caught) {
        if (!cancelled) {
          showToast(errorMessage(caught));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dataVersion, refreshToken, showToast]);

  useEffect(() => {
    activeSpaceRef.current = activeSpaceId;
    if (!activeSpaceId) {
      return undefined;
    }
    let cancelled = false;
    api
      .listNotes(activeSpaceId)
      .then((list) => {
        if (!cancelled) {
          setNotesData({ spaceId: activeSpaceId, items: list });
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          showToast(errorMessage(caught));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeSpaceId, dataVersion, refreshToken, showToast]);

  // Внешнее изменение файлов: обновляем открытую заметку, если в ней нет правок.
  useEffect(() => {
    if (refreshToken === 0) {
      return undefined;
    }
    const doc = activeNoteRef.current;
    const spaceId = activeSpaceRef.current;
    if (!doc || !spaceId || dirtyRef.current) {
      return undefined;
    }
    let cancelled = false;
    api
      .getNote(spaceId, doc.path)
      .then((fresh) => {
        if (cancelled || activeNoteRef.current !== doc || dirtyRef.current) {
          return;
        }
        activeNoteRef.current = fresh;
        baseHashRef.current = fresh.baseHash;
        contentRef.current = fresh.content;
        setActiveNote(fresh);
        setContent(fresh.content);
      })
      .catch((caught) => {
        if (
          !cancelled &&
          activeNoteRef.current === doc &&
          errorMessage(caught).includes('не найдено')
        ) {
          activeNoteRef.current = null;
          baseHashRef.current = null;
          contentRef.current = '';
          dirtyRef.current = false;
          setActiveNote(null);
          setContent('');
          setTitleDraft('');
          setSaveState('idle');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  // Сохранение при потере фокуса окном; очистка таймеров при размонтировании.
  useEffect(() => {
    const onBlur = () => {
      void flushSave();
    };
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('blur', onBlur);
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [flushSave]);

  // ───────────── Действия пользователя ─────────────

  const activeSpace = useMemo(
    () => spaces.find((space) => space.id === activeSpaceId) ?? null,
    [spaces, activeSpaceId],
  );
  const notes = useMemo(
    () => (notesData && notesData.spaceId === activeSpaceId ? notesData.items : []),
    [notesData, activeSpaceId],
  );
  const orderedNotes = useMemo(() => orderNotesForDisplay(notes), [notes]);
  const totalNotes = useMemo(
    () => spaces.reduce((sum, space) => sum + space.noteCount, 0),
    [spaces],
  );

  const clearActiveNote = () => {
    activeNoteRef.current = null;
    baseHashRef.current = null;
    contentRef.current = '';
    dirtyRef.current = false;
    setActiveNote(null);
    setContent('');
    setTitleDraft('');
    setSaveState('idle');
  };

  const openCreateSpace = () => {
    setPrompt({
      title: 'Новое пространство',
      label: 'Название пространства',
      submitLabel: 'Создать',
      onSubmit: async (name) => {
        const created = await api.createSpace(name);
        await selectSpace(created.id);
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
      onConfirm: async () => {
        await flushSave();
        if (dirtyRef.current) {
          throw new Error('Не удалось сохранить текущую заметку — удаление отменено');
        }
        await api.deleteSpace(space.id);
        if (activeSpaceRef.current === space.id) {
          clearActiveNote();
          const next = spaces.find((item) => item.id !== space.id) ?? null;
          activeSpaceRef.current = next?.id ?? null;
          setActiveSpaceId(next?.id ?? null);
          void api
            .setUiState({ activeSpaceId: next?.id ?? null, activeNotePath: null })
            .catch(() => {});
        }
        bumpData();
      },
    });
  };

  const openCreateNote = (parent: string | null) => {
    const spaceId = activeSpaceRef.current;
    if (!spaceId) {
      return;
    }
    setPrompt({
      title: parent ? 'Дочерняя заметка' : 'Новая заметка',
      label: 'Название заметки',
      initialValue: 'Новая заметка',
      submitLabel: 'Создать',
      onSubmit: async (title) => {
        await flushSave();
        if (dirtyRef.current) {
          throw new Error('Не удалось сохранить текущую заметку — создание отменено');
        }
        const created = await api.createNote(spaceId, title, parent);
        bumpData();
        await openNote(spaceId, created.path);
      },
    });
  };

  const openDeleteNote = (note: NoteSummary) => {
    const spaceId = activeSpaceRef.current;
    if (!spaceId) {
      return;
    }
    const subtree = collectSubtree(notes, note.path);
    const childrenCount = subtree.size - 1;
    setConfirm({
      title: 'Удалить заметку?',
      message:
        childrenCount > 0
          ? `Заметка «${note.title}» и ${childrenCount} вложенных заметок будут перемещены в корзину. Их можно будет восстановить.`
          : `Заметка «${note.title}» будет перемещена в корзину. Её можно будет восстановить.`,
      onConfirm: async () => {
        const deletesActive =
          activeNoteRef.current !== null && subtree.has(activeNoteRef.current.path);
        if (deletesActive) {
          await flushSave();
          if (dirtyRef.current) {
            throw new Error('Не удалось сохранить заметку — удаление отменено');
          }
        }
        await api.deleteNote(spaceId, note.path);
        if (deletesActive) {
          clearActiveNote();
          void api.setUiState({ activeSpaceId: spaceId, activeNotePath: null }).catch(() => {});
        }
        bumpData();
      },
    });
  };

  const handleTitleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  };

  const handleOpenVault = async (path: string) => {
    await flushSave();
    if (dirtyRef.current) {
      throw new Error('Не удалось сохранить текущую заметку — переключение отменено');
    }
    await onSwitchVault(path);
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
        </div>
        <div className="flex shrink-0 items-center gap-1">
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
        {/* Пространства */}
        <aside className="flex w-60 shrink-0 flex-col border-r border-line bg-panel/30">
          <div className="flex items-center justify-between px-4 pt-4 pb-2">
            <h2 className="text-[11px] font-medium tracking-[0.16em] text-muted uppercase">
              Пространства
            </h2>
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
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {spaces.length === 0 ? (
              <p className="px-2 py-3 text-xs leading-relaxed text-muted">
                Пространств пока нет. Создайте первое — это папка внутри хранилища.
              </p>
            ) : (
              <ul className="space-y-0.5">
                {spaces.map((space) => {
                  const isActive = space.id === activeSpaceId;
                  return (
                    <li
                      key={space.id}
                      className={`group flex items-center gap-1 rounded-lg pr-1 transition-colors ${
                        isActive
                          ? 'bg-accent-soft text-ink'
                          : 'text-muted hover:bg-line/30 hover:text-ink'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => void selectSpace(space.id)}
                        className="min-w-0 flex-1 px-3 py-2 text-left"
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-medium">{space.name}</span>
                          <span className="shrink-0 font-mono text-[10px] text-muted">
                            {space.noteCount}
                          </span>
                        </span>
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
          <div className="border-t border-line px-4 py-3 font-mono text-[10px] text-muted">
            {spaces.length} пр. · {totalNotes} зам.
          </div>
        </aside>

        {/* Заметки активного пространства */}
        <section className="flex w-72 shrink-0 flex-col border-r border-line bg-panel/15">
          <div className="flex items-center justify-between px-4 pt-4 pb-2">
            <h2 className="truncate text-[11px] font-medium tracking-[0.16em] text-muted uppercase">
              {activeSpace ? activeSpace.name : 'Заметки'}
            </h2>
            {activeSpace && (
              <button
                type="button"
                onClick={() => openCreateNote(null)}
                title="Новая заметка"
                aria-label="Новая заметка"
                className="rounded-md p-1 text-muted transition-colors hover:bg-line/50 hover:text-ink"
              >
                <FilePlus size={15} aria-hidden />
              </button>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {!activeSpace ? (
              <p className="px-2 py-3 text-xs leading-relaxed text-muted">
                Выберите или создайте пространство слева.
              </p>
            ) : notes.length === 0 ? (
              <div className="px-2 py-4">
                <p className="text-xs leading-relaxed text-muted">
                  В этом пространстве пока нет заметок.
                </p>
                <button
                  type="button"
                  onClick={() => openCreateNote(null)}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-xs text-muted transition-colors hover:border-accent/50 hover:text-ink"
                >
                  <Plus size={13} aria-hidden />
                  Создать первую
                </button>
              </div>
            ) : (
              <ul className="space-y-0.5">
                {orderedNotes.map(({ note, depth }) => {
                  const isActive =
                    activeNote?.path === note.path && activeSpaceId === activeSpace.id;
                  return (
                    <li
                      key={note.path}
                      className={`group flex items-center gap-0.5 rounded-lg pr-1 transition-colors ${
                        isActive
                          ? 'bg-accent-soft text-ink'
                          : 'text-muted hover:bg-line/30 hover:text-ink'
                      }`}
                      style={{ paddingLeft: 6 + depth * 14 }}
                    >
                      <button
                        type="button"
                        onClick={() => void selectNote(activeSpace.id, note.path)}
                        className="min-w-0 flex-1 py-2 pr-1 text-left"
                      >
                        <span className="block truncate text-sm font-medium">{note.title}</span>
                        {note.excerpt && (
                          <span className="mt-0.5 line-clamp-1 block text-[11px] text-muted">
                            {note.excerpt}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => openCreateNote(note.path)}
                        title="Создать дочернюю заметку"
                        aria-label={`Создать дочернюю заметку к «${note.title}»`}
                        className="rounded-md p-1 text-muted opacity-0 transition hover:bg-line/60 hover:text-ink group-hover:opacity-100 focus-visible:opacity-100"
                      >
                        <Plus size={13} aria-hidden />
                      </button>
                      <button
                        type="button"
                        onClick={() => openDeleteNote(note)}
                        title="Удалить в корзину"
                        aria-label={`Удалить заметку «${note.title}» в корзину`}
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
        </section>

        {/* Редактор */}
        <main className="flex min-w-0 flex-1 flex-col">
          {activeNote ? (
            <>
              <div className="flex shrink-0 items-center gap-4 border-b border-line px-6 py-3">
                <form onSubmit={handleTitleSubmit} className="min-w-0 flex-1">
                  <input
                    value={titleDraft}
                    onChange={(event) => setTitleDraft(event.target.value)}
                    onBlur={() => {
                      if (skipRenameRef.current) {
                        skipRenameRef.current = false;
                        return;
                      }
                      void commitRename();
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        event.currentTarget.blur();
                      } else if (event.key === 'Escape') {
                        skipRenameRef.current = true;
                        setTitleDraft(activeNote.title);
                        event.currentTarget.blur();
                      }
                    }}
                    aria-label="Заголовок заметки"
                    spellCheck={false}
                    className="w-full truncate rounded-lg bg-transparent px-1 py-0.5 text-lg font-semibold tracking-tight outline-none focus:bg-line/25"
                  />
                </form>
                <span
                  className={`shrink-0 font-mono text-[11px] ${SAVE_CLASSES[saveState]}`}
                  role="status"
                >
                  {SAVE_LABELS[saveState]}
                </span>
              </div>
              <textarea
                value={content}
                onChange={(event) => handleContentChange(event.target.value)}
                placeholder="Пишите заметку в Markdown…"
                spellCheck={false}
                aria-label="Текст заметки"
                className="min-h-0 flex-1 resize-none bg-transparent px-8 py-6 text-[15px] leading-7 outline-none placeholder:text-muted/60"
              />
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <FilePlus className="text-muted/60" size={26} aria-hidden />
              <p className="mt-3 text-sm text-muted">
                {activeSpace
                  ? 'Выберите заметку слева или создайте новую'
                  : 'Создайте пространство, чтобы начать'}
              </p>
              {activeSpace && (
                <button
                  type="button"
                  onClick={() => openCreateNote(null)}
                  className="mt-4 inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs text-muted transition-colors hover:border-accent/50 hover:text-ink"
                >
                  <Plus size={14} aria-hidden />
                  Новая заметка
                </button>
              )}
            </div>
          )}
        </main>
      </div>

      {toast && (
        <div
          role="status"
          className="fixed bottom-5 left-1/2 z-[60] max-w-lg -translate-x-1/2 rounded-xl border border-line bg-panel px-4 py-2.5 text-center text-sm shadow-2xl"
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
          onOpen={handleOpenVault}
        />
      )}
    </div>
  );
}
