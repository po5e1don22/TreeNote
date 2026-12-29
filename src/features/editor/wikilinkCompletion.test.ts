import { describe, expect, it } from 'vitest';

import { extractWikilinkQuery, filterWikilinkTitles } from './wikilinkCompletion';

describe('extractWikilinkQuery', () => {
  it('detects [[query at the cursor', () => {
    expect(extractWikilinkQuery('См. [[Инст')).toEqual({ query: 'Инст', from: 6 });
    expect(extractWikilinkQuery('![[')).toEqual({ query: '', from: 3 });
    // После вертикальной черты вводится алиас — цель уже завершена.
    expect(extractWikilinkQuery('Текст [[Цель|аль')).toBeNull();
  });

  it('ignores closed links, aliases and non-link text', () => {
    expect(extractWikilinkQuery('[[Готово]]')).toBeNull();
    expect(extractWikilinkQuery('[[Цель|алиас')).toBeNull();
    expect(extractWikilinkQuery('просто текст [')).toBeNull();
  });
});

describe('filterWikilinkTitles', () => {
  it('filters case-insensitively with prefix-first ordering', () => {
    const titles = ['Инструкция', 'Шаги', 'Инструменты', 'шаги по дому', 'Инструкция'];
    expect(filterWikilinkTitles(titles, 'инст')).toEqual(['Инструкция', 'Инструменты']);
    expect(filterWikilinkTitles(titles, 'шаг')).toEqual(['Шаги', 'шаги по дому']);
    expect(filterWikilinkTitles(titles, '')).toHaveLength(4);
  });
});
