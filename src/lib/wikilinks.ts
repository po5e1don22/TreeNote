/** Нормализует цель вики-ссылки для сравнения с заголовками заметок. */
export function normalizeWikilinkTarget(target: string): string {
  return target.trim().toLowerCase();
}

export interface WikilinkNoteLike {
  path: string;
  title: string;
}

/**
 * Находит заметку для вики-ссылки: сначала точное совпадение заголовка
 * (без учёта регистра и расширения .md), затем вхождение — как раньше.
 */
export function findNoteByWikilink<T extends WikilinkNoteLike>(
  notes: readonly T[],
  target: string,
): T | undefined {
  const wanted = normalizeWikilinkTarget(target);
  if (!wanted) {
    return undefined;
  }
  const bare = wanted.replace(/\.md$/, '');
  return (
    notes.find((note) => note.title.toLowerCase() === wanted) ??
    notes.find((note) => note.title.toLowerCase() === bare) ??
    notes.find(
      (note) => note.path.toLowerCase() === wanted || note.path.toLowerCase() === `${bare}.md`,
    ) ??
    notes.find((note) => note.title.toLowerCase().includes(bare))
  );
}

/** Есть ли среди заголовков заметка для этой вики-ссылки. */
export function isWikilinkResolved(titles: readonly string[], target: string): boolean {
  const wanted = normalizeWikilinkTarget(target);
  if (!wanted) {
    return false;
  }
  const bare = wanted.replace(/\.md$/, '');
  return titles.some((title) => {
    const lower = title.toLowerCase();
    return lower === wanted || lower === bare || lower.includes(bare);
  });
}
