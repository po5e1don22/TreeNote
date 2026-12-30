import { describe, expect, it } from 'vitest';

import { findAdjacentCard } from './navigation';

const cards = new Map([
  ['root', { x: 0, y: 100, width: 200, height: 80 }],
  ['child1', { x: 300, y: 0, width: 200, height: 80 }],
  ['child2', { x: 300, y: 200, width: 200, height: 80 }],
  ['grandchild', { x: 600, y: 0, width: 200, height: 80 }],
]);

describe('findAdjacentCard', () => {
  it('selects the top-left root when nothing is selected', () => {
    expect(findAdjacentCard(cards, null, 'right')).toBe('root');
  });

  it('moves right to the nearest child and left back to the parent', () => {
    expect(findAdjacentCard(cards, 'root', 'right')).toBe('child1');
    expect(findAdjacentCard(cards, 'child1', 'left')).toBe('root');
    expect(findAdjacentCard(cards, 'grandchild', 'left')).toBe('child1');
  });

  it('moves vertically between siblings', () => {
    expect(findAdjacentCard(cards, 'child1', 'down')).toBe('child2');
    expect(findAdjacentCard(cards, 'child2', 'up')).toBe('child1');
  });

  it('returns null when there is no card in that direction', () => {
    expect(findAdjacentCard(cards, 'grandchild', 'right')).toBeNull();
    expect(findAdjacentCard(cards, 'root', 'left')).toBeNull();
    expect(findAdjacentCard(new Map(), null, 'down')).toBeNull();
  });
});
