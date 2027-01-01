import { describe, expect, it } from 'vitest';

import type { NoteSummary } from '../../lib/types';
import { planStructuralMove } from './structure';

function note(path: string, parent: string | null = null, order = 0): NoteSummary {
  return {
    path,
    title: path.replace(/\.md$/, ''),
    parent,
    order,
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
  };
}

const notes = [
  note('A.md', null, 0),
  note('B.md', null, 1),
  note('A1.md', 'A.md', 0),
  note('A2.md', 'A.md', 1),
  note('A1x.md', 'A1.md', 0),
];

describe('planStructuralMove', () => {
  it('makes a card a last child on center drop and root on background drop', () => {
    expect(planStructuralMove(notes, 'B.md', { kind: 'child', target: 'A1.md' })).toEqual({
      newParent: 'A1.md',
      index: null,
    });
    expect(planStructuralMove(notes, 'A1x.md', { kind: 'root', target: null })).toEqual({
      newParent: null,
      index: null,
    });
  });

  it('computes before/after index among siblings excluding the moving card', () => {
    expect(planStructuralMove(notes, 'A1.md', { kind: 'after', target: 'A2.md' })).toEqual({
      newParent: 'A.md',
      index: 1,
    });
    expect(planStructuralMove(notes, 'A1.md', { kind: 'after', target: 'A1.md' })).toBeNull();
    expect(planStructuralMove(notes, 'B.md', { kind: 'before', target: 'A2.md' })).toEqual({
      newParent: 'A.md',
      index: 1,
    });
  });

  it('forbids dropping a card into its own subtree', () => {
    expect(planStructuralMove(notes, 'A.md', { kind: 'child', target: 'A1x.md' })).toBeNull();
    expect(planStructuralMove(notes, 'A.md', { kind: 'after', target: 'A1.md' })).toBeNull();
    expect(planStructuralMove(notes, 'A.md', { kind: 'invalid', target: 'A1.md' })).toBeNull();
  });
});
