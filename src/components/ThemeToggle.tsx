import { Monitor, Moon, Sun } from 'lucide-react';

import { useTheme } from '../lib/useTheme';

/** Кнопка переключения темы по кругу: тёмная → светлая → как в системе. */
export function ThemeToggle() {
  const { preference, label, cycle } = useTheme();
  const Icon = preference === 'light' ? Sun : preference === 'dark' ? Moon : Monitor;
  return (
    <button
      type="button"
      onClick={cycle}
      title={label}
      aria-label={`Тема: ${label}. Нажмите, чтобы переключить.`}
      className="flex size-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-line/50 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <Icon size={16} aria-hidden />
    </button>
  );
}
