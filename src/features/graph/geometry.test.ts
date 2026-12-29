import { describe, expect, it } from 'vitest';

import {
  boundsOfRects,
  fitGroupAroundRects,
  fitViewport,
  groupBoundsForCards,
  linkAnchorPoints,
  MAX_ZOOM,
  MIN_ZOOM,
  normalizeRect,
  rectsIntersect,
  resizeCardRect,
  screenToWorld,
  zoomAt,
} from './geometry';

describe('viewport math', () => {
  it('keeps the world point under the cursor when zooming', () => {
    const viewport = { zoom: 1, panX: 40, panY: -20 };
    const screen = { x: 300, y: 200 };
    const before = screenToWorld(viewport, screen.x, screen.y);
    const zoomed = zoomAt(viewport, 2, screen);
    const after = screenToWorld(zoomed, screen.x, screen.y);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
    expect(zoomed.zoom).toBe(2);
  });

  it('clamps zoom to the allowed range', () => {
    expect(zoomAt({ zoom: 1, panX: 0, panY: 0 }, 100, { x: 0, y: 0 }).zoom).toBe(MAX_ZOOM);
    expect(zoomAt({ zoom: 1, panX: 0, panY: 0 }, 0.001, { x: 0, y: 0 }).zoom).toBe(MIN_ZOOM);
  });

  it('fits bounds into the viewport and centers them', () => {
    const bounds = { x: 100, y: 50, width: 600, height: 300 };
    const view = fitViewport(bounds, { width: 1000, height: 600 }, 50);
    expect(view.zoom).toBeLessThanOrEqual(1.1);
    const left = bounds.x * view.zoom + view.panX;
    const right = (bounds.x + bounds.width) * view.zoom + view.panX;
    const top = bounds.y * view.zoom + view.panY;
    const bottom = (bounds.y + bounds.height) * view.zoom + view.panY;
    expect(left).toBeGreaterThanOrEqual(49);
    expect(right).toBeLessThanOrEqual(951);
    expect(top).toBeGreaterThanOrEqual(49);
    expect(bottom).toBeLessThanOrEqual(551);
    expect((left + right) / 2).toBeCloseTo(500, 5);
    expect((top + bottom) / 2).toBeCloseTo(300, 5);
  });

  it('returns the identity viewport for empty bounds', () => {
    expect(fitViewport(null, { width: 1000, height: 600 })).toEqual({
      zoom: 1,
      panX: 0,
      panY: 0,
    });
  });
});

describe('rect helpers', () => {
  it('unions and bounds rectangles', () => {
    const a = { x: 0, y: 0, width: 100, height: 50 };
    const b = { x: 200, y: -30, width: 50, height: 100 };
    expect(boundsOfRects([a, b])).toEqual({ x: 0, y: -30, width: 250, height: 100 });
    expect(boundsOfRects([])).toBeNull();
  });

  it('detects intersections and normalizes marquee rectangles', () => {
    const a = { x: 0, y: 0, width: 100, height: 100 };
    expect(rectsIntersect(a, { x: 50, y: 50, width: 100, height: 100 })).toBe(true);
    expect(rectsIntersect(a, { x: 100, y: 0, width: 10, height: 10 })).toBe(false);
    expect(normalizeRect({ x: 30, y: 40 }, { x: 10, y: 10 })).toEqual({
      x: 10,
      y: 10,
      width: 20,
      height: 30,
    });
  });

  it('clamps resized card dimensions to minimums', () => {
    const start = { x: 0, y: 0, width: 300, height: 200 };
    expect(resizeCardRect(start, 40, -30)).toEqual({ width: 340, height: 170 });
    expect(resizeCardRect(start, -500, -500)).toEqual({ width: 180, height: 60 });
  });
});

describe('group geometry', () => {
  it('builds a group around selected cards with label room on top', () => {
    const group = groupBoundsForCards([
      { x: 0, y: 0, width: 200, height: 100 },
      { x: 250, y: 50, width: 200, height: 100 },
    ]);
    // Объединение: x 0..450, y 0..150; отступы 26, сверху дополнительно 30 под подпись.
    expect(group).toEqual({ x: -26, y: -56, width: 502, height: 232 });
  });

  it('grows an existing group to include a dropped card', () => {
    const group = { x: 0, y: 0, width: 300, height: 200 };
    const card = { x: 280, y: 100, width: 200, height: 100 };
    const grown = fitGroupAroundRects(group, [card], 20);
    expect(grown.x).toBe(0);
    expect(grown.y).toBe(0);
    expect(grown.x + grown.width).toBe(500);
    expect(grown.y + grown.height).toBe(220);
  });

  it('computes boundary anchors on the line between centers', () => {
    const from = { x: 0, y: 0, width: 100, height: 100 };
    const to = { x: 200, y: 0, width: 100, height: 100 };
    const anchors = linkAnchorPoints(from, to);
    expect(anchors.start).toEqual({ x: 100, y: 50 });
    expect(anchors.end).toEqual({ x: 200, y: 50 });
  });
});
