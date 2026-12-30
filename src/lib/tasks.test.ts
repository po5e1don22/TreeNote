import { describe, expect, it } from 'vitest';

import { taskMarkers, toggleTaskAtIndex, toggleTaskAtLine } from './tasks';

const sample = [
  '- [ ] верхняя',
  '  - [ ] вложенная',
  '',
  '> [!todo] Дела',
  '> - [x] в цитате',
  '> - [ ] ещё',
  '',
  '```md',
  '- [ ] в коде не трогаем',
  '```',
].join('\n');

describe('tasks', () => {
  it('finds tasks in nested lists and callouts but skips code fences', () => {
    const markers = taskMarkers(sample);
    expect(markers.map((marker) => marker.line)).toEqual([1, 2, 5, 6]);
    expect(markers.map((marker) => marker.checked)).toEqual([false, false, true, false]);
  });

  it('toggles the exact task by index without touching siblings', () => {
    const toggled = toggleTaskAtIndex(sample, 2);
    expect(toggled.changed).toBe(true);
    expect(toggled.text.split('\n')[4]).toBe('> - [ ] в цитате');
    expect(toggled.text.split('\n')[0]).toBe('- [ ] верхняя');
    expect(toggled.text.split('\n')[1]).toBe('  - [ ] вложенная');
  });

  it('toggles the exact task by source line including callouts', () => {
    const toggled = toggleTaskAtLine(sample, 6);
    expect(toggled.changed).toBe(true);
    expect(toggled.text.split('\n')[5]).toBe('> - [x] ещё');
    expect(toggled.text.split('\n')[4]).toBe('> - [x] в цитате');
  });

  it('returns unchanged content for a non-task line', () => {
    expect(toggleTaskAtLine(sample, 3)).toMatchObject({ changed: false, text: sample });
  });
});
