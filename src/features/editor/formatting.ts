export type FormatAction =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'inline-code'
  | 'code-block'
  | 'heading-1'
  | 'heading-2'
  | 'heading-3'
  | 'quote'
  | 'bullet-list'
  | 'ordered-list'
  | 'task-list';

export interface TextEdit {
  text: string;
  from: number;
  to: number;
}

/** Обёртка/разобёртка выделения парными маркерами (**, *, ~~, `). */
export function wrapSelection(doc: string, from: number, to: number, marker: string): TextEdit {
  const selected = doc.slice(from, to);
  const before = doc.slice(Math.max(0, from - marker.length), from);
  const after = doc.slice(to, to + marker.length);
  if (before === marker && after === marker && from >= marker.length) {
    const start = from - marker.length;
    return {
      text: doc.slice(0, start) + selected + doc.slice(to + marker.length),
      from: start,
      to: start + selected.length,
    };
  }
  const text = doc.slice(0, from) + marker + selected + marker + doc.slice(to);
  return { text, from: from + marker.length, to: to + marker.length };
}

export interface LineEdit extends TextEdit {
  /** Позиция курсора после преобразования (если выделение было пустым). */
  cursor: number;
}

function lineRange(
  doc: string,
  from: number,
  to: number,
): { start: number; end: number; lines: string[] } {
  const start = doc.lastIndexOf('\n', from - 1) + 1;
  const endLineBreak = doc.indexOf('\n', to);
  const end = endLineBreak === -1 ? doc.length : endLineBreak;
  return { start, end, lines: doc.slice(start, end).split('\n') };
}

/** Применяет/снимает префикс (список, цитата, задача) у всех строк выделения. */
export function toggleLinePrefix(
  doc: string,
  from: number,
  to: number,
  prefix: string,
  matches: (line: string) => boolean,
): LineEdit {
  const { start, end, lines } = lineRange(doc, from, to);
  const allHave = lines.every((line) => matches(line));
  const transformed = lines.map((line) => {
    if (allHave) {
      return line.replace(/^(\s*)(?:>\s?|#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+)/, '$1');
    }
    const stripped = line.replace(/^(\s*)(?:>\s?|#{1,6}\s+)/, '$1');
    return stripped.replace(/^(\s*)/, `$1${prefix}`);
  });
  const replacement = transformed.join('\n');
  const text = doc.slice(0, start) + replacement + doc.slice(end);
  if (from === to) {
    const cursor = start + transformed[0].length;
    return { text, from: cursor, to: cursor, cursor };
  }
  return { text, from: start, to: start + replacement.length, cursor: start + replacement.length };
}

/** Заголовок строки: заменяет существующие решётки на нужный уровень (или снимает). */
export function setHeadingLevel(doc: string, from: number, to: number, level: 1 | 2 | 3): TextEdit {
  const { start, end, lines } = lineRange(doc, from, to);
  const hashes = '#'.repeat(level);
  const already = lines.every((line) => new RegExp(`^\\s*${'#'.repeat(level)}\\s+`).test(line));
  const transformed = lines.map((line) => {
    const bare = line.replace(/^\s*#{1,6}\s+/, '').trimStart();
    return already ? bare : `${hashes} ${bare}`;
  });
  const replacement = transformed.join('\n');
  return {
    text: doc.slice(0, start) + replacement + doc.slice(end),
    from: start,
    to: start + replacement.length,
  };
}

/** Блок кода: оборачивает строки выделения в ``` или снимает обёртку. */
export function toggleCodeBlock(doc: string, from: number, to: number): TextEdit {
  const { start, end, lines } = lineRange(doc, from, to);
  const before = doc.slice(0, start);
  const after = doc.slice(end);
  const opening = /(?:^|\n)```[^\n]*\n$/.exec(before);
  const closing = /^\n?```[^\n]*(?:\n|$)/.exec(after);
  if (opening && closing) {
    const openingStart = before.length - opening[0].length;
    const content = lines.join('\n');
    const text = doc.slice(0, openingStart) + content + doc.slice(end + closing[0].length);
    return { text, from: openingStart, to: openingStart + content.length };
  }
  const fence = '```\n';
  const content = lines.join('\n');
  const text = before + fence + content + '\n```' + after;
  const fromOut = start + fence.length;
  return { text, from: fromOut, to: fromOut + content.length };
}

export interface ShortcutEventLike {
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/**
 * Горячие клавиши форматирования по физической клавише (`code`), чтобы
 * работать на любой раскладке. `Mod+E` зарезервирована под переключение режима.
 */
export function matchFormatShortcut(event: ShortcutEventLike): FormatAction | null {
  if (!(event.ctrlKey || event.metaKey)) {
    return null;
  }
  const { code, shiftKey, altKey } = event;
  if (altKey && !shiftKey) {
    if (code === 'Digit1') return 'heading-1';
    if (code === 'Digit2') return 'heading-2';
    if (code === 'Digit3') return 'heading-3';
    return null;
  }
  if (altKey) {
    return null;
  }
  if (!shiftKey) {
    if (code === 'KeyB') return 'bold';
    if (code === 'KeyI') return 'italic';
    return null;
  }
  if (code === 'KeyX') return 'strike';
  if (code === 'KeyQ') return 'quote';
  if (code === 'KeyK') return 'code-block';
  if (code === 'Digit7') return 'ordered-list';
  if (code === 'Digit8') return 'bullet-list';
  if (code === 'Digit9') return 'task-list';
  return null;
}

/** Применяет действие форматирования к тексту и возвращает новый текст и выделение. */
export function applyFormatToText(
  doc: string,
  from: number,
  to: number,
  action: FormatAction,
): TextEdit {
  switch (action) {
    case 'bold':
      return wrapSelection(doc, from, to, '**');
    case 'italic':
      return wrapSelection(doc, from, to, '*');
    case 'strike':
      return wrapSelection(doc, from, to, '~~');
    case 'inline-code':
      return wrapSelection(doc, from, to, '`');
    case 'code-block':
      return toggleCodeBlock(doc, from, to);
    case 'heading-1':
      return setHeadingLevel(doc, from, to, 1);
    case 'heading-2':
      return setHeadingLevel(doc, from, to, 2);
    case 'heading-3':
      return setHeadingLevel(doc, from, to, 3);
    case 'quote':
      return toggleLinePrefix(doc, from, to, '> ', (line) => /^\s*>\s?/.test(line));
    case 'bullet-list':
      return toggleLinePrefix(doc, from, to, '- ', (line) =>
        /^\s*[-*+]\s+(?!\[[ xX]\])/.test(line),
      );
    case 'ordered-list':
      return toggleLinePrefix(doc, from, to, '1. ', (line) => /^\s*\d+\.\s+/.test(line));
    case 'task-list':
      return toggleLinePrefix(doc, from, to, '- [ ] ', (line) =>
        /^\s*[-*+]\s+\[[ xX]\]\s+/.test(line),
      );
  }
}
