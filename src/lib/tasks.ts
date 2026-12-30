export interface TaskMarker {
  /** Номер строки в исходном тексте (1-based). */
  line: number;
  /** Начало маркера `[ ]` / `[x]` в тексте. */
  from: number;
  /** Конец маркера (from + 3). */
  to: number;
  checked: boolean;
}

const TASK_LINE_RE = /^((?:\s*>\s*)*\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/;

function stripQuotePrefix(line: string): string {
  let result = line.trimStart();
  while (result.startsWith('>')) {
    result = result.slice(1).trimStart();
  }
  return result;
}

/**
 * Все маркеры задач в порядке появления в Markdown-тексте.
 * Учитывает вложенные списки и задачи внутри цитат/callout-блоков, пропускает код.
 */
export function taskMarkers(content: string): TaskMarker[] {
  const markers: TaskMarker[] = [];
  const lines = content.split('\n');
  let offset = 0;
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const unquoted = stripQuotePrefix(line);
    if (/^(```|~~~)/.test(unquoted)) {
      inFence = !inFence;
      offset += line.length + 1;
      continue;
    }
    if (!inFence) {
      const match = TASK_LINE_RE.exec(line);
      if (match) {
        const start = offset + (match[1]?.length ?? 1) - 1;
        markers.push({
          line: i + 1,
          from: start,
          to: start + 3,
          checked: (match[2] ?? ' ').toLowerCase() === 'x',
        });
      }
    }
    offset += line.length + 1;
  }
  return markers;
}

function applyToggle(content: string, marker: TaskMarker): string {
  const replacement = marker.checked ? '[ ]' : '[x]';
  return content.slice(0, marker.from) + replacement + content.slice(marker.to);
}

/** Переключает задачу по её порядковому номеру среди чекбоксов. */
export function toggleTaskAtIndex(
  content: string,
  index: number,
): { text: string; changed: boolean; marker: TaskMarker | null } {
  const marker = taskMarkers(content)[index];
  if (!marker) {
    return { text: content, changed: false, marker: null };
  }
  return { text: applyToggle(content, marker), changed: true, marker };
}

/** Переключает задачу на указанной строке исходного текста (1-based). */
export function toggleTaskAtLine(
  content: string,
  line: number,
): { text: string; changed: boolean; marker: TaskMarker | null } {
  const marker = taskMarkers(content).find((item) => item.line === line);
  if (!marker) {
    return { text: content, changed: false, marker: null };
  }
  return { text: applyToggle(content, marker), changed: true, marker };
}

/** Находит маркер задачи по номеру строки для точечной замены в редакторе. */
export function findTaskMarkerAtLine(content: string, line: number): TaskMarker | null {
  return taskMarkers(content).find((item) => item.line === line) ?? null;
}
