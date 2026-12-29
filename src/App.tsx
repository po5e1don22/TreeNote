import { useCallback, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { GitBranch } from 'lucide-react';

import { OnboardingScreen } from './features/onboarding/OnboardingScreen';
import { WorkspaceScreen } from './features/workspace/WorkspaceScreen';
import { api } from './lib/api';
import { errorMessage } from './lib/format';
import type { SyncReport, VaultStatus } from './lib/types';

/** Корневой компонент: выбор между экраном хранилища и рабочим пространством. */
export function App() {
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .vaultStatus()
      .then((next) => {
        if (!cancelled) {
          setStatus(next);
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setFatal(errorMessage(caught));
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // События наблюдателя за файлами: рабочее пространство обновляет данные.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    listen<SyncReport>('vault-changed', () => {
      setRefreshToken((token) => token + 1);
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // вне Tauri (например, в обычном браузере) событий нет
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const openVault = useCallback(async (path: string) => {
    await api.openVault(path);
    const next = await api.vaultStatus();
    setStatus(next);
    setRefreshToken((token) => token + 1);
  }, []);

  if (fatal) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas px-6 text-center text-ink">
        <div>
          <p className="text-sm font-medium">Не удалось запустить TreeNote</p>
          <p className="mt-2 max-w-md text-sm text-muted">{fatal}</p>
        </div>
      </div>
    );
  }

  if (!status) {
    return (
      <div className="startup-glow relative flex min-h-screen flex-col items-center justify-center bg-canvas text-ink">
        <span className="relative z-10 flex size-10 items-center justify-center rounded-xl bg-accent-soft text-accent">
          <GitBranch size={20} aria-hidden />
        </span>
        <p className="relative z-10 mt-4 text-sm text-muted">Открываем TreeNote…</p>
      </div>
    );
  }

  if (!status.vault) {
    return <OnboardingScreen recent={status.recent} onOpen={openVault} />;
  }

  return (
    <WorkspaceScreen
      key={status.vault.id}
      vault={status.vault}
      recent={status.recent}
      refreshToken={refreshToken}
      onSwitchVault={openVault}
    />
  );
}
