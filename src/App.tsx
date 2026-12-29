import { useEffect, useState } from 'react';
import { GitBranch, Monitor, Moon, Sun } from 'lucide-react';

import { getCoreVersion } from './lib/api';
import type { ThemePreference } from './lib/theme';
import { useTheme } from './lib/useTheme';

function ThemeIcon({ preference }: { preference: ThemePreference }) {
  if (preference === 'light') {
    return <Sun size={16} aria-hidden />;
  }
  if (preference === 'dark') {
    return <Moon size={16} aria-hidden />;
  }
  return <Monitor size={16} aria-hidden />;
}

export function App() {
  const { preference, label, cycle } = useTheme();
  const [coreVersion, setCoreVersion] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getCoreVersion()
      .then((version) => {
        if (!cancelled) {
          setCoreVersion(version);
        }
      })
      .catch(() => {
        // Вне Tauri (например, при открытии в обычном браузере) команда недоступна.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="startup-glow relative flex min-h-screen flex-col overflow-hidden bg-canvas text-ink">
      <header className="relative z-10 flex items-center justify-between px-6 py-4">
        <div className="flex items-center gap-2.5">
          <span className="flex size-8 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <GitBranch size={17} aria-hidden />
          </span>
          <span className="text-[15px] font-semibold tracking-tight">TreeNote</span>
        </div>
        <button
          type="button"
          onClick={cycle}
          title={label}
          aria-label={`Тема: ${label}. Нажмите, чтобы переключить.`}
          className="flex items-center gap-2 rounded-full border border-line bg-panel/70 px-3 py-1.5 text-xs text-muted transition-colors hover:border-accent/50 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <ThemeIcon preference={preference} />
          <span>{label}</span>
        </button>
      </header>

      <main className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 pb-16 text-center">
        <p className="font-mono text-[11px] tracking-[0.22em] text-accent uppercase">
          Локальные заметки
        </p>
        <h1 className="mt-5 max-w-2xl font-serif text-5xl leading-[1.08] tracking-tight sm:text-6xl">
          Заметки, которые видно.
        </h1>
        <p className="mt-5 max-w-xl text-[15px] leading-relaxed text-muted">
          TreeNote хранит заметки обычными Markdown-файлами и показывает их как визуальное дерево
          карточек — с группами, цветом, связями и мгновенным поиском.
        </p>

        <section
          aria-label="Состояние сборки"
          className="mt-10 w-full max-w-md rounded-2xl border border-line bg-panel/80 px-6 py-5 text-left shadow-2xl shadow-black/10 backdrop-blur"
        >
          <div className="flex items-center gap-2 text-sm font-medium">
            <span className="size-2 rounded-full bg-accent" aria-hidden />
            Каркас приложения готов
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-muted">
            Окно открывается, тема переключается, интерфейс и Rust-ядро общаются по IPC.
          </p>
          <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1 border-t border-line pt-3 font-mono text-[11px] text-muted">
            <span>интерфейс v{__APP_VERSION__}</span>
            <span>ядро {coreVersion ? `v${coreVersion}` : '—'}</span>
          </div>
        </section>

        <p className="mt-8 max-w-md text-xs leading-relaxed text-muted">
          <span className="font-medium text-ink">Следующий этап</span> — хранилище и файлы: выбор
          папки, пространства и заметки как обычные Markdown-файлы.
        </p>
      </main>
    </div>
  );
}
