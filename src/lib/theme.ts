export type ThemePreference = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';

export const THEME_STORAGE_KEY = 'treenote.theme';

const ORDER: readonly ThemePreference[] = ['dark', 'light', 'system'];

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'dark' || value === 'light' || value === 'system';
}

/** Какую тему показать при заданном предпочтении и системной настройке. */
export function resolveTheme(preference: ThemePreference, prefersDark: boolean): ResolvedTheme {
  if (preference === 'system') {
    return prefersDark ? 'dark' : 'light';
  }
  return preference;
}

/** Следующее предпочтение по кругу: тёмная → светлая → как в системе. */
export function nextThemePreference(preference: ThemePreference): ThemePreference {
  const index = ORDER.indexOf(preference);
  return ORDER[(index + 1) % ORDER.length] ?? 'dark';
}

export function themeLabel(preference: ThemePreference): string {
  switch (preference) {
    case 'dark':
      return 'Тёмная тема';
    case 'light':
      return 'Светлая тема';
    case 'system':
      return 'Как в системе';
  }
}

type StorageReader = Pick<Storage, 'getItem'>;
type StorageWriter = Pick<Storage, 'setItem'>;

export function readStoredTheme(storage: StorageReader = localStorage): ThemePreference {
  try {
    const value = storage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(value) ? value : 'dark';
  } catch {
    return 'dark';
  }
}

export function storeTheme(
  preference: ThemePreference,
  storage: StorageWriter = localStorage,
): void {
  try {
    storage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Хранилище может быть недоступно — тема просто не запомнится.
  }
}

export function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** Применяет тему к документу и возвращает фактически выбранную. */
export function applyTheme(
  preference: ThemePreference,
  prefersDark: boolean = systemPrefersDark(),
): ResolvedTheme {
  const resolved = resolveTheme(preference, prefersDark);
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
  }
  return resolved;
}

type ThemeListener = () => void;
const themeListeners = new Set<ThemeListener>();
let currentPreference: ThemePreference | null = null;

/** Текущее сохранённое предпочтение темы (общее для всех компонентов). */
export function getThemePreference(): ThemePreference {
  if (currentPreference === null) {
    currentPreference = readStoredTheme();
  }
  return currentPreference;
}

export function setThemePreference(preference: ThemePreference): void {
  currentPreference = preference;
  storeTheme(preference);
  for (const listener of themeListeners) {
    listener();
  }
}

export function subscribeTheme(listener: ThemeListener): () => void {
  themeListeners.add(listener);
  return () => {
    themeListeners.delete(listener);
  };
}

export function applyStoredTheme(): ThemePreference {
  const preference = readStoredTheme();
  currentPreference = preference;
  applyTheme(preference);
  return preference;
}
