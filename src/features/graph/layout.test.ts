import { describe, expect, it } from 'vitest';

import type { NoteSummary } from '../../lib/types';
import {
  cardSize,
  COMPACT_WIDTH,
  EXPANDED_HEIGHT,
  EXPANDED_WIDTH,
  GAP_X,
  layoutGraph,
} from './layout';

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
    pinned: false,
    groupId: null,
    favorite: false,
    excerpt: '',
    markdownPreview: '',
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
    // Дочерняя карточка сохраняет относительное положение поддерева от родителя.
    expect(b.x).toBe(500 + COMPACT_WIDTH + GAP_X);
    expect(b.y).toBe(250);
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
      note('A.md', { expanded: true, width: 500, height: 90, order: 0 }),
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

  it('moves parent and descendants together and keeps children relative to a manual parent', () => {
    const layout = layoutGraph([
      note('A.md', { x: 600, y: 400, pinned: true }),
      note('B.md', { parent: 'A.md' }),
      note('C.md', { parent: 'B.md' }),
    ]);
    const a = layout.cards.get('A.md')!;
    const b = layout.cards.get('B.md')!;
    const c = layout.cards.get('C.md')!;
    expect([a.x, a.y]).toEqual([600, 400]);
    expect(b.x).toBeGreaterThan(a.x + a.width);
    expect(b.y).toBe(400);
    expect(c.x).toBeGreaterThan(b.x + b.width);
    expect(c.y).toBe(400);
  });

  it('increases horizontal gap for a parent with many children', () => {
    const notes = [note('Root.md')];
    for (let i = 0; i < 12; i += 1) {
      notes.push(note(`Child ${i}.md`, { parent: 'Root.md', order: i }));
    }
    const layout = layoutGraph(notes);
    const root = layout.cards.get('Root.md')!;
    const child = layout.cards.get('Child 0.md')!;
    expect(child.x - (root.x + root.width)).toBeGreaterThan(GAP_X * 2);
  });

  it('avoids overlaps between automatic cards and manual obstacles', () => {
    const notes = [
      note('Root.md'),
      note('Child 1.md', { parent: 'Root.md', order: 0 }),
      note('Child 2.md', { parent: 'Root.md', order: 1 }),
      // Ручная карточка поставлена прямо на место первой дочерней.
      note('Moved.md', { x: COMPACT_WIDTH + GAP_X + 10, y: 5, pinned: true }),
    ];
    const layout = layoutGraph(notes);
    const cards = [...layout.cards.values()];
    for (let i = 0; i < cards.length; i += 1) {
      for (let j = i + 1; j < cards.length; j += 1) {
        const a = cards[i]!;
        const b = cards[j]!;
        const overlap =
          a.x < b.x + b.width &&
          a.x + a.width > b.x &&
          a.y < b.y + b.height &&
          a.y + a.height > b.y;
        expect(overlap, `${a.path} пересекает ${b.path}`).toBe(false);
      }
    }
  });

  it('resolves overlaps in a long sibling column around a manual obstacle', () => {
    const notes = [note('Root.md')];
    for (let i = 0; i < 10; i += 1) {
      notes.push(note(`Child ${i}.md`, { parent: 'Root.md', order: i }));
    }
    notes.push(note('Obstacle.md', { x: 280, y: 330, pinned: true }));
    const layout = layoutGraph(notes);
    const cards = [...layout.cards.values()];
    for (let i = 0; i < cards.length; i += 1) {
      for (let j = i + 1; j < cards.length; j += 1) {
        const a = cards[i]!;
        const b = cards[j]!;
        const overlap =
          a.x < b.x + b.width &&
          a.x + a.width > b.x &&
          a.y < b.y + b.height &&
          a.y + a.height > b.y;
        expect(overlap, `${a.path} пересекает ${b.path}`).toBe(false);
      }
    }
  });

  it('reflows the next column and avoids overlaps when a card is resized and another expanded', () => {
    const layout = layoutGraph([
      note('Parent.md'),
      note('First.md', { parent: 'Parent.md', order: 0, expanded: true, width: 520, height: 320 }),
      note('Second.md', { parent: 'Parent.md', order: 1 }),
      note('Child of first.md', { parent: 'First.md', order: 0 }),
      note('Grandchild of parent.md', { parent: 'Parent.md', order: 2 }),
    ]);
    const parent = layout.cards.get('Parent.md')!;
    const first = layout.cards.get('First.md')!;
    const child = layout.cards.get('Child of first.md')!;
    expect(first.x).toBeGreaterThan(parent.x + parent.width);
    // Дочерняя колонка сдвинулась правее из-за увеличенной первой карточки.
    expect(child.x).toBeGreaterThan(first.x + first.width);
    const cards = [...layout.cards.values()];
    for (let i = 0; i < cards.length; i += 1) {
      for (let j = i + 1; j < cards.length; j += 1) {
        const a = cards[i]!;
        const b = cards[j]!;
        const overlap =
          a.x < b.x + b.width &&
          a.x + a.width > b.x &&
          a.y < b.y + b.height &&
          a.y + a.height > b.y;
        expect(overlap, `${a.path} пересекает ${b.path}`).toBe(false);
      }
    }
  });

  it('keeps collapsed cards compact even when a custom expanded size is saved', () => {
    const collapsed = note('A.md', { expanded: false, width: 500, height: 300 });
    const expanded = note('B.md', { expanded: true, width: 500, height: 300 });
    const defaultExpanded = note('C.md', { expanded: true });
    expect(cardSize(collapsed).width).toBe(COMPACT_WIDTH);
    expect(cardSize(expanded)).toMatchObject({ width: 500, height: 300 });
    expect(cardSize(defaultExpanded)).toMatchObject({
      width: EXPANDED_WIDTH,
      height: EXPANDED_HEIGHT,
    });
  });

  it('keeps an expanded card in place and moves an unpinned manual sibling down', () => {
    const layout = layoutGraph([
      note('Root.md'),
      note('First.md', { parent: 'Root.md', order: 0, expanded: true }),
      // Сосед был перетащен вручную, но не закреплён: он уступает место развёрнутой карточке.
      note('Second.md', { parent: 'Root.md', order: 1, x: COMPACT_WIDTH + GAP_X, y: 20 }),
    ]);
    const root = layout.cards.get('Root.md')!;
    const first = layout.cards.get('First.md')!;
    const second = layout.cards.get('Second.md')!;
    expect(first.y).toBe(0);
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height + 26);
    expect(root.x).toBe(0);
    const cards = [...layout.cards.values()];
    for (let i = 0; i < cards.length; i += 1) {
      for (let j = i + 1; j < cards.length; j += 1) {
        const a = cards[i]!;
        const b = cards[j]!;
        const overlap =
          a.x < b.x + b.width &&
          a.x + a.width > b.x &&
          a.y < b.y + b.height &&
          a.y + a.height > b.y;
        expect(overlap, `${a.path} пересекает ${b.path}`).toBe(false);
      }
    }
  });

  it('keeps a pinned obstacle fixed and moves an overlapping automatic card', () => {
    const layout = layoutGraph([
      note('Root.md'),
      note('First.md', { parent: 'Root.md', order: 0, expanded: true }),
      note('Pinned.md', { x: COMPACT_WIDTH + GAP_X, y: 20, pinned: true }),
    ]);
    const first = layout.cards.get('First.md')!;
    const pinned = layout.cards.get('Pinned.md')!;
    expect([pinned.x, pinned.y]).toEqual([COMPACT_WIDTH + GAP_X, 20]);
    expect(first.y).toBeGreaterThanOrEqual(pinned.y + pinned.height + 26);
  });

  it('pulls wikilink-connected trees next to each other without changing parent edges', () => {
    const notes = [
      note('Root A.md', { order: 0 }),
      note('Child A.md', { parent: 'Root A.md', order: 0 }),
      note('Root B.md', { order: 1 }),
    ];
    const layout = layoutGraph(notes, [
      { source: 'Root A.md', target: 'Root B.md' },
      { source: 'Child A.md', target: 'Root B.md' },
    ]);
    const rootA = layout.cards.get('Root A.md')!;
    const rootB = layout.cards.get('Root B.md')!;
    // Связанное дерево стоит рядом (следующая колонка), а не отдельным корнем внизу.
    expect(rootB.x).toBeGreaterThan(rootA.x + rootA.width);
    expect(rootB.depth).toBeGreaterThanOrEqual(1);
    // Фактическая иерархия не изменилась: твёрдое ребро только A → Child A.
    expect(layout.parentEdges).toEqual([{ source: 'Root A.md', target: 'Child A.md' }]);
    const cards = [...layout.cards.values()];
    for (let i = 0; i < cards.length; i += 1) {
      for (let j = i + 1; j < cards.length; j += 1) {
        const a = cards[i]!;
        const b = cards[j]!;
        const overlap =
          a.x < b.x + b.width &&
          a.x + a.width > b.x &&
          a.y < b.y + b.height &&
          a.y + a.height > b.y;
        expect(overlap, `${a.path} пересекает ${b.path}`).toBe(false);
      }
    }
  });

  it('places a separately rooted wikilink target near the referencing note', () => {
    const layout = layoutGraph(
      [
        note('Root.md', { order: 0 }),
        note('Referencing.md', { parent: 'Root.md', order: 0 }),
        note('Linked Root.md', { order: 1 }),
      ],
      [{ source: 'Referencing.md', target: 'Linked Root.md' }],
    );
    const referencing = layout.cards.get('Referencing.md')!;
    const linked = layout.cards.get('Linked Root.md')!;
    expect(linked.x).toBeGreaterThan(referencing.x + referencing.width);
    expect(Math.abs(linked.y - referencing.y)).toBeLessThan(200);
  });

  it('does not shift unrelated branches when one card is widened', () => {
    const baseNotes = [
      note('Root.md'),
      note('Wide.md', { parent: 'Root.md', order: 0 }),
      note('Sibling.md', { parent: 'Root.md', order: 1 }),
      note('Sibling child.md', { parent: 'Sibling.md', order: 0 }),
      note('Linked.md', { parent: 'Sibling.md', order: 1 }),
    ];
    const before = layoutGraph(baseNotes);
    const widened = baseNotes.map((item) =>
      item.path === 'Wide.md' ? { ...item, expanded: true, width: 520, height: 120 } : item,
    );
    const after = layoutGraph(widened);
    expect(after.cards.get('Sibling.md')!.x).toBe(before.cards.get('Sibling.md')!.x);
    expect(after.cards.get('Sibling child.md')!.x).toBe(before.cards.get('Sibling child.md')!.x);
    expect(after.cards.get('Wide.md')!.width).toBe(520);
  });

  it('returns an empty layout for no notes', () => {
    const layout = layoutGraph([]);
    expect(layout.cards.size).toBe(0);
    expect(layout.bounds).toBeNull();
    expect(layout.hiddenCount).toBe(0);
  });
});
