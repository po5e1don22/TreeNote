import { describe, expect, it } from 'vitest';

import {
  THEME_STORAGE_KEY,
  isThemePreference,
  nextThemePreference,
  readStoredTheme,
  resolveTheme,
  storeTheme,
  themeLabel,
} from './theme';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    dump: () => Object.fromEntries(data),
  };
}

describe('theme', () => {
  it('resolves explicit and system preferences', () => {
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });

  it('cycles dark → light → system → dark', () => {
    expect(nextThemePreference('dark')).toBe('light');
    expect(nextThemePreference('light')).toBe('system');
    expect(nextThemePreference('system')).toBe('dark');
  });

  it('reads defaults and round-trips stored preferences', () => {
    const storage = memoryStorage();
    expect(readStoredTheme(storage)).toBe('dark');

    storeTheme('light', storage);
    expect(storage.dump()).toEqual({ [THEME_STORAGE_KEY]: 'light' });
    expect(readStoredTheme(storage)).toBe('light');
  });

  it('ignores unknown stored values and validates preferences', () => {
    const storage = memoryStorage({ [THEME_STORAGE_KEY]: 'neon' });
    expect(readStoredTheme(storage)).toBe('dark');
    expect(isThemePreference('neon')).toBe(false);
    expect(isThemePreference('system')).toBe(true);
  });

  it('returns a human-readable Russian label for every preference', () => {
    expect(themeLabel('dark')).toBe('Тёмная тема');
    expect(themeLabel('light')).toBe('Светлая тема');
    expect(themeLabel('system')).toBe('Как в системе');
  });
});
