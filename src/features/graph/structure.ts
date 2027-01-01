import type { NoteSummary } from '../../lib/types';

export type StructuralDropKind = 'child' | 'before' | 'after' | 'root' | 'invalid';

export interface StructuralDrop {
  kind: StructuralDropKind;
  target: string | null;
}

export interface StructuralMovePlan {
  newParent: string | null;
  index: number | null;
}

function compareOrder(a: NoteSummary, b: NoteSummary): number {
  return a.order - b.order || a.path.localeCompare(b.path);
}

function isInSubtree(notes: readonly NoteSummary[], rootPath: string, path: string): boolean {
  let current: string | null = path;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    if (current === rootPath) {
      return true;
    }
    seen.add(current);
    current = notes.find((note) => note.path === current)?.parent ?? null;
  }
  return false;
}

/**
 * Превращает цель структурного перетаскивания в аргументы move_note:
 * центр карточки — в конец детей, кромка — до/после соседа, фон — в конец корней.
 * Недопустимые цели (сама заметка или её потомок) возвращают null.
 */
export function planStructuralMove(
  notes: readonly NoteSummary[],
  movingPath: string,
  drop: StructuralDrop,
): StructuralMovePlan | null {
  if (drop.kind === 'invalid') {
    return null;
  }
  if (drop.kind === 'root') {
    return { newParent: null, index: null };
  }
  if (!drop.target) {
    return null;
  }
  if (drop.kind === 'child') {
    if (drop.target === movingPath || isInSubtree(notes, movingPath, drop.target)) {
      return null;
    }
    return { newParent: drop.target, index: null };
  }
  const target = notes.find((note) => note.path === drop.target);
  if (!target || target.path === movingPath || isInSubtree(notes, movingPath, target.path)) {
    return null;
  }
  const siblings = notes
    .filter((note) => note.parent === target.parent && note.path !== movingPath)
    .sort(compareOrder);
  const targetIndex = siblings.findIndex((note) => note.path === target.path);
  if (targetIndex < 0) {
    return null;
  }
  return {
    newParent: target.parent,
    index: drop.kind === 'before' ? targetIndex : targetIndex + 1,
  };
}
