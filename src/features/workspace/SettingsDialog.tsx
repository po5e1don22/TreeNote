import { Modal } from '../../components/Modal';
import type { ThemePreference } from '../../lib/theme';
import { useTheme } from '../../lib/useTheme';
import type { AppearanceSettings, VaultSettings } from '../../lib/types';

interface SettingsDialogProps {
  settings: VaultSettings;
  onChange: (next: VaultSettings) => void;
  onClose: () => void;
}

const chip = (active: boolean) =>
  `rounded-lg border px-3 py-1.5 text-xs transition-colors ${
    active
      ? 'border-accent bg-accent-soft text-ink'
      : 'border-line text-muted hover:border-accent/40 hover:text-ink'
  }`;

/** Настройки оформления хранилища (применяются сразу). */
export function SettingsDialog({ settings, onChange, onClose }: SettingsDialogProps) {
  const { preference, setPreference } = useTheme();
  const appearance = settings.appearance;

  const update = (patch: Partial<AppearanceSettings>) => {
    onChange({ appearance: { ...appearance, ...patch } });
  };

  const themes: Array<{ value: ThemePreference; label: string }> = [
    { value: 'dark', label: 'Тёмная' },
    { value: 'light', label: 'Светлая' },
    { value: 'system', label: 'Как в системе' },
  ];

  return (
    <Modal title="Настройки" onClose={onClose} widthClass="max-w-lg">
      <div className="max-h-[70vh] space-y-5 overflow-y-auto pr-1 text-sm">
        <section className="space-y-2">
          <h3 className="text-[11px] font-medium tracking-[0.16em] text-muted uppercase">
            Оформление
          </h3>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-muted">Тема</span>
            <div className="flex gap-1.5">
              {themes.map((theme) => (
                <button
                  key={theme.value}
                  type="button"
                  onClick={() => setPreference(theme.value)}
                  className={chip(preference === theme.value)}
                >
                  {theme.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-muted">Палитра (тёмная тема)</span>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => update({ palette: 'primary' })}
                className={chip(appearance.palette === 'primary')}
              >
                Primary
              </button>
              <button
                type="button"
                onClick={() => update({ palette: 'midnight' })}
                className={chip(appearance.palette === 'midnight')}
              >
                Midnight
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-muted">Шрифт заголовков</span>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => update({ headingFont: 'sans' })}
                className={chip(appearance.headingFont === 'sans')}
              >
                Sans-serif
              </button>
              <button
                type="button"
                onClick={() => update({ headingFont: 'serif' })}
                className={chip(appearance.headingFont === 'serif')}
              >
                Serif
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-muted">Размер шрифта заметок</span>
            <div className="flex items-center gap-2">
              <input
                type="range"
                min={13}
                max={28}
                step={1}
                value={appearance.editorFontSize}
                onChange={(event) => update({ editorFontSize: Number(event.target.value) })}
                className="w-36 accent-[var(--accent)]"
                aria-label="Размер шрифта заметок"
              />
              <span className="w-8 text-right font-mono text-xs text-ink">
                {appearance.editorFontSize}
              </span>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-muted">Текст по центру</span>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-ink">
              <input
                type="checkbox"
                checked={appearance.centeredContent}
                onChange={(event) => update({ centeredContent: event.target.checked })}
                className="size-4 accent-[var(--accent)]"
              />
              {appearance.centeredContent ? 'включено' : 'выключено'}
            </label>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-muted">Цветное форматирование</span>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-ink">
              <input
                type="checkbox"
                checked={appearance.coloredFormatting}
                onChange={(event) => update({ coloredFormatting: event.target.checked })}
                className="size-4 accent-[var(--accent)]"
              />
              {appearance.coloredFormatting ? 'включено' : 'выключено'}
            </label>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-muted">Блоки кода</span>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => update({ codeBlockStyle: 'obsidian' })}
                className={chip(appearance.codeBlockStyle === 'obsidian')}
              >
                Минималистичный
              </button>
              <button
                type="button"
                onClick={() => update({ codeBlockStyle: 'treenote' })}
                className={chip(appearance.codeBlockStyle === 'treenote')}
              >
                С рамкой
              </button>
            </div>
          </div>
          <p className="pt-1 text-[11px] leading-relaxed text-muted">
            Конструктор тем с полной настройкой цветов и шрифтов появится позже.
          </p>
        </section>
      </div>
    </Modal>
  );
}
