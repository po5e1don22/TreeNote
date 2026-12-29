import { useEffect, useState } from 'react';
import { FolderOpen, GitBranch, Plus } from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';

import { primaryButtonClass, secondaryButtonClass } from '../../components/Modal';
import { ThemeToggle } from '../../components/ThemeToggle';
import { api } from '../../lib/api';
import { errorMessage } from '../../lib/format';
import type { RecentVault } from '../../lib/types';

interface OnboardingScreenProps {
  recent: RecentVault[];
  onOpen: (path: string) => Promise<void>;
}

/** Первый запуск: выбор папки хранилища или открытие недавнего. */
export function OnboardingScreen({ recent, onOpen }: OnboardingScreenProps) {
  const [suggestedPath, setSuggestedPath] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .suggestedVaultPath()
      .then((path) => {
        if (!cancelled) {
          setSuggestedPath(path);
        }
      })
      .catch(() => {
        // путь — только подсказка; без него работает выбор папки вручную
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const openPath = async (path: string) => {
    setBusy(path);
    setError(null);
    try {
      await onOpen(path);
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(null);
    }
  };

  const pickFolder = async () => {
    setError(null);
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: 'Выберите папку хранилища',
      });
      if (typeof selected === 'string') {
        await openPath(selected);
      }
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  return (
    <div className="startup-glow relative flex min-h-screen flex-col overflow-hidden bg-canvas text-ink">
      <header className="relative z-10 flex items-center justify-between px-6 py-4">
        <div className="flex items-center gap-2.5">
          <span className="flex size-8 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <GitBranch size={17} aria-hidden />
          </span>
          <span className="text-[15px] font-semibold tracking-tight">TreeNote</span>
        </div>
        <ThemeToggle />
      </header>

      <main className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 pb-16">
        <div className="w-full max-w-xl text-center">
          <p className="font-mono text-[11px] tracking-[0.22em] text-accent uppercase">Хранилище</p>
          <h1 className="mt-5 font-serif text-4xl leading-tight tracking-tight sm:text-5xl">
            Начнём с папки для заметок.
          </h1>
          <p className="mx-auto mt-4 max-w-lg text-[15px] leading-relaxed text-muted">
            TreeNote хранит каждую заметку обычным Markdown-файлом. Выберите папку — она станет
            вашим хранилищем, а заметки в ней можно будет открыть любым редактором.
          </p>

          <div className="mt-8 flex flex-col items-center gap-3">
            <button
              type="button"
              onClick={pickFolder}
              disabled={busy !== null}
              className={`${primaryButtonClass} inline-flex items-center gap-2 px-4 py-2.5`}
            >
              <FolderOpen size={16} aria-hidden />
              {busy ? 'Открываем…' : 'Выбрать папку…'}
            </button>
            {suggestedPath && (
              <button
                type="button"
                onClick={() => void openPath(suggestedPath)}
                disabled={busy !== null}
                className={`${secondaryButtonClass} inline-flex items-center gap-2`}
                title={suggestedPath}
              >
                <Plus size={15} aria-hidden />
                Создать в {suggestedPath}
              </button>
            )}
          </div>

          {error && (
            <p className="mt-4 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-300">
              {error}
            </p>
          )}

          {recent.length > 0 && (
            <section className="mt-10 text-left">
              <h2 className="px-1 text-[11px] font-medium tracking-[0.16em] text-muted uppercase">
                Недавние хранилища
              </h2>
              <div className="mt-2 overflow-hidden rounded-2xl border border-line bg-panel/70">
                {recent.map((vault) => (
                  <button
                    key={vault.path}
                    type="button"
                    disabled={!vault.exists || busy !== null}
                    onClick={() => void openPath(vault.path)}
                    className="flex w-full items-center justify-between gap-4 border-b border-line px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-line/30 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{vault.name}</span>
                      <span className="block truncate font-mono text-[11px] text-muted">
                        {vault.path}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-muted">
                      {vault.exists ? 'Открыть' : 'Папка не найдена'}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
