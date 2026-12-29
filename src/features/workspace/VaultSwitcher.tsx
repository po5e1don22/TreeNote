import { useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';

import { Modal, secondaryButtonClass } from '../../components/Modal';
import { errorMessage } from '../../lib/format';
import type { RecentVault, VaultInfo } from '../../lib/types';

interface VaultSwitcherProps {
  current: VaultInfo;
  recent: RecentVault[];
  onClose: () => void;
  onOpen: (path: string) => Promise<void>;
}

/** Переключение между хранилищами или открытие другой папки. */
export function VaultSwitcher({ current, recent, onClose, onOpen }: VaultSwitcherProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    <Modal title="Хранилища" onClose={() => busy === null && onClose()} widthClass="max-w-lg">
      <div className="space-y-4">
        <ul className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
          {recent.map((vault) => {
            const isCurrent = vault.path === current.path;
            return (
              <li key={vault.path}>
                <button
                  type="button"
                  disabled={!vault.exists || busy !== null || isCurrent}
                  onClick={() => void openPath(vault.path)}
                  className="flex w-full items-center justify-between gap-3 rounded-xl border border-line bg-canvas/60 px-3 py-2.5 text-left transition-colors hover:border-accent/40 disabled:cursor-default disabled:hover:border-line"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{vault.name}</span>
                    <span className="block truncate font-mono text-[11px] text-muted">
                      {vault.path}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs text-muted">
                    {isCurrent ? 'Открыто' : vault.exists ? 'Открыть' : 'Не найдено'}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>

        {error && (
          <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {error}
          </p>
        )}

        <div className="flex justify-end border-t border-line pt-4">
          <button
            type="button"
            onClick={pickFolder}
            disabled={busy !== null}
            className={`${secondaryButtonClass} inline-flex items-center gap-2`}
          >
            <FolderOpen size={15} aria-hidden />
            {busy ? 'Открываем…' : 'Открыть другую папку…'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
