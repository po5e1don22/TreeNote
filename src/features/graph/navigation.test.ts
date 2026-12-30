import { describe, expect, it } from 'vitest';

import { findAdjacentCard, type NavigationNote, type NavigationRect } from './navigation';

const notes: NavigationNote[] = [
  { path: 'root', parent: null, order: 0 },
  { path: 'child1', parent: 'root', order: 0 },
  { path: 'child2', parent: 'root', order: 1 },
  { path: 'grandchild', parent: 'child1', order: 0 },
  { path: 'leaf', parent: 'child2', order: 0 },
];

const cards = new Map<string, NavigationRect>([
  ['root', { x: 0, y: 150, width: 200, height: 80 }],
  ['child1', { x: 300, y: 0, width: 200, height: 80 }],
  ['child2', { x: 300, y: 300, width: 200, height: 80 }],
  ['grandchild', { x: 600, y: 0, width: 200, height: 80 }],
  ['leaf', { x: 600, y: 300, width: 200, height: 80 }],
]);

describe('findAdjacentCard', () => {
  it('selects the root when nothing is selected', () => {
    expect(findAdjacentCard(cards, notes, null, 'right')).toBe('root');
  });

  it('moves left to the parent and right to a child', () => {
    expect(findAdjacentCard(cards, notes, 'grandchild', 'left')).toBe('child1');
    expect(findAdjacentCard(cards, notes, 'child1', 'left')).toBe('root');
    expect(findAdjacentCard(cards, notes, 'root', 'right')).toBe('child1');
  });

  it('moves to the nearest card on the right from a leaf', () => {
    expect(findAdjacentCard(cards, notes, 'child2', 'right')).toBe('leaf');
  });

  it('moves vertically between siblings by order', () => {
    expect(findAdjacentCard(cards, notes, 'child1', 'down')).toBe('child2');
    expect(findAdjacentCard(cards, notes, 'child2', 'up')).toBe('child1');
    expect(findAdjacentCard(cards, notes, 'child2', 'down')).toBeNull();
  });

  it('returns null when there is no move in that direction', () => {
    expect(findAdjacentCard(cards, notes, 'root', 'left')).toBeNull();
    expect(findAdjacentCard(cards, notes, 'grandchild', 'right')).toBeNull();
    expect(findAdjacentCard(new Map(), notes, null, 'down')).toBeNull();
  });
});
