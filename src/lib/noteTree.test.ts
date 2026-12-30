import { describe, expect, it } from 'vitest';

import { orderNotesForDisplay } from './noteTree';
import type { NoteSummary } from './types';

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

describe('orderNotesForDisplay', () => {
  it('walks the tree depth-first and respects sibling order', () => {
    const notes = [
      note('Ребёнок 2.md', 'Родитель.md', 1),
      note('Родитель.md', null, 0),
      note('Ребёнок 1.md', 'Родитель.md', 0),
      note('Второй корень.md', null, 1),
    ];
    const ordered = orderNotesForDisplay(notes);
    expect(ordered.map((entry) => [entry.note.path, entry.depth])).toEqual([
      ['Родитель.md', 0],
      ['Ребёнок 1.md', 1],
      ['Ребёнок 2.md', 1],
      ['Второй корень.md', 0],
    ]);
  });

  it('treats notes with a missing parent as roots', () => {
    const notes = [note('Сирота.md', 'Пропавший.md', 5), note('Корень.md', null, 0)];
    const ordered = orderNotesForDisplay(notes);
    expect(ordered.map((entry) => [entry.note.path, entry.depth])).toEqual([
      ['Корень.md', 0],
      ['Сирота.md', 0],
    ]);
  });

  it('handles cycles without hanging and outputs every note once', () => {
    const notes = [note('A.md', 'B.md'), note('B.md', 'A.md'), note('C.md', null, 1)];
    const ordered = orderNotesForDisplay(notes);
    expect(ordered).toHaveLength(3);
    expect(new Set(ordered.map((entry) => entry.note.path))).toEqual(
      new Set(['A.md', 'B.md', 'C.md']),
    );
  });

  it('sorts equal order values by title', () => {
    const notes = [note('Яблоко.md', null, 0), note('Арбуз.md', null, 0)];
    expect(orderNotesForDisplay(notes).map((entry) => entry.note.path)).toEqual([
      'Арбуз.md',
      'Яблоко.md',
    ]);
  });
});
