import { describe, expect, it } from 'vitest';

import { findFreeSpotNear } from './wikilinkPlacement';

const anchor = { x: 0, y: 0, width: 252, height: 74 };
const size = { width: 252, height: 74 };

describe('findFreeSpotNear', () => {
  it('places a new card immediately next to the source card', () => {
    const spot = findFreeSpotNear(anchor, size, [anchor]);
    expect(spot).toEqual({ x: 0, y: 74 + 26 });
  });

  it('avoids occupied positions and stays nearby', () => {
    const obstacles = [
      anchor,
      { x: 0, y: 100, width: 252, height: 74 },
      { x: 344, y: 0, width: 252, height: 74 },
    ];
    const spot = findFreeSpotNear(anchor, size, obstacles);
    expect(
      obstacles.some((o) => {
        const overlap =
          spot.x < o.x + o.width &&
          spot.x + size.width > o.x &&
          spot.y < o.y + o.height &&
          spot.y + size.height > o.y;
        return overlap;
      }),
    ).toBe(false);
    expect(Math.hypot(spot.x - anchor.x, spot.y - anchor.y)).toBeLessThan(800);
  });
});
