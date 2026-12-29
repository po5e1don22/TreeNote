import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { LayoutGrid, Star, Trash2 } from 'lucide-react';

import { ConfirmDialog, type ConfirmRequest } from '../../components/ConfirmDialog';
import { api } from '../../lib/api';
import { errorMessage } from '../../lib/format';
import { registerFlusher } from '../../lib/saveFlush';
import type { NoteDocument } from '../../lib/types';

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

interface NoteEditorProps {
  tabId: string;
  spaceId: string;
  path: string;
  refreshToken: number;
  onRenamed: (newPath: string) => void;
  onDeleted: () => void;
  onOpenGraph: () => void;
  onToast: (message: string) => void;
  onChanged: () => void;
}

/**
 * Редактор одной заметки во вкладке (этап 2: текстовый Markdown; на этапе 3
 * его заменит CodeMirror с Live Preview). Сохранение — с задержкой и сериализацией.
 */
export function NoteEditor({
  tabId,
  spaceId,
  path,
  refreshToken,
  onRenamed,
  onDeleted,
  onOpenGraph,
  onToast,
  onChanged,
}: NoteEditorProps) {
  const [doc, setDoc] = useState<NoteDocument | null>(null);
  const [content, setContent] = useState('');
  const [titleDraft, setTitleDraft] = useState('');
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [favorite, setFavorite] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);

  const docRef = useRef<NoteDocument | null>(null);
  const contentRef = useRef('');
  const baseHashRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const skipRenameRef = useRef(false);
  const pathRef = useRef(path);
  const spaceIdRef = useRef(spaceId);

  useEffect(() => {
    pathRef.current = path;
  }, [path]);
  useEffect(() => {
    spaceIdRef.current = spaceId;
  }, [spaceId]);

  const applyDocument = useCallback((next: NoteDocument) => {
    docRef.current = next;
    baseHashRef.current = next.baseHash;
    contentRef.current = next.content;
    dirtyRef.current = false;
    setDoc(next);
    setContent(next.content);
    setTitleDraft(next.title);
    setSaveState('idle');
  }, []);

  const loadNote = useCallback(
    async (targetSpace: string, targetPath: string) => {
      try {
        const fresh = await api.getNote(targetSpace, targetPath);
        applyDocument(fresh);
        const list = await api.listNotes(targetSpace);
        const summary = list.find((item) => item.path === targetPath);
        if (summary) {
          setFavorite(summary.favorite);
        }
      } catch (caught) {
        onToast(errorMessage(caught));
      }
    },
    [applyDocument, onToast],
  );

  // Загрузка при монтировании и при смене пути (если он изменился не из-за переименования здесь).
  useEffect(() => {
    if (docRef.current?.path === path && spaceIdRef.current === spaceId) {
      return;
    }
    spaceIdRef.current = spaceId;
    pathRef.current = path;
    void loadNote(spaceId, path);
  }, [spaceId, path, loadNote]);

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
      const current = docRef.current;
      const currentSpace = spaceIdRef.current;
      if (!current) {
        break;
      }
      const text = contentRef.current;
      const base = baseHashRef.current;
      dirtyRef.current = false;
      savingRef.current = true;
      setSaveState('saving');

      const run = (async () => {
        try {
          const result = await api.saveNote(currentSpace, current.path, text, base);
          if (docRef.current === current) {
            baseHashRef.current = result.baseHash;
            if (contentRef.current !== text) {
              dirtyRef.current = true;
            }
            setSaveState(dirtyRef.current ? 'dirty' : 'saved');
          }
          if (result.conflictPath) {
            onToast(`Файл изменился на диске. Сохранена конфликтная копия: ${result.conflictPath}`);
          }
          onChanged();
        } catch (caught) {
          if (docRef.current === current) {
            dirtyRef.current = true;
            setSaveState('error');
          }
          failed = true;
          onToast(`Не удалось сохранить «${current.title}»: ${errorMessage(caught)}`);
        } finally {
          savingRef.current = false;
        }
      })();
      inFlightRef.current = run;
      await run;
    }
  }, [onChanged, onToast]);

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

  const commitRename = async () => {
    const current = docRef.current;
    if (!current) {
      return;
    }
    const desired = titleDraft.trim();
    if (!desired || desired === current.title) {
      setTitleDraft(current.title);
      return;
    }
    await flushSave();
    if (dirtyRef.current) {
      setTitleDraft(current.title);
      onToast('Не удалось сохранить заметку — переименование отменено');
      return;
    }
    try {
      const result = await api.renameNote(spaceIdRef.current, current.path, desired);
      applyDocument(result.note);
      if (result.updatedLinks > 0) {
        onToast(`Ссылки на заметку обновлены: ${result.updatedLinks}`);
      }
      if (result.note.path !== current.path) {
        onRenamed(result.note.path);
      }
      onChanged();
    } catch (caught) {
      onToast(errorMessage(caught));
      setTitleDraft(current.title);
    }
  };

  const requestDelete = () => {
    setConfirm({
      title: 'Удалить заметку?',
      message: `Заметка «${docRef.current?.title ?? ''}» вместе с вложенными будет перемещена в корзину. Её можно будет восстановить.`,
      confirmLabel: 'Удалить',
      onConfirm: async () => {
        await flushSave();
        if (dirtyRef.current) {
          throw new Error('Не удалось сохранить заметку — удаление отменено');
        }
        const current = docRef.current;
        if (!current) {
          return;
        }
        await api.deleteNote(spaceIdRef.current, current.path);
        dirtyRef.current = false;
        docRef.current = null;
        onChanged();
        onDeleted();
      },
    });
  };

  const toggleFavorite = async () => {
    const current = docRef.current;
    if (!current) {
      return;
    }
    try {
      const next = await api.toggleFavorite(spaceIdRef.current, current.path);
      setFavorite(next);
      onChanged();
    } catch (caught) {
      onToast(errorMessage(caught));
    }
  };

  // Внешний сброс правок (перед закрытием вкладки, удалением, сменой хранилища).
  useEffect(() => registerFlusher(tabId, flushSave), [tabId, flushSave]);

  // Сохранение при потере фокуса окном и при размонтировании вкладки.
  useEffect(() => {
    const onBlur = () => {
      void flushSave();
    };
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('blur', onBlur);
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (dirtyRef.current && !savingRef.current && docRef.current) {
        // Вкладка закрывается/переключается: досохраняем последние правки без ожидания.
        const current = docRef.current;
        dirtyRef.current = false;
        void api
          .saveNote(spaceIdRef.current, current.path, contentRef.current, baseHashRef.current)
          .catch(() => {});
      }
    };
  }, [flushSave]);

  // Внешние изменения файла: обновляем содержимое, если нет несохранённых правок.
  useEffect(() => {
    if (refreshToken === 0) {
      return undefined;
    }
    const current = docRef.current;
    if (!current || dirtyRef.current || savingRef.current) {
      return undefined;
    }
    let cancelled = false;
    api
      .getNote(spaceIdRef.current, current.path)
      .then((fresh) => {
        if (cancelled || docRef.current !== current || dirtyRef.current) {
          return;
        }
        if (fresh.baseHash !== current.baseHash) {
          applyDocument(fresh);
        }
      })
      .catch(() => {
        // заметку могли удалить снаружи — вкладку закроет валидация состояния
      });
    return () => {
      cancelled = true;
    };
  }, [refreshToken, applyDocument]);

  const handleTitleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  };

  if (!doc) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted">
        Загрузка заметки…
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-3 border-b border-line px-6 py-3">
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
                setTitleDraft(doc.title);
                event.currentTarget.blur();
              }
            }}
            aria-label="Заголовок заметки"
            spellCheck={false}
            className="w-full truncate rounded-lg bg-transparent px-1 py-0.5 text-lg font-semibold tracking-tight outline-none focus:bg-line/25"
          />
        </form>
        <span className={`shrink-0 font-mono text-[11px] ${SAVE_CLASSES[saveState]}`} role="status">
          {SAVE_LABELS[saveState]}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            title={favorite ? 'Убрать из избранного' : 'В избранное'}
            aria-label={favorite ? 'Убрать из избранного' : 'В избранное'}
            onClick={() => void toggleFavorite()}
            className={`rounded-lg p-1.5 transition-colors hover:bg-line/50 ${
              favorite ? 'text-accent' : 'text-muted hover:text-ink'
            }`}
          >
            <Star size={15} className={favorite ? 'fill-accent' : ''} aria-hidden />
          </button>
          <button
            type="button"
            title="Открыть на графе"
            aria-label="Открыть на графе"
            onClick={onOpenGraph}
            className="rounded-lg p-1.5 text-muted transition-colors hover:bg-line/50 hover:text-ink"
          >
            <LayoutGrid size={15} aria-hidden />
          </button>
          <button
            type="button"
            title="Удалить в корзину"
            aria-label="Удалить заметку в корзину"
            onClick={requestDelete}
            className="rounded-lg p-1.5 text-muted transition-colors hover:bg-line/50 hover:text-red-300"
          >
            <Trash2 size={15} aria-hidden />
          </button>
        </div>
      </div>
      <textarea
        value={content}
        onChange={(event) => handleContentChange(event.target.value)}
        placeholder="Пишите заметку в Markdown…"
        spellCheck={false}
        aria-label="Текст заметки"
        className="min-h-0 flex-1 resize-none bg-transparent px-8 py-6 text-[15px] leading-7 outline-none placeholder:text-muted/60"
      />
      {confirm && <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />}
    </div>
  );
}
