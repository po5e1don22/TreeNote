import { useState } from 'react';

import { errorMessage } from '../lib/format';
import { Modal, dangerButtonClass, secondaryButtonClass } from './Modal';

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => Promise<void>;
}

interface ConfirmDialogProps {
  request: ConfirmRequest;
  onClose: () => void;
}

/** Диалог подтверждения действия. */
export function ConfirmDialog({ request, onClose }: ConfirmDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await request.onConfirm();
      onClose();
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  };

  const close = () => {
    if (!busy) {
      onClose();
    }
  };

  return (
    <Modal title={request.title} onClose={close}>
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-muted">{request.message}</p>
        {error && <p className="text-xs text-red-400">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={close} disabled={busy} className={secondaryButtonClass}>
            Отмена
          </button>
          <button type="button" onClick={confirm} disabled={busy} className={dangerButtonClass}>
            {busy ? '…' : (request.confirmLabel ?? 'Удалить')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
