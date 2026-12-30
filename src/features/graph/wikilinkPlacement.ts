import { api } from '../../lib/api';
import type { NoteSummary } from '../../lib/types';
import { rectsIntersect } from './geometry';
import {
  COMPACT_WIDTH,
  estimateCompactHeight,
  GAP_X,
  GAP_Y,
  layoutGraph,
  type LayoutRect,
} from './layout';

export interface Spot {
  x: number;
  y: number;
}

/**
 * Ищет ближайшее свободное место рядом с карточкой-источником:
 * справа, снизу или слева, сканируя ряды до первого непересекающегося места.
 */
export function findFreeSpotNear(
  anchor: LayoutRect,
  size: { width: number; height: number },
  obstacles: readonly LayoutRect[],
  gap = GAP_X,
): Spot {
  const fits = (x: number, y: number): boolean => {
    const candidate: LayoutRect = { x, y, width: size.width, height: size.height };
    return !obstacles.some((obstacle) => rectsIntersect(candidate, obstacle));
  };

  const anchorCenter = {
    x: anchor.x + anchor.width / 2,
    y: anchor.y + anchor.height / 2,
  };
  const candidates: Spot[] = [];
  const pushColumn = (x: number, startY: number) => {
    candidates.push({ x, y: startY });
    for (let k = 1; k <= 60; k += 1) {
      const offset = k * (size.height + GAP_Y);
      candidates.push({ x, y: startY + offset });
      candidates.push({ x, y: startY - offset });
    }
  };
  const centeredY = anchor.y + (anchor.height - size.height) / 2;
  pushColumn(anchor.x + anchor.width + gap, centeredY);
  pushColumn(anchor.x - size.width - gap, centeredY);

  const rowY = anchor.y + anchor.height + GAP_Y;
  candidates.push({ x: anchor.x, y: rowY });
  for (let k = 1; k <= 60; k += 1) {
    const offset = k * (size.width + gap);
    candidates.push({ x: anchor.x + offset, y: rowY });
    candidates.push({ x: anchor.x - offset, y: rowY });
  }

  let best: Spot | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    if (!fits(candidate.x, candidate.y)) {
      continue;
    }
    const cx = candidate.x + size.width / 2;
    const cy = candidate.y + size.height / 2;
    const distance = Math.hypot(cx - anchorCenter.x, cy - anchorCenter.y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  if (best) {
    return best;
  }
  // Все ближайшие места заняты — ставим под источником.
  return { x: anchor.x, y: anchor.y + anchor.height + GAP_Y };
}

/**
 * Создаёт заметку по несуществующей вики-ссылке и ставит её карточку рядом
 * с карточкой-источником (если источник найден в текущей раскладке).
 */
export async function createNoteNearSource(
  spaceId: string,
  sourcePath: string | null,
  title: string,
): Promise<NoteSummary> {
  let anchor: LayoutRect | null = null;
  let obstacles: LayoutRect[] = [];
  try {
    const notes = await api.listNotes(spaceId);
    const layout = layoutGraph(notes);
    const source = sourcePath ? layout.cards.get(sourcePath) : undefined;
    if (source) {
      anchor = { x: source.x, y: source.y, width: source.width, height: source.height };
      obstacles = [...layout.cards.values()].map((card) => ({
        x: card.x,
        y: card.y,
        width: card.width,
        height: card.height,
      }));
    }
  } catch {
    // Если раскладку получить не удалось, заметка всё равно будет создана.
  }

  const created = await api.createNote(spaceId, title, null);
  if (!anchor) {
    return created;
  }
  const size = {
    width: COMPACT_WIDTH,
    height: estimateCompactHeight({ title: created.title, excerpt: '' }),
  };
  const spot = findFreeSpotNear(anchor, size, obstacles);
  try {
    await api.setNotePositions(spaceId, [{ path: created.path, x: spot.x, y: spot.y }]);
    return { ...created, x: spot.x, y: spot.y };
  } catch {
    return created;
  }
}
