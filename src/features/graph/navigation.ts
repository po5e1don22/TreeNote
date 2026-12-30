export type NavigateDirection = 'left' | 'right' | 'up' | 'down';

export interface NavigationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Ищет ближайшую карточку в заданном направлении от текущей.
 * Если ничего не выбрано — возвращает самую верхнюю левую карточку (корень).
 */
export function findAdjacentCard(
  cards: Map<string, NavigationRect>,
  currentPath: string | null,
  direction: NavigateDirection,
): string | null {
  const items = [...cards.entries()];
  if (items.length === 0) {
    return null;
  }
  if (currentPath === null || !cards.has(currentPath)) {
    let first: [string, NavigationRect] | null = null;
    for (const item of items) {
      if (
        first === null ||
        item[1].x < first[1].x ||
        (item[1].x === first[1].x && item[1].y < first[1].y)
      ) {
        first = item;
      }
    }
    return first?.[0] ?? null;
  }
  const current = cards.get(currentPath);
  if (!current) {
    return null;
  }
  const cx = current.x + current.width / 2;
  const cy = current.y + current.height / 2;
  let best: string | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const [path, rect] of items) {
    if (path === currentPath) {
      continue;
    }
    const ix = rect.x + rect.width / 2;
    const iy = rect.y + rect.height / 2;
    const dx = ix - cx;
    const dy = iy - cy;
    let main = 0;
    let cross = 0;
    if (direction === 'right') {
      if (dx <= 1) continue;
      main = dx;
      cross = Math.abs(dy);
    } else if (direction === 'left') {
      if (dx >= -1) continue;
      main = -dx;
      cross = Math.abs(dy);
    } else if (direction === 'down') {
      if (dy <= 1) continue;
      main = dy;
      cross = Math.abs(dx);
    } else {
      if (dy >= -1) continue;
      main = -dy;
      cross = Math.abs(dx);
    }
    const score = main + cross * 0.7;
    if (score < bestScore) {
      bestScore = score;
      best = path;
    }
  }
  return best;
}
