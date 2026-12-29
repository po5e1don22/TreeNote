import { useEffect, useRef, type MutableRefObject } from 'react';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { EditorView, drawSelection, keymap, placeholder } from '@codemirror/view';
import { GFM } from '@lezer/markdown';

import { applyFormatToText, matchFormatShortcut, type FormatAction } from './formatting';
import { livePreview } from './livePreview';

export interface MarkdownEditorHandle {
  applyFormat: (action: FormatAction) => void;
  focus: () => void;
}

interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  handleRef?: MutableRefObject<MarkdownEditorHandle | null>;
  ariaLabel?: string;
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
    { backgroundColor: 'var(--accent-soft)' },
  '.cm-placeholder': { color: 'var(--muted)', opacity: 0.6 },
});

/** Редактор Markdown на CodeMirror 6 с Live Preview и горячими клавишами форматирования. */
export function MarkdownEditor({ value, onChange, handleRef, ariaLabel }: MarkdownEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const initialValueRef = useRef(value);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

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
        markdown({ base: markdownLanguage, extensions: GFM }),
        livePreview,
        placeholder('Пишите заметку в Markdown…'),
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        EditorView.domEventHandlers({
          keydown(event, view) {
            if (event.isComposing) {
              return false;
            }
            const action = matchFormatShortcut(event);
            if (action) {
              event.preventDefault();
              return applyFormatAction(view, action);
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
