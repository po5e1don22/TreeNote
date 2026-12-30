import { createPortal } from 'react-dom';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
} from 'react';
import {
  Bold,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Code,
  Code2,
  FunctionSquare,
  Highlighter,
  ImagePlus,
  Link,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  LayoutGrid,
  Link2,
  List,
  ListChecks,
  ListPlus,
  ListOrdered,
  MessageSquareQuote,
  Minus,
  Pencil,
  Quote,
  Search,
  Sigma,
  Star,
  Strikethrough,
  Superscript,
  Table,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';

import { open } from '@tauri-apps/plugin-dialog';
import { getCurrentWebview } from '@tauri-apps/api/webview';

import { ConfirmDialog, type ConfirmRequest } from '../../components/ConfirmDialog';
import { Modal, primaryButtonClass, secondaryButtonClass } from '../../components/Modal';
import {
  MarkdownEditor,
  type LineAnchor,
  type MarkdownEditorHandle,
} from '../editor/MarkdownEditor';
import { PropertiesPanel } from './PropertiesPanel';
import { applyFormatToText, matchFormatShortcut, type FormatAction } from '../editor/formatting';
import { api } from '../../lib/api';
import { hydrateAttachmentImages, setAttachmentContext } from '../../lib/attachments';
import { copyToClipboard } from '../../lib/clipboard';
import { errorMessage } from '../../lib/format';
import { renderMarkdown, stripFrontmatter } from '../../lib/markdown';
import { renderMermaidDiagrams } from '../../lib/mermaid';
import { registerFlusher } from '../../lib/saveFlush';
import { toggleTaskAtLine } from '../../lib/tasks';
import { findNoteByWikilink } from '../../lib/wikilinks';
import { createNoteNearSource } from '../graph/wikilinkPlacement';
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

const TABLE_INLINE_ACTIONS = new Set<FormatAction>([
  'bold',
  'italic',
  'strike',
  'highlight',
  'inline-code',
  'link',
  'wikilink',
  'math-inline',
]);

/** Применяет инлайн-форматирование к выделению внутри редактируемой ячейки таблицы. */
function applyFormatInTableCell(action: FormatAction): boolean {
  const active = document.activeElement as HTMLElement | null;
  const cell = active?.closest?.('[data-row][data-col]') as HTMLElement | null;
  if (!cell || !cell.isContentEditable) {
    return false;
  }
  if (!TABLE_INLINE_ACTIONS.has(action)) {
    return true;
  }
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return true;
  }
  const range = selection.getRangeAt(0);
  if (!cell.contains(range.commonAncestorContainer)) {
    return true;
  }
  const pre = document.createRange();
  pre.selectNodeContents(cell);
  pre.setEnd(range.startContainer, range.startOffset);
  const start = pre.toString().length;
  const selected = range.toString();
  const end = start + selected.length;
  const source = cell.textContent ?? cell.dataset.source ?? '';
  const edit = applyFormatToText(source, start, end, action);
  if (edit.text === source) {
    return true;
  }
  cell.textContent = edit.text;
  cell.dataset.editing = '1';
  cell.dataset.source = edit.text;
  const textNode = cell.firstChild;
  if (textNode && textNode.nodeType === Node.TEXT_NODE) {
    const node = textNode as Text;
    const r = document.createRange();
    r.setStart(node, Math.min(edit.from, node.length));
    r.setEnd(node, Math.min(edit.to, node.length));
    selection.removeAllRanges();
    selection.addRange(r);
  }
  return true;
}

function clearReadingSearchMarks(container: HTMLElement | null): void {
  if (!container) {
    return;
  }
  container.querySelectorAll('mark.doc-search-hit').forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) {
      return;
    }
    parent.replaceChild(document.createTextNode(mark.textContent ?? ''), mark);
    parent.normalize();
  });
}

function highlightReadingSearch(container: HTMLElement | null, query: string): void {
  if (!container) {
    return;
  }
  clearReadingSearchMarks(container);
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return;
  }
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const text = node.nodeValue ?? '';
    if (!text || !text.toLowerCase().includes(needle)) {
      continue;
    }
    if (node.parentElement?.closest('.mermaid-diagram, .properties-panel')) {
      continue;
    }
    nodes.push(node);
  }
  for (const node of nodes) {
    const text = node.nodeValue ?? '';
    const lower = text.toLowerCase();
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    let found = lower.indexOf(needle, cursor);
    if (found === -1) {
      continue;
    }
    while (found !== -1) {
      if (found > cursor) {
        fragment.append(document.createTextNode(text.slice(cursor, found)));
      }
      const mark = document.createElement('mark');
      mark.className = 'doc-search-hit';
      mark.textContent = text.slice(found, found + needle.length);
      fragment.append(mark);
      cursor = found + needle.length;
      found = lower.indexOf(needle, cursor);
    }
    if (cursor < text.length) {
      fragment.append(document.createTextNode(text.slice(cursor)));
    }
    node.parentNode?.replaceChild(fragment, node);
  }
}

const TOOLBAR: Array<{
  action: FormatAction;
  title: string;
  icon: typeof Bold;
  groupBreak?: boolean;
}> = [
  { action: 'bold', title: 'Жирный (Ctrl+B)', icon: Bold },
  { action: 'italic', title: 'Курсив (Ctrl+I)', icon: Italic },
  { action: 'strike', title: 'Зачёркнутый (Ctrl+Shift+X)', icon: Strikethrough },
  { action: 'highlight', title: 'Выделение ==текст==', icon: Highlighter },
  { action: 'inline-code', title: 'Код в строке', icon: Code },
  { action: 'code-block', title: 'Блок кода', icon: Code2 },
  { action: 'heading-1', title: 'Заголовок 1 (Ctrl+Alt+1)', icon: Heading1, groupBreak: true },
  { action: 'heading-2', title: 'Заголовок 2 (Ctrl+Alt+2)', icon: Heading2 },
  { action: 'heading-3', title: 'Заголовок 3 (Ctrl+Alt+3)', icon: Heading3 },
  { action: 'quote', title: 'Цитата (Ctrl+Shift+Q)', icon: Quote, groupBreak: true },
  { action: 'callout', title: 'Callout-блок', icon: MessageSquareQuote },
  { action: 'bullet-list', title: 'Маркированный список (Ctrl+Shift+8)', icon: List },
  { action: 'ordered-list', title: 'Нумерованный список (Ctrl+Shift+7)', icon: ListOrdered },
  { action: 'task-list', title: 'Список задач (Ctrl+Shift+9)', icon: ListChecks },
  { action: 'table', title: 'Таблица', icon: Table, groupBreak: true },
  { action: 'divider', title: 'Горизонтальный разделитель', icon: Minus },
  { action: 'link', title: 'Внешняя ссылка [текст](url)', icon: Link, groupBreak: true },
  { action: 'wikilink', title: 'Вики-ссылка [[заметка]]', icon: Link2 },
  { action: 'footnote', title: 'Сноска', icon: Superscript },
  { action: 'math-inline', title: 'Формула в строке $…$', icon: Sigma, groupBreak: true },
  { action: 'math-block', title: 'Блочная формула $$…$$', icon: FunctionSquare },
  { action: 'mermaid', title: 'Диаграмма Mermaid', icon: Workflow },
];

interface NoteEditorProps {
  tabId: string;
  spaceId: string;
  path: string;
  revision: number;
  refreshToken: number;
  onRenamed: (newPath: string) => void;
  onDeleted: () => void;
  onOpenGraph: () => void;
  onOpenNote: (spaceId: string, path: string) => void;
  onOpenTag: (tag: string) => void;
  onToast: (message: string) => void;
  onChanged: () => void;
  spaceDir: string;
  propertiesCollapsed: boolean;
  onTogglePropertiesCollapsed: () => void;
  defaultMode: 'edit' | 'read';
  autosaveDelayMs: number;
  attachmentMode: 'ask' | 'copy' | 'link';
}

/**
 * Редактор заметки во вкладке: CodeMirror с Live Preview, режим чтения,
 * панель форматирования, обратные ссылки, автосохранение.
 */
export function NoteEditor({
  tabId,
  spaceId,
  path,
  revision,
  refreshToken,
  onRenamed,
  onDeleted,
  onOpenGraph,
  onOpenNote,
  onOpenTag,
  onToast,
  onChanged,
  spaceDir,
  propertiesCollapsed,
  onTogglePropertiesCollapsed,
  defaultMode,
  autosaveDelayMs,
  attachmentMode,
}: NoteEditorProps) {
  setAttachmentContext({ spaceDir, notePath: path });
  const [doc, setDoc] = useState<NoteDocument | null>(null);
  const [content, setContent] = useState('');
  const [titleDraft, setTitleDraft] = useState('');
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [favorite, setFavorite] = useState(false);
  const [mode, setMode] = useState<'edit' | 'read'>(defaultMode === 'read' ? 'read' : 'edit');
  const [backlinks, setBacklinks] = useState<Array<{ path: string; title: string }>>([]);
  const [noteIndex, setNoteIndex] = useState<Array<{ path: string; title: string }>>([]);
  const [showBacklinks, setShowBacklinks] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [attachmentChoice, setAttachmentChoice] = useState<{
    path: string;
    name: string;
  } | null>(null);
  const [addPropertyRequest, setAddPropertyRequest] = useState(0);
  const [editorScroller, setEditorScroller] = useState<HTMLElement | null>(null);
  const [editPropertiesHost, setEditPropertiesHost] = useState<HTMLElement | null>(null);
  const [docSearchOpen, setDocSearchOpen] = useState(false);
  const [docSearchQuery, setDocSearchQuery] = useState('');
  const [docSearchIndex, setDocSearchIndex] = useState(0);
  const docSearchInputRef = useRef<HTMLInputElement | null>(null);
  const readingSearchMarksRef = useRef<HTMLElement[]>([]);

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
  const editorHandleRef: MutableRefObject<MarkdownEditorHandle | null> = useRef(null);
  const readingRef = useRef<HTMLDivElement | null>(null);
  const contentWrapRef = useRef<HTMLDivElement | null>(null);
  const pendingAnchorRef = useRef<LineAnchor | null>(null);
  const toggleModeRef = useRef<() => void>(() => {});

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

  useEffect(() => {
    if (docRef.current?.path === path && spaceIdRef.current === spaceId) {
      return;
    }
    spaceIdRef.current = spaceId;
    pathRef.current = path;
    void loadNote(spaceId, path);
  }, [spaceId, path, loadNote]);

  // Обратные ссылки: кто ссылается на эту заметку.
  useEffect(() => {
    let cancelled = false;
    Promise.all([api.listLinks(spaceId), api.listNotes(spaceId)])
      .then(([links, notes]) => {
        if (cancelled) {
          return;
        }
        const titles = new Map(notes.map((note) => [note.path, note.title]));
        const sources = [...new Set(links.filter((l) => l.target === path).map((l) => l.source))];
        setBacklinks(
          sources.map((source) => ({ path: source, title: titles.get(source) ?? source })),
        );
        setNoteIndex(notes.map((note) => ({ path: note.path, title: note.title })));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [spaceId, path, revision, refreshToken]);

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
    }, autosaveDelayMs);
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

  // Ctrl+E — переключение «редактирование ↔ чтение».
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) {
        return;
      }
      if (event.code === 'KeyF' && !event.shiftKey) {
        if (
          document.querySelector('[data-command-palette]') !== null ||
          document.querySelector('[data-modal-backdrop]') !== null ||
          document.querySelector('[data-search-dialog]') !== null
        ) {
          return;
        }
        event.preventDefault();
        setDocSearchOpen(true);
        window.requestAnimationFrame(() => {
          docSearchInputRef.current?.focus();
          docSearchInputRef.current?.select();
        });
        return;
      }
      if (event.code !== 'KeyE') {
        return;
      }
      if (
        document.querySelector('[data-command-palette]') !== null ||
        document.querySelector('[data-modal-backdrop]') !== null
      ) {
        return;
      }
      event.preventDefault();
      toggleModeRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => registerFlusher(tabId, flushSave), [tabId, flushSave]);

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
        const current = docRef.current;
        dirtyRef.current = false;
        void api
          .saveNote(spaceIdRef.current, current.path, contentRef.current, baseHashRef.current)
          .catch(() => {});
      }
    };
  }, [flushSave]);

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
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [refreshToken, applyDocument]);

  const openWikilink = useCallback(
    async (target: string) => {
      const found = findNoteByWikilink(noteIndex, target);
      if (found) {
        if (found.path !== path) {
          onOpenNote(spaceId, found.path);
        }
        return;
      }
      const title = target.trim();
      if (!title) {
        return;
      }
      try {
        const created = await createNoteNearSource(spaceId, path, title);
        setNoteIndex((prev) => [
          ...prev.filter((item) => item.path !== created.path),
          { path: created.path, title: created.title },
        ]);
        onChanged();
        onOpenNote(spaceId, created.path);
      } catch (caught) {
        onToast(errorMessage(caught));
      }
    },
    [noteIndex, path, spaceId, onOpenNote, onChanged, onToast],
  );

  const openExternalUrl = useCallback(
    async (url: string) => {
      try {
        await api.openUrl(url);
      } catch (caught) {
        onToast(errorMessage(caught));
      }
    },
    [onToast],
  );

  const toggleMode = () => {
    if (mode === 'edit') {
      pendingAnchorRef.current = editorHandleRef.current?.captureScrollAnchor() ?? null;
    } else {
      const scroller = readingRef.current;
      if (scroller) {
        const rect = scroller.getBoundingClientRect();
        const candidates = Array.from(scroller.querySelectorAll<HTMLElement>('[data-source-line]'));
        const first = candidates.find(
          (element) => element.getBoundingClientRect().bottom > rect.top + 1,
        );
        if (first) {
          pendingAnchorRef.current = {
            line: Number(first.dataset.sourceLine),
            offset: first.getBoundingClientRect().top - rect.top,
          };
        }
      }
    }
    setMode((current) => (current === 'edit' ? 'read' : 'edit'));
  };
  useEffect(() => {
    toggleModeRef.current = toggleMode;
  });

  // Восстанавливаем позицию по строке-якорю до отрисовки кадра — без прыжка содержимого.
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    if (!anchor) {
      return;
    }
    pendingAnchorRef.current = null;
    if (mode === 'read') {
      const scroller = readingRef.current;
      if (!scroller) {
        return;
      }
      const rect = scroller.getBoundingClientRect();
      const candidates = Array.from(scroller.querySelectorAll<HTMLElement>('[data-source-line]'));
      if (candidates.length === 0) {
        return;
      }
      const exact = candidates.find(
        (element) => Number(element.dataset.sourceLine) === anchor.line,
      );
      const next = candidates.find((element) => Number(element.dataset.sourceLine) >= anchor.line);
      const target = exact ?? next ?? candidates[candidates.length - 1];
      if (target) {
        const contentTop = target.getBoundingClientRect().top - rect.top + scroller.scrollTop;
        scroller.scrollTop = Math.max(0, contentTop - anchor.offset);
      }
    } else {
      editorHandleRef.current?.scrollToAnchor(anchor);
    }
  }, [mode]);

  // Панель свойств в режиме редактирования живёт внутри области прокрутки редактора
  // (как элемент заметки) и уезжает вверх при прокрутке.
  useLayoutEffect(() => {
    if (mode !== 'edit' || !editorScroller) {
      setEditPropertiesHost(null);
      return undefined;
    }
    const host = document.createElement('div');
    host.className = 'cm-properties-host';
    const inner = document.createElement('div');
    inner.className = 'cm-properties-host-inner';
    host.appendChild(inner);
    editorScroller.appendChild(host);
    setEditPropertiesHost(inner);
    return () => {
      host.remove();
      setEditPropertiesHost(null);
    };
  }, [mode, editorScroller]);

  useLayoutEffect(() => {
    if (mode !== 'edit' || !editPropertiesHost) {
      editorHandleRef.current?.setTopInset(0);
      return undefined;
    }
    const applyInset = () => {
      const height = editPropertiesHost.getBoundingClientRect().height;
      editorHandleRef.current?.setTopInset(height > 0 ? height : 0);
    };
    applyInset();
    const observer = new ResizeObserver(applyInset);
    observer.observe(editPropertiesHost);
    return () => {
      observer.disconnect();
    };
  }, [mode, editPropertiesHost, propertiesCollapsed]);

  // Ctrl+B/I/… внутри редактируемой ячейки таблицы.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) {
        return;
      }
      const action = matchFormatShortcut(event);
      if (action && applyFormatInTableCell(action)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  const docSearchMatches = useMemo(() => {
    const needle = docSearchQuery.trim().toLowerCase();
    if (!docSearchOpen || !needle) {
      return [] as Array<[number, number]>;
    }
    const body = stripFrontmatter(content);
    const base = content.length - body.length;
    const haystack = body.toLowerCase();
    const matches: Array<[number, number]> = [];
    let position = 0;
    while (matches.length < 2000) {
      const found = haystack.indexOf(needle, position);
      if (found === -1) {
        break;
      }
      matches.push([base + found, base + found + needle.length]);
      position = found + Math.max(1, needle.length);
    }
    return matches;
  }, [content, docSearchOpen, docSearchQuery]);

  const activeDocSearchIndex =
    docSearchMatches.length === 0 ? 0 : Math.min(docSearchIndex, docSearchMatches.length - 1);

  const stepDocSearch = (delta: number) => {
    if (docSearchMatches.length === 0) {
      return;
    }
    setDocSearchIndex(
      (index) =>
        (Math.min(index, docSearchMatches.length - 1) + delta + docSearchMatches.length) %
        docSearchMatches.length,
    );
  };

  const closeDocSearch = () => {
    setDocSearchOpen(false);
    clearReadingSearchMarks(readingRef.current);
    readingSearchMarksRef.current = [];
  };

  useEffect(() => {
    if (mode !== 'read') {
      return;
    }
    if (!docSearchOpen || !docSearchQuery.trim()) {
      clearReadingSearchMarks(readingRef.current);
      readingSearchMarksRef.current = [];
      return;
    }
    highlightReadingSearch(readingRef.current, docSearchQuery);
    readingSearchMarksRef.current = Array.from(
      readingRef.current?.querySelectorAll<HTMLElement>('mark.doc-search-hit') ?? [],
    );
  }, [mode, content, docSearchOpen, docSearchQuery]);

  useEffect(() => {
    if (!docSearchOpen || docSearchMatches.length === 0) {
      return;
    }
    const current = activeDocSearchIndex;
    if (mode === 'edit') {
      const match = docSearchMatches[current];
      if (match) {
        editorHandleRef.current?.selectRange(match[0], match[1]);
      }
    } else {
      const marks = readingSearchMarksRef.current;
      marks.forEach((mark, index) => {
        mark.classList.toggle('doc-search-current', index === current);
      });
      const mark = marks[current % Math.max(1, marks.length)];
      mark?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [mode, docSearchOpen, docSearchQuery, docSearchIndex, docSearchMatches, activeDocSearchIndex]);

  useEffect(() => {
    if (mode === 'read') {
      void renderMermaidDiagrams(readingRef.current);
    }
  }, [mode, content]);

  useEffect(() => {
    if (mode === 'read') {
      hydrateAttachmentImages(readingRef.current);
    }
  }, [mode, content, spaceDir, path]);

  const requestAddProperty = () => {
    if (propertiesCollapsed) {
      onTogglePropertiesCollapsed();
    }
    setAddPropertyRequest((value) => value + 1);
  };

  const chooseAttachment = async (copy: boolean) => {
    const choice = attachmentChoice;
    setAttachmentChoice(null);
    if (!choice) {
      return;
    }
    try {
      const info = await api.importAttachment(spaceId, choice.path, copy);
      editorHandleRef.current?.insertText(info.markdown);
      if (info.deduplicated) {
        onToast('Такой файл уже есть в attachments — использовано существующее вложение');
      }
    } catch (caught) {
      onToast(errorMessage(caught));
    }
  };

  const pickAttachment = async () => {
    try {
      const selected = await open({ multiple: false, directory: false, title: 'Выбрать вложение' });
      if (typeof selected !== 'string') {
        return;
      }
      const name = selected.split(/[\\/]/).pop() || 'файл';
      if (attachmentMode === 'ask') {
        setAttachmentChoice({ path: selected, name });
        return;
      }
      try {
        const info = await api.importAttachment(spaceId, selected, attachmentMode === 'copy');
        editorHandleRef.current?.insertText(info.markdown);
        if (info.deduplicated) {
          onToast('Такой файл уже есть в attachments — использовано существующее вложение');
        }
      } catch (caught) {
        onToast(errorMessage(caught));
      }
    } catch (caught) {
      onToast(errorMessage(caught));
    }
  };

  const handlePasteImage = useCallback(
    (file: File) => {
      void (async () => {
        try {
          const buffer = await file.arrayBuffer();
          const fallbackName = `image-${Date.now()}.png`;
          const name = file.name && /\.\w+$/.test(file.name) ? file.name : fallbackName;
          const info = await api.saveAttachmentBytes(
            spaceId,
            name,
            Array.from(new Uint8Array(buffer)),
          );
          editorHandleRef.current?.insertText(info.markdown);
        } catch (caught) {
          onToast(errorMessage(caught));
        }
      })();
    },
    [spaceId, onToast],
  );

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type !== 'drop') {
          return;
        }
        for (const filePath of event.payload.paths) {
          void api
            .importAttachment(spaceId, filePath, true)
            .then((info) => {
              editorHandleRef.current?.insertText(info.markdown);
            })
            .catch((caught: unknown) => onToast(errorMessage(caught)));
        }
      })
      .then((stop) => {
        if (cancelled) {
          stop();
        } else {
          unlisten = stop;
        }
      })
      .catch(() => {
        // В браузере/без Tauri перетаскивание файлов недоступно.
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [spaceId, onToast]);

  const handleReadingClick = async (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const checkbox = target.closest<HTMLInputElement>('.task-checkbox');
    if (checkbox) {
      event.preventDefault();
      const line = Number(checkbox.dataset.taskLine ?? 0);
      if (line > 0) {
        const result = toggleTaskAtLine(contentRef.current, line);
        if (result.changed) {
          handleContentChange(result.text);
        }
      }
      return;
    }
    const tagEl = target.closest<HTMLElement>('.tag');
    if (tagEl) {
      const raw = (tagEl.textContent ?? '').replace(/^#/, '').trim();
      if (raw) {
        event.preventDefault();
        onOpenTag(raw);
        return;
      }
    }
    const wikilink = target.closest<HTMLElement>('.wikilink');
    if (wikilink) {
      event.preventDefault();
      const name = wikilink.dataset.target ?? '';
      if (name) {
        void openWikilink(name);
      }
      return;
    }
    const anchor = target.closest<HTMLAnchorElement>('a');
    if (anchor) {
      event.preventDefault();
      const href = anchor.getAttribute('href') ?? '';
      if (href.startsWith('#')) {
        // Внутренние якоря (сноски): прокручиваем к цели внутри заметки.
        const id = decodeURIComponent(href.slice(1));
        const container = readingRef.current;
        const targetEl = container?.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`);
        targetEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (targetEl) {
          const highlightEl = targetEl.closest('li') ?? targetEl;
          highlightEl.classList.add('footnote-flash');
          window.setTimeout(() => highlightEl.classList.remove('footnote-flash'), 2200);
        }
        return;
      }
      if (/^(https?:|mailto:)/i.test(href)) {
        void openExternalUrl(href);
      }
      return;
    }
    const button = target.closest('[data-code-copy]');
    if (!(button instanceof HTMLButtonElement)) {
      return;
    }
    const code = button.closest('.code-block')?.querySelector('pre code')?.textContent ?? '';
    const copied = await copyToClipboard(code);
    if (!copied) {
      onToast('Не удалось скопировать код');
      return;
    }
    const original = button.textContent ?? 'Копировать';
    button.textContent = 'Скопировано';
    window.setTimeout(() => {
      button.textContent = original;
    }, 1500);
  };

  const readingHtml = useMemo(
    () => renderMarkdown(content, { linkTitles: noteIndex.map((note) => note.title) }),
    [content, noteIndex],
  );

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
            title="Поиск в заметке (Ctrl+F)"
            aria-label="Поиск в заметке"
            onClick={() => {
              setDocSearchOpen(true);
              window.requestAnimationFrame(() => {
                docSearchInputRef.current?.focus();
                docSearchInputRef.current?.select();
              });
            }}
            className="rounded-lg p-1.5 text-muted transition-colors hover:bg-line/50 hover:text-ink"
          >
            <Search size={15} aria-hidden />
          </button>
          <button
            type="button"
            title={mode === 'edit' ? 'Режим чтения (Ctrl+E)' : 'Редактирование (Ctrl+E)'}
            aria-label={mode === 'edit' ? 'Режим чтения' : 'Редактирование'}
            onClick={toggleMode}
            className={`rounded-lg p-1.5 transition-colors hover:bg-line/50 ${
              mode === 'read' ? 'text-accent' : 'text-muted hover:text-ink'
            }`}
          >
            {mode === 'edit' ? (
              <BookOpen size={15} aria-hidden />
            ) : (
              <Pencil size={15} aria-hidden />
            )}
          </button>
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
            title={showBacklinks ? 'Скрыть обратные ссылки' : 'Показать обратные ссылки'}
            aria-label="Обратные ссылки"
            onClick={() => setShowBacklinks((value) => !value)}
            className={`rounded-lg p-1.5 transition-colors hover:bg-line/50 ${
              showBacklinks ? 'text-accent' : 'text-muted hover:text-ink'
            }`}
          >
            <Link2 size={15} aria-hidden />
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

      {mode === 'edit' && (
        <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-line bg-panel/20 px-5 py-1">
          {TOOLBAR.map(({ action, title, icon: Icon, groupBreak }) => (
            <span key={action} className="contents">
              {groupBreak && <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-line" />}
              <button
                type="button"
                title={title}
                aria-label={title}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (!applyFormatInTableCell(action)) {
                    editorHandleRef.current?.applyFormat(action);
                  }
                }}
                className="rounded-md p-1.5 text-muted transition-colors hover:bg-line/50 hover:text-ink"
              >
                <Icon size={15} aria-hidden />
              </button>
            </span>
          ))}
          <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-line" />
          <button
            type="button"
            title="Вложить файл или изображение"
            aria-label="Вложить файл или изображение"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void pickAttachment()}
            className="rounded-md p-1.5 text-muted transition-colors hover:bg-line/50 hover:text-ink"
          >
            <ImagePlus size={15} aria-hidden />
          </button>
          <button
            type="button"
            title="Добавить свойство заметки"
            aria-label="Добавить свойство заметки"
            onMouseDown={(event) => event.preventDefault()}
            onClick={requestAddProperty}
            className="rounded-md p-1.5 text-muted transition-colors hover:bg-line/50 hover:text-ink"
          >
            <ListPlus size={15} aria-hidden />
          </button>
        </div>
      )}

      {mode === 'edit' &&
        editPropertiesHost &&
        createPortal(
          <PropertiesPanel
            content={content}
            onChange={handleContentChange}
            collapsed={propertiesCollapsed}
            onToggleCollapsed={onTogglePropertiesCollapsed}
            addRequest={addPropertyRequest}
            onOpenTag={onOpenTag}
          />,
          editPropertiesHost,
        )}

      {docSearchOpen && (
        <div className="doc-search-bar flex shrink-0 items-center gap-2 border-b border-line bg-panel/30 px-5 py-1.5">
          <Search size={14} className="shrink-0 text-muted" aria-hidden />
          <input
            ref={docSearchInputRef}
            autoFocus
            value={docSearchQuery}
            onChange={(event) => {
              setDocSearchQuery(event.target.value);
              setDocSearchIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                stepDocSearch(event.shiftKey ? -1 : 1);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                closeDocSearch();
              }
            }}
            placeholder="Поиск в заметке…"
            aria-label="Поиск в текущей заметке"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-xs text-ink outline-none placeholder:text-muted/60"
          />
          <span className="shrink-0 font-mono text-[11px] text-muted">
            {docSearchQuery.trim()
              ? docSearchMatches.length > 0
                ? `${activeDocSearchIndex + 1} из ${docSearchMatches.length}`
                : 'Нет совпадений'
              : ''}
          </span>
          <button
            type="button"
            onClick={() => stepDocSearch(-1)}
            disabled={docSearchMatches.length === 0}
            title="Предыдущее совпадение (Shift+Enter)"
            aria-label="Предыдущее совпадение"
            className="rounded-md p-1 text-muted transition-colors hover:bg-line/50 hover:text-ink disabled:opacity-40"
          >
            <ChevronUp size={14} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => stepDocSearch(1)}
            disabled={docSearchMatches.length === 0}
            title="Следующее совпадение (Enter)"
            aria-label="Следующее совпадение"
            className="rounded-md p-1 text-muted transition-colors hover:bg-line/50 hover:text-ink disabled:opacity-40"
          >
            <ChevronDown size={14} aria-hidden />
          </button>
          <button
            type="button"
            onClick={closeDocSearch}
            title="Закрыть поиск (Esc)"
            aria-label="Закрыть поиск в заметке"
            className="rounded-md p-1 text-muted transition-colors hover:bg-line/50 hover:text-ink"
          >
            <X size={14} aria-hidden />
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div ref={contentWrapRef} className="min-w-0 flex-1">
          {mode === 'edit' ? (
            <MarkdownEditor
              value={content}
              onChange={handleContentChange}
              handleRef={editorHandleRef}
              ariaLabel="Текст заметки"
              linkTitles={noteIndex.filter((note) => note.path !== path).map((note) => note.title)}
              onOpenWikilink={(target) => void openWikilink(target)}
              onOpenUrl={(url) => void openExternalUrl(url)}
              onPasteImage={handlePasteImage}
              onOpenTag={onOpenTag}
              onScrollerReady={setEditorScroller}
            />
          ) : (
            <div
              ref={readingRef}
              className="md-rendered h-full overflow-y-auto"
              onClick={(event) => void handleReadingClick(event)}
            >
              <PropertiesPanel
                content={content}
                onChange={handleContentChange}
                collapsed={propertiesCollapsed}
                onToggleCollapsed={onTogglePropertiesCollapsed}
                addRequest={addPropertyRequest}
                onOpenTag={onOpenTag}
              />
              <div
                // markdown-it с html:false экранирует сырой HTML; правила для расширений добавляем сами
                dangerouslySetInnerHTML={{ __html: readingHtml }}
              />
            </div>
          )}
        </div>

        {showBacklinks && (
          <aside className="flex w-56 shrink-0 flex-col overflow-y-auto border-l border-line bg-panel/20 p-3">
            <h3 className="px-1 text-[10px] font-medium tracking-[0.16em] text-muted uppercase">
              Обратные ссылки
            </h3>
            {backlinks.length === 0 ? (
              <p className="mt-2 px-1 text-[11px] leading-relaxed text-muted">
                Пока никто не ссылается на эту заметку. Добавьте [[{doc.title}]] в другую заметку.
              </p>
            ) : (
              <ul className="mt-2 space-y-1">
                {backlinks.map((item) => (
                  <li key={item.path}>
                    <button
                      type="button"
                      onClick={() => onOpenNote(spaceId, item.path)}
                      className="w-full rounded-lg px-2 py-1.5 text-left text-xs break-words text-ink transition-colors hover:bg-line/40"
                    >
                      {item.title}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        )}
      </div>

      {attachmentChoice && (
        <Modal title="Вложить файл" onClose={() => setAttachmentChoice(null)}>
          <div className="space-y-4">
            <p className="text-sm break-all text-muted">{attachmentChoice.name}</p>
            <p className="text-xs leading-relaxed text-muted">
              Скопировать файл в папку <code className="font-mono">attachments/</code> пространства
              или подключить исходный файл без копирования?
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setAttachmentChoice(null)}
                className={secondaryButtonClass}
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={() => void chooseAttachment(false)}
                className={secondaryButtonClass}
              >
                Без копирования
              </button>
              <button
                type="button"
                onClick={() => void chooseAttachment(true)}
                className={primaryButtonClass}
              >
                Скопировать
              </button>
            </div>
          </div>
        </Modal>
      )}

      {confirm && <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />}
    </div>
  );
}
