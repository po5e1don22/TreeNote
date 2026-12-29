import { useCallback, useEffect, useSyncExternalStore } from 'react';

import {
  applyTheme,
  getThemePreference,
  nextThemePreference,
  setThemePreference,
  subscribeTheme,
  themeLabel,
  type ThemePreference,
} from './theme';

export interface ThemeControls {
  preference: ThemePreference;
  label: string;
  setPreference: (preference: ThemePreference) => void;
  cycle: () => void;
}

/** Текущее предпочтение темы (общий внешний store), применение и переключение. */
export function useTheme(): ThemeControls {
  const preference = useSyncExternalStore<ThemePreference>(
    subscribeTheme,
    getThemePreference,
    () => 'dark',
  );

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => applyTheme(preference, media.matches);
    apply();
    if (preference !== 'system') {
      return undefined;
    }
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [preference]);

  const setPreference = useCallback((next: ThemePreference) => {
    setThemePreference(next);
  }, []);

  const cycle = useCallback(() => {
    setThemePreference(nextThemePreference(getThemePreference()));
  }, []);

  return { preference, label: themeLabel(preference), setPreference, cycle };
}
