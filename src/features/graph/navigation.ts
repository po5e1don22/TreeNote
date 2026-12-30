export type NavigateDirection = 'left' | 'right' | 'up' | 'down';

export interface NavigationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NavigationNote {
  path: string;
  parent: string | null;
  order: number;
}

function centerY(rect: NavigationRect): number {
  return rect.y + rect.height / 2;
}

/**
 * Переход по дереву с клавиатуры:
 * - влево — к родителю;
 * - вправо — к первому/ближайшему потомку, а если потомков нет — к ближайшей карточке справа;
 * - вверх/вниз — к предыдущему/следующему соседу среди братьев.
 */
export function findAdjacentCard(
  cards: Map<string, NavigationRect>,
  notes: NavigationNote[],
  currentPath: string | null,
  direction: NavigateDirection,
): string | null {
  if (cards.size === 0) {
    return null;
  }
  const noteByPath = new Map(notes.map((note) => [note.path, note]));
  const cardsInColumnOrder = [...cards.entries()].sort(
    (a, b) => a[1].x - b[1].x || a[1].y - b[1].y,
  );
  if (currentPath === null || !cards.has(currentPath)) {
    // При отсутствии выбора — корневая карточка (или самая левая-верхняя).
    const root = cardsInColumnOrder.find(([path]) => {
      const parent = noteByPath.get(path)?.parent ?? null;
      return parent === null || !cards.has(parent);
    });
    return root?.[0] ?? cardsInColumnOrder[0]?.[0] ?? null;
  }
  const currentNote = noteByPath.get(currentPath);
  const currentRect = cards.get(currentPath)!;
  if (direction === 'left') {
    if (currentNote?.parent && cards.has(currentNote.parent)) {
      return currentNote.parent;
    }
    return null;
  }
  if (direction === 'right') {
    const children = notes
      .filter((note) => note.parent === currentPath && cards.has(note.path))
      .sort((a, b) => a.order - b.order);
    if (children.length > 0) {
      // Ближайший по вертикали потомок (обычно центральный).
      const cy = centerY(currentRect);
      return children
        .map((child) => ({
          path: child.path,
          distance: Math.abs(centerY(cards.get(child.path)!) - cy),
        }))
        .sort((a, b) => a.distance - b.distance || a.path.localeCompare(b.path))[0]!.path;
    }
    // Лист: переходим к ближайшей карточке правее (следующая колонка).
    const rightCandidates = cardsInColumnOrder.filter(
      ([path, rect]) => path !== currentPath && rect.x >= currentRect.x + currentRect.width - 1,
    );
    if (rightCandidates.length === 0) {
      return null;
    }
    const cy = centerY(currentRect);
    return rightCandidates
      .map(([path, rect]) => ({
        path,
        score: Math.abs(centerY(rect) - cy) + (rect.x - currentRect.x) * 0.05,
      }))
      .sort((a, b) => a.score - b.score || a.path.localeCompare(b.path))[0]!.path;
  }
  // Вверх/вниз — среди братьев (или корней) по порядку.
  const parent = currentNote?.parent ?? null;
  const siblings = notes
    .filter((note) => (note.parent ?? null) === parent && cards.has(note.path))
    .sort((a, b) => a.order - b.order || a.path.localeCompare(b.path));
  const index = siblings.findIndex((note) => note.path === currentPath);
  if (index === -1) {
    return null;
  }
  const nextIndex = direction === 'up' ? index - 1 : index + 1;
  return siblings[nextIndex]?.path ?? null;
}
