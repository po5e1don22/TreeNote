import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '../../lib/api';
import { errorMessage } from '../../lib/format';
import { orderNotesForDisplay } from '../../lib/noteTree';
import { registerFlusher } from '../../lib/saveFlush';
import { findNoteByWikilink } from '../../lib/wikilinks';
import { createNoteNearSource } from '../graph/wikilinkPlacement';
import type { NoteDocument, NoteSummary } from '../../lib/types';
import { MarkdownEditor } from '../editor/MarkdownEditor';

interface BranchViewProps {
  tabId: string;
  spaceId: string;
  rootPath: string;
  revision: number;
  refreshToken: number;
  autosaveDelayMs: number;
  onOpenNote: (spaceId: string, path: string) => void;
  onToast: (message: string) => void;
  onChanged: () => void;
}

/** Режим «Ветка»: выбранная заметка и все её потомки одним непрерывным полотном. */
export function BranchView({
  tabId,
  spaceId,
  rootPath,
  revision,
  refreshToken,
  autosaveDelayMs,
  onOpenNote,
  onToast,
  onChanged,
}: BranchViewProps) {
  const [notes, setNotes] = useState<NoteSummary[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .listNotes(spaceId)
      .then((list) => {
        if (!cancelled) {
          setNotes(list);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          onToast(errorMessage(caught));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [spaceId, revision, refreshToken, onToast]);

  if (!notes) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted">
        Загрузка ветки…
      </div>
    );
  }

  const inSubtree = new Set<string>();
  if (notes.some((note) => note.path === rootPath)) {
    inSubtree.add(rootPath);
    let changed = true;
    while (changed) {
      changed = false;
      for (const note of notes) {
        if (note.parent !== null && inSubtree.has(note.parent) && !inSubtree.has(note.path)) {
          inSubtree.add(note.path);
          changed = true;
        }
      }
    }
  }
  const sections = orderNotesForDisplay(notes).filter(({ note }) => inSubtree.has(note.path));

  if (sections.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted">
        Заметка не найдена — возможно, она удалена или переименована.
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl px-6 py-6">
        <p className="font-mono text-[10px] tracking-[0.18em] text-muted uppercase">
          Ветка · {sections.length} заметк
          {sections.length === 1 ? 'а' : sections.length < 5 ? 'и' : ''}
        </p>
        {sections.map(({ note }, index) => (
          <section
            key={note.path}
            className={`${index === 0 ? 'mt-4' : 'mt-8 border-t border-line pt-6'}`}
          >
            <button
              type="button"
              onClick={() => onOpenNote(spaceId, note.path)}
              title="Открыть заметку отдельной вкладкой"
              className="text-left font-serif text-xl font-semibold tracking-tight transition-colors hover:text-accent"
            >
              {note.title}
            </button>
            <BranchNoteEditor
              flusherId={`${tabId}:${note.path}`}
              spaceId={spaceId}
              path={note.path}
              refreshToken={refreshToken}
              autosaveDelayMs={autosaveDelayMs}
              linkIndex={notes.map((item) => ({ path: item.path, title: item.title }))}
              onOpenNote={(targetPath) => onOpenNote(spaceId, targetPath)}
              onToast={onToast}
              onChanged={onChanged}
            />
          </section>
        ))}
      </div>
    </div>
  );
}

interface BranchNoteEditorProps {
  flusherId: string;
  spaceId: string;
  path: string;
  refreshToken: number;
  autosaveDelayMs: number;
  linkIndex: Array<{ path: string; title: string }>;
  onOpenNote: (path: string) => void;
  onToast: (message: string) => void;
  onChanged: () => void;
}

/** Редактор одной заметки внутри ветки со своим автосохранением. */
function BranchNoteEditor({
  flusherId,
  spaceId,
  path,
  refreshToken,
  autosaveDelayMs,
  linkIndex,
  onOpenNote,
  onToast,
  onChanged,
}: BranchNoteEditorProps) {
  const [doc, setDoc] = useState<NoteDocument | null>(null);
  const [content, setContent] = useState('');
  const [saved, setSaved] = useState(true);
  const docRef = useRef<NoteDocument | null>(null);
  const contentRef = useRef('');
  const baseHashRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  const apply = useCallback((next: NoteDocument) => {
    docRef.current = next;
    contentRef.current = next.content;
    baseHashRef.current = next.baseHash;
    dirtyRef.current = false;
    setDoc(next);
    setContent(next.content);
    setSaved(true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .getNote(spaceId, path)
      .then((fresh) => {
        if (!cancelled) {
          apply(fresh);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          onToast(errorMessage(caught));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [spaceId, path, apply, onToast]);

  const save = async (): Promise<void> => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const current = docRef.current;
    if (!dirtyRef.current || savingRef.current || !current) {
      return;
    }
    dirtyRef.current = false;
    savingRef.current = true;
    const text = contentRef.current;
    try {
      const result = await api.saveNote(spaceId, current.path, text, baseHashRef.current);
      baseHashRef.current = result.baseHash;
      if (contentRef.current !== text) {
        dirtyRef.current = true;
      }
      setSaved(!dirtyRef.current);
      if (result.conflictPath) {
        onToast(`Файл изменился на диске. Сохранена конфликтная копия: ${result.conflictPath}`);
      }
      onChanged();
    } catch (caught) {
      dirtyRef.current = true;
      setSaved(false);
      onToast(`Не удалось сохранить «${current.title}»: ${errorMessage(caught)}`);
    } finally {
      savingRef.current = false;
      if (dirtyRef.current) {
        timerRef.current = window.setTimeout(() => {
          void save();
        }, autosaveDelayMs);
      }
    }
  };

  useEffect(() => registerFlusher(flusherId, save));

  // Внешние изменения файла — обновляем, если нет локальных правок.
  useEffect(() => {
    if (refreshToken === 0 || !docRef.current || dirtyRef.current) {
      return undefined;
    }
    let cancelled = false;
    api
      .getNote(spaceId, path)
      .then((fresh) => {
        if (
          !cancelled &&
          docRef.current &&
          !dirtyRef.current &&
          fresh.baseHash !== docRef.current.baseHash
        ) {
          apply(fresh);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [refreshToken, spaceId, path, apply]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      if (dirtyRef.current && docRef.current && !savingRef.current) {
        const current = docRef.current;
        dirtyRef.current = false;
        void api
          .saveNote(spaceId, current.path, contentRef.current, baseHashRef.current)
          .catch(() => {});
      }
    },
    [spaceId],
  );

  if (!doc) {
    return <p className="mt-3 text-xs text-muted">Загрузка…</p>;
  }

  return (
    <div className="mt-2">
      <MarkdownEditor
        value={content}
        ariaLabel={`Текст заметки «${doc.title}»`}
        linkTitles={linkIndex.filter((item) => item.path !== path).map((item) => item.title)}
        onOpenWikilink={(target) => {
          void (async () => {
            const found = findNoteByWikilink(linkIndex, target);
            if (found) {
              if (found.path !== path) {
                onOpenNote(found.path);
              }
              return;
            }
            const title = target.trim();
            if (!title) {
              return;
            }
            try {
              const created = await createNoteNearSource(spaceId, path, title);
              onChanged();
              if (created.path !== path) {
                onOpenNote(created.path);
              }
            } catch (caught) {
              onToast(errorMessage(caught));
            }
          })();
        }}
        onOpenUrl={(url) => {
          void api.openUrl(url).catch((caught: unknown) => onToast(errorMessage(caught)));
        }}
        onChange={(value) => {
          contentRef.current = value;
          setContent(value);
          dirtyRef.current = true;
          setSaved(false);
          if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current);
          }
          timerRef.current = window.setTimeout(() => {
            void save();
          }, autosaveDelayMs);
        }}
      />
      <p className="px-8 text-right font-mono text-[10px] text-muted">
        {saved ? 'Сохранено' : 'Есть изменения'}
      </p>
    </div>
  );
}
