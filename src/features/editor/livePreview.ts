import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';

import { normalizeCalloutType } from '../../lib/callouts';
import { copyToClipboard } from '../../lib/clipboard';
import { hydrateAttachmentImages, isImageAttachment } from '../../lib/attachments';
import { renderInlineMarkdown, renderMarkdown, renderMathHtml } from '../../lib/markdown';
import { renderMermaidDiagrams } from '../../lib/mermaid';
import { findTaskMarkerAtLine } from '../../lib/tasks';
import { isWikilinkResolved } from '../../lib/wikilinks';
import { Facet, StateField, type EditorState, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';

const HIDDEN = Decoration.replace({});
const mark = (cls: string, attributes?: Record<string, string>) =>
  Decoration.mark(attributes ? { class: cls, attributes } : { class: cls });
const lineDeco = (cls: string) => Decoration.line({ class: cls });

/** Заголовки заметок для подсветки несуществующих вики-ссылок в Live Preview. */
export const livePreviewLinkTitles = Facet.define<readonly string[], readonly string[]>({
  combine: (values) => values[values.length - 1] ?? [],
});

function titlesKeyOf(titles: readonly string[]): string {
  return titles.join('\n');
}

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

/** Callout-блок в Live Preview: выглядит как при чтении, пока курсор не внутри. */
class CalloutWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly pos: number,
    readonly linkTitles: readonly string[] = [],
    readonly titlesKey: string = '',
  ) {
    super();
  }

  eq(other: CalloutWidget): boolean {
    return (
      other.source === this.source && other.pos === this.pos && other.titlesKey === this.titlesKey
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'cm-live-widget cm-callout-widget';
    wrapper.innerHTML = `<div class="md-rendered cm-callout-preview">${renderMarkdown(this.source, { linkTitles: this.linkTitles })}</div>`;
    hydrateAttachmentImages(wrapper);
    const emit = (name: string, detail: string) => {
      wrapper.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }));
    };
    wrapper.addEventListener('mousedown', (event) => {
      const target = event.target as HTMLElement | null;
      // Интерактивные элементы не должны уводить курсор в начало callout.
      if (target?.closest('input, button, a, .wikilink, .tag, summary, [data-code-copy]')) {
        event.stopPropagation();
      }
    });
    wrapper.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      if (!target || target.closest('summary')) {
        return;
      }
      const checkbox = target.closest<HTMLInputElement>('.task-checkbox');
      if (checkbox) {
        event.preventDefault();
        event.stopPropagation();
        const line = Number(checkbox.dataset.taskLine ?? 0);
        const marker = findTaskMarkerAtLine(this.source, line);
        if (marker) {
          const insert = marker.checked ? '[ ]' : '[x]';
          view.dispatch({
            changes: {
              from: this.pos + marker.from,
              to: this.pos + marker.to,
              insert,
            },
          });
        }
        return;
      }
      const copyButton = target.closest<HTMLElement>('[data-code-copy]');
      if (copyButton) {
        event.preventDefault();
        event.stopPropagation();
        const code =
          copyButton.closest('.code-block')?.querySelector('pre code')?.textContent ?? '';
        void copyToClipboard(code).then((ok) => {
          if (!ok) {
            return;
          }
          const original = copyButton.textContent ?? '';
          copyButton.textContent = 'Скопировано';
          window.setTimeout(() => {
            copyButton.textContent = original;
          }, 1500);
        });
        return;
      }
      const wikilink = target.closest<HTMLElement>('.wikilink');
      if (wikilink) {
        event.preventDefault();
        event.stopPropagation();
        const name = wikilink.dataset.target ?? '';
        if (name) {
          emit('tn:open-wikilink', name);
        }
        return;
      }
      const tagEl = target.closest<HTMLElement>('.tag');
      if (tagEl) {
        event.preventDefault();
        event.stopPropagation();
        const raw = (tagEl.textContent ?? '').replace(/^#/, '').trim();
        if (raw) {
          emit('tn:open-tag', raw);
        }
        return;
      }
      const anchor = target.closest<HTMLAnchorElement>('a');
      if (anchor) {
        event.preventDefault();
        event.stopPropagation();
        const href = anchor.getAttribute('href') ?? '';
        if (href.startsWith('#')) {
          const id = decodeURIComponent(href.slice(1));
          wrapper.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({
            behavior: 'smooth',
            block: 'center',
          });
        } else if (/^(https?:|mailto:)/i.test(href)) {
          emit('tn:open-url', href);
        }
        return;
      }
      // Выделение текста внутри callout не должно превращаться в переход курсора.
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
        const anchorNode = selection.anchorNode;
        if (anchorNode && wrapper.contains(anchorNode)) {
          return;
        }
      }
      view.dispatch({ selection: { anchor: this.pos } });
      view.focus();
    });
    return wrapper;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/** Блок кода в Live Preview: подсветка, метка языка и копирование; клик — редактирование. */
class CodeBlockWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly pos: number,
  ) {
    super();
  }

  eq(other: CodeBlockWidget): boolean {
    return other.source === this.source && other.pos === this.pos;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'cm-live-widget cm-code-widget';
    wrapper.innerHTML = `<div class="md-rendered cm-code-preview">${renderMarkdown(this.source)}</div>`;
    hydrateAttachmentImages(wrapper);
    void renderMermaidDiagrams(wrapper);
    wrapper.addEventListener('mousedown', (event) => {
      const target = event.target as HTMLElement | null;
      const copyButton = target?.closest<HTMLElement>('[data-code-copy]');
      if (copyButton) {
        event.preventDefault();
        event.stopPropagation();
        const code = wrapper.querySelector('pre code')?.textContent ?? '';
        void copyToClipboard(code).then((ok) => {
          if (!ok) {
            return;
          }
          const original = copyButton.textContent ?? '';
          copyButton.textContent = 'Скопировано';
          window.setTimeout(() => {
            copyButton.textContent = original;
          }, 1500);
        });
        return;
      }
      // Текст кода можно выделять и копировать штатными средствами;
      // переход в редактирование — по клику без выделения.
    });
    wrapper.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-code-copy]')) {
        return;
      }
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
        const anchorNode = selection.anchorNode;
        if (anchorNode && wrapper.contains(anchorNode)) {
          return;
        }
      }
      view.dispatch({ selection: { anchor: this.pos } });
      view.focus();
    });
    return wrapper;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class InlineAttachmentWidget extends WidgetType {
  constructor(
    readonly target: string,
    readonly alt: string,
    readonly width: number | null = null,
  ) {
    super();
  }

  eq(other: InlineAttachmentWidget): boolean {
    return other.target === this.target && other.alt === this.alt && other.width === this.width;
  }

  toDOM(): HTMLElement {
    const wrapper = document.createElement('span');
    wrapper.className = 'cm-embed-widget';
    const img = document.createElement('img');
    img.className = 'md-embed';
    img.dataset.attachment = this.target;
    img.alt = this.alt;
    if (this.width) {
      img.width = this.width;
    }
    wrapper.append(img);
    hydrateAttachmentImages(wrapper);
    return wrapper;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

interface ParsedTable {
  header: string[];
  align: string[];
  rows: string[][];
}

function splitTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) {
    text = text.slice(1);
  }
  if (text.endsWith('|') && !text.endsWith('\\|')) {
    text = text.slice(0, -1);
  }
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\' && text[i + 1] === '|') {
      current += '|';
      i += 1;
    } else if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseTableSource(source: string): ParsedTable | null {
  const lines = source
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 2) {
    return null;
  }
  const header = splitTableRow(lines[0] ?? '');
  const separator = splitTableRow(lines[1] ?? '');
  if (!separator.every((cell) => /^:?-{1,}:?$/.test(cell.trim()))) {
    return null;
  }
  const columns = Math.max(header.length, separator.length);
  const align: string[] = [];
  for (let i = 0; i < columns; i += 1) {
    align.push(separator[i]?.trim() || '---');
  }
  const rows = lines.slice(2).map((line) => {
    const cells = splitTableRow(line);
    while (cells.length < columns) cells.push('');
    return cells.slice(0, columns);
  });
  for (let i = header.length; i < columns; i += 1) header.push('');
  return { header, align, rows };
}

function escapeTableCell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

function serializeTable(table: ParsedTable): string {
  const line = (cells: string[]) => `| ${cells.map(escapeTableCell).join(' | ')} |`;
  return [line(table.header), line(table.align), ...table.rows.map(line)].join('\n');
}

/** Интерактивная таблица в Live Preview: ячейки редактируются на месте, есть «+» строка/столбец. */
class TableEditorWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly from: number,
    readonly to: number,
  ) {
    super();
  }

  eq(other: TableEditorWidget): boolean {
    return other.source === this.source && other.from === this.from && other.to === this.to;
  }

  toDOM(view: EditorView): HTMLElement {
    const parsed = parseTableSource(this.source);
    const wrapper = document.createElement('div');
    wrapper.className = 'cm-live-widget cm-table-editor';
    wrapper.dataset.tableId = String(this.from);
    if (!parsed) {
      return new CodeBlockWidget(this.source, this.from).toDOM(view);
    }
    wrapper.contentEditable = 'false';
    let suppressBlur = false;

    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const headerRow = document.createElement('tr');
    const tbody = document.createElement('tbody');
    const cellValue = (cell: HTMLElement) =>
      cell.dataset.editing === '1'
        ? (cell.textContent ?? '')
        : (cell.dataset.source ?? cell.textContent ?? '');
    const makeCell = (tag: 'th' | 'td', text: string, row: number, col: number) => {
      const cell = document.createElement(tag);
      cell.dataset.source = text;
      cell.dataset.row = String(row);
      cell.dataset.col = String(col);
      cell.contentEditable = 'true';
      cell.spellcheck = false;
      // Вне редактирования ячейка показывает отформатированный Markdown,
      // при фокусе — исходный текст (как в Obsidian).
      cell.innerHTML = renderInlineMarkdown(text);
      cell.addEventListener('focus', () => {
        if (cell.dataset.editing === '1') {
          return;
        }
        cell.dataset.editing = '1';
        cell.textContent = cell.dataset.source ?? '';
        const selection = window.getSelection();
        if (selection) {
          const range = document.createRange();
          range.selectNodeContents(cell);
          range.collapse(false);
          selection.removeAllRanges();
          selection.addRange(range);
        }
      });
      cell.addEventListener('input', () => {
        cell.dataset.source = cell.textContent ?? '';
      });
      cell.addEventListener('blur', () => {
        if (cell.dataset.editing !== '1') {
          return;
        }
        cell.dataset.editing = '0';
        cell.dataset.source = cell.textContent ?? '';
        cell.innerHTML = renderInlineMarkdown(cell.dataset.source);
      });
      return cell;
    };
    parsed.header.forEach((cell, col) => {
      headerRow.append(makeCell('th', cell, 0, col));
    });
    parsed.rows.forEach((row, rowIndex) => {
      const tr = document.createElement('tr');
      row.forEach((cell, col) => {
        tr.append(makeCell('td', cell, rowIndex + 1, col));
      });
      tbody.append(tr);
    });
    thead.append(headerRow);
    table.append(thead, tbody);
    wrapper.append(table);

    const addRowButton = document.createElement('button');
    addRowButton.type = 'button';
    addRowButton.className = 'table-add-row';
    addRowButton.textContent = '+';
    addRowButton.title = 'Добавить строку';
    addRowButton.setAttribute('aria-label', 'Добавить строку');
    const addColButton = document.createElement('button');
    addColButton.type = 'button';
    addColButton.className = 'table-add-col';
    addColButton.textContent = '+';
    addColButton.title = 'Добавить столбец';
    addColButton.setAttribute('aria-label', 'Добавить столбец');
    wrapper.append(addRowButton, addColButton);

    const readTable = (): ParsedTable => {
      const header = Array.from(headerRow.querySelectorAll<HTMLElement>('th')).map(cellValue);
      const rows = Array.from(tbody.querySelectorAll<HTMLElement>('tr')).map((tr) =>
        Array.from(tr.querySelectorAll<HTMLElement>('td')).map(cellValue),
      );
      return { header, align: [...parsed.align], rows };
    };

    const dispatchTable = (
      next: ParsedTable,
      focus?: { row: number; col: number } | null,
      exit = false,
    ) => {
      suppressBlur = true;
      const nextSource = serializeTable(next);
      const currentDocEnd = this.from + this.source.length;
      if (exit) {
        const after = view.state.doc.sliceString(currentDocEnd);
        const hasNextLine = after.startsWith('\n');
        const insert = hasNextLine ? nextSource : `${nextSource}\n\n`;
        // Курсор ставим уже на следующую строку после таблицы, чтобы вышел из неё.
        const anchor = this.from + insert.length + (hasNextLine ? 1 : 0);
        view.dispatch({
          changes: { from: this.from, to: currentDocEnd, insert },
          selection: { anchor },
        });
        view.focus();
        return;
      }
      view.dispatch({ changes: { from: this.from, to: currentDocEnd, insert: nextSource } });
      if (focus) {
        requestAnimationFrame(() => {
          const root = view.dom.querySelector<HTMLElement>(
            `.cm-table-editor[data-table-id="${this.from}"]`,
          );
          const cell = root?.querySelector<HTMLElement>(
            `[data-row="${focus.row}"][data-col="${focus.col}"]`,
          );
          if (cell) {
            cell.focus();
            const range = document.createRange();
            range.selectNodeContents(cell);
            range.collapse(false);
            const selection = window.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
          }
        });
      }
    };

    wrapper.addEventListener('focusout', (event) => {
      if (suppressBlur) {
        return;
      }
      const next = event.relatedTarget as Node | null;
      if (next && wrapper.contains(next)) {
        return;
      }
      const current = readTable();
      if (serializeTable(current) !== this.source) {
        dispatchTable(current);
      }
    });

    wrapper.addEventListener('keydown', (event) => {
      const target = event.target as HTMLElement | null;
      const cell = target?.closest<HTMLElement>('[data-row][data-col]');
      if (!cell) {
        return;
      }
      const row = Number(cell.dataset.row);
      const col = Number(cell.dataset.col);
      const current = readTable();
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        const isLast = row >= current.rows.length;
        if (isLast) {
          const lastRow = current.rows[row - 1] ?? [];
          const emptyRow = lastRow.every((value) => value.trim() === '');
          if (row > 0 && emptyRow) {
            // Enter на пустой последней строке выходит из таблицы.
            current.rows.pop();
            dispatchTable(current, null, true);
            return;
          }
          current.rows.push(Array.from({ length: current.header.length }, () => ''));
          dispatchTable(current, { row: row + 1, col });
          return;
        }
        dispatchTable(current, { row: row + 1, col });
      } else if (event.key === 'Tab') {
        event.preventDefault();
        const columns = current.header.length;
        let nextRow = row;
        let nextCol = col + (event.shiftKey ? -1 : 1);
        if (nextCol >= columns) {
          nextCol = 0;
          nextRow += 1;
          if (nextRow > current.rows.length) {
            current.rows.push(Array.from({ length: columns }, () => ''));
          }
        } else if (nextCol < 0) {
          nextCol = columns - 1;
          nextRow -= 1;
          if (nextRow < 0) {
            nextRow = 0;
            nextCol = 0;
          }
        }
        dispatchTable(current, { row: nextRow, col: nextCol });
      } else if (event.key === 'Escape') {
        event.preventDefault();
        cell.blur();
      }
    });

    wrapper.addEventListener('paste', (event) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('[data-row][data-col]')) {
        return;
      }
      event.preventDefault();
      const text = event.clipboardData?.getData('text/plain') ?? '';
      document.execCommand('insertText', false, text.replace(/\r?\n/g, ' '));
    });

    addRowButton.addEventListener('mousedown', (event) => event.preventDefault());
    addRowButton.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const current = readTable();
      const newRow = current.rows.length;
      current.rows.push(Array.from({ length: current.header.length }, () => ''));
      dispatchTable(current, { row: newRow + 1, col: 0 });
    });
    addColButton.addEventListener('mousedown', (event) => event.preventDefault());
    addColButton.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const current = readTable();
      const newCol = current.header.length;
      current.header.push('');
      current.align.push('---');
      current.rows.forEach((row) => row.push(''));
      dispatchTable(current, { row: 0, col: newCol });
    });

    return wrapper;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class BlockHtmlWidget extends WidgetType {
  constructor(
    readonly html: string,
    readonly pos: number,
  ) {
    super();
  }
  eq(other: BlockHtmlWidget): boolean {
    return other.html === this.html && other.pos === this.pos;
  }
  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = this.html;
    hydrateAttachmentImages(wrapper);
    wrapper.addEventListener('mousedown', (event) => {
      event.preventDefault();
      view.dispatch({ selection: { anchor: this.pos } });
      view.focus();
    });
    return wrapper;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

/** Шапка блока кода в Live Preview: метка языка и кнопка копирования в зарезервированной строке. */
class CodeHeaderWidget extends WidgetType {
  constructor(
    readonly language: string,
    readonly code: string,
  ) {
    super();
  }
  eq(other: CodeHeaderWidget): boolean {
    return other.language === this.language && other.code === this.code;
  }
  toDOM(): HTMLElement {
    const wrap = document.createElement('span');
    wrap.className = 'cm-code-header';
    wrap.contentEditable = 'false';
    const lang = document.createElement('button');
    lang.type = 'button';
    lang.className = 'code-block-lang';
    lang.dataset.codeCopy = '';
    lang.title = 'Копировать код';
    lang.textContent = this.language || 'текст';
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'code-copy-btn';
    copy.dataset.codeCopy = '';
    copy.textContent = 'Копировать';
    const onClick = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const button = event.currentTarget as HTMLElement;
      void copyToClipboard(this.code).then((ok) => {
        if (!ok) return;
        const original = button.textContent ?? '';
        button.textContent = 'Скопировано';
        window.setTimeout(() => {
          button.textContent = original;
        }, 1500);
      });
    };
    lang.addEventListener('mousedown', onClick);
    copy.addEventListener('mousedown', onClick);
    wrap.append(lang, copy);
    return wrap;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

class InlineHtmlWidget extends WidgetType {
  constructor(readonly html: string) {
    super();
  }
  eq(other: InlineHtmlWidget): boolean {
    return other.html === this.html;
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.innerHTML = this.html;
    return span;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

class HrWidget extends WidgetType {
  eq(other: HrWidget): boolean {
    return other instanceof HrWidget;
  }
  toDOM(): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'cm-hr-widget';
    wrapper.innerHTML = '<hr>';
    return wrapper;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

class FootnoteRefWidget extends WidgetType {
  constructor(
    readonly id: string,
    readonly kind: 'ref' | 'def' = 'ref',
  ) {
    super();
  }
  eq(other: FootnoteRefWidget): boolean {
    return other.id === this.id && other.kind === this.kind;
  }
  toDOM(view: EditorView): HTMLElement {
    const sup = document.createElement('sup');
    sup.className = 'cm-footnote-ref';
    sup.textContent = this.id;
    sup.title = this.kind === 'ref' ? 'Перейти к сноске' : 'Перейти к ссылке на сноску';
    sup.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const escaped = this.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const doc = view.state.doc;
      const defRe = new RegExp(`^\\[\\^${escaped}\\]:`);
      const refRe = new RegExp(`\\[\\^${escaped}\\](?!:)`);
      for (let n = 1; n <= doc.lines; n += 1) {
        const line = doc.line(n);
        const isDef = defRe.test(line.text);
        const isTarget = this.kind === 'ref' ? isDef : !isDef && refRe.test(line.text);
        if (isTarget) {
          const start =
            this.kind === 'ref' ? line.from : line.from + Math.max(0, line.text.search(refRe));
          const end =
            this.kind === 'ref'
              ? line.to
              : start + Math.max(1, line.text.match(refRe)?.[0].length ?? 1);
          view.dispatch({ selection: { anchor: start, head: end }, scrollIntoView: true });
          view.focus();
          break;
        }
      }
    });
    return sup;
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

function buildDecorations(state: EditorState): DecorationSet {
  const doc = state.doc;
  const items: Range<Decoration>[] = [];
  const linkTitles = state.facet(livePreviewLinkTitles);
  const titlesKey = titlesKeyOf(linkTitles);

  const cursorLines = new Set<number>();
  // Разметка показывается на строке с курсором.
  for (const range of state.selection.ranges) {
    const first = doc.lineAt(range.from).number;
    const last = doc.lineAt(range.to).number;
    for (let n = first; n <= last; n += 1) {
      cursorLines.add(n);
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
      }
      // В Live Preview frontmatter заменяется панелью свойств над заметкой.
      // Исходный YAML скрыт; свойства редактируются в панели.
      items.push(
        Decoration.replace({
          block: true,
          widget: new BlockHtmlWidget(
            '<div class="cm-frontmatter-hidden"></div>',
            doc.line(1).from,
          ),
        }).range(doc.line(1).from, doc.line(closing).to),
      );
    }
  }

  // Разметка по синтаксическому дереву Lezer. ensureSyntaxTree гарантирует полное дерево
  // (частичное дерево ломало отрисовку блоков во второй половине длинных заметок).
  const tree = ensureSyntaxTree(state, doc.length, 500) ?? syntaxTree(state);
  for (const { from, to } of [{ from: 0, to: doc.length }]) {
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
        } else if (name === 'Table') {
          const first = doc.lineAt(node.from).number;
          const last = doc.lineAt(node.to).number;
          let anyCursor = false;
          for (let n = first; n <= last; n += 1) {
            codeLines.add(n);
            if (cursorLines.has(n)) {
              anyCursor = true;
            }
          }
          if (!anyCursor) {
            items.push(
              Decoration.replace({
                block: true,
                widget: new TableEditorWidget(
                  doc.sliceString(node.from, node.to),
                  node.from,
                  node.to,
                ),
              }).range(node.from, node.to),
            );
          }
          return false;
        } else if (name === 'FencedCode') {
          const first = doc.lineAt(node.from).number;
          const last = doc.lineAt(node.to).number;
          let anyCursor = false;
          for (let n = first; n <= last; n += 1) {
            codeLines.add(n);
            if (cursorLines.has(n)) {
              anyCursor = true;
            }
          }
          const info = /^\s*(?:```|~~~)\s*([^\s`]*)/.exec(doc.line(first).text)?.[1] ?? '';
          if (info.toLowerCase() === 'mermaid' && !anyCursor) {
            // Как с блочными формулами: диаграмма рендерится, клик открывает исходник.
            items.push(
              Decoration.replace({
                block: true,
                widget: new CodeBlockWidget(doc.sliceString(node.from, node.to), node.from),
              }).range(node.from, node.to),
            );
            return false;
          }
          for (let n = first; n <= last; n += 1) {
            const classes = ['cm-codeblock'];
            if (n === first) {
              classes.push('cm-codeblock-start');
              if (!anyCursor) classes.push('cm-codeblock-inactive');
            } else if (n === last) {
              classes.push('cm-codeblock-end');
              if (!anyCursor) classes.push('cm-codeblock-inactive');
            } else {
              classes.push('cm-codeblock-side');
            }
            addLine(doc.line(n).from, classes.join(' '));
          }
          if (!anyCursor && last > first) {
            // Как в Obsidian: строки-ограды остаются на месте (резервируют высоту),
            // но их текст скрыт, а в верхней строке показывается метка языка и копирование.
            const openLine = doc.line(first);
            const body: string[] = [];
            for (let n = first + 1; n < last; n += 1) {
              body.push(doc.line(n).text);
            }
            // Строки-ограды остаются на месте (та же высота), а их текст скрыт стилем
            // .cm-codeblock-inactive; поверх первой строки — метка языка/копирование.
            items.push(
              Decoration.widget({
                widget: new CodeHeaderWidget(info, body.join('\n')),
                side: -1,
              }).range(openLine.from),
            );
          }
          return false;
        } else if (name === 'CodeBlock') {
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
          let anyCursor = false;
          for (let n = first; n <= last; n += 1) {
            const line = doc.line(n);
            if (cursorLines.has(n)) {
              anyCursor = true;
            }
            const match = /^\s*>\s*(?:\[!([\w-]+)\])/.exec(line.text);
            if (match) {
              calloutGroup = normalizeCalloutType(match[1] ?? 'note').group;
            }
          }
          if (calloutGroup) {
            if (anyCursor) {
              // Курсор внутри callout — показываем исходную разметку.
              for (let n = first; n <= last; n += 1) {
                addLine(doc.line(n).from, `cm-callout cm-callout-${calloutGroup}`);
              }
            } else {
              items.push(
                Decoration.replace({
                  block: true,
                  widget: new CalloutWidget(
                    doc.sliceString(node.from, node.to),
                    node.from,
                    linkTitles,
                    titlesKey,
                  ),
                }).range(node.from, node.to),
              );
            }
            return false;
          }
          let depth = 1;
          for (let parent = node.node.parent; parent; parent = parent.parent) {
            if (parent.name === 'Blockquote') {
              depth += 1;
            }
          }
          for (let n = first; n <= last; n += 1) {
            addLine(doc.line(n).from, 'cm-blockquote');
            if (depth > 1) {
              addLine(doc.line(n).from, `cm-blockquote-depth-${Math.min(depth, 4)}`);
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
          if (lineActive(node.from)) {
            addLine(node.from, 'cm-hr');
          } else {
            const line = doc.lineAt(node.from);
            items.push(Decoration.replace({ widget: new HrWidget() }).range(line.from, line.to));
          }
          return false;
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

  // Блочная математика $$ ... $$ (вне frontmatter и блоков кода).
  for (let n = 1; n <= doc.lines; n += 1) {
    if (frontmatterLines.has(n) || codeLines.has(n)) {
      continue;
    }
    const lineText = doc.line(n).text;
    const singleMath = /^\s*\$\$([^$]+)\$\$\s*$/.exec(lineText);
    if (singleMath) {
      codeLines.add(n);
      if (!cursorLines.has(n)) {
        const html = `<div class="md-rendered cm-live-widget"><div class="math-block">${renderMathHtml(singleMath[1] ?? '', true)}</div></div>`;
        items.push(
          Decoration.replace({
            block: true,
            widget: new BlockHtmlWidget(html, doc.line(n).from),
          }).range(doc.line(n).from, doc.line(n).to),
        );
      }
      continue;
    }
    if (lineText.trim() !== '$$') {
      continue;
    }
    let close = 0;
    for (let k = n + 1; k <= doc.lines; k += 1) {
      if (doc.line(k).text.trim() === '$$') {
        close = k;
        break;
      }
    }
    if (!close) {
      continue;
    }
    let activeMath = false;
    let body = '';
    for (let k = n; k <= close; k += 1) {
      codeLines.add(k);
      if (cursorLines.has(k)) {
        activeMath = true;
      }
      if (k > n && k < close) {
        body += (body ? '\n' : '') + doc.line(k).text;
      }
    }
    if (!activeMath) {
      const html = `<div class="md-rendered cm-live-widget"><div class="math-block">${renderMathHtml(body, true)}</div></div>`;
      items.push(
        Decoration.replace({
          block: true,
          widget: new BlockHtmlWidget(html, doc.line(n).from),
        }).range(doc.line(n).from, doc.line(close).to),
      );
    }
    n = close;
  }

  // Расширения в духе Obsidian и обычные ссылки — по строкам вьюпорта.
  const firstVisible = 1;
  const lastVisible = doc.lines;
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

    // Комментарии %%...%% в редактировании видны (как в Obsidian), приглушённым цветом.
    for (const match of line.text.matchAll(/%%[^%\n]*%%/g)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (!overlapsCode(start, end)) {
        addMark(line.from + start, line.from + end, 'cm-md-comment');
      }
    }
    // Определения сносок: [^id]: текст
    const fnDef = /^\[\^([^\]\s]+)\]:\s*/.exec(line.text);
    if (fnDef) {
      addLine(line.from, 'cm-footnote-def');
      const markerLength = fnDef[0].length;
      addHide(line.from, line.from + markerLength);
      items.push(
        Decoration.widget({ widget: new FootnoteRefWidget(fnDef[1] ?? '', 'def'), side: -1 }).range(
          line.from,
        ),
      );
    }
    // Ссылки на сноски [^id]
    for (const match of line.text.matchAll(/\[\^([^\]\n]+)\]/g)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if ((fnDef && start === 0) || overlapsCode(start, end)) {
        continue;
      }
      items.push(
        Decoration.replace({ widget: new FootnoteRefWidget(match[1] ?? '') }).range(
          line.from + start,
          line.from + end,
        ),
      );
    }
    // Инлайн-формулы $...$
    for (const match of line.text.matchAll(/\$([^$\n]+)\$/g)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (overlapsCode(start, end)) {
        continue;
      }
      items.push(
        Decoration.replace({
          widget: new InlineHtmlWidget(renderMathHtml(match[1] ?? '', false)),
        }).range(line.from + start, line.from + end),
      );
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
      const [beforePipe, aliasRaw] = inner.split('|');
      const target = (beforePipe ?? '').split('#')[0]?.trim() ?? '';
      if (embedded && isImageAttachment(target)) {
        const alias = (aliasRaw ?? '').trim();
        const numeric = /^(\d+)(?:px)?$/i.exec(alias);
        items.push(
          Decoration.replace({
            widget: new InlineAttachmentWidget(
              target,
              numeric ? target : alias || target,
              numeric ? Number(numeric[1]) : null,
            ),
          }).range(line.from + start, line.from + end),
        );
        continue;
      }
      const unresolved = target !== '' && !isWikilinkResolved(linkTitles, target);
      const cls = `${embedded ? 'cm-wikilink cm-wikilink-embed' : 'cm-wikilink'}${
        unresolved ? ' cm-wikilink-unresolved' : ''
      }`;
      const attrs = target
        ? {
            'data-wikilink': target,
            title: unresolved ? 'Ctrl+клик — создать заметку' : 'Ctrl+клик — открыть заметку',
          }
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
      if (
        embedded &&
        !/^https?:/i.test(url) &&
        (isImageAttachment(url) || url.startsWith('attachments/'))
      ) {
        items.push(
          Decoration.replace({
            widget: new InlineAttachmentWidget(url, label),
          }).range(line.from + start, line.from + end),
        );
        continue;
      }
      const labelStart = line.from + start + (embedded ? 2 : 1);
      const labelEnd = labelStart + label.length;
      const attrs = embedded
        ? undefined
        : { 'data-href': url, title: 'Ctrl+клик — открыть ссылку' };
      addHide(line.from + start, labelStart);
      addHide(labelEnd, line.from + end);
      addMark(labelStart, labelEnd, embedded ? 'cm-image' : 'cm-link', attrs);
    }

    for (const match of line.text.matchAll(/<((?:https?:\/\/|mailto:)[^>\s]+)>/g)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (overlapsCode(start, end)) {
        continue;
      }
      addHide(line.from + start, line.from + start + 1);
      addHide(line.from + end - 1, line.from + end);
      addMark(line.from + start + 1, line.from + end - 1, 'cm-link', {
        'data-href': match[1] ?? '',
        title: 'Двойной клик или Ctrl+клик — открыть ссылку',
      });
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
export const livePreview = StateField.define<DecorationSet>({
  create(state) {
    return buildDecorations(state);
  },
  update(decorations, tr) {
    if (tr.docChanged || tr.selection || tr.reconfigured) {
      return buildDecorations(tr.state);
    }
    return decorations;
  },
});
