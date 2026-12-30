import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
  undo,
} from '@codemirror/commands';
import { cpp } from '@codemirror/lang-cpp';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { sql } from '@codemirror/lang-sql';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as h } from '@lezer/highlight';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, drawSelection, keymap, placeholder } from '@codemirror/view';
import { GFM } from '@lezer/markdown';

import { applyFormatToText, matchFormatShortcut, type FormatAction } from './formatting';
import { parseFrontmatter } from '../../lib/frontmatter';
import { livePreview, livePreviewLinkTitles } from './livePreview';
import { extractWikilinkQuery, filterWikilinkTitles } from './wikilinkCompletion';

export interface LineAnchor {
  /** Номер строки документа (1-based). */
  line: number;
  /** Смещение верхней границы строки относительно верха области прокрутки (px). */
  offset: number;
}

export interface MarkdownEditorHandle {
  applyFormat: (action: FormatAction) => void;
  insertText: (text: string) => void;
  captureScrollAnchor: () => LineAnchor | null;
  scrollToAnchor: (anchor: LineAnchor) => void;
  selectRange: (from: number, to: number) => void;
  setTopInset: (px: number) => void;
  focus: () => void;
}

interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  handleRef?: MutableRefObject<MarkdownEditorHandle | null>;
  ariaLabel?: string;
  /** Заголовки заметок пространства для автодополнения вики-ссылок `[[…`. */
  linkTitles?: string[];
  /** Ctrl/Cmd+клик по вики-ссылке в Live Preview. */
  onOpenWikilink?: (target: string) => void;
  /** Ctrl/Cmd+клик по обычной ссылке в Live Preview. */
  onOpenUrl?: (url: string) => void;
  /** Вставка изображения из буфера обмена. */
  onPasteImage?: (file: File) => void;
  /** Ctrl/Cmd+клик по тегу `#тег`. */
  onOpenTag?: (tag: string) => void;
  /** Сообщает DOM-скроллер редактора (для встраивания панели свойств в поток заметки). */
  onScrollerReady?: (scroller: HTMLElement) => void;
}

/** Источник автодополнения: после `[[` подсказывает заголовки заметок пространства. */
function wikilinkSource(getTitles: () => string[]) {
  return (context: CompletionContext): CompletionResult | null => {
    const before = context.matchBefore(/!?\[\[[^\]\n|#]*$/);
    if (!before) {
      return null;
    }
    const parsed = extractWikilinkQuery(before.text);
    if (!parsed) {
      return null;
    }
    const titles = filterWikilinkTitles(getTitles(), parsed.query);
    if (titles.length === 0) {
      return null;
    }
    return {
      from: before.from + parsed.from,
      options: titles.slice(0, 60).map((title) => ({ label: title, type: 'text' })),
      filter: false,
    };
  };
}

/** Применяет действие форматирования к текущему выделению CodeMirror. */
function applyFormatAction(view: EditorView, action: FormatAction): boolean {
  const { from, to } = view.state.selection.main;
  const doc = view.state.doc.toString();
  const edit = applyFormatToText(doc, from, to, action);
  if (edit.text === doc) {
    return true;
  }
  view.dispatch({
    changes: { from: 0, to: doc.length, insert: edit.text },
    selection: { anchor: edit.from, head: edit.to },
    scrollIntoView: true,
  });
  view.focus();
  return true;
}

const codeHighlightStyle = HighlightStyle.define([
  {
    tag: [
      h.keyword,
      h.controlKeyword,
      h.operatorKeyword,
      h.modifier,
      h.definitionKeyword,
      h.moduleKeyword,
    ],
    color: '#c792ea',
  },
  { tag: [h.string, h.special(h.string), h.regexp], color: '#a5d6a7' },
  { tag: [h.comment, h.lineComment, h.blockComment], color: 'var(--muted)', fontStyle: 'italic' },
  { tag: [h.number, h.bool, h.null, h.atom], color: '#e59a54' },
  {
    tag: [
      h.function(h.variableName),
      h.function(h.propertyName),
      h.definition(h.function(h.variableName)),
    ],
    color: '#d9a65a',
  },
  { tag: [h.typeName, h.className, h.namespace], color: '#6aa6e0' },
  { tag: [h.propertyName, h.attributeName], color: '#8fbf6a' },
  { tag: [h.operator, h.punctuation, h.bracket, h.meta], color: 'var(--muted)' },
]);

/** Синхронные языки для ограждённых блоков кода: без ленивой загрузки дерево разбора всегда полное. */
function codeLanguage(info: string) {
  const lang = info.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  switch (lang) {
    case 'cpp':
    case 'c':
    case 'h':
    case 'hpp':
      return cpp().language;
    case 'python':
    case 'py':
      return python().language;
    case 'js':
    case 'javascript':
    case 'ts':
    case 'typescript':
      return javascript().language;
    case 'json':
      return json().language;
    case 'sql':
      return sql().language;
    case 'html':
      return html().language;
    case 'css':
      return css().language;
    default:
      return null;
  }
}

const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: 'var(--editor-font-size, 15px)',
    color: 'var(--ink)',
    backgroundColor: 'transparent',
  },
  '.cm-scroller': { fontFamily: 'var(--font-sans)', lineHeight: '1.75', overflow: 'auto' },
  '.cm-content': { padding: '20px 32px 90px', caretColor: 'var(--accent)', minHeight: '100%' },
  '&.cm-focused': { outline: 'none' },
  '.cm-line': { padding: '0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground':
    { backgroundColor: 'var(--selection)' },
  '.cm-placeholder': { color: 'var(--muted)', opacity: 0.6 },
});

/** Редактор Markdown на CodeMirror 6 с Live Preview и горячими клавишами форматирования. */
export function MarkdownEditor({
  value,
  onChange,
  handleRef,
  ariaLabel,
  linkTitles,
  onOpenWikilink,
  onOpenUrl,
  onPasteImage,
  onOpenTag,
  onScrollerReady,
}: MarkdownEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onOpenWikilinkRef = useRef(onOpenWikilink);
  const onOpenUrlRef = useRef(onOpenUrl);
  const onPasteImageRef = useRef(onPasteImage);
  const onOpenTagRef = useRef(onOpenTag);
  const onScrollerReadyRef = useRef(onScrollerReady);
  const initialValueRef = useRef(value);
  const titlesRef = useRef<string[]>(linkTitles ?? []);
  const titlesKeyRef = useRef<string>((linkTitles ?? []).join('\n'));
  const linkTitlesCompartment = useRef(new Compartment());

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    onOpenWikilinkRef.current = onOpenWikilink;
    onOpenUrlRef.current = onOpenUrl;
  }, [onOpenWikilink, onOpenUrl]);

  useEffect(() => {
    onPasteImageRef.current = onPasteImage;
  }, [onPasteImage]);

  useEffect(() => {
    onOpenTagRef.current = onOpenTag;
  }, [onOpenTag]);

  useEffect(() => {
    onScrollerReadyRef.current = onScrollerReady;
  }, [onScrollerReady]);

  useEffect(() => {
    const next = linkTitles ?? [];
    const nextKey = next.join('\n');
    titlesRef.current = next;
    if (nextKey === titlesKeyRef.current) {
      return;
    }
    titlesKeyRef.current = nextKey;
    viewRef.current?.dispatch({
      effects: linkTitlesCompartment.current.reconfigure(livePreviewLinkTitles.of(next)),
    });
  }, [linkTitles]);

  // События от интерактивных виджетов Live Preview (ссылки, теги, вики-ссылки).
  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return undefined;
    }
    const onWikilink = (event: Event) => {
      const target = (event as CustomEvent<string>).detail;
      if (target) {
        onOpenWikilinkRef.current?.(target);
      }
    };
    const onUrl = (event: Event) => {
      const url = (event as CustomEvent<string>).detail;
      if (url) {
        onOpenUrlRef.current?.(url);
      }
    };
    const onTag = (event: Event) => {
      const raw = (event as CustomEvent<string>).detail;
      if (raw) {
        onOpenTagRef.current?.(raw);
      }
    };
    host.addEventListener('tn:open-wikilink', onWikilink);
    host.addEventListener('tn:open-url', onUrl);
    host.addEventListener('tn:open-tag', onTag);
    return () => {
      host.removeEventListener('tn:open-wikilink', onWikilink);
      host.removeEventListener('tn:open-url', onUrl);
      host.removeEventListener('tn:open-tag', onTag);
    };
  }, []);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return undefined;
    }
    const initialDoc = initialValueRef.current;
    const frontmatter = parseFrontmatter(initialDoc);
    const bodyStart = frontmatter.present
      ? initialDoc.indexOf('\n', frontmatter.end) + 1 || initialDoc.length
      : 0;
    const state = EditorState.create({
      doc: initialDoc,
      selection: bodyStart > 0 ? { anchor: bodyStart } : undefined,
      extensions: [
        history(),
        drawSelection(),
        EditorView.lineWrapping,
        markdown({ base: markdownLanguage, extensions: GFM, codeLanguages: codeLanguage }),
        syntaxHighlighting(codeHighlightStyle),
        livePreview,
        linkTitlesCompartment.current.of(livePreviewLinkTitles.of(titlesRef.current)),
        EditorView.decorations.from(livePreview),
        // Автозакрытие скобок и кавычек: «(» → «()», «[[» → «[[|]]», Backspace удаляет пустую пару.
        closeBrackets(),
        autocompletion({
          override: [wikilinkSource(() => titlesRef.current)],
          icons: false,
          activateOnTyping: true,
        }),
        placeholder('Пишите заметку в Markdown…'),
        keymap.of([
          ...closeBracketsKeymap,
          ...completionKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
        // Наши обработчики — раньше встроенных: иначе, например, Ctrl+I на английской
        // раскладке перехватывает defaultKeymap CodeMirror, а на русской он не срабатывает.
        Prec.highest(
          EditorView.domEventHandlers({
            mousedown(event) {
              if (!(event.ctrlKey || event.metaKey)) {
                return false;
              }
              const target = event.target instanceof HTMLElement ? event.target : null;
              if (!target) {
                return false;
              }
              const wikilink = target.closest<HTMLElement>('.cm-wikilink');
              if (wikilink?.dataset.wikilink) {
                event.preventDefault();
                onOpenWikilinkRef.current?.(wikilink.dataset.wikilink);
                return true;
              }
              const link = target.closest<HTMLElement>('.cm-link');
              if (link?.dataset.href) {
                event.preventDefault();
                onOpenUrlRef.current?.(link.dataset.href);
                return true;
              }
              const tag = target.closest<HTMLElement>('.cm-tag');
              if (tag && onOpenTagRef.current) {
                const raw = (tag.textContent ?? '').replace(/^#/, '').trim();
                if (raw) {
                  event.preventDefault();
                  onOpenTagRef.current(raw);
                  return true;
                }
              }
              return false;
            },
            keydown(event, view) {
              if (event.isComposing) {
                return false;
              }
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey
              ) {
                const selection = view.state.selection.main;
                const firstLine = view.state.doc.line(1);
                const docText = view.state.doc.toString();
                if (
                  selection.empty &&
                  view.state.doc.lineAt(selection.head).number === 1 &&
                  firstLine.text.trim() === '---' &&
                  !parseFrontmatter(docText).present
                ) {
                  // Как в Obsidian: «---» + Enter в самом начале создаёт блок свойств.
                  event.preventDefault();
                  const rest = docText.slice(firstLine.to).replace(/^\r?\n/, '');
                  const next = rest ? `---\n---\n\n${rest}` : '---\n---\n';
                  view.dispatch({
                    changes: { from: 0, to: view.state.doc.length, insert: next },
                    selection: { anchor: rest ? 9 : 8 },
                  });
                  return true;
                }
              }
              const action = matchFormatShortcut(event);
              if (action) {
                event.preventDefault();
                return applyFormatAction(view, action);
              }
              const mod = event.ctrlKey || event.metaKey;
              if (mod && !event.altKey && event.code === 'KeyZ') {
                event.preventDefault();
                return event.shiftKey ? redo(view) : undo(view);
              }
              if (mod && !event.altKey && !event.shiftKey && event.code === 'KeyY') {
                event.preventDefault();
                return redo(view);
              }
              return false;
            },
          }),
        ),
        EditorView.domEventHandlers({
          paste(event) {
            const items = event.clipboardData?.items;
            if (!items) {
              return false;
            }
            for (const item of Array.from(items)) {
              if (item.kind === 'file' && item.type.startsWith('image/')) {
                const file = item.getAsFile();
                if (file) {
                  event.preventDefault();
                  onPasteImageRef.current?.(file);
                  return true;
                }
              }
            }
            return false;
          },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
        editorTheme,
        EditorView.contentAttributes.of({ 'aria-label': ariaLabel ?? 'Текст заметки' }),
      ],
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    onScrollerReadyRef.current?.(view.scrollDOM);
    if (handleRef) {
      handleRef.current = {
        applyFormat: (action) => {
          if (viewRef.current) {
            applyFormatAction(viewRef.current, action);
          }
        },
        insertText: (text) => {
          const view = viewRef.current;
          if (!view) {
            return;
          }
          const { from, to } = view.state.selection.main;
          view.dispatch({
            changes: { from, to, insert: text },
            selection: { anchor: from + text.length },
            scrollIntoView: true,
          });
          view.focus();
        },
        captureScrollAnchor: () => {
          const view = viewRef.current;
          if (!view) {
            return null;
          }
          const scroller = view.scrollDOM;
          const rect = scroller.getBoundingClientRect();
          const pos =
            view.posAtCoords({ x: rect.left + 40, y: rect.top + 4 }) ??
            view.posAtCoords({ x: rect.left + 40, y: rect.top + 20 });
          if (pos === null) {
            return null;
          }
          const line = view.state.doc.lineAt(pos).number;
          const block = view.lineBlockAt(pos);
          const screenTop = view.documentTop + block.top;
          return { line, offset: screenTop - rect.top };
        },
        scrollToAnchor: (anchor) => {
          const view = viewRef.current;
          if (!view) {
            return;
          }
          const lineNumber = Math.max(1, Math.min(anchor.line, view.state.doc.lines));
          const pos = view.state.doc.line(lineNumber).from;
          const scroller = view.scrollDOM;
          const rect = scroller.getBoundingClientRect();
          const block = view.lineBlockAt(pos);
          const screenTop = view.documentTop + block.top;
          scroller.scrollTop += screenTop - (rect.top + anchor.offset);
        },
        selectRange: (from, to) => {
          const view = viewRef.current;
          if (!view) {
            return;
          }
          const max = view.state.doc.length;
          const start = Math.max(0, Math.min(from, max));
          const end = Math.max(start, Math.min(to, max));
          view.dispatch({
            selection: { anchor: start, head: end },
            effects: EditorView.scrollIntoView(start, { y: 'center' }),
          });
        },
        setTopInset: (px) => {
          const view = viewRef.current;
          if (!view) {
            return;
          }
          view.contentDOM.style.paddingTop = `${20 + Math.max(0, px)}px`;
          view.requestMeasure();
        },
        focus: () => viewRef.current?.focus(),
      };
    }
    return () => {
      if (handleRef) {
        handleRef.current = null;
      }
      view.destroy();
      viewRef.current = null;
    };
  }, [handleRef, ariaLabel]);

  // Внешнее обновление (загрузка/внешняя правка): заменяем документ, только если он отличается.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) {
      return;
    }
    const current = view.state.doc.toString();
    if (value === current) {
      return;
    }
    const scrollTop = view.scrollDOM.scrollTop;
    view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
    // Внешнее изменение (например, правка свойств) не должно уводить заметку в начало.
    view.scrollDOM.scrollTop = scrollTop;
  }, [value]);

  return <div ref={hostRef} data-markdown-editor className="h-full min-h-0" />;
}
