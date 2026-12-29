import { syntaxTree } from '@codemirror/language';

import { normalizeCalloutType } from '../../lib/callouts';
import type { Range } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';

const HIDDEN = Decoration.replace({});
const mark = (cls: string, attributes?: Record<string, string>) =>
  Decoration.mark(attributes ? { class: cls, attributes } : { class: cls });
const lineDeco = (cls: string) => Decoration.line({ class: cls });

/** Кликабельный чекбокс задачи в Live Preview. */
class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly pos: number,
  ) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked && other.pos === this.pos;
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-task-checkbox';
    box.checked = this.checked;
    box.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const next = this.checked ? '[ ]' : '[x]';
      view.dispatch({ changes: { from: this.pos, to: this.pos + 3, insert: next } });
    });
    return box;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

/** Диапазоны инлайн-кода (вместе с обратными кавычками) в строке. */
export function inlineCodeRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const regex = /(`+)([^`]*?)\1/g;
  for (const match of text.matchAll(regex)) {
    const start = match.index ?? 0;
    ranges.push([start, start + match[0].length]);
  }
  return ranges;
}

function buildDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const doc = state.doc;
  const items: Range<Decoration>[] = [];

  const cursorLines = new Set<number>();
  // Разметка показывается на строке с курсором только у активного редактора:
  // секции ветки без фокуса выглядят как готовый текст.
  if (view.hasFocus) {
    for (const range of state.selection.ranges) {
      const first = doc.lineAt(range.from).number;
      const last = doc.lineAt(range.to).number;
      for (let n = first; n <= last; n += 1) {
        cursorLines.add(n);
      }
    }
  }
  const lineActive = (pos: number) => cursorLines.has(doc.lineAt(pos).number);

  const addLine = (pos: number, cls: string) => {
    const line = doc.lineAt(pos);
    const key = `${line.from}:${cls}`;
    if (lineSeen.has(key)) {
      return;
    }
    lineSeen.add(key);
    items.push(lineDeco(cls).range(line.from));
  };
  const addMark = (from: number, to: number, cls: string, attributes?: Record<string, string>) => {
    if (to <= from) {
      return;
    }
    if (doc.lineAt(from).number !== doc.lineAt(Math.max(from, to - 1)).number) {
      return; // марки не переносим через строки
    }
    items.push(mark(cls, attributes).range(from, to));
  };
  const addHide = (from: number, to: number) => {
    if (to > from) {
      items.push(HIDDEN.range(from, to));
    }
  };
  const lineSeen = new Set<string>();
  const codeLines = new Set<number>();
  const frontmatterLines = new Set<number>();
  const headingLines = new Set<number>();

  // YAML-frontmatter в начале документа.
  if (doc.lines >= 2 && doc.line(1).text.trimEnd() === '---') {
    let closing = 0;
    for (let n = 2; n <= doc.lines; n += 1) {
      const text = doc.line(n).text.trimEnd();
      if (text === '---' || text === '...') {
        closing = n;
        break;
      }
    }
    if (closing > 0) {
      for (let n = 1; n <= closing; n += 1) {
        frontmatterLines.add(n);
        addLine(doc.line(n).from, 'cm-frontmatter');
      }
    }
  }

  // Разметка по синтаксическому дереву Lezer.
  const tree = syntaxTree(state);
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter(node) {
        const name = node.name;
        const active = lineActive(node.from);
        const headingMatch = /^(?:ATX|Setext)Heading([1-6])$/.exec(name);
        if (headingMatch) {
          const level = headingMatch[1];
          const first = doc.lineAt(node.from).number;
          const last = doc.lineAt(node.to).number;
          for (let n = first; n <= last; n += 1) {
            addLine(doc.line(n).from, `cm-heading cm-h${level}`);
            headingLines.add(n);
          }
        } else if (name === 'HeaderMark') {
          if (!active) {
            let end = node.to;
            if (doc.sliceString(end, end + 1) === ' ') {
              end += 1;
            }
            addHide(node.from, end);
          }
        } else if (name === 'Emphasis' || name === 'StrongEmphasis' || name === 'Strikethrough') {
          const delimiter = name === 'Emphasis' ? 1 : 2;
          const cls =
            name === 'Emphasis' ? 'cm-em' : name === 'StrongEmphasis' ? 'cm-strong' : 'cm-strike';
          addMark(node.from + delimiter, node.to - delimiter, cls);
        } else if (name === 'EmphasisMark' || name === 'StrikethroughMark') {
          if (!active) {
            addHide(node.from, node.to);
          }
        } else if (name === 'InlineCode') {
          const text = doc.sliceString(node.from, node.to);
          let ticks = 0;
          while (text[ticks] === '`') {
            ticks += 1;
          }
          if (ticks > 0) {
            addMark(node.from + ticks, node.to - ticks, 'cm-inline-code');
          }
        } else if (name === 'CodeMark' || name === 'CodeInfo') {
          // В инлайн-коде кавычки скрывает регулярное выражение ниже; здесь — только ограды блоков.
          if (!active && codeLines.has(doc.lineAt(node.from).number)) {
            addHide(node.from, node.to);
          }
        } else if (name === 'FencedCode' || name === 'CodeBlock') {
          const first = doc.lineAt(node.from).number;
          const last = doc.lineAt(node.to).number;
          for (let n = first; n <= last; n += 1) {
            codeLines.add(n);
            addLine(doc.line(n).from, 'cm-codeblock');
          }
        } else if (name === 'Blockquote') {
          const first = doc.lineAt(node.from).number;
          const last = doc.lineAt(node.to).number;
          let calloutGroup: string | null = null;
          for (let n = first; n <= last; n += 1) {
            const line = doc.line(n);
            const calloutMatch = /^(\s*>\s*)(\[!([\w-]+)\][+-]?)(.*)$/.exec(line.text);
            if (calloutMatch) {
              calloutGroup = normalizeCalloutType(calloutMatch[3] ?? 'note').group;
            } else if (!/^\s*>/.test(line.text)) {
              calloutGroup = null;
            }
            if (!calloutGroup) {
              addLine(line.from, 'cm-blockquote');
              continue;
            }
            addLine(line.from, `cm-callout cm-callout-${calloutGroup}`);
            if (calloutMatch && !cursorLines.has(n)) {
              const markerStart = line.from + (calloutMatch[1] ?? '').length;
              const markerEnd = markerStart + (calloutMatch[2] ?? '').length;
              addHide(markerStart, markerEnd);
              const titleStart = markerEnd;
              const titleEnd = line.to;
              if (
                line.text
                  .slice((calloutMatch[1] ?? '').length + (calloutMatch[2] ?? '').length)
                  .trim()
              ) {
                addMark(titleStart, titleEnd, 'cm-callout-title');
              }
            }
          }
        } else if (name === 'QuoteMark') {
          if (!active) {
            let end = node.to;
            if (doc.sliceString(end, end + 1) === ' ') {
              end += 1;
            }
            addHide(node.from, end);
          }
        } else if (name === 'HorizontalRule') {
          addLine(node.from, 'cm-hr');
        } else if (name === 'ListMark') {
          items.push(mark('cm-listmark').range(node.from, node.to));
        } else if (name === 'TaskMarker') {
          const text = doc.sliceString(node.from, node.to);
          if (active) {
            items.push(mark('cm-taskmarker').range(node.from, node.to));
          } else if (/^\[[ xX]\]$/.test(text)) {
            items.push(
              Decoration.replace({
                widget: new CheckboxWidget(text[1]?.toLowerCase() === 'x', node.from),
              }).range(node.from, node.to),
            );
          }
        }
      },
    });
  }

  // Расширения в духе Obsidian и обычные ссылки — по строкам вьюпорта.
  const firstVisible = doc.lineAt(view.viewport.from).number;
  const lastVisible = doc.lineAt(view.viewport.to).number;
  for (let n = firstVisible; n <= lastVisible; n += 1) {
    const line = doc.line(n);
    if (frontmatterLines.has(n) || codeLines.has(n)) {
      continue;
    }
    const active = cursorLines.has(n);
    const spans = inlineCodeRanges(line.text);
    const overlapsCode = (start: number, end: number) =>
      spans.some(([a, b]) => start < b && end > a);
    if (!active) {
      for (const [a, b] of spans) {
        const ticks = /^`+/.exec(line.text.slice(a, b))?.[0].length ?? 0;
        if (ticks > 0) {
          addHide(line.from + a, line.from + a + ticks);
          addHide(line.from + b - ticks, line.from + b);
        }
      }
    }
    if (active) {
      continue;
    }

    for (const match of line.text.matchAll(/==([^=\n]+)==/g)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (overlapsCode(start, end)) {
        continue;
      }
      addHide(line.from + start, line.from + start + 2);
      addHide(line.from + end - 2, line.from + end);
      addMark(line.from + start + 2, line.from + end - 2, 'cm-highlight');
    }

    for (const match of line.text.matchAll(/!?\[\[([^\]\n]+)\]\]/g)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (overlapsCode(start, end)) {
        continue;
      }
      const raw = match[0];
      const inner = match[1] ?? '';
      const embedded = raw.startsWith('!');
      const innerStart = line.from + start + (embedded ? 3 : 2);
      const innerEnd = line.from + end - 2;
      const cls = embedded ? 'cm-wikilink cm-wikilink-embed' : 'cm-wikilink';
      const target = (inner.split('|')[0] ?? '').split('#')[0]?.trim() ?? '';
      const attrs = target
        ? { 'data-wikilink': target, title: 'Ctrl+клик — открыть заметку' }
        : undefined;
      const pipe = inner.indexOf('|');
      if (pipe >= 0) {
        const aliasStart = innerStart + pipe + 1;
        addHide(line.from + start, aliasStart);
        addMark(aliasStart, innerEnd, cls, attrs);
      } else {
        addHide(line.from + start, innerStart);
        addMark(innerStart, innerEnd, cls, attrs);
      }
      addHide(innerEnd, line.from + end);
    }

    for (const match of line.text.matchAll(/!?\[([^\]\n]*)\]\(([^)\n]+)\)/g)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (overlapsCode(start, end)) {
        continue;
      }
      const raw = match[0];
      const label = match[1] ?? '';
      const url = match[2] ?? '';
      const embedded = raw.startsWith('!');
      const labelStart = line.from + start + (embedded ? 2 : 1);
      const labelEnd = labelStart + label.length;
      const attrs = embedded
        ? undefined
        : { 'data-href': url, title: 'Ctrl+клик — открыть ссылку' };
      addHide(line.from + start, labelStart);
      addHide(labelEnd, line.from + end);
      addMark(labelStart, labelEnd, embedded ? 'cm-image' : 'cm-link', attrs);
    }

    if (!headingLines.has(n)) {
      for (const match of line.text.matchAll(/(^|[\s(])#([\p{L}\p{N}_/-]+)/gu)) {
        const prefix = match[1] ?? '';
        const start = (match.index ?? 0) + prefix.length;
        const end = start + 1 + (match[2]?.length ?? 0);
        if (overlapsCode(start, end)) {
          continue;
        }
        addMark(line.from + start, line.from + end, 'cm-tag');
      }
    }
  }

  return Decoration.set(items, true);
}

/** Расширение CodeMirror: Live Preview — прячет разметку, показывая её на строке с курсором. */
export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }

    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        update.focusChanged
      ) {
        this.decorations = buildDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
