import { useCallback, useEffect, useState } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';

import { ConfirmDialog, type ConfirmRequest } from '../../components/ConfirmDialog';
import { Modal, dangerButtonClass } from '../../components/Modal';
import { api } from '../../lib/api';
import { errorMessage, formatDateTime, trashKindLabel } from '../../lib/format';
import type { RestoreResult, TrashEntrySummary } from '../../lib/types';

interface TrashDialogProps {
  refreshToken: number;
  onClose: () => void;
  onChanged: () => void;
}

/** Корзина: просмотр удалённого, восстановление и очистка. */
export function TrashDialog({ refreshToken, onClose, onChanged }: TrashDialogProps) {
  const [entries, setEntries] = useState<TrashEntrySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);

  const reload = useCallback(async () => {
    try {
      setEntries(await api.listTrash());
      setError(null);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .listTrash()
      .then((list) => {
        if (!cancelled) {
          setEntries(list);
          setError(null);
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  const restore = async (entry: TrashEntrySummary) => {
    setBusyId(entry.id);
    setError(null);
    setNotice(null);
    try {
      const result: RestoreResult = await api.restoreTrash(entry.id);
      setNotice(
        result.spaceName
          ? `Пространство «${result.spaceName}» восстановлено (заметок: ${result.restored})`
          : `Восстановлено заметок: ${result.restored}`,
      );
      onChanged();
      await reload();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <Modal title="Корзина" onClose={onClose} widthClass="max-w-lg">
        <div className="space-y-4">
          {error && (
            <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {error}
            </p>
          )}
          {notice && (
            <p className="rounded-lg border border-accent/30 bg-accent-soft px-3 py-2 text-xs text-accent">
              {notice}
            </p>
          )}

          {loading ? (
            <p className="py-6 text-center text-sm text-muted">Загрузка…</p>
          ) : entries.length === 0 ? (
            <div className="py-8 text-center">
              <Trash2 className="mx-auto text-muted" size={22} aria-hidden />
              <p className="mt-2 text-sm text-muted">Корзина пуста</p>
              <p className="mt-1 text-xs text-muted/80">
                Удалённые заметки и пространства будут появляться здесь.
              </p>
            </div>
          ) : (
            <ul className="max-h-80 space-y-2 overflow-y-auto pr-1">
              {entries.map((entry) => (
                <li
                  key={entry.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-line bg-canvas/60 px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{entry.label}</p>
                    <p className="mt-0.5 text-[11px] text-muted">
                      {trashKindLabel(entry)}
                      {entry.createdAt ? ` · ${formatDateTime(entry.createdAt)}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void restore(entry)}
                    disabled={busyId !== null}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-xs text-muted transition-colors hover:border-accent/50 hover:text-ink disabled:opacity-50"
                  >
                    <RotateCcw size={13} aria-hidden />
                    {busyId === entry.id ? '…' : 'Восстановить'}
                  </button>
                </li>
              ))}
            </ul>
          )}

          {entries.length > 0 && (
            <div className="flex justify-end border-t border-line pt-4">
              <button
                type="button"
                onClick={() =>
                  setConfirm({
                    title: 'Очистить корзину?',
                    message:
                      'Все записи корзины будут удалены безвозвратно. Восстановить их будет нельзя.',
                    confirmLabel: 'Очистить',
                    onConfirm: async () => {
                      await api.emptyTrash();
                      onChanged();
                      await reload();
                    },
                  })
                }
                className={dangerButtonClass}
              >
                Очистить корзину
              </button>
            </div>
          )}
        </div>
      </Modal>
      {confirm && <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />}
    </>
  );
}
