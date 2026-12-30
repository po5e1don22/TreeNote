import { describe, expect, it } from 'vitest';

import { findNoteByWikilink, isWikilinkResolved } from './wikilinks';

const notes = [
  { path: 'Идеи.md', title: 'Идеи' },
  { path: 'Мои планы.md', title: 'Мои планы' },
];

describe('wikilinks', () => {
  it('resolves titles by exact match ignoring case, then by substring', () => {
    expect(findNoteByWikilink(notes, 'идеи')?.path).toBe('Идеи.md');
    expect(findNoteByWikilink(notes, 'Идеи.md')?.path).toBe('Идеи.md');
    expect(findNoteByWikilink(notes, 'план')?.path).toBe('Мои планы.md');
    expect(findNoteByWikilink(notes, 'Нет такой')).toBeUndefined();
  });

  it('reports unresolved links for dimmed styling', () => {
    expect(isWikilinkResolved(['Идеи', 'Мои планы'], 'Идеи')).toBe(true);
    expect(isWikilinkResolved(['Идеи', 'Мои планы'], 'Новая')).toBe(false);
    expect(isWikilinkResolved(['Идеи'], '')).toBe(false);
  });
});
