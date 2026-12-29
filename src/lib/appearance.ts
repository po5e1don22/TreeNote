import type { VaultSettings } from './types';

/** Применяет настройки оформления к корню документа (CSS-переменные и data-атрибуты). */
export function applyAppearance(settings: VaultSettings): void {
  if (typeof document === 'undefined') {
    return;
  }
  const root = document.documentElement;
  const appearance = settings.appearance;
  root.dataset.palette = appearance.palette;
  root.dataset.coloredFormatting = appearance.coloredFormatting ? 'true' : 'false';
  root.dataset.codeStyle = appearance.codeBlockStyle;
  root.dataset.centeredContent = appearance.centeredContent ? 'true' : 'false';
  root.style.setProperty('--editor-font-size', `${appearance.editorFontSize}px`);
  root.style.setProperty(
    '--heading-font',
    appearance.headingFont === 'serif' ? 'var(--font-serif)' : 'var(--font-sans)',
  );
}
