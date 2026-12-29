import type { NoteSummary } from './types';

export interface OrderedNote {
  note: NoteSummary;
  depth: number;
}

/**
 * Раскладывает заметки пространства в порядок дерева (обход в глубину).
 *
 * Корни и заметки с пропавшим родителем показываются на верхнем уровне;
 * соседи упорядочены по `order`, затем по заголовку. Циклы в данных не
 * приводят к зацикливанию: каждая заметка выводится ровно один раз.
 */
export function orderNotesForDisplay(notes: NoteSummary[]): OrderedNote[] {
  const byPath = new Map<string, NoteSummary>();
  for (const note of notes) {
    byPath.set(note.path, note);
  }

  const children = new Map<string | null, NoteSummary[]>();
  for (const note of notes) {
    const parent = note.parent !== null && byPath.has(note.parent) ? note.parent : null;
    const siblings = children.get(parent);
    if (siblings) {
      siblings.push(note);
    } else {
      children.set(parent, [note]);
    }
  }

  const compare = (a: NoteSummary, b: NoteSummary) =>
    a.order - b.order || a.title.localeCompare(b.title, 'ru', { sensitivity: 'base' });

  for (const siblings of children.values()) {
    siblings.sort(compare);
  }

  const result: OrderedNote[] = [];
  const visited = new Set<string>();

  const visit = (note: NoteSummary, depth: number) => {
    if (visited.has(note.path)) {
      return;
    }
    visited.add(note.path);
    result.push({ note, depth });
    for (const child of children.get(note.path) ?? []) {
      visit(child, depth + 1);
    }
  };

  for (const root of children.get(null) ?? []) {
    visit(root, 0);
  }
  // Заметки, оказавшиеся в цикле, всё равно показываем (на верхнем уровне).
  for (const note of notes) {
    if (!visited.has(note.path)) {
      visit(note, 0);
    }
  }

  return result;
}
