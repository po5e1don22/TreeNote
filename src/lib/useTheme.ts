import { useCallback, useEffect, useState } from 'react';

import {
  applyTheme,
  nextThemePreference,
  readStoredTheme,
  storeTheme,
  themeLabel,
  type ThemePreference,
} from './theme';

export interface ThemeControls {
  preference: ThemePreference;
  label: string;
  cycle: () => void;
}

/** Текущее предпочтение темы, применение к документу и переключение по кругу. */
export function useTheme(): ThemeControls {
  const [preference, setPreference] = useState<ThemePreference>(() => readStoredTheme());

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

  const cycle = useCallback(() => {
    setPreference((current) => {
      const next = nextThemePreference(current);
      storeTheme(next);
      return next;
    });
  }, []);

  return { preference, label: themeLabel(preference), cycle };
}
