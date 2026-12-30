export type PropertyKind = 'tags' | 'aliases' | 'list' | 'date' | 'checkbox' | 'number' | 'text';

export interface FrontmatterProperty {
  key: string;
  values: string[];
  kind: PropertyKind;
  /** Строковое представление значения для простого редактирования. */
  raw: string;
}

export interface FrontmatterInfo {
  /** Есть ли YAML-frontmatter в начале файла. */
  present: boolean;
  /** Смещение начала и конца блока frontmatter (включая строки `---`). */
  start: number;
  end: number;
  entries: FrontmatterProperty[];
}

interface FrontmatterRange {
  present: boolean;
  startLine: number;
  endLine: number;
  closeLine: number;
  start: number;
  end: number;
  lines: string[];
}

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitInlineList(value: string): string[] {
  const inner = value.trim().slice(1, -1);
  if (!inner.trim()) {
    return [];
  }
  const items: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (const ch of inner) {
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ',') {
      if (current.trim()) {
        items.push(stripQuotes(current));
      }
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) {
    items.push(stripQuotes(current));
  }
  return items;
}

function parseValues(rawValue: string, continuation: string[]): string[] {
  const value = rawValue.trim();
  if (value.startsWith('[') && value.endsWith(']')) {
    return splitInlineList(value);
  }
  if (continuation.length > 0) {
    return continuation;
  }
  if (value === '') {
    return [];
  }
  return [stripQuotes(value)];
}

function propertyKind(key: string, values: string[], isList: boolean): PropertyKind {
  const lower = key.toLowerCase();
  if (lower === 'tags' || lower === 'tag') {
    return 'tags';
  }
  if (lower === 'aliases' || lower === 'alias') {
    return 'aliases';
  }
  if (/^(date|created|updated|modified)$/.test(lower) && !isList) {
    return 'date';
  }
  if (!isList && /^(true|false)$/i.test(values[0] ?? '')) {
    return 'checkbox';
  }
  if (!isList && values.length === 1 && /^-?\d+(\.\d+)?$/.test(values[0] ?? '')) {
    return 'number';
  }
  if (isList) {
    return 'list';
  }
  return 'text';
}

function findFrontmatter(content: string): FrontmatterRange {
  const empty: FrontmatterRange = {
    present: false,
    startLine: 0,
    endLine: 0,
    closeLine: 0,
    start: 0,
    end: 0,
    lines: [],
  };
  if (!content.startsWith('---\n') && !content.startsWith('---\r\n')) {
    return empty;
  }
  const lines = content.split('\n');
  if (lines[0]?.trimEnd() !== '---') {
    return empty;
  }
  let close = -1;
  for (let i = 1; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? '').trimEnd();
    if (trimmed === '---' || trimmed === '...') {
      close = i;
      break;
    }
  }
  if (close === -1) {
    return empty;
  }
  let offset = 0;
  let start = 0;
  let end = content.length;
  for (let i = 0; i < lines.length; i += 1) {
    const lineLength = (lines[i] ?? '').length;
    if (i === 0) {
      start = offset;
    }
    if (i === close) {
      end = offset + lineLength;
      break;
    }
    offset += lineLength + 1;
  }
  return {
    present: true,
    startLine: 0,
    endLine: close,
    closeLine: close,
    start,
    end,
    lines: lines.slice(1, close),
  };
}

/** Разбирает YAML-frontmatter заметки в список свойств (поддерживает базовый YAML). */
export function parseFrontmatter(content: string): FrontmatterInfo {
  const range = findFrontmatter(content);
  if (!range.present) {
    return { present: false, start: 0, end: 0, entries: [] };
  }
  const entries: FrontmatterProperty[] = [];
  let current: { key: string; raw: string; continuation: string[] } | null = null;
  const pushCurrent = () => {
    if (!current) {
      return;
    }
    const values = parseValues(current.raw, current.continuation);
    const isList =
      current.raw.trim().startsWith('[') ||
      current.continuation.length > 0 ||
      (current.key.toLowerCase() === 'tags' && current.raw.includes(',')) ||
      (current.key.toLowerCase() === 'aliases' && current.raw.includes(','));
    const splitValues =
      isList && values.length === 1 && current.raw.includes(',')
        ? current.raw.split(',').map((item) => stripQuotes(item))
        : values;
    entries.push({
      key: current.key,
      values: splitValues.filter((item) => item.trim() !== ''),
      kind: propertyKind(current.key, splitValues, isList),
      raw: current.raw.trim(),
    });
    current = null;
  };
  for (const line of range.lines) {
    if (/^\s*#/.test(line) || line.trim() === '') {
      continue;
    }
    const itemMatch = /^\s*-\s+(.*)$/.exec(line);
    if (itemMatch && current) {
      current.continuation.push(stripQuotes(itemMatch[1] ?? ''));
      continue;
    }
    const propertyMatch = /^([^\s:#][^:]*):(.*)$/.exec(line);
    if (!propertyMatch) {
      continue;
    }
    pushCurrent();
    current = {
      key: (propertyMatch[1] ?? '').trim(),
      raw: (propertyMatch[2] ?? '').trim(),
      continuation: [],
    };
  }
  pushCurrent();
  return { present: true, start: range.start, end: range.end, entries };
}

function propertyLine(key: string, values: string[], kind: PropertyKind): string {
  if (kind === 'checkbox') {
    return `${key}: ${values[0] === 'true' ? 'true' : 'false'}`;
  }
  if (values.length === 0) {
    return `${key}:`;
  }
  if (kind === 'tags' || kind === 'aliases' || kind === 'list' || values.length > 1) {
    return `${key}: [${values.map((value) => JSON.stringify(value)).join(', ')}]`;
  }
  return `${key}: ${values[0]}`;
}

export function formatPropertyValues(property: FrontmatterProperty): string {
  return property.values.join(', ');
}

function propertyBlockRange(
  content: string,
  key: string,
): { present: boolean; start: number; end: number } {
  const range = findFrontmatter(content);
  if (!range.present) {
    return { present: false, start: 0, end: 0 };
  }
  const firstLineEnd = content.indexOf('\n', range.start);
  let offset = firstLineEnd === -1 ? content.length : firstLineEnd + 1;
  let start = -1;
  let end = -1;
  for (let i = 0; i < range.lines.length; i += 1) {
    const line = range.lines[i] ?? '';
    const lineStart = offset;
    const lineEnd = offset + line.length;
    offset = lineEnd + 1;
    const propertyMatch = /^([^\s:#][^:]*):(.*)$/.exec(line);
    if (propertyMatch) {
      if (start >= 0) {
        break;
      }
      if ((propertyMatch[1] ?? '').trim() === key) {
        start = lineStart;
        end = lineEnd;
      }
      continue;
    }
    if (start >= 0) {
      if (/^\s*-\s+/.test(line) || line.trim() === '') {
        if (/^\s*-\s+/.test(line)) {
          end = lineEnd;
        }
        continue;
      }
      break;
    }
  }
  return { present: start >= 0, start, end };
}

/** Заменяет значение свойства во frontmatter (остальные строки сохраняются как есть). */
export function setFrontmatterProperty(
  content: string,
  key: string,
  values: string[],
  kind: PropertyKind = values.length > 1 ? 'list' : 'text',
): string {
  const block = propertyBlockRange(content, key);
  if (block.present) {
    return (
      content.slice(0, block.start) + propertyLine(key, values, kind) + content.slice(block.end)
    );
  }
  return addFrontmatterProperty(content, key, values, kind);
}

/** Добавляет свойство во frontmatter (создаёт блок frontmatter при необходимости). */
export function addFrontmatterProperty(
  content: string,
  key: string,
  values: string[],
  kind: PropertyKind = values.length > 1 ? 'list' : 'text',
): string {
  const trimmedKey = key.trim();
  if (!trimmedKey) {
    return content;
  }
  const line = propertyLine(trimmedKey, values, kind);
  const range = findFrontmatter(content);
  if (!range.present) {
    const gap = content.length === 0 || content.startsWith('\n') ? '' : '\n';
    return `---\n${line}\n---\n${gap}${content}`;
  }
  // Вставляем перед закрывающей строкой `---`.
  const closeLineStart = content.lastIndexOf('\n', range.end - 1) + 1;
  const needsNewline = !content.slice(0, closeLineStart).endsWith('\n');
  return (
    content.slice(0, closeLineStart) +
    (needsNewline ? '\n' : '') +
    line +
    '\n' +
    content.slice(closeLineStart)
  );
}

/** Удаляет свойство из frontmatter. */
export function removeFrontmatterProperty(content: string, key: string): string {
  const block = propertyBlockRange(content, key);
  if (!block.present) {
    return content;
  }
  let start = block.start;
  let end = block.end;
  // Убираем перевод строки после свойства.
  if (content[end] === '\n') {
    end += 1;
  } else if (start > 0 && content[start - 1] === '\n') {
    start -= 1;
  }
  return content.slice(0, start) + content.slice(end);
}

/** Полностью удаляет блок frontmatter в начале заметки (панель свойств). */
export function removeFrontmatter(content: string): string {
  const range = findFrontmatter(content);
  if (!range.present) {
    return content;
  }
  let end = range.end;
  if (content[end] === '\r') {
    end += 1;
  }
  if (content[end] === '\n') {
    end += 1;
  }
  return content.slice(end).replace(/^\n+/, '');
}
