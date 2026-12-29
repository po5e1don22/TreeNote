/** Реестр функций сброса несохранённых правок редакторов (по вкладкам). */
const flushers = new Map<string, () => Promise<void>>();

export function registerFlusher(id: string, flusher: () => Promise<void>): () => void {
  flushers.set(id, flusher);
  return () => {
    if (flushers.get(id) === flusher) {
      flushers.delete(id);
    }
  };
}

/** Дожидается сохранения всех открытых редакторов (перед закрытием/удалением). */
export async function flushAllEditors(): Promise<void> {
  await Promise.all([...flushers.values()].map((flusher) => flusher().catch(() => {})));
}
