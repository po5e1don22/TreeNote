export interface MarkdownPrefix {
  /** Префикс исходника до безопасной границы блока. */
  text: string;
  /** Сколько строк исходника включено (0-based граница). */
  endLine: number;
  done: boolean;
}

export const INITIAL_CHUNK_LINES = 32;
export const NEXT_CHUNK_LINES = 24;

function stripQuotePrefix(line: string): string {
  let result = line.trimStart();
  while (result.startsWith('>')) {
    result = result.slice(1).trimStart();
  }
  return result;
}

function isFenceLine(line: string): { marker: string } | null {
  const unquoted = stripQuotePrefix(line).trimStart();
  const match = /^(```|~~~)/.exec(unquoted);
  return match ? { marker: match[1] ?? '```' } : null;
}

function cutPrefix(source: string, targetLine: number): MarkdownPrefix {
  const lines = source.split('\n');
  const total = lines.length;
  if (targetLine >= total) {
    return { text: source, endLine: total, done: true };
  }
  let end = Math.max(1, Math.min(total, targetLine));
  let inFence = false;
  let fenceMarker = '';
  for (let i = 0; i < end; i += 1) {
    const fence = isFenceLine(lines[i] ?? '');
    if (!fence) {
      continue;
    }
    if (!inFence) {
      inFence = true;
      fenceMarker = fence.marker;
    } else if ((lines[i] ?? '').trimStart().startsWith(fenceMarker)) {
      inFence = false;
    }
  }
  // Не разрываем блок кода: дочитываем до закрывающей ограды.
  while (inFence && end < total) {
    const line = lines[end] ?? '';
    end += 1;
    if (stripQuotePrefix(line).trimStart().startsWith(fenceMarker)) {
      inFence = false;
    }
  }
  // Доводим до пустой строки (границы блока), но не больше 16 строк запаса.
  let extra = 0;
  while (end < total && extra < 16) {
    if ((lines[end - 1] ?? '').trim() === '') {
      break;
    }
    const next = lines[end] ?? '';
    end += 1;
    if (next.trim() === '') {
      break;
    }
    extra += 1;
  }
  const text = lines.slice(0, end).join('\n');
  return { text, endLine: end, done: end >= total };
}

/** Начальный фрагмент заметки для карточки: видимая часть + небольшой запас строк. */
export function initialMarkdownPrefix(source: string): MarkdownPrefix {
  if (!source) {
    return { text: '', endLine: 0, done: true };
  }
  return cutPrefix(source, INITIAL_CHUNK_LINES);
}

/** Следующий фрагмент при прокрутке карточки вниз. */
export function extendMarkdownPrefix(source: string, currentEnd: number): MarkdownPrefix {
  const total = source.split('\n').length;
  if (currentEnd >= total) {
    return { text: source, endLine: total, done: true };
  }
  return cutPrefix(source, Math.min(total, currentEnd + NEXT_CHUNK_LINES));
}

/** Текст префикса по уже вычисленной границе строк. */
export function markdownPrefixText(source: string, endLine: number): string {
  if (endLine >= source.split('\n').length) {
    return source;
  }
  return source.split('\n').slice(0, endLine).join('\n');
}

export interface MarkdownChunkSet {
  chunks: string[];
  endLine: number;
  done: boolean;
}

/** Собирает первые count фрагментов заметки на безопасных границах блоков. */
export function buildMarkdownChunks(source: string, count: number): MarkdownChunkSet {
  if (!source) {
    return { chunks: [], endLine: 0, done: true };
  }
  const lines = source.split('\n');
  const chunks: string[] = [];
  let previousEnd = 0;
  let endLine = 0;
  let done = false;
  const total = Math.max(1, count);
  for (let index = 0; index < total; index += 1) {
    const prefix =
      index === 0 ? initialMarkdownPrefix(source) : extendMarkdownPrefix(source, endLine);
    const text = lines.slice(previousEnd, prefix.endLine).join('\n');
    chunks.push(text);
    previousEnd = prefix.endLine;
    endLine = prefix.endLine;
    done = prefix.done;
    if (done) {
      break;
    }
  }
  return { chunks, endLine, done };
}
