import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Hash, LayoutGrid, Search, X } from 'lucide-react';

import { api } from '../../lib/api';
import { errorMessage } from '../../lib/format';
import type { SearchHit, TagInfo } from '../../lib/types';

interface SearchDialogProps {
  initialQuery?: string;
  onClose: () => void;
  onOpenNote: (spaceId: string, path: string) => void;
  onShowOnGraph: (spaceId: string, path: string) => void;
}

function highlightedParts(
  snippet: string,
  highlights: Array<[number, number]>,
): Array<{
  text: string;
  marked: boolean;
}> {
  const chars = Array.from(snippet);
  if (highlights.length === 0) {
    return [{ text: snippet, marked: false }];
  }
  const ranges = highlights
    .map(([start, end]) => [Math.max(0, start), Math.min(chars.length, end)] as [number, number])
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0]);
  const parts: Array<{ text: string; marked: boolean }> = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start < cursor) {
      continue;
    }
    if (start > cursor) {
      parts.push({ text: chars.slice(cursor, start).join(''), marked: false });
    }
    parts.push({ text: chars.slice(start, end).join(''), marked: true });
    cursor = end;
  }
  if (cursor < chars.length) {
    parts.push({ text: chars.slice(cursor).join(''), marked: false });
  }
  return parts;
}

const KIND_LABELS: Record<SearchHit['kind'], string> = {
  title: 'Заголовок',
  content: 'Текст',
  tag: 'Тег',
};

/** Окно глобального поиска по всем пространствам хранилища и по тегам. */
export function SearchDialog({
  initialQuery = '',
  onClose,
  onOpenNote,
  onShowOnGraph,
}: SearchDialogProps) {
  const [query, setQuery] = useState(initialQuery);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [tags, setTags] = useState<TagInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    const trimmed = query.trim();
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(
      () => {
        void (async () => {
          try {
            if (!trimmed) {
              const list = await api.listTags(null);
              if (!cancelled) {
                setTags(list);
                setHits([]);
              }
            } else {
              const results = await api.searchVault(trimmed, null);
              if (!cancelled) {
                setHits(results);
                setTags([]);
                setIndex(0);
              }
            }
          } catch (caught) {
            if (!cancelled) {
              setError(errorMessage(caught));
            }
          } finally {
            if (!cancelled) {
              setLoading(false);
            }
          }
        })();
      },
      trimmed ? 160 : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  const activeIndex = hits.length === 0 ? 0 : Math.min(index, hits.length - 1);

  const openNote = (hit: SearchHit | undefined) => {
    if (!hit) {
      return;
    }
    onClose();
    onOpenNote(hit.spaceId, hit.path);
  };

  const showOnGraph = (hit: SearchHit | undefined) => {
    if (!hit) {
      return;
    }
    onClose();
    onShowOnGraph(hit.spaceId, hit.path);
  };

  const tagChips = useMemo(() => tags.slice(0, 80), [tags]);

  return (
    <div
      data-search-dialog
      className="fixed inset-0 z-[80] flex items-start justify-center bg-black/45 px-4 pt-[12vh] backdrop-blur-sm"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Поиск по хранилищу"
        className="flex max-h-[76vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-line bg-panel text-ink shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
          <Search size={16} className="shrink-0 text-muted" aria-hidden />
          <input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setIndex(hits.length === 0 ? 0 : Math.min(hits.length - 1, activeIndex + 1));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setIndex(Math.max(0, activeIndex - 1));
              } else if (event.key === 'Enter') {
                event.preventDefault();
                openNote(hits[activeIndex]);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                onClose();
              }
            }}
            placeholder="Поиск по заметкам: заголовки, текст или #тег…"
            aria-label="Запрос поиска по хранилищу"
            spellCheck={false}
            className="w-full bg-transparent text-sm outline-none placeholder:text-muted/70"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setIndex(0);
                inputRef.current?.focus();
              }}
              title="Очистить"
              aria-label="Очистить поиск"
              className="rounded-md p-1 text-muted hover:bg-line/50 hover:text-ink"
            >
              <X size={13} aria-hidden />
            </button>
          )}
          <kbd className="shrink-0 rounded border border-line px-1.5 py-0.5 font-mono text-[10px] text-muted">
            Esc
          </kbd>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {error && <p className="px-3 py-4 text-sm text-red-400">{error}</p>}
          {!error && loading && hits.length === 0 && tags.length === 0 && (
            <p className="px-3 py-6 text-center text-sm text-muted">Поиск…</p>
          )}
          {!error && !query.trim() && !loading && (
            <div className="space-y-3 p-2">
              <p className="px-1 text-[11px] font-medium tracking-[0.14em] text-muted uppercase">
                Теги хранилища
              </p>
              {tagChips.length === 0 ? (
                <p className="px-1 py-4 text-sm text-muted">
                  Тегов пока нет. Добавьте #тег в текст заметки или свойство tags.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {tagChips.map((tag) => (
                    <button
                      key={tag.tag}
                      type="button"
                      onClick={() => {
                        setQuery(`#${tag.tag}`);
                        setIndex(0);
                        inputRef.current?.focus();
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-line bg-canvas/50 px-2.5 py-1 text-xs text-muted transition-colors hover:border-accent/60 hover:text-accent"
                    >
                      <Hash size={11} aria-hidden />
                      {tag.tag}
                      <span className="font-mono text-[10px] opacity-60">{tag.count}</span>
                    </button>
                  ))}
                </div>
              )}
              <p className="px-1 pt-1 text-xs text-muted/70">
                Введите слово (учитываются словоформы), название заметки или тег с #.
              </p>
            </div>
          )}
          {!error && query.trim() && !loading && hits.length === 0 && (
            <p className="px-3 py-8 text-center text-sm text-muted">Ничего не найдено</p>
          )}
          {hits.length > 0 && (
            <div className="space-y-0.5">
              {hits.map((hit, i) => (
                <div
                  key={`${hit.spaceId}:${hit.path}`}
                  role="option"
                  aria-selected={i === activeIndex}
                  onMouseEnter={() => setIndex(i)}
                  className={`group flex items-start gap-3 rounded-xl px-3 py-2 transition-colors ${
                    i === activeIndex ? 'bg-accent-soft' : 'hover:bg-line/30'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => openNote(hit)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-2">
                      {hit.kind === 'tag' ? (
                        <Hash size={13} className="shrink-0 text-accent" aria-hidden />
                      ) : (
                        <FileText size={13} className="shrink-0 text-muted" aria-hidden />
                      )}
                      <span className="truncate text-sm font-medium text-ink">{hit.title}</span>
                      <span className="shrink-0 rounded-full border border-line px-1.5 py-0.5 font-mono text-[9px] text-muted">
                        {KIND_LABELS[hit.kind] ?? hit.kind}
                      </span>
                      <span className="truncate text-[11px] text-muted/70">{hit.spaceName}</span>
                    </div>
                    {hit.snippet && (
                      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted">
                        {highlightedParts(hit.snippet, hit.highlights).map((part, partIndex) =>
                          part.marked ? (
                            <mark key={partIndex} className="rounded bg-accent/30 px-0.5 text-ink">
                              {part.text}
                            </mark>
                          ) : (
                            <span key={partIndex}>{part.text}</span>
                          ),
                        )}
                      </p>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => showOnGraph(hit)}
                    title="Показать на графе"
                    aria-label={`Показать «${hit.title}» на графе`}
                    className="shrink-0 rounded-lg p-1.5 text-muted opacity-0 transition hover:bg-line/50 hover:text-accent group-hover:opacity-100 focus:opacity-100"
                  >
                    <LayoutGrid size={14} aria-hidden />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
