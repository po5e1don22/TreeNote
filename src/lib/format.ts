import type { TrashEntrySummary } from './types';

/** Сообщение об ошибке из любого значения (строки ядра приходят как есть). */
export function errorMessage(error: unknown): string {
  if (typeof error === 'string') {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return 'Неизвестная ошибка';
}

const dateTimeFormat = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

export function formatDateTime(ms: number): string {
  if (!ms) {
    return '';
  }
  return dateTimeFormat.format(new Date(ms));
}

/** Подпись записи корзины: «Заметка», «Пространство» и количество. */
export function trashKindLabel(entry: TrashEntrySummary): string {
  if (entry.kind === 'space') {
    return entry.count > 0 ? `Пространство · ${entry.count} заметок` : 'Пространство';
  }
  if (entry.count > 1) {
    return `Заметки · ${entry.count}`;
  }
  return 'Заметка';
}
