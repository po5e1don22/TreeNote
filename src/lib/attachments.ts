import { convertFileSrc } from '@tauri-apps/api/core';

export interface AttachmentContext {
  /** Абсолютный путь к папке активного пространства. */
  spaceDir: string;
  /** Путь заметки относительно папки пространства. */
  notePath: string;
}

let context: AttachmentContext = { spaceDir: '', notePath: '' };

/** Задаёт контекст активной заметки для разрешения путей вложений. */
export function setAttachmentContext(next: AttachmentContext): void {
  context = next;
}

export function getAttachmentContext(): AttachmentContext {
  return context;
}

export function isImageAttachment(target: string): boolean {
  return /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(target.split(/[?#]/)[0] ?? target);
}

function joinPath(base: string, part: string): string {
  const sep = base.includes('\\') && !base.includes('/') ? '\\' : '/';
  const cleanBase = base.replace(/[\\/]+$/, '');
  const cleanPart = part.replace(/^[\\/]+/, '');
  return `${cleanBase}${sep}${cleanPart}`;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Разрешает цель вложения (`![[файл]]`, `![](attachments/…)`) в путь на диске. */
export function resolveAttachmentPath(target: string): string | null {
  if (!context.spaceDir) {
    return null;
  }
  let clean = target.trim();
  if (clean.startsWith('<') && clean.endsWith('>')) {
    clean = clean.slice(1, -1);
  }
  clean = safeDecode(clean).replace(/\\/g, '/');
  if (!clean || /^[a-z]+:/i.test(clean)) {
    return null;
  }
  // Абсолютный путь (подключение без копирования).
  if (clean.startsWith('/') || /^[a-zA-Z]:\//.test(clean)) {
    return clean;
  }
  if (clean.startsWith('attachments/')) {
    return joinPath(context.spaceDir, clean);
  }
  if (clean.includes('/')) {
    return joinPath(context.spaceDir, clean);
  }
  return joinPath(joinPath(context.spaceDir, 'attachments'), clean);
}

export function resolveAttachmentUrl(target: string): string | null {
  const path = resolveAttachmentPath(target);
  if (!path) {
    return null;
  }
  try {
    return convertFileSrc(path);
  } catch {
    return null;
  }
}

/** Подставляет URL вложений в отрендеренный HTML (изображения с data-attachment). */
export function hydrateAttachmentImages(root: ParentNode | null | undefined): void {
  if (!root) {
    return;
  }
  root.querySelectorAll<HTMLImageElement>('img[data-attachment]').forEach((img) => {
    if (img.dataset.hydrated === '1') {
      return;
    }
    const target = img.dataset.attachment ?? '';
    const url = resolveAttachmentUrl(target);
    img.dataset.hydrated = '1';
    if (!url) {
      img.classList.add('md-embed-missing');
      return;
    }
    img.addEventListener(
      'error',
      () => {
        img.classList.add('md-embed-missing');
        img.title = `Вложение не найдено: ${target}`;
      },
      { once: true },
    );
    img.src = url;
  });
}
