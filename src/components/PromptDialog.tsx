import { useState, type FormEvent } from 'react';

import { errorMessage } from '../lib/format';
import { Modal, primaryButtonClass, secondaryButtonClass } from './Modal';

export interface PromptRequest {
  title: string;
  label: string;
  initialValue?: string;
  submitLabel?: string;
  onSubmit: (value: string) => Promise<void>;
}

interface PromptDialogProps {
  request: PromptRequest;
  onClose: () => void;
}

/** Диалог ввода одной строки (название пространства, заметки и т. п.). */
export function PromptDialog({ request, onClose }: PromptDialogProps) {
  const [value, setValue] = useState(request.initialValue ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) {
      setError('Введите название');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await request.onSubmit(trimmed);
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
      <form onSubmit={submit} className="space-y-4">
        <label className="block space-y-1.5">
          <span className="text-xs text-muted">{request.label}</span>
          <input
            autoFocus
            value={value}
            disabled={busy}
            onChange={(event) => setValue(event.target.value)}
            onFocus={(event) => event.target.select()}
            className="w-full rounded-xl border border-line bg-canvas px-3 py-2 text-sm outline-none focus:border-accent/70"
          />
        </label>
        {error && <p className="text-xs text-red-400">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={close} disabled={busy} className={secondaryButtonClass}>
            Отмена
          </button>
          <button type="submit" disabled={busy} className={primaryButtonClass}>
            {busy ? '…' : (request.submitLabel ?? 'Готово')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
