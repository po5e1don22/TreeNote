import { describe, expect, it } from 'vitest';

import {
  addFrontmatterProperty,
  parseFrontmatter,
  removeFrontmatter,
  removeFrontmatterProperty,
  setFrontmatterProperty,
} from './frontmatter';

describe('frontmatter', () => {
  it('parses scalars, inline and block lists', () => {
    const info = parseFrontmatter(
      '---\ntitle: Заметка\ntags: [работа, идеи]\naliases:\n  - Псевдоним\n  - Alias\ndate: 2026-12-30\ncount: 3\n---\nТело',
    );
    expect(info.present).toBe(true);
    expect(info.entries.map((entry) => entry.key)).toEqual([
      'title',
      'tags',
      'aliases',
      'date',
      'count',
    ]);
    expect(info.entries[1]).toMatchObject({ kind: 'tags', values: ['работа', 'идеи'] });
    expect(info.entries[2]).toMatchObject({ kind: 'aliases', values: ['Псевдоним', 'Alias'] });
    expect(info.entries[3]?.kind).toBe('date');
    expect(info.entries[4]?.kind).toBe('number');
  });

  it('returns empty info when frontmatter is absent', () => {
    const info = parseFrontmatter('# Заголовок\n---\nТекст');
    expect(info.present).toBe(false);
    expect(info.entries).toEqual([]);
  });

  it('updates, adds and removes properties while keeping other lines', () => {
    const original = '---\ntitle: Старое\n# комментарий\ncustom: keep\n---\nТело';
    const updated = setFrontmatterProperty(original, 'title', ['Новое'], 'text');
    expect(updated).toContain('title: Новое');
    expect(updated).toContain('# комментарий');
    expect(updated).toContain('custom: keep');

    const added = addFrontmatterProperty(updated, 'tags', ['a', 'b'], 'tags');
    expect(added).toContain('tags: ["a", "b"]');
    expect(parseFrontmatter(added).entries.find((e) => e.key === 'tags')?.values).toEqual([
      'a',
      'b',
    ]);

    const removed = removeFrontmatterProperty(added, 'custom');
    expect(removed).not.toContain('custom: keep');
    expect(removed).toContain('title: Новое');

    const created = addFrontmatterProperty('# Заметка', 'tags', ['тег'], 'tags');
    expect(created.startsWith('---\ntags: ["тег"]\n---\n')).toBe(true);
  });

  it('removes the whole frontmatter block and keeps body', () => {
    const content = '---\ntags: [a]\n---\n\n# Заголовок\nТекст';
    expect(removeFrontmatter(content)).toBe('# Заголовок\nТекст');
    expect(removeFrontmatter('# Без свойств')).toBe('# Без свойств');
  });
});
