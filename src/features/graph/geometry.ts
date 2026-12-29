import type { LayoutRect } from './layout';

export interface Point {
  x: number;
  y: number;
}

export interface Viewport {
  zoom: number;
  panX: number;
  panY: number;
}

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2.5;
export const MIN_CARD_WIDTH = 180;
export const MIN_CARD_HEIGHT = 60;

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function screenToWorld(viewport: Viewport, screenX: number, screenY: number): Point {
  return {
    x: (screenX - viewport.panX) / viewport.zoom,
    y: (screenY - viewport.panY) / viewport.zoom,
  };
}

/** Меняет масштаб так, чтобы точка мира под курсором осталась на месте. */
export function zoomAt(viewport: Viewport, nextZoom: number, screen: Point): Viewport {
  const zoom = clampZoom(nextZoom);
  const world = screenToWorld(viewport, screen.x, screen.y);
  return {
    zoom,
    panX: screen.x - world.x * zoom,
    panY: screen.y - world.y * zoom,
  };
}

/** Вписывает прямоугольник в окно с отступами; сильно не приближает мелкие графы. */
export function fitViewport(
  bounds: LayoutRect | null,
  viewSize: { width: number; height: number },
  padding = 80,
): Viewport {
  if (!bounds || viewSize.width <= 0 || viewSize.height <= 0) {
    return { zoom: 1, panX: 0, panY: 0 };
  }
  const availableWidth = Math.max(50, viewSize.width - padding * 2);
  const availableHeight = Math.max(50, viewSize.height - padding * 2);
  const zoom = clampZoom(
    Math.min(
      availableWidth / Math.max(bounds.width, 1),
      availableHeight / Math.max(bounds.height, 1),
      1.1,
    ),
  );
  return {
    zoom,
    panX: (viewSize.width - bounds.width * zoom) / 2 - bounds.x * zoom,
    panY: (viewSize.height - bounds.height * zoom) / 2 - bounds.y * zoom,
  };
}

export function unionRect(a: LayoutRect, b: LayoutRect): LayoutRect {
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.width, b.x + b.width);
  const maxY = Math.max(a.y + a.height, b.y + b.height);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function boundsOfRects(rects: LayoutRect[]): LayoutRect | null {
  let result: LayoutRect | null = null;
  for (const rect of rects) {
    result = result ? unionRect(result, rect) : { ...rect };
  }
  return result;
}

export function inflateRect(rect: LayoutRect, pad: number): LayoutRect {
  return {
    x: rect.x - pad,
    y: rect.y - pad,
    width: rect.width + pad * 2,
    height: rect.height + pad * 2,
  };
}

export function rectsIntersect(a: LayoutRect, b: LayoutRect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

export function pointInRect(point: Point, rect: LayoutRect): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

export function normalizeRect(a: Point, b: Point): LayoutRect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

/**
 * Рамка группы вокруг её прямоугольника и карточек-участников с отступами.
 * Нужна, когда группу растягивают под новую карточку.
 */
export function fitGroupAroundRects(
  group: LayoutRect,
  members: LayoutRect[],
  pad = 24,
): LayoutRect {
  let result: LayoutRect = { ...group };
  for (const member of members) {
    result = unionRect(result, inflateRect(member, pad));
  }
  return result;
}

/** Рамка новой группы по выделенным карточкам (с местом под подпись сверху). */
export function groupBoundsForCards(cards: LayoutRect[], pad = 26, labelTop = 30): LayoutRect {
  const bounds = boundsOfRects(cards);
  if (!bounds) {
    return { x: 0, y: 0, width: 240, height: 140 };
  }
  return {
    x: bounds.x - pad,
    y: bounds.y - pad - labelTop,
    width: bounds.width + pad * 2,
    height: bounds.height + pad * 2 + labelTop,
  };
}

/** Новый размер карточки при перетаскивании правого нижнего уголка. */
export function resizeCardRect(
  start: LayoutRect,
  dx: number,
  dy: number,
  minWidth = MIN_CARD_WIDTH,
  minHeight = MIN_CARD_HEIGHT,
): { width: number; height: number } {
  return {
    width: Math.max(minWidth, start.width + dx),
    height: Math.max(minHeight, start.height + dy),
  };
}

/** Точки на границах прямоугольников для ребра-связи (по направлению центров). */
export function linkAnchorPoints(from: LayoutRect, to: LayoutRect): { start: Point; end: Point } {
  const fromCenter = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  const toCenter = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
  const dx = toCenter.x - fromCenter.x;
  const dy = toCenter.y - fromCenter.y;
  const boundary = (center: Point, rect: LayoutRect, dirX: number, dirY: number): Point => {
    const halfW = rect.width / 2;
    const halfH = rect.height / 2;
    const scaleX = Math.abs(dirX) > 1e-6 ? halfW / Math.abs(dirX) : Number.POSITIVE_INFINITY;
    const scaleY = Math.abs(dirY) > 1e-6 ? halfH / Math.abs(dirY) : Number.POSITIVE_INFINITY;
    const t = Math.min(scaleX, scaleY);
    if (!Number.isFinite(t)) {
      return center;
    }
    return { x: center.x + dirX * t, y: center.y + dirY * t };
  };
  return {
    start: boundary(fromCenter, from, dx, dy),
    end: boundary(toCenter, to, -dx, -dy),
  };
}
