import { api } from '../../lib/api';
import type { NoteSummary } from '../../lib/types';

/**
 * Создаёт заметку по несуществующей вики-ссылке как дочернюю к заметке-источнику,
 * чтобы дерево и авто-раскладка держали связанные карточки рядом друг с другом.
 */
export async function createNoteNearSource(
  spaceId: string,
  sourcePath: string | null,
  title: string,
): Promise<NoteSummary> {
  let parent: string | null = null;
  if (sourcePath) {
    try {
      const notes = await api.listNotes(spaceId);
      const source = notes.find((note) => note.path === sourcePath);
      if (source) {
        parent = source.path;
        if (source.collapsed) {
          try {
            await api.setNoteCollapsed(spaceId, source.path, false);
          } catch {
            // Созданию заметки это не мешает.
          }
        }
      }
    } catch {
      // Если список заметок недоступен — создадим в корне пространства.
    }
  }
  return api.createNote(spaceId, title, parent);
}
