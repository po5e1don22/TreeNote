import { describe, expect, it } from 'vitest';

import { applyFormatToText, matchFormatShortcut, wrapSelection } from './formatting';

describe('wrapSelection', () => {
  it('wraps a selection and can unwrap it back', () => {
    const doc = 'Привет мир';
    const wrapped = wrapSelection(doc, 7, 10, '**');
    expect(wrapped.text).toBe('Привет **мир**');
    expect(wrapped.text.slice(wrapped.from, wrapped.to)).toBe('мир');
    const unwrapped = wrapSelection(wrapped.text, wrapped.from, wrapped.to, '**');
    expect(unwrapped.text).toBe(doc);
  });

  it('inserts an empty pair and puts the cursor inside', () => {
    const result = wrapSelection('abc', 3, 3, '*');
    expect(result.text).toBe('abc**');
    expect(result.from).toBe(4);
    expect(result.to).toBe(4);
  });
});

describe('applyFormatToText', () => {
  it('sets and removes headings', () => {
    const heading = applyFormatToText('Заголовок', 0, 0, 'heading-2');
    expect(heading.text).toBe('## Заголовок');
    const again = applyFormatToText(heading.text, 3, 3, 'heading-2');
    expect(again.text).toBe('Заголовок');
    const changed = applyFormatToText('## Старый', 3, 3, 'heading-1');
    expect(changed.text).toBe('# Старый');
  });

  it('toggles lists, quotes and tasks per line', () => {
    const two = 'один\nдва';
    expect(applyFormatToText(two, 0, two.length, 'bullet-list').text).toBe('- один\n- два');
    const listed = '- один\n- два';
    expect(applyFormatToText(listed, 0, listed.length, 'bullet-list').text).toBe('один\nдва');
    expect(applyFormatToText(two, 0, two.length, 'task-list').text).toBe('- [ ] один\n- [ ] два');
    expect(applyFormatToText('цитата', 0, 6, 'quote').text).toBe('> цитата');
    expect(applyFormatToText('пункт', 0, 5, 'ordered-list').text).toBe('1. пункт');
  });

  it('wraps and unwraps code blocks', () => {
    const fenced = applyFormatToText('let x = 1;', 0, 10, 'code-block');
    expect(fenced.text).toBe('```\nlet x = 1;\n```');
    const unfenced = applyFormatToText(fenced.text, fenced.from, fenced.to, 'code-block');
    expect(unfenced.text).toBe('let x = 1;');
  });
});

describe('new markdown toolbar actions', () => {
  it('wraps highlight, links, wikilinks and formulas', () => {
    const text = 'слово';
    expect(applyFormatToText(text, 0, text.length, 'highlight').text).toBe('==слово==');
    expect(applyFormatToText(text, 0, text.length, 'math-inline').text).toBe('$слово$');
    const link = applyFormatToText(text, 0, text.length, 'link');
    expect(link.text).toBe('[слово](url)');
    expect(link.text.slice(link.from, link.to)).toBe('url');
    const wiki = applyFormatToText(text, 0, text.length, 'wikilink');
    expect(wiki.text).toBe('[[слово]]');
  });

  it('inserts callout, table, divider, mermaid and footnote', () => {
    expect(applyFormatToText('', 0, 0, 'callout').text).toBe('> [!note] Заголовок\n> Текст');
    expect(applyFormatToText('', 0, 0, 'table').text).toBe(
      '| Столбец 1 | Столбец 2 |\n| --- | --- |\n|  |  |',
    );
    expect(applyFormatToText('', 0, 0, 'divider').text).toBe('---');
    expect(applyFormatToText('', 0, 0, 'math-block').text).toBe('$$\n\n$$');
    expect(applyFormatToText('', 0, 0, 'mermaid').text).toContain('```mermaid\ngraph TD');
    const note = applyFormatToText('Текст', 5, 5, 'footnote');
    expect(note.text).toContain('Текст[^1]');
    expect(note.text).toContain('[^1]: ');
  });
});

describe('matchFormatShortcut', () => {
  const base = { ctrlKey: true, metaKey: false, shiftKey: false, altKey: false };
  it('maps formatting shortcuts by physical key code', () => {
    expect(matchFormatShortcut({ ...base, code: 'KeyB' })).toBe('bold');
    expect(matchFormatShortcut({ ...base, code: 'KeyI' })).toBe('italic');
    expect(matchFormatShortcut({ ...base, code: 'KeyX', shiftKey: true })).toBe('strike');
    expect(matchFormatShortcut({ ...base, code: 'Digit8', shiftKey: true })).toBe('bullet-list');
    expect(matchFormatShortcut({ ...base, code: 'Digit7', shiftKey: true })).toBe('ordered-list');
    expect(matchFormatShortcut({ ...base, code: 'Digit9', shiftKey: true })).toBe('task-list');
    expect(matchFormatShortcut({ ...base, code: 'Digit2', altKey: true })).toBe('heading-2');
    expect(matchFormatShortcut({ ...base, code: 'KeyE' })).toBeNull();
    expect(matchFormatShortcut({ ...base, ctrlKey: false, code: 'KeyB' })).toBeNull();
  });
});
