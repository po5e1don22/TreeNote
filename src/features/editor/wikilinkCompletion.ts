/** Извлекает запрос автодополнения вики-ссылки из текста до курсора. */
export function extractWikilinkQuery(text: string): { query: string; from: number } | null {
  const match = /!?\[\[([^\]\n|#]*)$/.exec(text);
  if (!match) {
    return null;
  }
  const start = match.index ?? 0;
  const prefixLength = match[0].startsWith('!') ? 3 : 2;
  return { query: match[1] ?? '', from: start + prefixLength };
}

/** Фильтрует заголовки заметок для подсказки вики-ссылок (без учёта регистра, по подстроке). */
export function filterWikilinkTitles(titles: string[], query: string): string[] {
  const normalized = query.trim().toLowerCase();
  const unique = [...new Set(titles)];
  if (!normalized) {
    return unique.sort((a, b) => a.localeCompare(b, 'ru', { sensitivity: 'base' }));
  }
  return unique
    .filter((title) => title.toLowerCase().includes(normalized))
    .sort((a, b) => {
      const aStarts = a.toLowerCase().startsWith(normalized) ? 0 : 1;
      const bStarts = b.toLowerCase().startsWith(normalized) ? 0 : 1;
      return aStarts - bStarts || a.localeCompare(b, 'ru', { sensitivity: 'base' });
    });
}
