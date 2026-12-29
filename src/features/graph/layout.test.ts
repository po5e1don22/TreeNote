import { describe, expect, it } from 'vitest';

import type { NoteSummary } from '../../lib/types';
import { cardSize, COMPACT_WIDTH, GAP_X, layoutGraph } from './layout';

function note(path: string, overrides: Partial<NoteSummary> = {}): NoteSummary {
  return {
    path,
    title: path.replace(/\.md$/, ''),
    parent: null,
    order: 0,
    color: null,
    collapsed: false,
    expanded: false,
    width: null,
    height: null,
    x: null,
    y: null,
    groupId: null,
    favorite: false,
    excerpt: '',
    preview: '',
    modifiedAt: 0,
    ...overrides,
  };
}

describe('layoutGraph', () => {
  it('places a chain in columns with increasing depth and no overlap', () => {
    const layout = layoutGraph([
      note('A.md', { order: 0 }),
      note('B.md', { parent: 'A.md', order: 0 }),
      note('C.md', { parent: 'B.md', order: 0 }),
    ]);
    const a = layout.cards.get('A.md')!;
    const b = layout.cards.get('B.md')!;
    const c = layout.cards.get('C.md')!;
    expect([a.depth, b.depth, c.depth]).toEqual([0, 1, 2]);
    expect(a.x).toBe(0);
    expect(b.x).toBe(COMPACT_WIDTH + GAP_X);
    expect(c.x).toBeGreaterThan(b.x);
    // В цепочке из одного ребёнка родитель и потомок выровнены по вертикали.
    expect(a.y).toBe(0);
    expect(b.y).toBe(0);
    expect(layout.parentEdges).toEqual([
      { source: 'A.md', target: 'B.md' },
      { source: 'B.md', target: 'C.md' },
    ]);
    expect(layout.bounds).not.toBeNull();
  });

  it('stacks siblings by order and centers the parent between them', () => {
    const layout = layoutGraph([
      note('Parent.md', { order: 0 }),
      note('First.md', { parent: 'Parent.md', order: 0 }),
      note('Second.md', { parent: 'Parent.md', order: 1 }),
      note('Third.md', { parent: 'Parent.md', order: 2 }),
    ]);
    const parent = layout.cards.get('Parent.md')!;
    const first = layout.cards.get('First.md')!;
    const second = layout.cards.get('Second.md')!;
    const third = layout.cards.get('Third.md')!;
    expect(first.y).toBeLessThan(second.y);
    expect(second.y).toBeLessThan(third.y);
    const parentCenter = parent.y + parent.height / 2;
    const childrenTop = first.y;
    const childrenBottom = third.y + third.height;
    expect(parentCenter).toBeCloseTo((childrenTop + childrenBottom) / 2, 5);
    // Соседи не пересекаются.
    expect(first.y + first.height).toBeLessThan(second.y);
    expect(second.y + second.height).toBeLessThan(third.y);
    // Все потомки в одной колонке.
    expect(new Set([first.x, second.x, third.x]).size).toBe(1);
  });

  it('hides descendants of collapsed branches and counts them', () => {
    const layout = layoutGraph([
      note('A.md'),
      note('B.md', { parent: 'A.md' }),
      note('C.md', { parent: 'B.md' }),
      note('D.md', { parent: 'A.md', collapsed: true }),
      note('E.md', { parent: 'D.md' }),
    ]);
    expect(layout.order).toEqual(['A.md', 'B.md', 'C.md', 'D.md']);
    expect(layout.cards.has('E.md')).toBe(false);
    expect(layout.hiddenCount).toBe(1);
    expect(layout.parentEdges.some((edge) => edge.target === 'D.md')).toBe(true);
    expect(layout.parentEdges.some((edge) => edge.target === 'E.md')).toBe(false);
  });

  it('applies manual positions only to the cards that have them', () => {
    const layout = layoutGraph([
      note('A.md', { x: 500, y: 250 }),
      note('B.md', { parent: 'A.md' }),
    ]);
    const a = layout.cards.get('A.md')!;
    const b = layout.cards.get('B.md')!;
    expect(a.manual).toBe(true);
    expect([a.x, a.y]).toEqual([500, 250]);
    expect(b.manual).toBe(false);
    expect(b.x).toBe(COMPACT_WIDTH + GAP_X);
    expect(b.y).toBe(0);
  });

  it('uses expanded and custom sizes, pushing siblings apart', () => {
    const expanded = note('Big.md', { expanded: true, order: 0, excerpt: 'коротко' });
    const small = note('Small.md', { order: 1 });
    const layout = layoutGraph([expanded, small]);
    const big = layout.cards.get('Big.md')!;
    const compact = layout.cards.get('Small.md')!;
    expect(big.height).toBe(cardSize(expanded).height);
    expect(big.height).toBeGreaterThan(compact.height);
    expect(big.y + big.height).toBeLessThan(compact.y);

    const sized = layoutGraph([
      note('A.md', { width: 500, height: 90, order: 0 }),
      note('B.md', { order: 1 }),
    ]);
    const a = sized.cards.get('A.md')!;
    const b = sized.cards.get('B.md')!;
    expect([a.width, a.height]).toEqual([500, 90]);
    expect(a.y + a.height).toBeLessThan(b.y);
  });

  it('treats notes with missing parents as roots and survives cycles', () => {
    const layout = layoutGraph([
      note('Orphan.md', { parent: 'Missing.md', order: 1 }),
      note('Root.md', { order: 0 }),
      note('X.md', { parent: 'Y.md' }),
      note('Y.md', { parent: 'X.md' }),
    ]);
    expect(layout.order).toHaveLength(4);
    expect(new Set(layout.order).size).toBe(4);
    const depths = layout.order.map((path) => layout.cards.get(path)!.depth);
    expect(depths.every((depth) => depth >= 0)).toBe(true);
  });

  it('returns an empty layout for no notes', () => {
    const layout = layoutGraph([]);
    expect(layout.cards.size).toBe(0);
    expect(layout.bounds).toBeNull();
    expect(layout.hiddenCount).toBe(0);
  });
});
