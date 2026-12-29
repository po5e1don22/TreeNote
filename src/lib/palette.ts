export interface PaletteColor {
  key: string;
  label: string;
  hex: string;
}

/** Палитра цветов карточек и групп. Ключи должны совпадать с PALETTE в ядре. */
export const PALETTE: readonly PaletteColor[] = [
  { key: 'amber', label: 'Янтарный', hex: '#d9a65a' },
  { key: 'red', label: 'Красный', hex: '#e06c75' },
  { key: 'orange', label: 'Оранжевый', hex: '#e59a54' },
  { key: 'green', label: 'Зелёный', hex: '#8fbf6a' },
  { key: 'teal', label: 'Бирюзовый', hex: '#4fb3a5' },
  { key: 'blue', label: 'Синий', hex: '#6aa6e0' },
  { key: 'violet', label: 'Фиолетовый', hex: '#a48ae0' },
  { key: 'pink', label: 'Розовый', hex: '#e08ab4' },
];

export function paletteColor(key: string | null | undefined): PaletteColor | null {
  if (!key) {
    return null;
  }
  return PALETTE.find((color) => color.key === key) ?? null;
}

/** HEX → rgba() с заданной прозрачностью (для мягких подложек). */
export function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '');
  if (value.length !== 6) {
    return hex;
  }
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
