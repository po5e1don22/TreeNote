import { describe, expect, it } from 'vitest';

import { extendMarkdownPrefix, initialMarkdownPrefix, markdownPrefixText } from './markdownChunks';

describe('markdownChunks', () => {
  it('renders only the first chunk of a long note', () => {
    const source = Array.from({ length: 120 }, (_, index) => `Строка ${index}`).join('\n');
    const prefix = initialMarkdownPrefix(source);
    expect(prefix.done).toBe(false);
    expect(prefix.endLine).toBeLessThan(60);
    expect(prefix.text.split('\n').length).toBe(prefix.endLine);
  });

  it('extends chunks until the note is fully loaded', () => {
    const source = Array.from({ length: 200 }, (_, index) => `Строка ${index}`).join('\n');
    let current = initialMarkdownPrefix(source);
    let guard = 0;
    while (!current.done && guard < 20) {
      current = extendMarkdownPrefix(source, current.endLine);
      guard += 1;
    }
    expect(current.done).toBe(true);
    expect(current.text).toBe(source);
  });

  it('does not split fenced code blocks or callout lines at a chunk boundary', () => {
    const source = [
      ...Array.from({ length: 28 }, (_, index) => `- пункт ${index}`),
      '',
      '```js',
      ...Array.from({ length: 20 }, (_, index) => `const v${index} = ${index};`),
      '```',
      '',
      'Хвост заметки',
    ].join('\n');
    const prefix = initialMarkdownPrefix(source);
    const fences = prefix.text.split('\n').filter((line) => line.startsWith('```'));
    expect(fences.length % 2).toBe(0);
    expect(markdownPrefixText(source, prefix.endLine)).toBe(prefix.text);
  });
});
