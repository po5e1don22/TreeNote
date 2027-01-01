import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type UIEvent as ReactUIEvent,
} from 'react';
import {
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Crosshair,
  FolderInput,
  GripVertical,
  FolderMinus,
  LayoutGrid,
  ListPlus,
  Maximize,
  Maximize2,
  Minimize2,
  Minus,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Star,
  Trash2,
} from 'lucide-react';

import { ConfirmDialog, type ConfirmRequest } from '../../components/ConfirmDialog';
import { Modal, primaryButtonClass, secondaryButtonClass } from '../../components/Modal';
import { PromptDialog, type PromptRequest } from '../../components/PromptDialog';
import { hydrateAttachmentImages, setAttachmentContext } from '../../lib/attachments';
import { api } from '../../lib/api';
import { copyToClipboard } from '../../lib/clipboard';
import { errorMessage } from '../../lib/format';
import { renderMarkdown } from '../../lib/markdown';
import { buildMarkdownChunks } from '../../lib/markdownChunks';
import { renderMermaidDiagrams } from '../../lib/mermaid';
import { PALETTE, paletteColor, withAlpha } from '../../lib/palette';
import { toggleTaskAtIndex } from '../../lib/tasks';
import { findNoteByWikilink } from '../../lib/wikilinks';
import type { GroupMeta, LinkInfo, NoteSummary } from '../../lib/types';
import {
  fitGroupAroundRects,
  fitViewport,
  groupBoundsForCards,
  linkAnchorPoints,
  normalizeRect,
  pointInRect,
  rectsIntersect,
  resizeCardRect,
  screenToWorld,
  zoomAt,
  type Viewport,
} from './geometry';
import { layoutGraph, type LayoutRect } from './layout';
import { findAdjacentCard, type NavigateDirection } from './navigation';
import { planStructuralMove, type StructuralDrop } from './structure';
import { createNoteNearSource } from './wikilinkPlacement';

function compareNoteOrder(a: NoteSummary, b: NoteSummary): number {
  return a.order - b.order || a.path.localeCompare(b.path);
}

const CARD_MARKDOWN_CACHE = new Map<string, string>();
let cardMarkdownTitlesKey = '';

/**
 * Рендер Markdown для карточки графа с кэшированием (панорамирование не перерендеривает всё).
 * Кэш сбрасывается при изменении набора заголовков заметок, чтобы вовремя обновлять
 * оформление несуществующих вики-ссылок.
 */
function renderCardMarkdown(
  source: string,
  linkTitles: readonly string[],
  titlesKey: string,
): string {
  if (cardMarkdownTitlesKey !== titlesKey) {
    CARD_MARKDOWN_CACHE.clear();
    cardMarkdownTitlesKey = titlesKey;
  }
  const cached = CARD_MARKDOWN_CACHE.get(source);
  if (cached !== undefined) {
    return cached;
  }
  const html = renderMarkdown(source, { linkTitles });
  if (CARD_MARKDOWN_CACHE.size > 800) {
    CARD_MARKDOWN_CACHE.clear();
  }
  CARD_MARKDOWN_CACHE.set(source, html);
  return html;
}

interface CardContentState {
  scrollTop: number;
  chunkCount: number;
}

interface GraphCardContentProps {
  note: NoteSummary;
  source: string;
  compact: boolean;
  linkTitles: readonly string[];
  linkTitlesKey: string;
  zoom: number;
  contentStates: MutableRefObject<Map<string, CardContentState>>;
  onClick: (event: ReactMouseEvent<HTMLDivElement>, note: NoteSummary) => void;
}

/**
 * Тело карточки вынесено в memo-компонент: при зуме/панорамировании меняется только
 * transform карточки, а HTML-содержимое и Mermaid/вложения не перерисовываются.
 */
const GraphCardContent = memo(function GraphCardContent({
  note,
  source,
  compact,
  linkTitles,
  linkTitlesKey,
  zoom,
  contentStates,
  onClick,
}: GraphCardContentProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const pendingScrollRef = useRef<number | null>(null);
  const zoomRef = useRef(zoom);
  const savedState = contentStates.current.get(note.path);
  const worldScrollRef = useRef((savedState?.scrollTop ?? 0) / zoom);
  const adjustingScrollRef = useRef(false);
  const [chunkCount, setChunkCount] = useState(() => Math.max(1, savedState?.chunkCount ?? 1));
  const chunkCountRef = useRef(chunkCount);
  chunkCountRef.current = chunkCount;
  const built = useMemo(
    () =>
      compact
        ? { chunks: [source], endLine: 0, done: true }
        : buildMarkdownChunks(source, chunkCount),
    [compact, source, chunkCount],
  );
  const done = built.done;
  const chunkHtml = useMemo(
    () => built.chunks.map((text) => renderCardMarkdown(text, linkTitles, linkTitlesKey)),
    [built.chunks, linkTitles, linkTitlesKey],
  );

  const loadMore = useCallback(() => {
    if (compact || done) {
      return;
    }
    const element = ref.current;
    pendingScrollRef.current = element ? element.scrollTop : null;
    setChunkCount((count) => count + 1);
  }, [compact, done]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    hydrateAttachmentImages(element);
    if (!compact) {
      void renderMermaidDiagrams(element);
    }
    if (pendingScrollRef.current !== null) {
      element.scrollTop = pendingScrollRef.current;
      worldScrollRef.current = pendingScrollRef.current / zoomRef.current;
      pendingScrollRef.current = null;
    } else if (!compact) {
      // После перерисовки изменённого фрагмента (например, чекбокса) не прыгаем вверх.
      adjustingScrollRef.current = true;
      element.scrollTop = worldScrollRef.current * zoomRef.current;
      adjustingScrollRef.current = false;
    }
  }, [chunkHtml, compact]);

  // При зуме сохраняем позицию прокрутки в мировых координатах, чтобы текст
  // не «уезжал» и не продолжал скроллиться вместе с изменением масштаба.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || compact) {
      return;
    }
    const previousZoom = zoomRef.current;
    if (previousZoom !== zoom) {
      adjustingScrollRef.current = true;
      element.scrollTop = worldScrollRef.current * zoom;
      adjustingScrollRef.current = false;
      zoomRef.current = zoom;
    }
  }, [zoom, compact]);

  // Если загруженный кусок ещё не заполнил карточку, догружаем следующий.
  useLayoutEffect(() => {
    if (compact || done) {
      return undefined;
    }
    const element = ref.current;
    if (!element || element.scrollHeight > element.clientHeight + 80 * zoomRef.current) {
      return undefined;
    }
    const frame = requestAnimationFrame(() => loadMore());
    return () => cancelAnimationFrame(frame);
  }, [compact, done, chunkHtml, loadMore]);

  const onScroll = (event: ReactUIEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    if (!adjustingScrollRef.current) {
      worldScrollRef.current = element.scrollTop / zoomRef.current;
      if (!compact) {
        contentStates.current.set(note.path, {
          scrollTop: element.scrollTop,
          chunkCount: chunkCountRef.current,
        });
      }
    }
    if (compact || done) {
      return;
    }
    if (element.scrollTop + element.clientHeight >= element.scrollHeight - 160 * zoomRef.current) {
      loadMore();
    }
  };

  useEffect(
    () => () => {
      if (!compact) {
        contentStates.current.set(note.path, {
          scrollTop: worldScrollRef.current * zoomRef.current,
          chunkCount: chunkCountRef.current,
        });
      }
    },
    [compact, contentStates, note.path],
  );

  return (
    <div
      ref={ref}
      data-card-content
      onClick={(event) => onClick(event, note)}
      onScroll={onScroll}
      className={`graph-card-content md-rendered${compact ? ' graph-card-compact' : ''}`}
    >
      {chunkHtml.map((html, index) => (
        <div key={index} className="graph-card-chunk" dangerouslySetInnerHTML={{ __html: html }} />
      ))}
    </div>
  );
});

export interface GraphHandle {
  createNote: (parent: string | null) => void;
  createChild: () => void;
  autoLayout: () => void;
  fitView: () => void;
  groupSelected: () => void;
  openSelected: () => void;
  openBranch: () => void;
  focusNote: (path: string) => void;
  unpinAll: () => void;
  collapseAll: () => void;
  expandAll: () => void;
  focusSelectedBranch: () => void;
}

interface GraphViewProps {
  spaceId: string;
  spaceDir: string;
  revision: number;
  refreshToken: number;
  handleRef: MutableRefObject<GraphHandle | null>;
  onOpenNote: (spaceId: string, path: string) => void;
  onOpenBranch: (spaceId: string, path: string) => void;
  onRenamed: (oldPath: string, newPath: string) => void;
  focusPath?: string | null;
  onFocusHandled?: () => void;
  onToast: (message: string) => void;
  onChanged: () => void;
}

interface CreateDraft {
  kind: 'child' | 'sibling' | 'root';
  parent: string | null;
  afterPath: string | null;
  anchorPath: string | null;
  title: string;
}

type MenuState =
  | { kind: 'card'; x: number; y: number; path: string }
  | { kind: 'group'; x: number; y: number; groupId: string }
  | { kind: 'background'; x: number; y: number };

const GROUP_MIN_WIDTH = 160;
const GROUP_MIN_HEIGHT = 100;
const GROUP_PAD = 24;

/** Подписка на pointermove/pointerup окна до отпускания кнопки. */
function beginPointerSession(
  onMove: (event: PointerEvent) => void,
  onEnd: (event: PointerEvent) => void,
) {
  const handleMove = (event: PointerEvent) => onMove(event);
  const handleEnd = (event: PointerEvent) => {
    window.removeEventListener('pointermove', handleMove);
    window.removeEventListener('pointerup', handleEnd);
    window.removeEventListener('pointercancel', handleEnd);
    onEnd(event);
  };
  window.addEventListener('pointermove', handleMove);
  window.addEventListener('pointerup', handleEnd);
  window.addEventListener('pointercancel', handleEnd);
}

function ColorRow({
  current,
  onPick,
}: {
  current: string | null;
  onPick: (color: string | null) => void;
}) {
  return (
    <div className="flex items-center gap-1.5 px-2.5 py-1.5">
      <button
        type="button"
        title="Без цвета"
        aria-label="Без цвета"
        onClick={() => onPick(null)}
        className={`flex size-5 items-center justify-center rounded-full border text-[11px] leading-none ${
          current === null ? 'border-accent text-accent' : 'border-line text-muted hover:text-ink'
        }`}
      >
        ×
      </button>
      {PALETTE.map((color) => (
        <button
          key={color.key}
          type="button"
          title={color.label}
          aria-label={color.label}
          onClick={() => onPick(color.key)}
          className={`size-5 rounded-full transition-transform hover:scale-110 ${
            current === color.key ? 'ring-2 ring-accent ring-offset-2 ring-offset-panel' : ''
          }`}
          style={{ backgroundColor: color.hex }}
        />
      ))}
    </div>
  );
}

function MenuItem({
  children,
  onClick,
  danger = false,
}: {
  children: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
        danger ? 'text-red-300 hover:bg-red-500/10' : 'text-ink hover:bg-line/50'
      }`}
    >
      {children}
    </button>
  );
}

function MenuHint({ children }: { children: React.ReactNode }) {
  return (
    <p className="px-2.5 pt-1.5 pb-1 text-[10px] font-medium tracking-[0.14em] text-muted uppercase">
      {children}
    </p>
  );
}

function MoveDialog({
  notes,
  path,
  onClose,
  onSubmit,
}: {
  notes: NoteSummary[];
  path: string;
  onClose: () => void;
  onSubmit: (newParent: string | null) => Promise<void>;
}) {
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const options = useMemo(() => {
    const byPath = new Map(notes.map((note) => [note.path, note]));
    const excluded = new Set<string>([path]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const note of notes) {
        if (note.parent !== null && excluded.has(note.parent) && !excluded.has(note.path)) {
          excluded.add(note.path);
          changed = true;
        }
      }
    }
    return notes
      .filter((note) => !excluded.has(note.path) && byPath.has(note.path))
      .sort((a, b) => a.title.localeCompare(b.title, 'ru', { sensitivity: 'base' }));
  }, [notes, path]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(target === '' ? null : target);
      onClose();
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  };

  return (
    <Modal title="Переместить заметку" onClose={() => busy === null && onClose()}>
      <div className="space-y-4">
        <p className="text-xs leading-relaxed text-muted">
          Заметка встанет в конец списка потомков выбранного родителя, а её карточка — по
          авто-раскладке.
        </p>
        <label className="block space-y-1.5">
          <span className="text-xs text-muted">Новый родитель</span>
          <select
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            disabled={busy}
            className="w-full rounded-xl border border-line bg-canvas px-3 py-2 text-sm outline-none focus:border-accent/70"
          >
            <option value="">Корень пространства</option>
            {options.map((note) => (
              <option key={note.path} value={note.path}>
                {note.title}
              </option>
            ))}
          </select>
        </label>
        {error && <p className="text-xs text-red-400">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className={secondaryButtonClass}>
            Отмена
          </button>
          <button type="button" onClick={submit} disabled={busy} className={primaryButtonClass}>
            {busy ? '…' : 'Переместить'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Граф пространства: карточки-заметки, иерархия, группы, связи, pan/zoom. */
export function GraphView({
  spaceId,
  revision,
  refreshToken,
  handleRef,
  spaceDir,
  onOpenNote,
  onOpenBranch,
  onRenamed,
  focusPath = null,
  onFocusHandled,
  onToast,
  onChanged,
}: GraphViewProps) {
  const [notes, setNotes] = useState<NoteSummary[] | null>(null);
  const [expandedDocs, setExpandedDocs] = useState<
    Map<string, { content: string; baseHash: string }>
  >(new Map());
  const [groups, setGroups] = useState<GroupMeta[]>([]);
  const [links, setLinks] = useState<LinkInfo[]>([]);
  const [viewport, setViewport] = useState<Viewport>({ zoom: 1, panX: 0, panY: 0 });
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [focusBranchPath, setFocusBranchPath] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [prompt, setPrompt] = useState<PromptRequest | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [moveNotePath, setMoveNotePath] = useState<string | null>(null);
  const [draft, setDraft] = useState<CreateDraft | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [dragState, setDragState] = useState<{ path: string; drop: StructuralDrop | null } | null>(
    null,
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragGhostRef = useRef<HTMLDivElement | null>(null);
  const draftSubmittingRef = useRef(false);
  const skipRenameBlurRef = useRef(false);
  const renameSubmittingRef = useRef(false);
  const structuralCleanupRef = useRef<(() => void) | null>(null);
  const marqueeRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef(viewport);
  const selectionRef = useRef(selection);
  const notesRef = useRef<NoteSummary[]>([]);
  const groupsRef = useRef<GroupMeta[]>([]);
  const fittedRef = useRef(false);
  const suppressContextMenuRef = useRef(false);
  const lastCardClickRef = useRef<{ path: string; time: number } | null>(null);
  const lastGroupClickRef = useRef<{ id: string; time: number } | null>(null);

  const visibleNotes = useMemo(() => {
    if (!focusBranchPath || !notes) {
      return notes;
    }
    if (!notes.some((note) => note.path === focusBranchPath)) {
      return notes;
    }
    const visible = new Set<string>();
    const walk = (path: string, seen: Set<string>) => {
      if (seen.has(path)) {
        return;
      }
      seen.add(path);
      visible.add(path);
      for (const child of notes) {
        if (child.parent === path) {
          walk(child.path, seen);
        }
      }
    };
    walk(focusBranchPath, new Set());
    return notes.filter((note) => visible.has(note.path));
  }, [notes, focusBranchPath]);

  const layout = useMemo(() => layoutGraph(visibleNotes ?? [], links), [visibleNotes, links]);
  const layoutRef = useRef(layout);
  const contentStates = useRef(new Map<string, CardContentState>());
  const linkTitleList = useMemo(() => (notes ?? []).map((note) => note.title), [notes]);
  const linkTitlesKey = useMemo(
    () => [...new Set(linkTitleList.map((title) => title.toLowerCase()))].sort().join('\n'),
    [linkTitleList],
  );

  useEffect(() => {
    notesRef.current = notes ?? [];
  }, [notes]);
  useEffect(() => {
    groupsRef.current = groups;
  }, [groups]);
  useEffect(() => {
    layoutRef.current = layout;
  }, [layout]);

  useEffect(() => {
    if (spaceDir) {
      setAttachmentContext({ spaceDir, notePath: '' });
    }
  }, [spaceDir]);

  const expandedKey = useMemo(
    () =>
      (notes ?? [])
        .filter((note) => note.expanded)
        .map((note) => note.path)
        .sort()
        .join('\n'),
    [notes],
  );

  useEffect(() => {
    if (!expandedKey) {
      return undefined;
    }
    let cancelled = false;
    const paths = expandedKey.split('\n').filter(Boolean);
    void Promise.all(
      paths.map(async (path) => {
        try {
          const doc = await api.getNote(spaceId, path);
          return [path, { content: doc.content, baseHash: doc.baseHash }] as const;
        } catch {
          return [path, { content: '', baseHash: '' }] as const;
        }
      }),
    ).then((entries) => {
      if (!cancelled) {
        setExpandedDocs(new Map(entries));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [expandedKey, spaceId, refreshToken, revision]);

  const applyViewport = useCallback((next: Viewport) => {
    viewportRef.current = next;
    setViewport(next);
  }, []);

  const applySelection = useCallback((next: Set<string>) => {
    selectionRef.current = next;
    setSelection(next);
  }, []);

  const lastFocusRef = useRef<string | null>(null);
  useEffect(() => {
    if (focusBranchPath && notes && !notes.some((note) => note.path === focusBranchPath)) {
      setFocusBranchPath(null);
      return;
    }
    if (lastFocusRef.current === focusBranchPath) {
      return;
    }
    lastFocusRef.current = focusBranchPath;
    const el = containerRef.current;
    if (!el) {
      return;
    }
    const rect = el.getBoundingClientRect();
    applyViewport(fitViewport(layout.bounds, { width: rect.width, height: rect.height }, 90));
  }, [focusBranchPath, layout, notes, applyViewport]);

  // ───────────── Загрузка данных ─────────────

  const load = useCallback(async () => {
    try {
      const [noteList, groupList, linkList] = await Promise.all([
        api.listNotes(spaceId),
        api.listGroups(spaceId),
        api.listLinks(spaceId),
      ]);
      setNotes(noteList);
      setGroups(groupList);
      setLinks(linkList);
      const existing = new Set(noteList.map((note) => note.path));
      const filtered = new Set([...selectionRef.current].filter((path) => existing.has(path)));
      applySelection(filtered);
    } catch (caught) {
      onToast(errorMessage(caught));
    }
  }, [spaceId, onToast, applySelection]);

  useEffect(() => {
    void load();
  }, [load, refreshToken, revision]);

  const fitView = useCallback(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }
    const rect = el.getBoundingClientRect();
    applyViewport(
      fitViewport(layoutRef.current.bounds, { width: rect.width, height: rect.height }, 90),
    );
  }, [applyViewport]);

  useEffect(() => {
    if (fittedRef.current || notes === null) {
      return;
    }
    fittedRef.current = true;
    if (layout.bounds) {
      fitView();
    }
    // Первичное вписывание — один раз после загрузки заметок.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes]);

  const focusNote = useCallback(
    (path: string) => {
      const el = containerRef.current;
      const card = layoutRef.current.cards.get(path);
      if (!el || !card) {
        return;
      }
      applySelection(new Set([path]));
      setSelectedGroupId(null);
      const rect = el.getBoundingClientRect();
      const vp = viewportRef.current;
      const centerX = (card.x + card.width / 2) * vp.zoom + vp.panX;
      const centerY = (card.y + card.height / 2) * vp.zoom + vp.panY;
      applyViewport({
        ...vp,
        panX: vp.panX + rect.width / 2 - centerX,
        panY: vp.panY + rect.height / 2 - centerY,
      });
    },
    [applySelection, applyViewport],
  );

  useEffect(() => {
    if (!focusPath || notes === null) {
      return;
    }
    if (layout.cards.has(focusPath)) {
      focusNote(focusPath);
      onFocusHandled?.();
    } else if (layout.cards.size > 0) {
      onFocusHandled?.();
    }
  }, [focusPath, notes, layout, focusNote, onFocusHandled]);

  // Колесо мыши — зум к курсору; нужен не-пассивный слушатель, чтобы отменить прокрутку страницы.
  // Несколько wheel-событий за кадр объединяются в один rAF-пересчёт для плавного зума.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return undefined;
    }
    let frame = 0;
    let pendingFactor = 1;
    let pendingScreen = { x: 0, y: 0 };
    const flush = () => {
      frame = 0;
      if (pendingFactor === 1) {
        return;
      }
      const factor = pendingFactor;
      pendingFactor = 1;
      applyViewport(zoomAt(viewportRef.current, viewportRef.current.zoom * factor, pendingScreen));
    };
    const onWheel = (event: WheelEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-card-content]') && !target.closest('.graph-card-compact')) {
        // Прокрутка содержимого развёрнутой карточки не должна менять масштаб полотна.
        return;
      }
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      pendingScreen = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      pendingFactor *= Math.exp(-event.deltaY * 0.0015);
      if (!frame) {
        frame = requestAnimationFrame(flush);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (frame) {
        cancelAnimationFrame(frame);
      }
    };
  }, [applyViewport]);

  // Закрытие контекстного меню.
  useEffect(() => {
    if (!menu) {
      return undefined;
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-graph-menu]')) {
        return;
      }
      setMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenu(null);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);

  // ───────────── Действия с заметками ─────────────

  const patchNote = useCallback((path: string, patch: Partial<NoteSummary>) => {
    setNotes((prev) =>
      prev ? prev.map((note) => (note.path === path ? { ...note, ...patch } : note)) : prev,
    );
  }, []);

  const startDraft = useCallback(
    (kind: CreateDraft['kind'], parent: string | null, afterPath: string | null) => {
      setMenu(null);
      setRenamingPath(null);
      draftSubmittingRef.current = false;
      const anchorPath = kind === 'root' ? null : kind === 'sibling' ? afterPath : parent;
      setDraft({ kind, parent, afterPath, anchorPath, title: '' });
    },
    [],
  );

  const createNote = useCallback(
    (parent: string | null) => {
      startDraft(parent === null ? 'root' : 'child', parent, null);
    },
    [startDraft],
  );

  const commitDraft = useCallback(async () => {
    if (draftSubmittingRef.current) {
      return;
    }
    const current = draft;
    if (!current) {
      return;
    }
    const title = current.title.trim();
    draftSubmittingRef.current = true;
    setDraft(null);
    if (!title) {
      return;
    }
    try {
      const created = await api.createNote(spaceId, title, current.parent);
      if (current.kind === 'sibling' && current.afterPath) {
        const target = notesRef.current.find((note) => note.path === current.afterPath);
        if (target) {
          const parent = target.parent;
          const siblings = notesRef.current
            .filter((note) => note.parent === parent && note.path !== created.path)
            .sort(compareNoteOrder);
          const index = siblings.findIndex((note) => note.path === target.path);
          if (index >= 0) {
            await api.moveNote(spaceId, created.path, parent, index + 1);
          }
        }
      }
      if (current.kind === 'child' && current.parent) {
        const parentNote = notesRef.current.find((note) => note.path === current.parent);
        if (parentNote?.collapsed) {
          await api.setNoteCollapsed(spaceId, current.parent, false);
        }
      }
      applySelection(new Set([created.path]));
      setSelectedGroupId(null);
      onChanged();
      await load();
    } catch (caught) {
      onToast(errorMessage(caught));
      void load();
    }
  }, [draft, spaceId, applySelection, onChanged, load, onToast]);

  const cancelDraft = useCallback(() => {
    draftSubmittingRef.current = true;
    setDraft(null);
  }, []);

  const startRename = useCallback(
    (note: NoteSummary) => {
      setMenu(null);
      setDraft(null);
      skipRenameBlurRef.current = false;
      renameSubmittingRef.current = false;
      setRenamingPath(note.path);
      setRenameDraft(note.title);
      applySelection(new Set([note.path]));
    },
    [applySelection],
  );

  const cancelRename = useCallback(() => {
    skipRenameBlurRef.current = true;
    setRenamingPath(null);
    setRenameDraft('');
  }, []);

  const commitRename = useCallback(
    async (note: NoteSummary, fromBlur = false) => {
      if (fromBlur && skipRenameBlurRef.current) {
        skipRenameBlurRef.current = false;
        return;
      }
      if (renameSubmittingRef.current) {
        return;
      }
      const desired = renameDraft.trim();
      setRenamingPath(null);
      setRenameDraft('');
      if (!desired || desired === note.title) {
        return;
      }
      renameSubmittingRef.current = true;
      try {
        const result = await api.renameNote(spaceId, note.path, desired);
        if (result.note.path !== note.path) {
          const saved = contentStates.current.get(note.path);
          if (saved) {
            contentStates.current.set(result.note.path, saved);
            contentStates.current.delete(note.path);
          }
          onRenamed(note.path, result.note.path);
          applySelection(new Set([result.note.path]));
        }
        if (result.updatedLinks > 0) {
          onToast(`Ссылки на заметку обновлены: ${result.updatedLinks}`);
        }
        onChanged();
        await load();
      } catch (caught) {
        onToast(errorMessage(caught));
      } finally {
        renameSubmittingRef.current = false;
      }
    },
    [renameDraft, spaceId, onRenamed, applySelection, onChanged, load, onToast],
  );

  useEffect(() => {
    if (!draft && !renamingPath) {
      return undefined;
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) {
        return;
      }
      if (draft) {
        if (target.closest('[data-draft-card]')) {
          return;
        }
        void commitDraft();
        return;
      }
      if (renamingPath) {
        if (target.closest('[data-rename-input]')) {
          return;
        }
        const note = notesRef.current.find((item) => item.path === renamingPath);
        if (note) {
          skipRenameBlurRef.current = true;
          void commitRename(note);
        }
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [draft, renamingPath, commitDraft, commitRename]);

  const moveNoteToRoot = useCallback(
    async (note: NoteSummary) => {
      try {
        await api.moveNote(spaceId, note.path, null, null);
        applySelection(new Set([note.path]));
        onChanged();
        await load();
      } catch (caught) {
        onToast(errorMessage(caught));
        void load();
      }
    },
    [spaceId, applySelection, onChanged, load, onToast],
  );

  const applyStructuralDrop = useCallback(
    async (movingPath: string, drop: StructuralDrop) => {
      if (drop.kind === 'invalid') {
        return;
      }
      const plan = planStructuralMove(notesRef.current, movingPath, drop);
      if (!plan) {
        return;
      }
      const { newParent, index } = plan;
      try {
        if (drop.kind === 'child' && drop.target) {
          const target = notesRef.current.find((note) => note.path === drop.target);
          if (target?.collapsed) {
            await api.setNoteCollapsed(spaceId, drop.target, false);
          }
        }
        await api.moveNote(spaceId, movingPath, newParent, index);
        applySelection(new Set([movingPath]));
        onChanged();
        await load();
      } catch (caught) {
        onToast(errorMessage(caught));
        void load();
      }
    },
    [spaceId, applySelection, onChanged, load, onToast],
  );

  const computeStructuralDrop = useCallback(
    (clientX: number, clientY: number, movingPath: string): StructuralDrop | null => {
      const el = containerRef.current;
      if (!el) {
        return null;
      }
      const rect = el.getBoundingClientRect();
      if (
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      ) {
        return null;
      }
      const world = screenToWorld(viewportRef.current, clientX - rect.left, clientY - rect.top);
      const layoutNow = layoutRef.current;
      let targetPath: string | null = null;
      for (let i = layoutNow.order.length - 1; i >= 0; i -= 1) {
        const candidate = layoutNow.order[i];
        if (!candidate) {
          continue;
        }
        const card = layoutNow.cards.get(candidate);
        if (card && pointInRect(world, card)) {
          if (candidate === movingPath) {
            return { kind: 'invalid', target: null };
          }
          targetPath = candidate;
          break;
        }
      }
      if (!targetPath) {
        return { kind: 'root', target: null };
      }
      let current: string | null = targetPath;
      const seen = new Set<string>();
      while (current && !seen.has(current)) {
        if (current === movingPath) {
          return { kind: 'invalid', target: targetPath };
        }
        seen.add(current);
        current = notesRef.current.find((note) => note.path === current)?.parent ?? null;
      }
      const targetCard = layoutNow.cards.get(targetPath);
      if (!targetCard) {
        return { kind: 'root', target: null };
      }
      const relativeY = (world.y - targetCard.y) / Math.max(1, targetCard.height);
      if (relativeY < 0.25) {
        return { kind: 'before', target: targetPath };
      }
      if (relativeY > 0.75) {
        return { kind: 'after', target: targetPath };
      }
      return { kind: 'child', target: targetPath };
    },
    [],
  );

  const startStructuralDrag = (
    start: { clientX: number; clientY: number },
    note: NoteSummary,
    alreadyMoved = false,
  ) => {
    structuralCleanupRef.current?.();
    applySelection(new Set([note.path]));
    setSelectedGroupId(null);
    setMenu(null);
    setDraft(null);
    setRenamingPath(null);
    const ghost = dragGhostRef.current;
    if (ghost) {
      ghost.textContent = note.title;
      ghost.style.display = 'block';
    }
    const updateGhost = (clientX: number, clientY: number) => {
      if (ghost) {
        ghost.style.transform = `translate(${clientX + 14}px, ${clientY + 14}px)`;
      }
    };
    updateGhost(start.clientX, start.clientY);
    let active = true;
    let moved = alreadyMoved;
    let lastKey = '__init__';
    let cleanup = () => {};
    setDragState({ path: note.path, drop: null });
    const onMove = (event: PointerEvent) => {
      if (!active) {
        return;
      }
      if (!moved && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) >= 3) {
        moved = true;
      }
      updateGhost(event.clientX, event.clientY);
      if (!moved) {
        return;
      }
      const drop = computeStructuralDrop(event.clientX, event.clientY, note.path);
      const key = drop ? `${drop.kind}:${drop.target ?? ''}` : 'none';
      if (key !== lastKey) {
        lastKey = key;
        setDragState({ path: note.path, drop });
      }
    };
    const onUp = (event: PointerEvent) => {
      if (!active) {
        return;
      }
      const drop = moved ? computeStructuralDrop(event.clientX, event.clientY, note.path) : null;
      cleanup();
      if (drop && drop.kind !== 'invalid') {
        void applyStructuralDrop(note.path, drop);
      }
    };
    const onCancel = () => {
      cleanup();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cleanup();
      }
    };
    cleanup = () => {
      if (!active) {
        return;
      }
      active = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown, true);
      if (ghost) {
        ghost.style.display = 'none';
      }
      setDragState(null);
      structuralCleanupRef.current = null;
    };
    structuralCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown, true);
  };

  useEffect(
    () => () => {
      structuralCleanupRef.current?.();
    },
    [],
  );

  const openPath = useCallback(
    (path: string) => {
      onOpenNote(spaceId, path);
    },
    [onOpenNote, spaceId],
  );

  const openSelected = useCallback(() => {
    const first = selectionRef.current.values().next().value as string | undefined;
    if (first) {
      openPath(first);
    }
  }, [openPath]);

  const toggleExpanded = useCallback(
    async (note: NoteSummary) => {
      const next = !note.expanded;
      setNotes((prev) =>
        prev
          ? prev.map((item) => (item.path === note.path ? { ...item, expanded: next } : item))
          : prev,
      );
      try {
        await api.setNoteExpanded(spaceId, note.path, next);
      } catch (caught) {
        onToast(errorMessage(caught));
        void load();
      }
    },
    [spaceId, load, onToast],
  );

  const toggleCollapsed = useCallback(
    async (note: NoteSummary) => {
      const next = !note.collapsed;
      patchNote(note.path, { collapsed: next });
      try {
        await api.setNoteCollapsed(spaceId, note.path, next);
      } catch (caught) {
        onToast(errorMessage(caught));
        void load();
      }
    },
    [spaceId, patchNote, load, onToast],
  );

  const unpinNote = useCallback(
    async (note: NoteSummary) => {
      patchNote(note.path, { x: null, y: null, pinned: false });
      try {
        await api.setNotePinned(spaceId, note.path, false, null, null);
        onChanged();
      } catch (caught) {
        onToast(errorMessage(caught));
        void load();
      }
    },
    [spaceId, patchNote, load, onToast, onChanged],
  );

  const pinNote = useCallback(
    async (note: NoteSummary) => {
      const card = layoutRef.current.cards.get(note.path);
      if (!card) {
        return;
      }
      const x = card.x;
      const y = card.y;
      patchNote(note.path, { x, y, pinned: true });
      try {
        await api.setNotePinned(spaceId, note.path, true, x, y);
        onChanged();
      } catch (caught) {
        onToast(errorMessage(caught));
        void load();
      }
    },
    [spaceId, patchNote, load, onToast, onChanged],
  );

  const togglePin = useCallback(
    (note: NoteSummary) => {
      if (note.pinned) {
        void unpinNote(note);
      } else {
        void pinNote(note);
      }
    },
    [unpinNote, pinNote],
  );

  const setAllCollapsed = useCallback(
    async (collapsed: boolean) => {
      const list = notesRef.current ?? [];
      const parents = new Set(
        list.map((note) => note.parent).filter((parent): parent is string => parent !== null),
      );
      const targets = list.filter((note) => parents.has(note.path) && note.collapsed !== collapsed);
      if (targets.length === 0) {
        return;
      }
      setNotes((prev) =>
        prev
          ? prev.map((note) =>
              targets.some((target) => target.path === note.path) ? { ...note, collapsed } : note,
            )
          : prev,
      );
      try {
        await Promise.all(
          targets.map((note) => api.setNoteCollapsed(spaceId, note.path, collapsed)),
        );
      } catch (caught) {
        onToast(errorMessage(caught));
        void load();
      }
    },
    [spaceId, load, onToast],
  );

  const collapseAll = useCallback(() => {
    void setAllCollapsed(true);
  }, [setAllCollapsed]);

  const expandAll = useCallback(() => {
    void setAllCollapsed(false);
  }, [setAllCollapsed]);

  const focusBranch = useCallback(
    (path: string) => {
      setFocusBranchPath(path);
      applySelection(new Set([path]));
      setSelectedGroupId(null);
      setMenu(null);
    },
    [applySelection],
  );

  const applyColor = useCallback(
    async (paths: string[], color: string | null) => {
      if (paths.length === 0) {
        return;
      }
      setNotes((prev) =>
        prev ? prev.map((note) => (paths.includes(note.path) ? { ...note, color } : note)) : prev,
      );
      try {
        await Promise.all(paths.map((path) => api.setNoteColor(spaceId, path, color)));
      } catch (caught) {
        onToast(errorMessage(caught));
        void load();
      }
    },
    [spaceId, load, onToast],
  );

  const toggleFavorite = useCallback(
    async (note: NoteSummary) => {
      try {
        const favorite = await api.toggleFavorite(spaceId, note.path);
        patchNote(note.path, { favorite });
        onChanged();
      } catch (caught) {
        onToast(errorMessage(caught));
      }
    },
    [spaceId, patchNote, onChanged, onToast],
  );

  const duplicateNote = useCallback(
    async (path: string) => {
      try {
        const copy = await api.duplicateNote(spaceId, path);
        applySelection(new Set([copy.path]));
        onChanged();
        await load();
      } catch (caught) {
        onToast(errorMessage(caught));
      }
    },
    [spaceId, applySelection, onChanged, load, onToast],
  );

  const removeFromGroup = useCallback(
    async (path: string) => {
      patchNote(path, { groupId: null });
      try {
        await api.removeCardFromGroup(spaceId, path);
      } catch (caught) {
        onToast(errorMessage(caught));
        void load();
      }
    },
    [spaceId, patchNote, load, onToast],
  );

  const requestDelete = useCallback(
    (paths: string[]) => {
      if (paths.length === 0) {
        return;
      }
      const all = notesRef.current;
      const selectedSet = new Set(paths);
      const parentOf = (path: string) => all.find((note) => note.path === path)?.parent ?? null;
      const hasSelectedAncestor = (path: string) => {
        let cursor = parentOf(path);
        const seen = new Set<string>();
        while (cursor && !seen.has(cursor)) {
          if (selectedSet.has(cursor)) {
            return true;
          }
          seen.add(cursor);
          cursor = parentOf(cursor);
        }
        return false;
      };
      const roots = paths.filter((path) => !hasSelectedAncestor(path));
      setConfirm({
        title: roots.length > 1 ? 'Удалить выбранные заметки?' : 'Удалить заметку?',
        message: `Будет перемещено в корзину: ${roots.length} заметк${
          roots.length === 1 ? 'а' : 'и'
        } (вместе с вложенными). Их можно будет восстановить.`,
        confirmLabel: 'Удалить',
        onConfirm: async () => {
          const removed = new Set<string>();
          for (const path of roots) {
            await api.deleteNote(spaceId, path);
            removed.add(path);
            // Вместе с заметкой удаляется всё её поддерево.
            for (const note of notesRef.current) {
              let cursor: string | null = note.parent;
              const seen = new Set<string>();
              while (cursor && !seen.has(cursor)) {
                if (cursor === path) {
                  removed.add(note.path);
                  break;
                }
                seen.add(cursor);
                cursor = parentOf(cursor);
              }
            }
          }
          applySelection(new Set([...selectionRef.current].filter((path) => !removed.has(path))));
          onChanged();
          await load();
        },
      });
    },
    [spaceId, applySelection, onChanged, load],
  );

  const deleteSelected = useCallback(() => {
    requestDelete([...selectionRef.current]);
  }, [requestDelete]);

  const groupSelected = useCallback(async () => {
    const paths = [...selectionRef.current].filter((path) => layoutRef.current.cards.has(path));
    if (paths.length === 0) {
      onToast('Выберите карточки, чтобы создать группу');
      return;
    }
    const rects = paths
      .map((path) => layoutRef.current.cards.get(path))
      .filter((card): card is NonNullable<typeof card> => Boolean(card));
    const bounds = groupBoundsForCards(rects);
    try {
      const group = await api.createGroup(spaceId, {
        label: 'Группа',
        color: null,
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        members: paths,
      });
      setSelectedGroupId(group.id);
      applySelection(new Set());
      onChanged();
      await load();
    } catch (caught) {
      onToast(errorMessage(caught));
    }
  }, [spaceId, applySelection, onChanged, load, onToast]);

  // Авто-раскладка пересобирает незакреплённые карточки, сохраняя закреплённые.
  const autoLayout = useCallback(async () => {
    try {
      await api.resetUnpinnedLayout(spaceId);
      const next = (notesRef.current ?? []).map((note) =>
        note.pinned ? { ...note } : { ...note, x: null, y: null },
      );
      setNotes(next);
      const el = containerRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        applyViewport(
          fitViewport(
            layoutGraph(next, links).bounds,
            { width: rect.width, height: rect.height },
            90,
          ),
        );
      }
      onChanged();
    } catch (caught) {
      onToast(errorMessage(caught));
    }
  }, [spaceId, applyViewport, onChanged, onToast, links]);

  const unpinAll = useCallback(async () => {
    try {
      await api.resetLayout(spaceId);
      const next = (notesRef.current ?? []).map((note) => ({
        ...note,
        x: null,
        y: null,
        pinned: false,
      }));
      setNotes(next);
      const el = containerRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        applyViewport(
          fitViewport(
            layoutGraph(next, links).bounds,
            { width: rect.width, height: rect.height },
            90,
          ),
        );
      }
      onChanged();
    } catch (caught) {
      onToast(errorMessage(caught));
    }
  }, [spaceId, applyViewport, onChanged, onToast, links]);

  const ensureCardVisible = useCallback(
    (path: string) => {
      const el = containerRef.current;
      const card = layoutRef.current.cards.get(path);
      if (!el || !card) {
        return;
      }
      const rect = el.getBoundingClientRect();
      const vp = viewportRef.current;
      const left = card.x * vp.zoom + vp.panX;
      const top = card.y * vp.zoom + vp.panY;
      const right = left + card.width * vp.zoom;
      const bottom = top + card.height * vp.zoom;
      const margin = 48;
      if (
        left < margin ||
        top < margin ||
        right > rect.width - margin ||
        bottom > rect.height - margin
      ) {
        const cx = (card.x + card.width / 2) * vp.zoom + vp.panX;
        const cy = (card.y + card.height / 2) * vp.zoom + vp.panY;
        applyViewport({
          ...vp,
          panX: vp.panX + rect.width / 2 - cx,
          panY: vp.panY + rect.height / 2 - cy,
        });
      }
    },
    [applyViewport],
  );

  const navigateSelection = useCallback(
    (direction: NavigateDirection) => {
      const current =
        selectionRef.current.size === 1 ? ([...selectionRef.current][0] ?? null) : null;
      const next = findAdjacentCard(layoutRef.current.cards, notesRef.current, current, direction);
      if (!next) {
        return;
      }
      applySelection(new Set([next]));
      setSelectedGroupId(null);
      ensureCardVisible(next);
    },
    [applySelection, ensureCardVisible],
  );

  const toggleSelectedCollapse = useCallback(() => {
    const path = selectionRef.current.values().next().value as string | undefined;
    if (!path) {
      return;
    }
    const list = notesRef.current ?? [];
    const note = list.find((item) => item.path === path);
    const hasChildren = list.some((item) => item.parent === path);
    if (note && hasChildren) {
      void toggleCollapsed(note);
    }
  }, [toggleCollapsed]);

  const focusSelectedBranch = useCallback(() => {
    const path = selectionRef.current.values().next().value as string | undefined;
    if (path) {
      focusBranch(path);
    } else {
      onToast('Сначала выберите карточку');
    }
  }, [focusBranch, onToast]);

  // ───────────── Жесты: фон, карточки, группы ─────────────

  const onBackgroundPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1 && event.button !== 2) {
      return;
    }
    event.preventDefault();
    setMenu(null);
    const el = containerRef.current;
    if (!el) {
      return;
    }
    const rect = el.getBoundingClientRect();
    const startScreen = { x: event.clientX - rect.left, y: event.clientY - rect.top };

    if (event.button === 0) {
      const additive = event.shiftKey;
      if (!additive) {
        applySelection(new Set());
        setSelectedGroupId(null);
      }
      const startWorld = screenToWorld(viewportRef.current, startScreen.x, startScreen.y);
      let moved = false;
      let currentRect: LayoutRect | null = null;
      // Рамку выделения двигаем напрямую через DOM (без ре-рендера графа на каждый пиксель):
      // это заметно плавнее и не вызывает артефактов перерисовки WebKit при масштабировании.
      const showMarquee = (world: LayoutRect | null) => {
        const node = marqueeRef.current;
        if (!node) {
          return;
        }
        if (!world) {
          node.style.display = 'none';
          return;
        }
        node.style.display = 'block';
        // Рамка живёт в экранных координатах (сцена не масштабируется CSS-трансформацией).
        const vp = viewportRef.current;
        node.style.left = `${world.x * vp.zoom + vp.panX}px`;
        node.style.top = `${world.y * vp.zoom + vp.panY}px`;
        node.style.width = `${world.width * vp.zoom}px`;
        node.style.height = `${world.height * vp.zoom}px`;
      };
      beginPointerSession(
        (moveEvent) => {
          const sx = moveEvent.clientX - rect.left;
          const sy = moveEvent.clientY - rect.top;
          if (!moved && Math.hypot(sx - startScreen.x, sy - startScreen.y) < 4) {
            return;
          }
          moved = true;
          const world = screenToWorld(viewportRef.current, sx, sy);
          currentRect = normalizeRect(startWorld, world);
          showMarquee(currentRect);
        },
        () => {
          showMarquee(null);
          if (moved && currentRect) {
            const base = additive ? new Set(selectionRef.current) : new Set<string>();
            for (const [path, card] of layoutRef.current.cards) {
              if (rectsIntersect(card, currentRect)) {
                base.add(path);
              }
            }
            applySelection(base);
            setSelectedGroupId(null);
          }
        },
      );
      return;
    }

    // Панорамирование средней или правой кнопкой мыши.
    const startPan = { panX: viewportRef.current.panX, panY: viewportRef.current.panY };
    const startClient = { x: event.clientX, y: event.clientY };
    let moved = false;
    beginPointerSession(
      (moveEvent) => {
        const dx = moveEvent.clientX - startClient.x;
        const dy = moveEvent.clientY - startClient.y;
        if (!moved && Math.hypot(dx, dy) < 4) {
          return;
        }
        moved = true;
        applyViewport({
          zoom: viewportRef.current.zoom,
          panX: startPan.panX + dx,
          panY: startPan.panY + dy,
        });
      },
      () => {
        if (event.button === 2 && moved) {
          suppressContextMenuRef.current = true;
        }
      },
    );
  };

  const onBackgroundContextMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    if (suppressContextMenuRef.current) {
      suppressContextMenuRef.current = false;
      return;
    }
    setMenu({ kind: 'background', x: event.clientX, y: event.clientY });
  };

  const canMoveRects = useCallback(
    (startRects: Map<string, LayoutRect>, dx: number, dy: number) => {
      const moving = new Set(startRects.keys());
      for (const start of startRects.values()) {
        const candidate: LayoutRect = { ...start, x: start.x + dx, y: start.y + dy };
        for (const [otherPath, other] of layoutRef.current.cards) {
          if (moving.has(otherPath)) {
            continue;
          }
          if (rectsIntersect(candidate, other)) {
            return false;
          }
        }
      }
      return true;
    },
    [],
  );

  const handleCardContentClick = useCallback(
    async (event: ReactMouseEvent<HTMLDivElement>, note: NoteSummary): Promise<boolean> => {
      const container = event.currentTarget;
      const target = event.target as HTMLElement;
      if (target.closest('summary')) {
        // Сворачиваемый callout переключается нативно, без открытия заметки.
        return true;
      }
      const checkbox = target.closest<HTMLInputElement>('.task-checkbox');
      if (checkbox) {
        event.preventDefault();
        event.stopPropagation();
        try {
          let doc = expandedDocs.get(note.path);
          if (!doc) {
            const fresh = await api.getNote(spaceId, note.path);
            doc = { content: fresh.content, baseHash: fresh.baseHash };
          }
          const checkboxes = Array.from(
            container.querySelectorAll<HTMLInputElement>('.task-checkbox'),
          );
          const index = checkboxes.indexOf(checkbox);
          const result = toggleTaskAtIndex(doc.content, index);
          if (result.changed) {
            setExpandedDocs((prev) =>
              new Map(prev).set(note.path, { content: result.text, baseHash: doc!.baseHash }),
            );
            const previewToggle = toggleTaskAtIndex(note.markdownPreview, index);
            if (previewToggle.changed) {
              patchNote(note.path, { markdownPreview: previewToggle.text });
            }
            const saved = await api.saveNote(spaceId, note.path, result.text, doc.baseHash);
            setExpandedDocs((prev) =>
              new Map(prev).set(note.path, { content: result.text, baseHash: saved.baseHash }),
            );
            onChanged();
          }
        } catch (caught) {
          onToast(errorMessage(caught));
          void load();
        }
        return true;
      }
      const copyButton = target.closest<HTMLElement>('[data-code-copy]');
      if (copyButton) {
        event.preventDefault();
        event.stopPropagation();
        const code =
          copyButton.closest('.code-block')?.querySelector('pre code')?.textContent ?? '';
        void copyToClipboard(code).then((ok) => {
          if (!ok) {
            onToast('Не удалось скопировать код');
            return;
          }
          const original = copyButton.textContent ?? '';
          copyButton.textContent = 'Скопировано';
          window.setTimeout(() => {
            copyButton.textContent = original;
          }, 1500);
        });
        return true;
      }
      const wikilink = target.closest<HTMLElement>('.wikilink');
      if (wikilink) {
        const targetName = wikilink.dataset.target ?? '';
        if (!targetName.trim()) {
          return true;
        }
        event.preventDefault();
        event.stopPropagation();
        const found = findNoteByWikilink(notesRef.current, targetName);
        if (found) {
          if (found.path !== note.path) {
            openPath(found.path);
          }
          return true;
        }
        try {
          const created = await createNoteNearSource(spaceId, note.path, targetName.trim());
          onChanged();
          await load();
          openPath(created.path);
        } catch (caught) {
          onToast(errorMessage(caught));
        }
        return true;
      }
      const anchor = target.closest<HTMLAnchorElement>('a');
      if (anchor) {
        const href = anchor.getAttribute('href') ?? '';
        if (href.startsWith('#')) {
          event.preventDefault();
          event.stopPropagation();
          const id = decodeURIComponent(href.slice(1));
          const targetEl = container.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`);
          targetEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return true;
        }
        if (/^(https?:|mailto:)/i.test(href)) {
          event.preventDefault();
          event.stopPropagation();
          void api.openUrl(href).catch((caught: unknown) => onToast(errorMessage(caught)));
          return true;
        }
        return true;
      }
      const button = target.closest('button');
      if (button) {
        // Кнопки внутри содержимого (например, сворачиваемые callout) не открывают заметку.
        return true;
      }
      return false;
    },
    [expandedDocs, spaceId, onChanged, onToast, openPath, load, patchNote],
  );

  const onCardContentClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>, note: NoteSummary) => {
      void handleCardContentClick(event, note);
    },
    [handleCardContentClick],
  );

  const onCardPointerDown = (event: ReactPointerEvent, note: NoteSummary) => {
    if (event.button !== 0) {
      return;
    }
    const target = event.target as HTMLElement;
    const inContent = target.closest('[data-card-content]');
    if (inContent) {
      const interactive = target.closest(
        'input, button, a, .wikilink, .task-checkbox, summary, [data-code-copy], .tag',
      );
      // Интерактивные элементы тела карточки обрабатываются отдельно.
      if (interactive) {
        event.stopPropagation();
        return;
      }
      // Полоса прокрутки содержимого не должна начинать перетаскивание карточки.
      const contentElement = inContent as HTMLElement;
      if (target === contentElement) {
        const rect = contentElement.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        if (x >= contentElement.clientWidth || y >= contentElement.clientHeight) {
          return;
        }
      }
    }
    if (target.closest('[data-no-drag]')) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    const card = layoutRef.current.cards.get(note.path);
    if (!card) {
      return;
    }
    if (event.shiftKey) {
      const shiftStart = { x: event.clientX, y: event.clientY };
      let structuralStarted = false;
      beginPointerSession(
        (moveEvent) => {
          if (structuralStarted) {
            return;
          }
          if (Math.hypot(moveEvent.clientX - shiftStart.x, moveEvent.clientY - shiftStart.y) < 4) {
            return;
          }
          structuralStarted = true;
          startStructuralDrag(moveEvent, note, true);
        },
        () => {
          if (structuralStarted) {
            return;
          }
          const next = new Set(selectionRef.current);
          if (next.has(note.path)) {
            next.delete(note.path);
          } else {
            next.add(note.path);
          }
          applySelection(next);
          setSelectedGroupId(null);
        },
      );
      return;
    }
    if (!selectionRef.current.has(note.path)) {
      applySelection(new Set([note.path]));
    }
    setSelectedGroupId(null);

    const paths = [...selectionRef.current].filter((path) => layoutRef.current.cards.has(path));
    const startRects = new Map<string, LayoutRect>();
    for (const path of paths) {
      const found = layoutRef.current.cards.get(path);
      if (found) {
        startRects.set(path, {
          x: found.x,
          y: found.y,
          width: found.width,
          height: found.height,
        });
      }
    }
    const zoom = viewportRef.current.zoom;
    const startClient = { x: event.clientX, y: event.clientY };
    let moved = false;
    let dx = 0;
    let dy = 0;

    beginPointerSession(
      (moveEvent) => {
        const totalX = moveEvent.clientX - startClient.x;
        const totalY = moveEvent.clientY - startClient.y;
        if (!moved && Math.hypot(totalX, totalY) < 4) {
          return;
        }
        const nextDx = totalX / zoom;
        const nextDy = totalY / zoom;
        if (!canMoveRects(startRects, nextDx, nextDy)) {
          return;
        }
        moved = true;
        dx = nextDx;
        dy = nextDy;
        setNotes((prev) =>
          prev
            ? prev.map((item) => {
                const start = startRects.get(item.path);
                return start ? { ...item, x: start.x + dx, y: start.y + dy } : item;
              })
            : prev,
        );
      },
      () => {
        if (!moved) {
          // Одиночный клик уже выделил карточку в pointerdown; двойной открывает заметку.
          const now = Date.now();
          const last = lastCardClickRef.current;
          if (last && last.path === note.path && now - last.time < 450) {
            lastCardClickRef.current = null;
            openPath(note.path);
          } else {
            lastCardClickRef.current = { path: note.path, time: now };
          }
          return;
        }
        const finalRects = new Map<string, LayoutRect>();
        for (const [path, start] of startRects) {
          finalRects.set(path, { ...start, x: start.x + dx, y: start.y + dy });
        }
        const positions = [...finalRects.entries()].map(([path, r]) => ({
          path,
          x: r.x,
          y: r.y,
        }));
        const groupsNow = groupsRef.current;
        const currentNotes = notesRef.current;
        const additions = new Map<string, string[]>();
        for (const [path, rect] of finalRects) {
          const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
          const noteGroup = currentNotes.find((item) => item.path === path)?.groupId ?? null;
          const targetGroup = groupsNow.find(
            (group) => group.id !== noteGroup && pointInRect(center, group),
          );
          if (targetGroup) {
            const members = additions.get(targetGroup.id);
            if (members) {
              members.push(path);
            } else {
              additions.set(targetGroup.id, [path]);
            }
          }
        }
        void (async () => {
          try {
            await api.setNotePositions(spaceId, positions);
            for (const [groupId, members] of additions) {
              await api.addCardsToGroup(spaceId, groupId, members);
              const group = groupsRef.current.find((item) => item.id === groupId);
              if (!group) {
                continue;
              }
              const memberRects: LayoutRect[] = [];
              for (const item of currentNotes) {
                const inGroup = item.groupId === groupId || members.includes(item.path);
                if (!inGroup) {
                  continue;
                }
                const rect =
                  finalRects.get(item.path) ??
                  (item.groupId === groupId ? layoutRef.current.cards.get(item.path) : undefined);
                if (rect) {
                  memberRects.push(rect);
                }
              }
              const grown = fitGroupAroundRects(
                { x: group.x, y: group.y, width: group.width, height: group.height },
                memberRects,
                GROUP_PAD,
              );
              await api.setGroupRect(spaceId, groupId, grown);
              setGroups((prev) =>
                prev.map((item) => (item.id === groupId ? { ...item, ...grown } : item)),
              );
            }
            if (additions.size > 0) {
              setNotes((prev) =>
                prev
                  ? prev.map((item) => {
                      for (const [groupId, members] of additions) {
                        if (members.includes(item.path)) {
                          return { ...item, groupId };
                        }
                      }
                      return item;
                    })
                  : prev,
              );
            }
          } catch (caught) {
            onToast(errorMessage(caught));
            void load();
          }
        })();
      },
    );
  };

  const startResizeCard = (event: ReactPointerEvent, note: NoteSummary) => {
    if (event.button !== 0) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    const card = layoutRef.current.cards.get(note.path);
    if (!card) {
      return;
    }
    const start: LayoutRect = {
      x: card.x,
      y: card.y,
      width: card.width,
      height: card.height,
    };
    const zoom = viewportRef.current.zoom;
    const startClient = { x: event.clientX, y: event.clientY };
    let moved = false;
    let size = { width: start.width, height: start.height };
    beginPointerSession(
      (moveEvent) => {
        const dx = (moveEvent.clientX - startClient.x) / zoom;
        const dy = (moveEvent.clientY - startClient.y) / zoom;
        if (!moved && Math.hypot(dx, dy) < 2) {
          return;
        }
        moved = true;
        size = resizeCardRect(start, dx, dy);
        setNotes((prev) =>
          prev
            ? prev.map((item) =>
                item.path === note.path
                  ? { ...item, expanded: true, width: size.width, height: size.height }
                  : item,
              )
            : prev,
        );
      },
      () => {
        if (!moved) {
          return;
        }
        void (async () => {
          try {
            await api.setNoteSize(spaceId, note.path, size.width, size.height);
            if (!note.expanded) {
              await api.setNoteExpanded(spaceId, note.path, true);
            }
          } catch (caught) {
            onToast(errorMessage(caught));
            void load();
          }
        })();
      },
    );
  };

  const startGroupDrag = (event: ReactPointerEvent, group: GroupMeta) => {
    if (event.button !== 0) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    setSelectedGroupId(group.id);
    applySelection(new Set());
    setMenu(null);
    const members = (notesRef.current ?? []).filter((note) => note.groupId === group.id);
    const memberRects = new Map<string, LayoutRect>();
    for (const member of members) {
      const card = layoutRef.current.cards.get(member.path);
      if (card) {
        memberRects.set(member.path, {
          x: card.x,
          y: card.y,
          width: card.width,
          height: card.height,
        });
      }
    }
    const zoom = viewportRef.current.zoom;
    const startClient = { x: event.clientX, y: event.clientY };
    let moved = false;
    let dx = 0;
    let dy = 0;

    beginPointerSession(
      (moveEvent) => {
        const totalX = moveEvent.clientX - startClient.x;
        const totalY = moveEvent.clientY - startClient.y;
        if (!moved && Math.hypot(totalX, totalY) < 3) {
          return;
        }
        const nextDx = totalX / zoom;
        const nextDy = totalY / zoom;
        if (!canMoveRects(memberRects, nextDx, nextDy)) {
          return;
        }
        moved = true;
        dx = nextDx;
        dy = nextDy;
        setGroups((prev) =>
          prev.map((item) =>
            item.id === group.id ? { ...item, x: group.x + dx, y: group.y + dy } : item,
          ),
        );
        setNotes((prev) =>
          prev
            ? prev.map((note) => {
                const start = memberRects.get(note.path);
                return start ? { ...note, x: start.x + dx, y: start.y + dy } : note;
              })
            : prev,
        );
      },
      () => {
        if (!moved) {
          const now = Date.now();
          const last = lastGroupClickRef.current;
          if (last && last.id === group.id && now - last.time < 450) {
            lastGroupClickRef.current = null;
            openRenameGroup(group);
          } else {
            lastGroupClickRef.current = { id: group.id, time: now };
          }
          return;
        }
        const positions = [...memberRects.entries()].map(([path, r]) => ({
          path,
          x: r.x + dx,
          y: r.y + dy,
        }));
        void (async () => {
          try {
            if (positions.length > 0) {
              await api.setNotePositions(spaceId, positions);
            }
            await api.setGroupRect(spaceId, group.id, {
              x: group.x + dx,
              y: group.y + dy,
              width: group.width,
              height: group.height,
            });
          } catch (caught) {
            onToast(errorMessage(caught));
            void load();
          }
        })();
      },
    );
  };

  const startGroupResize = (event: ReactPointerEvent, group: GroupMeta) => {
    if (event.button !== 0) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    const zoom = viewportRef.current.zoom;
    const startClient = { x: event.clientX, y: event.clientY };
    let moved = false;
    let size = { width: group.width, height: group.height };
    beginPointerSession(
      (moveEvent) => {
        const dx = (moveEvent.clientX - startClient.x) / zoom;
        const dy = (moveEvent.clientY - startClient.y) / zoom;
        if (!moved && Math.hypot(dx, dy) < 2) {
          return;
        }
        moved = true;
        size = {
          width: Math.max(GROUP_MIN_WIDTH, group.width + dx),
          height: Math.max(GROUP_MIN_HEIGHT, group.height + dy),
        };
        setGroups((prev) =>
          prev.map((item) =>
            item.id === group.id ? { ...item, width: size.width, height: size.height } : item,
          ),
        );
      },
      () => {
        if (!moved) {
          return;
        }
        void (async () => {
          try {
            await api.setGroupRect(spaceId, group.id, {
              x: group.x,
              y: group.y,
              width: size.width,
              height: size.height,
            });
          } catch (caught) {
            onToast(errorMessage(caught));
            void load();
          }
        })();
      },
    );
  };

  // ───────────── Меню и диалоги ─────────────

  const openRenameGroup = (group: GroupMeta) => {
    setPrompt({
      title: 'Переименовать группу',
      label: 'Название группы',
      initialValue: group.label,
      submitLabel: 'Сохранить',
      onSubmit: async (label) => {
        await api.renameGroup(spaceId, group.id, label);
        setGroups((prev) => prev.map((item) => (item.id === group.id ? { ...item, label } : item)));
      },
    });
  };

  const applyGroupColor = async (group: GroupMeta, color: string | null) => {
    setGroups((prev) => prev.map((item) => (item.id === group.id ? { ...item, color } : item)));
    try {
      await api.setGroupColor(spaceId, group.id, color);
    } catch (caught) {
      onToast(errorMessage(caught));
      void load();
    }
  };

  const requestDeleteGroup = (group: GroupMeta) => {
    setConfirm({
      title: 'Удалить группу?',
      message: `Группа «${group.label}» будет удалена. Карточки останутся на графе на своих местах.`,
      confirmLabel: 'Удалить группу',
      onConfirm: async () => {
        await api.deleteGroup(spaceId, group.id);
        setSelectedGroupId((current) => (current === group.id ? null : current));
        setGroups((prev) => prev.filter((item) => item.id !== group.id));
        setNotes((prev) =>
          prev
            ? prev.map((note) => (note.groupId === group.id ? { ...note, groupId: null } : note))
            : prev,
        );
      },
    });
  };

  // Колбэки для палитры команд и клавиатуры всегда видят свежее состояние.
  const createChild = useCallback(() => {
    const parent = selectionRef.current.values().next().value as string | undefined;
    if (parent) {
      startDraft('child', parent, null);
    } else {
      onToast('Сначала выберите карточку, к которой нужна дочерняя');
    }
  }, [startDraft, onToast]);

  const renameSelected = useCallback(() => {
    const path = selectionRef.current.values().next().value as string | undefined;
    if (!path) {
      onToast('Сначала выберите карточку');
      return;
    }
    const note = notesRef.current.find((item) => item.path === path);
    if (note) {
      startRename(note);
    }
  }, [startRename, onToast]);

  const openBranchSelected = useCallback(() => {
    const first = selectionRef.current.values().next().value as string | undefined;
    if (first) {
      onOpenBranch(spaceId, first);
    }
  }, [onOpenBranch, spaceId]);

  const actionsRef = useRef({
    createNote,
    createChild,
    renameSelected,
    startRename,
    autoLayout,
    unpinAll,
    collapseAll,
    expandAll,
    focusSelectedBranch,
    fitView,
    groupSelected,
    openSelected,
    deleteSelected,
    navigateSelection,
    toggleSelectedCollapse,
    selectionRef,
    menuOpen: false,
  });
  useEffect(() => {
    actionsRef.current = {
      createNote,
      createChild,
      renameSelected,
      startRename,
      autoLayout,
      unpinAll,
      collapseAll,
      expandAll,
      focusSelectedBranch,
      fitView,
      groupSelected,
      openSelected,
      deleteSelected,
      navigateSelection,
      toggleSelectedCollapse,
      selectionRef,
      menuOpen: menu !== null || prompt !== null || confirm !== null || moveNotePath !== null,
    };
  });

  useEffect(() => {
    handleRef.current = {
      createNote: (parent) => void actionsRef.current.createNote(parent),
      createChild: () => actionsRef.current.createChild(),
      autoLayout: () => void actionsRef.current.autoLayout(),
      fitView: () => actionsRef.current.fitView(),
      groupSelected: () => void actionsRef.current.groupSelected(),
      openSelected: () => actionsRef.current.openSelected(),
      openBranch: () => openBranchSelected(),
      focusNote: (path) => focusNote(path),
      unpinAll: () => void actionsRef.current.unpinAll(),
      collapseAll: () => actionsRef.current.collapseAll(),
      expandAll: () => actionsRef.current.expandAll(),
      focusSelectedBranch: () => actionsRef.current.focusSelectedBranch(),
    };
    return () => {
      handleRef.current = null;
    };
  }, [handleRef, openBranchSelected, focusNote]);

  useEffect(() => {
    const isTyping = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      target.closest('input, textarea, select, [contenteditable="true"]') !== null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        isTyping(event.target) ||
        actionsRef.current.menuOpen ||
        document.querySelector('[data-command-palette]') !== null ||
        document.querySelector('[data-modal-backdrop]') !== null
      ) {
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      const actions = actionsRef.current;
      if (mod && !event.shiftKey && event.code === 'KeyN') {
        event.preventDefault();
        void actions.createNote(null);
      } else if (mod && event.shiftKey && event.code === 'KeyN') {
        event.preventDefault();
        actions.createChild();
      } else if (mod && event.code === 'KeyG') {
        event.preventDefault();
        void actions.groupSelected();
      } else if (
        (event.key === 'Delete' || event.key === 'Backspace') &&
        actions.selectionRef.current.size > 0
      ) {
        const target = event.target as HTMLElement | null;
        if (target?.closest('[data-graph-menu]')) {
          return;
        }
        event.preventDefault();
        actions.deleteSelected();
      } else if (
        event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown'
      ) {
        event.preventDefault();
        const direction = event.key.slice(5).toLowerCase() as NavigateDirection;
        actions.navigateSelection(direction);
      } else if (event.key === ' ' && actions.selectionRef.current.size > 0) {
        event.preventDefault();
        actions.toggleSelectedCollapse();
      } else if (event.key === 'F2' && actions.selectionRef.current.size === 1) {
        event.preventDefault();
        actions.renameSelected();
      } else if (event.key === 'Enter' && actions.selectionRef.current.size > 0) {
        event.preventDefault();
        actions.openSelected();
      } else if (event.key === 'Escape' && actions.selectionRef.current.size > 0) {
        selectionRef.current = new Set();
        setSelection(new Set());
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onToast]);

  // ───────────── Производные данные для рендера ─────────────

  const childrenInfo = useMemo(() => {
    const list = notes ?? [];
    const childrenMap = new Map<string, string[]>();
    for (const note of list) {
      if (note.parent) {
        const list2 = childrenMap.get(note.parent);
        if (list2) {
          list2.push(note.path);
        } else {
          childrenMap.set(note.parent, [note.path]);
        }
      }
    }
    const descendants = new Map<string, number>();
    const countAll = (path: string, seen: Set<string>): number => {
      let total = 0;
      for (const child of childrenMap.get(path) ?? []) {
        if (seen.has(child)) {
          continue;
        }
        seen.add(child);
        total += 1 + countAll(child, seen);
      }
      return total;
    };
    for (const path of childrenMap.keys()) {
      descendants.set(path, countAll(path, new Set([path])));
    }
    return { hasChildren: (path: string) => childrenMap.has(path), descendants };
  }, [notes]);

  const visibleLinks = useMemo(() => {
    const result: Array<{ key: string; source: string; target: string }> = [];
    for (const link of links) {
      if (
        layout.cards.has(link.source) &&
        layout.cards.has(link.target) &&
        link.source !== link.target
      ) {
        result.push({
          key: `${link.source}->${link.target}`,
          source: link.source,
          target: link.target,
        });
      }
    }
    return result;
  }, [links, layout]);

  const selectedPath = selection.size === 1 ? ([...selection][0] ?? null) : null;
  const ancestorPaths = useMemo(() => {
    const result = new Set<string>();
    if (!selectedPath || !notes) {
      return result;
    }
    const byPath = new Map(notes.map((note) => [note.path, note]));
    let current: string | null = selectedPath;
    while (current && !result.has(current)) {
      result.add(current);
      current = byPath.get(current)?.parent ?? null;
    }
    return result;
  }, [notes, selectedPath]);
  const pinnedCount = (notes ?? []).filter((note) => note.x !== null && note.y !== null).length;
  const focusNoteTitle = focusBranchPath
    ? (notes?.find((note) => note.path === focusBranchPath)?.title ?? focusBranchPath)
    : null;

  // ───────────── Рендер ─────────────

  const menuSelection =
    menu?.kind === 'card' && selection.has(menu.path) && selection.size > 1
      ? [...selection]
      : menu?.kind === 'card'
        ? [menu.path]
        : [];
  const menuNote =
    menu?.kind === 'card' ? (notes?.find((note) => note.path === menu.path) ?? null) : null;
  const menuGroup =
    menu?.kind === 'group' ? (groups.find((group) => group.id === menu.groupId) ?? null) : null;

  const renderCard = (path: string) => {
    const note = notes?.find((item) => item.path === path);
    const card = layout.cards.get(path);
    if (!note || !card) {
      return null;
    }
    const color = paletteColor(note.color);
    const isSelected = selection.has(path);
    const drop = dragState?.drop?.target === path ? dragState.drop : null;
    const isDragSource = dragState?.path === path;
    const hasChildren = childrenInfo.hasChildren(path);
    const hidden = childrenInfo.descendants.get(path) ?? 0;
    const zoom = viewport.zoom;
    const pinned = note.pinned;
    const lowDetail = zoom < 0.45;
    // Карточка с ручным размером показывает текст целиком (без обрезки по строкам),
    // чтобы содержимое подстраивалось под новые ширину и высоту.
    const customSize = note.width !== null || note.height !== null;
    const BASE = 2.5;
    // Карточка всегда живёт в фиксированной раскладке с запасом разрешения BASE×.
    // Зум только масштабирует её transform'ом вниз: перекладки, дрожания и сдвигов
    // текста нет, а суперсэмплинг сохраняет чёткость.
    const style = {
      position: 'absolute',
      left: 0,
      top: 0,
      width: card.width * BASE,
      height: card.height * BASE,
      fontSize: `${13.5 * BASE}px`,
      borderWidth: `${BASE}px`,
      borderRadius: `${12 * BASE}px`,
      '--card-scale': String(BASE),
      transform: `translate(${card.x * zoom + viewport.panX}px, ${card.y * zoom + viewport.panY}px) scale(${zoom / BASE})`,
      transformOrigin: 'top left',
      zIndex: isSelected ? 10 : 1,
    } as unknown as CSSProperties;
    if (isDragSource) {
      style.opacity = 0.5;
    }
    if (color) {
      style.borderColor = color.hex;
      style.backgroundColor = withAlpha(color.hex, 0.08);
    }
    // Контур выделения и тени фиксированного экранного размера, чтобы на мелком
    // зуме активная карточка не теряла рамку.
    const screenUnit = BASE / zoom;
    if (isSelected) {
      style.boxShadow = `0 0 0 ${2 * screenUnit}px var(--accent), 0 ${10 * screenUnit}px ${24 * screenUnit}px rgb(0 0 0 / 0.28)`;
    } else if (color) {
      style.boxShadow = `inset ${3 * screenUnit}px 0 0 ${color.hex}, 0 ${10 * screenUnit}px ${24 * screenUnit}px rgb(0 0 0 / 0.2)`;
    }
    if (drop?.kind === 'child') {
      style.boxShadow = `0 0 0 ${3 * screenUnit}px var(--accent), 0 ${10 * screenUnit}px ${24 * screenUnit}px rgb(0 0 0 / 0.28)`;
    } else if (drop?.kind === 'invalid') {
      style.boxShadow = `0 0 0 ${3 * screenUnit}px #e06c75, 0 ${10 * screenUnit}px ${24 * screenUnit}px rgb(0 0 0 / 0.25)`;
    }
    return (
      <div
        data-card-path={path}
        style={style}
        onPointerDown={(event) => onCardPointerDown(event, note)}
        onDoubleClick={(event) => {
          const target = event.target as HTMLElement;
          if (
            target.closest(
              '[data-no-drag], a, input, button, .wikilink, .task-checkbox, [data-code-copy], summary',
            )
          ) {
            return;
          }
          if (note.expanded && target.closest('[data-card-content]')) {
            return;
          }
          openPath(path);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!selectionRef.current.has(path)) {
            applySelection(new Set([path]));
            setSelectedGroupId(null);
          }
          setMenu({ kind: 'card', x: event.clientX, y: event.clientY, path });
        }}
        className="group flex cursor-default flex-col overflow-hidden rounded-xl border border-line bg-panel text-left shadow-lg shadow-black/15 select-none"
      >
        <div className="flex shrink-0 items-start justify-between gap-[0.3em] px-[0.95em] pt-[0.75em]">
          {renamingPath === path ? (
            <input
              data-no-drag
              data-rename-input
              autoFocus
              value={renameDraft}
              onChange={(event) => setRenameDraft(event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
              onBlur={() => void commitRename(note, true)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.currentTarget.blur();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  cancelRename();
                }
              }}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              aria-label="Название заметки"
              spellCheck={false}
              className="min-w-0 flex-1 rounded bg-canvas px-1 text-[1em] leading-snug font-semibold text-ink outline-none ring-1 ring-accent"
            />
          ) : (
            <h3
              className={`${customSize ? '' : 'line-clamp-2 '}min-w-0 flex-1 text-[1em] leading-snug font-semibold break-words text-ink`}
            >
              {note.title}
            </h3>
          )}
          <div className="flex shrink-0 items-center gap-[0.12em] text-[0.8em]">
            <button
              type="button"
              data-no-drag
              title="Перетащить в дереве: изменить родителя или порядок"
              aria-label="Перетащить в дереве"
              onPointerDown={(event) => {
                if (event.button !== 0) {
                  return;
                }
                event.stopPropagation();
                event.preventDefault();
                startStructuralDrag(event, note);
              }}
              className={`rounded-md p-[0.25em] text-muted transition-opacity hover:bg-line/60 hover:text-ink ${
                isSelected
                  ? 'pointer-events-auto opacity-100'
                  : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100'
              }`}
            >
              <GripVertical className="size-[1em]" aria-hidden />
            </button>
            <button
              type="button"
              data-no-drag
              title="Создать дочернюю заметку"
              aria-label="Создать дочернюю заметку"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                startDraft('child', note.path, null);
              }}
              className={`rounded-md p-[0.25em] text-muted transition-opacity hover:bg-line/60 hover:text-ink ${
                isSelected
                  ? 'pointer-events-auto opacity-100'
                  : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100'
              }`}
            >
              <Plus className="size-[1em]" aria-hidden />
            </button>
            <button
              type="button"
              data-no-drag
              title="Создать соседнюю заметку"
              aria-label="Создать соседнюю заметку"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                startDraft('sibling', note.parent, note.path);
              }}
              className={`rounded-md p-[0.25em] text-muted transition-opacity hover:bg-line/60 hover:text-ink ${
                isSelected
                  ? 'pointer-events-auto opacity-100'
                  : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100'
              }`}
            >
              <ListPlus className="size-[1em]" aria-hidden />
            </button>
            {pinned && (
              <button
                type="button"
                data-no-drag
                title="Открепить карточку"
                aria-label="Открепить карточку"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  void unpinNote(note);
                }}
                className="rounded-md p-[0.25em] text-accent transition-colors hover:bg-line/60"
              >
                <Pin className="size-[1em]" aria-hidden />
              </button>
            )}
            {note.favorite && <Star className="size-[1.1em] fill-accent text-accent" aria-hidden />}
            {hasChildren && (
              <button
                type="button"
                data-no-drag
                title={note.collapsed ? 'Развернуть ветку' : 'Свернуть ветку'}
                aria-label={note.collapsed ? 'Развернуть ветку' : 'Свернуть ветку'}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  void toggleCollapsed(note);
                }}
                className="flex items-center gap-[0.2em] rounded-md px-[0.35em] py-[0.15em] text-[0.78em] font-medium text-muted transition-colors hover:bg-line/60 hover:text-ink"
              >
                <ChevronRight
                  className={`size-[1em] transition-transform ${note.collapsed ? '' : 'rotate-90'}`}
                  aria-hidden
                />
                {note.collapsed ? hidden : ''}
              </button>
            )}
            <button
              type="button"
              data-no-drag
              title={note.expanded ? 'Свернуть карточку' : 'Развернуть карточку'}
              aria-label={note.expanded ? 'Свернуть карточку' : 'Развернуть карточку'}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                void toggleExpanded(note);
              }}
              className="rounded-md p-[0.3em] text-muted transition-colors hover:bg-line/60 hover:text-ink"
            >
              {note.expanded ? (
                <Minimize2 className="size-[1em]" aria-hidden />
              ) : (
                <Maximize2 className="size-[1em]" aria-hidden />
              )}
            </button>
          </div>
        </div>
        {lowDetail ? (
          <div className="flex-1" />
        ) : note.expanded ? (
          <GraphCardContent
            note={note}
            source={expandedDocs.get(path)?.content ?? 'Загрузка содержимого…'}
            compact={false}
            linkTitles={linkTitleList}
            linkTitlesKey={linkTitlesKey}
            zoom={1}
            contentStates={contentStates}
            onClick={onCardContentClick}
          />
        ) : note.markdownPreview || note.excerpt ? (
          <GraphCardContent
            note={note}
            source={note.markdownPreview || note.excerpt}
            compact
            linkTitles={linkTitleList}
            linkTitlesKey={linkTitlesKey}
            zoom={1}
            contentStates={contentStates}
            onClick={onCardContentClick}
          />
        ) : (
          <div className="flex-1" />
        )}
        {isSelected && selection.size === 1 && (
          <div
            data-no-drag
            onPointerDown={(event) => startResizeCard(event, note)}
            title="Изменить размер карточки"
            style={{ transform: `scale(${BASE / zoom})`, transformOrigin: 'bottom right' }}
            className="absolute right-0 bottom-0 flex size-4 cursor-nwse-resize items-end justify-end p-1"
          >
            <span className="block size-2 rounded-br-[3px] border-r-2 border-b-2 border-accent/80" />
          </div>
        )}
      </div>
    );
  };

  let draftStyle: CSSProperties | null = null;
  if (draft) {
    const containerRect = containerRef.current?.getBoundingClientRect();
    const containerWidth = containerRect?.width ?? 900;
    const containerHeight = containerRect?.height ?? 700;
    const anchorCard = draft.anchorPath ? layout.cards.get(draft.anchorPath) : null;
    let left = containerWidth / 2 - 134;
    let top = containerHeight / 2 - 54;
    if (anchorCard) {
      const ax = anchorCard.x * viewport.zoom + viewport.panX;
      const ay = anchorCard.y * viewport.zoom + viewport.panY;
      const aw = anchorCard.width * viewport.zoom;
      const ah = anchorCard.height * viewport.zoom;
      if (draft.kind === 'sibling') {
        left = ax;
        top = ay + ah + 12;
      } else {
        left = ax + aw + 16;
        top = ay;
      }
    }
    left = Math.min(Math.max(12, left), Math.max(12, containerWidth - 286));
    top = Math.min(Math.max(12, top), Math.max(12, containerHeight - 112));
    draftStyle = { left, top };
  }
  const dropTargetCard =
    dragState?.drop && dragState.drop.target
      ? (layout.cards.get(dragState.drop.target) ?? null)
      : null;
  const dropLineStyle: CSSProperties | null =
    dragState?.drop &&
    dropTargetCard &&
    (dragState.drop.kind === 'before' || dragState.drop.kind === 'after')
      ? {
          left: dropTargetCard.x * viewport.zoom + viewport.panX,
          top:
            dropTargetCard.y * viewport.zoom +
            viewport.panY +
            (dragState.drop.kind === 'before' ? -3 : dropTargetCard.height * viewport.zoom - 1),
          width: dropTargetCard.width * viewport.zoom,
        }
      : null;

  const isReady = notes !== null;
  const isEmpty = isReady && (notes?.length ?? 0) === 0;

  return (
    <div
      ref={containerRef}
      data-graph-container
      className="relative h-full w-full touch-none overflow-hidden bg-canvas select-none"
      style={{
        backgroundImage: 'radial-gradient(circle, var(--dot) 1px, transparent 1px)',
        backgroundSize: `${24 * viewport.zoom}px ${24 * viewport.zoom}px`,
        backgroundPosition: `${viewport.panX}px ${viewport.panY}px`,
      }}
      onPointerDown={onBackgroundPointerDown}
      onContextMenu={onBackgroundContextMenu}
    >
      <div className="absolute inset-0">
        {/* Группы под карточками */}
        {groups
          .filter((group) =>
            (notes ?? []).some((note) => note.groupId === group.id && layout.cards.has(note.path)),
          )
          .map((group) => {
            const color = paletteColor(group.color);
            const isSelectedGroup = selectedGroupId === group.id;
            const zoom = viewport.zoom;
            const gx = group.x * zoom + viewport.panX;
            const gy = group.y * zoom + viewport.panY;
            const gw = group.width * zoom;
            const gh = group.height * zoom;
            const labelSize = Math.max(9, Math.min(14, 11 * zoom));
            return (
              <div key={`group-box-${group.id}`}>
                <div
                  className="absolute rounded-2xl border-2"
                  style={{
                    left: gx,
                    top: gy,
                    width: gw,
                    height: gh,
                    borderColor: color ? withAlpha(color.hex, 0.6) : 'var(--line)',
                    backgroundColor: color ? withAlpha(color.hex, 0.07) : 'var(--group-bg)',
                    boxShadow: isSelectedGroup ? '0 0 0 2px var(--accent)' : undefined,
                  }}
                  onPointerDown={(event) => {
                    if (event.button !== 0) {
                      return;
                    }
                    event.stopPropagation();
                    setSelectedGroupId(group.id);
                    applySelection(new Set());
                    setMenu(null);
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setSelectedGroupId(group.id);
                    applySelection(new Set());
                    setMenu({
                      kind: 'group',
                      x: event.clientX,
                      y: event.clientY,
                      groupId: group.id,
                    });
                  }}
                />
                <div
                  data-no-drag
                  className="absolute z-[6] flex cursor-grab items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium whitespace-nowrap select-none"
                  style={{
                    left: gx + 12,
                    top: gy - 11,
                    fontSize: `${labelSize}px`,
                    lineHeight: 1.4,
                    borderColor: color ? withAlpha(color.hex, 0.7) : 'var(--line)',
                    backgroundColor: 'var(--panel)',
                    color: color ? color.hex : 'var(--muted)',
                  }}
                  title="Перетащите, чтобы переместить группу. Двойной клик — переименовать."
                  onPointerDown={(event) => startGroupDrag(event, group)}
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    openRenameGroup(group);
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setSelectedGroupId(group.id);
                    applySelection(new Set());
                    setMenu({
                      kind: 'group',
                      x: event.clientX,
                      y: event.clientY,
                      groupId: group.id,
                    });
                  }}
                >
                  {group.label}
                </div>
                {isSelectedGroup && (
                  <div
                    data-no-drag
                    onPointerDown={(event) => startGroupResize(event, group)}
                    title="Изменить размер группы"
                    className="absolute z-[6] flex size-5 cursor-nwse-resize items-end justify-end p-1.5"
                    style={{ left: gx + gw - 20, top: gy + gh - 20 }}
                  >
                    <span className="block size-2.5 rounded-br-[3px] border-r-2 border-b-2 border-accent" />
                  </div>
                )}
              </div>
            );
          })}

        {/* Рёбра (координаты сразу экранные) */}
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full overflow-hidden"
          aria-hidden
        >
          {layout.parentEdges.map((edge) => {
            const from = layout.cards.get(edge.source);
            const to = layout.cards.get(edge.target);
            if (!from || !to) {
              return null;
            }
            const zoom = viewport.zoom;
            const sx = (from.x + from.width) * zoom + viewport.panX;
            const sy = (from.y + from.height / 2) * zoom + viewport.panY;
            const ex = to.x * zoom + viewport.panX;
            const ey = (to.y + to.height / 2) * zoom + viewport.panY;
            const bend = Math.max(36, Math.abs(ex - sx) * 0.5);
            const highlighted =
              selectedPath !== null &&
              (edge.source === selectedPath ||
                (ancestorPaths.has(edge.source) && ancestorPaths.has(edge.target)));
            return (
              <path
                key={`p-${edge.source}-${edge.target}`}
                d={`M ${sx} ${sy} C ${sx + bend} ${sy}, ${ex - bend} ${ey}, ${ex} ${ey}`}
                fill="none"
                stroke={highlighted ? 'var(--accent)' : 'var(--edge)'}
                strokeWidth={highlighted ? 2.4 : 1.5}
                strokeLinecap="round"
              />
            );
          })}
          {visibleLinks.map((link) => {
            const from = layout.cards.get(link.source);
            const to = layout.cards.get(link.target);
            if (!from || !to) {
              return null;
            }
            const zoom = viewport.zoom;
            const anchors = linkAnchorPoints(from, to);
            const startX = anchors.start.x * zoom + viewport.panX;
            const startY = anchors.start.y * zoom + viewport.panY;
            const endX = anchors.end.x * zoom + viewport.panX;
            const endY = anchors.end.y * zoom + viewport.panY;
            const midX = (startX + endX) / 2;
            const linkHighlighted =
              selectedPath !== null &&
              (link.source === selectedPath || link.target === selectedPath);
            return (
              <path
                key={`l-${link.key}`}
                d={`M ${startX} ${startY} C ${midX} ${startY}, ${midX} ${endY}, ${endX} ${endY}`}
                fill="none"
                stroke="var(--accent)"
                strokeOpacity={linkHighlighted ? 1 : 0.45}
                strokeWidth={linkHighlighted ? 2.2 : 1.5}
                strokeDasharray="5 5"
              />
            );
          })}
        </svg>

        {layout.order.map((path) => renderCard(path))}

        <div
          ref={marqueeRef}
          className="pointer-events-none absolute z-20 rounded-sm border border-accent bg-accent-soft"
          style={{ display: 'none' }}
        />

        {dropLineStyle && (
          <div
            className="pointer-events-none absolute z-40 h-[3px] rounded-full bg-accent shadow-[0_0_0_1px_var(--panel)]"
            style={dropLineStyle}
          />
        )}
        {dragState?.drop?.kind === 'root' && (
          <div className="pointer-events-none absolute top-4 left-1/2 z-40 -translate-x-1/2 rounded-xl border border-accent/60 bg-panel/95 px-3 py-1.5 text-xs font-medium text-accent shadow-xl">
            Перенести в корень пространства
          </div>
        )}
        {dragState?.drop?.kind === 'invalid' && (
          <div className="pointer-events-none absolute top-4 left-1/2 z-40 -translate-x-1/2 rounded-xl border border-red-400/60 bg-panel/95 px-3 py-1.5 text-xs font-medium text-red-300 shadow-xl">
            Нельзя перенести заметку внутрь себя или её ветки
          </div>
        )}
        {draft && draftStyle && (
          <div
            data-no-drag
            data-draft-card
            className="absolute z-40 w-[268px] rounded-xl border border-accent bg-panel p-2 shadow-2xl"
            style={draftStyle}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <input
              key={`${draft.kind}:${draft.anchorPath ?? 'root'}`}
              autoFocus
              data-no-drag
              value={draft.title}
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              onFocus={(event) => event.currentTarget.select()}
              onBlur={() => void commitDraft()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void commitDraft();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  cancelDraft();
                }
              }}
              placeholder="Название заметки"
              aria-label="Название новой заметки"
              spellCheck={false}
              className="w-full rounded-lg border border-line bg-canvas px-2 py-1.5 text-sm text-ink outline-none focus:border-accent/70"
            />
            <p className="mt-1 px-1 text-[10px] text-muted">Enter — создать · Esc — отменить</p>
          </div>
        )}
      </div>

      {focusBranchPath && focusNoteTitle && (
        <div
          className="absolute top-4 left-4 z-30 flex items-center gap-2 rounded-xl border border-accent/50 bg-panel/95 px-3 py-2 text-xs text-ink shadow-xl backdrop-blur"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <Crosshair size={14} className="text-accent" aria-hidden />
          <span className="max-w-[260px] truncate">Ветка: {focusNoteTitle}</span>
          <button
            type="button"
            onClick={() => {
              setFocusBranchPath(null);
              applySelection(new Set());
            }}
            title="Показать всё дерево"
            className="ml-1 rounded-md border border-line px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-accent/50 hover:text-ink"
          >
            Выйти
          </button>
        </div>
      )}

      {isEmpty && (
        <div
          className="absolute inset-0 z-30 flex flex-col items-center justify-center px-6 text-center"
          onPointerDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          <p className="font-serif text-2xl tracking-tight">Пространство пустое</p>
          <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted">
            Создайте первую заметку — она появится на графе карточкой. Из неё можно растить ветки,
            группы и связи.
          </p>
          <button
            type="button"
            onClick={() => void createNote(null)}
            className={`${primaryButtonClass} mt-5 inline-flex items-center gap-2`}
          >
            <Plus size={15} aria-hidden />
            Создать заметку
          </button>
        </div>
      )}

      {!isReady && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted">
          Загрузка графа…
        </div>
      )}

      {/* Управление видом */}
      <div
        className="absolute right-4 bottom-4 z-30 flex flex-col gap-1 rounded-xl border border-line bg-panel/90 p-1 shadow-xl backdrop-blur"
        onPointerDown={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.preventDefault()}
      >
        <button
          type="button"
          title="Приблизить"
          aria-label="Приблизить"
          onClick={() => {
            const el = containerRef.current;
            if (!el) {
              return;
            }
            const rect = el.getBoundingClientRect();
            applyViewport(
              zoomAt(viewportRef.current, viewportRef.current.zoom * 1.25, {
                x: rect.width / 2,
                y: rect.height / 2,
              }),
            );
          }}
          className="flex size-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-line/50 hover:text-ink"
        >
          <Plus size={15} aria-hidden />
        </button>
        <button
          type="button"
          title="Отдалить"
          aria-label="Отдалить"
          onClick={() => {
            const el = containerRef.current;
            if (!el) {
              return;
            }
            const rect = el.getBoundingClientRect();
            applyViewport(
              zoomAt(viewportRef.current, viewportRef.current.zoom / 1.25, {
                x: rect.width / 2,
                y: rect.height / 2,
              }),
            );
          }}
          className="flex size-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-line/50 hover:text-ink"
        >
          <Minus size={15} aria-hidden />
        </button>
        <button
          type="button"
          title="Показать всё"
          aria-label="Показать всё"
          onClick={fitView}
          className="flex size-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-line/50 hover:text-ink"
        >
          <Maximize size={14} aria-hidden />
        </button>
        <button
          type="button"
          title="Авто-раскладка (закреплённые карточки остаются на месте)"
          aria-label="Авто-раскладка"
          onClick={() => autoLayout()}
          className="flex size-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-line/50 hover:text-ink"
        >
          <LayoutGrid size={14} aria-hidden />
        </button>
        <button
          type="button"
          title="Снять все закрепления"
          aria-label="Снять все закрепления"
          disabled={pinnedCount === 0}
          onClick={() => void unpinAll()}
          className="flex size-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-line/50 hover:text-ink disabled:opacity-35"
        >
          <PinOff size={14} aria-hidden />
        </button>
      </div>

      {/* Подсказка внизу слева */}
      {!isEmpty && isReady && (
        <div className="pointer-events-none absolute bottom-4 left-4 z-20 hidden rounded-lg border border-line bg-panel/80 px-2.5 py-1.5 font-mono text-[10px] text-muted backdrop-blur md:block">
          {layout.order.length} карт.
          {layout.hiddenCount > 0 ? ` · скрыто ${layout.hiddenCount}` : ''} ·{' '}
          {Math.round(viewport.zoom * 100)}% · колесо — масштаб, правая/средняя кнопка — сдвиг
        </div>
      )}

      {/* Контекстное меню */}
      {menu && (
        <div
          data-graph-menu
          className="fixed z-[70] w-60 rounded-xl border border-line bg-panel p-1.5 text-ink shadow-2xl"
          style={{
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 250)),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - 420)),
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          {menu.kind === 'background' && (
            <>
              <MenuHint>Граф</MenuHint>
              <MenuItem
                onClick={() => {
                  setMenu(null);
                  void createNote(null);
                }}
              >
                <Plus size={13} aria-hidden /> Новая заметка
              </MenuItem>
              <MenuItem
                onClick={() => {
                  setMenu(null);
                  autoLayout();
                }}
              >
                <LayoutGrid size={13} aria-hidden /> Авто-раскладка
              </MenuItem>
              {pinnedCount > 0 && (
                <MenuItem
                  onClick={() => {
                    setMenu(null);
                    void unpinAll();
                  }}
                >
                  <PinOff size={13} aria-hidden /> Снять все закрепления ({pinnedCount})
                </MenuItem>
              )}
              <MenuItem
                onClick={() => {
                  setMenu(null);
                  collapseAll();
                }}
              >
                <ChevronsDownUp size={13} aria-hidden /> Свернуть все ветки
              </MenuItem>
              <MenuItem
                onClick={() => {
                  setMenu(null);
                  expandAll();
                }}
              >
                <ChevronsUpDown size={13} aria-hidden /> Развернуть все ветки
              </MenuItem>
              <MenuItem
                onClick={() => {
                  setMenu(null);
                  fitView();
                }}
              >
                <Maximize size={13} aria-hidden /> Показать всё
              </MenuItem>
            </>
          )}

          {menu.kind === 'card' && menuNote && (
            <>
              {menuSelection.length > 1 ? (
                <MenuHint>Выбрано: {menuSelection.length}</MenuHint>
              ) : (
                <>
                  <MenuItem
                    onClick={() => {
                      setMenu(null);
                      openPath(menuNote.path);
                    }}
                  >
                    Открыть
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      setMenu(null);
                      onOpenBranch(spaceId, menuNote.path);
                    }}
                  >
                    Открыть ветку
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      setMenu(null);
                      startRename(menuNote);
                    }}
                  >
                    <Pencil size={13} aria-hidden /> Переименовать
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      setMenu(null);
                      startDraft('child', menuNote.path, null);
                    }}
                  >
                    <Plus size={13} aria-hidden /> Дочерняя заметка
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      setMenu(null);
                      startDraft('sibling', menuNote.parent, menuNote.path);
                    }}
                  >
                    <ListPlus size={13} aria-hidden /> Соседняя заметка
                  </MenuItem>
                  <div className="my-1 border-t border-line" />
                </>
              )}
              <MenuItem
                onClick={() => {
                  setMenu(null);
                  void groupSelected();
                }}
              >
                Сгруппировать{menuSelection.length > 1 ? ` (${menuSelection.length})` : ''}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  setMenu(null);
                  for (const path of menuSelection) {
                    const note = notesRef.current.find((item) => item.path === path);
                    if (note) {
                      void toggleExpanded(note);
                    }
                  }
                }}
              >
                {menuNote.expanded ? 'Свернуть' : 'Развернуть'} карточк
                {menuSelection.length > 1 ? 'и' : 'у'}
              </MenuItem>
              {menuSelection.length === 1 && childrenInfo.hasChildren(menuNote.path) && (
                <MenuItem
                  onClick={() => {
                    setMenu(null);
                    void toggleCollapsed(menuNote);
                  }}
                >
                  {menuNote.collapsed ? 'Развернуть ветку' : 'Свернуть ветку'}
                </MenuItem>
              )}
              <div className="my-1 border-t border-line" />
              <MenuHint>Цвет</MenuHint>
              <ColorRow
                current={menuNote.color}
                onPick={(color) => {
                  const paths = menuSelection;
                  setMenu(null);
                  void applyColor(paths, color);
                }}
              />
              <div className="my-1 border-t border-line" />
              {menuSelection.length === 1 && (
                <>
                  <MenuItem
                    onClick={() => {
                      setMenu(null);
                      void toggleFavorite(menuNote);
                    }}
                  >
                    <Star size={13} aria-hidden />
                    {menuNote.favorite ? 'Убрать из избранного' : 'В избранное'}
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      setMenu(null);
                      void duplicateNote(menuNote.path);
                    }}
                  >
                    <Copy size={13} aria-hidden /> Дублировать
                  </MenuItem>
                  {menuNote.parent !== null && (
                    <MenuItem
                      onClick={() => {
                        setMenu(null);
                        void moveNoteToRoot(menuNote);
                      }}
                    >
                      <FolderInput size={13} aria-hidden /> В корень
                    </MenuItem>
                  )}
                  <MenuItem
                    onClick={() => {
                      setMenu(null);
                      setMoveNotePath(menuNote.path);
                    }}
                  >
                    <FolderInput size={13} aria-hidden /> Переместить…
                  </MenuItem>
                  {menuNote.groupId && (
                    <MenuItem
                      onClick={() => {
                        setMenu(null);
                        void removeFromGroup(menuNote.path);
                      }}
                    >
                      <FolderMinus size={13} aria-hidden /> Убрать из группы
                    </MenuItem>
                  )}
                  <MenuItem
                    onClick={() => {
                      setMenu(null);
                      togglePin(menuNote);
                    }}
                  >
                    {menuNote.pinned ? (
                      <PinOff size={13} aria-hidden />
                    ) : (
                      <Pin size={13} aria-hidden />
                    )}
                    {menuNote.pinned ? 'Открепить карточку' : 'Закрепить карточку'}
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      setMenu(null);
                      focusBranch(menuNote.path);
                    }}
                  >
                    <Crosshair size={13} aria-hidden /> Сфокусироваться на ветке
                  </MenuItem>
                </>
              )}
              <div className="my-1 border-t border-line" />
              <MenuItem
                danger
                onClick={() => {
                  const paths = menuSelection;
                  setMenu(null);
                  requestDelete(paths);
                }}
              >
                <Trash2 size={13} aria-hidden /> Удалить в корзину
              </MenuItem>
            </>
          )}

          {menu.kind === 'group' && menuGroup && (
            <>
              <MenuHint>Группа</MenuHint>
              <MenuItem
                onClick={() => {
                  setMenu(null);
                  openRenameGroup(menuGroup);
                }}
              >
                <Pencil size={13} aria-hidden /> Переименовать…
              </MenuItem>
              <MenuHint>Цвет</MenuHint>
              <ColorRow
                current={menuGroup.color}
                onPick={(color) => {
                  setMenu(null);
                  void applyGroupColor(menuGroup, color);
                }}
              />
              <div className="my-1 border-t border-line" />
              <MenuItem
                danger
                onClick={() => {
                  setMenu(null);
                  requestDeleteGroup(menuGroup);
                }}
              >
                <Trash2 size={13} aria-hidden /> Удалить группу
              </MenuItem>
            </>
          )}
        </div>
      )}

      <div
        ref={dragGhostRef}
        className="pointer-events-none fixed top-0 left-0 z-[120] hidden max-w-[280px] truncate rounded-lg border border-accent bg-panel/95 px-2.5 py-1.5 text-xs font-semibold text-ink shadow-2xl"
      />

      {/* Диалоги */}
      {prompt && <PromptDialog request={prompt} onClose={() => setPrompt(null)} />}
      {confirm && <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />}
      {moveNotePath && (
        <MoveDialog
          notes={notes ?? []}
          path={moveNotePath}
          onClose={() => setMoveNotePath(null)}
          onSubmit={async (newParent) => {
            const moved = moveNotePath;
            await api.moveNote(spaceId, moved, newParent, null);
            applySelection(new Set([moved]));
            onChanged();
            await load();
          }}
        />
      )}
    </div>
  );
}
