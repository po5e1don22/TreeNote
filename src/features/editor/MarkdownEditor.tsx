import { useEffect, useRef, type MutableRefObject } from 'react';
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
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { EditorState, Prec } from '@codemirror/state';
import { EditorView, drawSelection, keymap, placeholder } from '@codemirror/view';
import { GFM } from '@lezer/markdown';
import { tags as highlightTags } from '@lezer/highlight';

import { applyFormatToText, matchFormatShortcut, type FormatAction } from './formatting';
import { livePreview } from './livePreview';
import { extractWikilinkQuery, filterWikilinkTitles } from './wikilinkCompletion';

export interface MarkdownEditorHandle {
  applyFormat: (action: FormatAction) => void;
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

const editorTheme = EditorView.theme({
  '&': { height: '100%', fontSize: '15px', color: 'var(--ink)', backgroundColor: 'transparent' },
  '.cm-scroller': { fontFamily: 'var(--font-sans)', lineHeight: '1.75', overflow: 'auto' },
  '.cm-content': { padding: '20px 32px 90px', caretColor: 'var(--accent)', minHeight: '100%' },
  '&.cm-focused': { outline: 'none' },
  '.cm-line': { padding: '0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground':
    { backgroundColor: 'var(--selection)' },
  '.cm-placeholder': { color: 'var(--muted)', opacity: 0.6 },
});

/** Подсветка синтаксиса внутри блоков кода (язык определяется по info-строке ограды). */
const codeHighlightStyle = HighlightStyle.define([
  {
    tag: [
      highlightTags.keyword,
      highlightTags.controlKeyword,
      highlightTags.operatorKeyword,
      highlightTags.modifier,
      highlightTags.definitionKeyword,
      highlightTags.moduleKeyword,
    ],
    color: '#c792ea',
  },
  {
    tag: [highlightTags.string, highlightTags.special(highlightTags.string), highlightTags.regexp],
    color: '#a5d6a7',
  },
  {
    tag: [highlightTags.comment, highlightTags.lineComment, highlightTags.blockComment],
    color: 'var(--muted)',
    fontStyle: 'italic',
  },
  {
    tag: [highlightTags.number, highlightTags.bool, highlightTags.null, highlightTags.atom],
    color: '#e59a54',
  },
  {
    tag: [
      highlightTags.function(highlightTags.variableName),
      highlightTags.function(highlightTags.propertyName),
      highlightTags.definition(highlightTags.function(highlightTags.variableName)),
    ],
    color: '#d9a65a',
  },
  {
    tag: [highlightTags.typeName, highlightTags.className, highlightTags.namespace],
    color: '#6aa6e0',
  },
  { tag: [highlightTags.propertyName, highlightTags.attributeName], color: '#8fbf6a' },
  {
    tag: [highlightTags.operator, highlightTags.punctuation, highlightTags.bracket],
    color: 'var(--muted)',
  },
  { tag: highlightTags.meta, color: '#e59a54' },
  { tag: highlightTags.variableName, color: 'var(--ink)' },
]);

/** Редактор Markdown на CodeMirror 6 с Live Preview и горячими клавишами форматирования. */
export function MarkdownEditor({
  value,
  onChange,
  handleRef,
  ariaLabel,
  linkTitles,
  onOpenWikilink,
  onOpenUrl,
}: MarkdownEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onOpenWikilinkRef = useRef(onOpenWikilink);
  const onOpenUrlRef = useRef(onOpenUrl);
  const initialValueRef = useRef(value);
  const titlesRef = useRef<string[]>(linkTitles ?? []);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    onOpenWikilinkRef.current = onOpenWikilink;
    onOpenUrlRef.current = onOpenUrl;
  }, [onOpenWikilink, onOpenUrl]);

  useEffect(() => {
    titlesRef.current = linkTitles ?? [];
  }, [linkTitles]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return undefined;
    }
    const state = EditorState.create({
      doc: initialValueRef.current,
      extensions: [
        history(),
        drawSelection(),
        EditorView.lineWrapping,
        markdown({ base: markdownLanguage, extensions: GFM, codeLanguages: languages }),
        syntaxHighlighting(codeHighlightStyle),
        livePreview,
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
            // Двойной клик по ссылке в Live Preview — открыть (удобно, когда Ctrl+клик неудобен).
            dblclick(event) {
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
              return false;
            },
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
              return false;
            },
            keydown(event, view) {
              if (event.isComposing) {
                return false;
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
    if (handleRef) {
      handleRef.current = {
        applyFormat: (action) => {
          if (viewRef.current) {
            applyFormatAction(viewRef.current, action);
          }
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
    view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
  }, [value]);

  return <div ref={hostRef} data-markdown-editor className="h-full min-h-0" />;
}
