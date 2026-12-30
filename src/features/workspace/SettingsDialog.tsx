import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Archive,
  Check,
  CircleAlert,
  ExternalLink,
  FolderOpen,
  Info,
  Keyboard,
  LoaderCircle,
  Palette,
  Paperclip,
  PenLine,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';

import { Modal, secondaryButtonClass } from '../../components/Modal';
import { api } from '../../lib/api';
import { errorMessage } from '../../lib/format';
import type { ThemePreference } from '../../lib/theme';
import { useTheme } from '../../lib/useTheme';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_SETTINGS,
  THEME_PRESETS,
  type AppSettings,
  type AppearanceSettings,
  type BackupEntry,
  type EditorSettings,
  type FilesSettings,
  type VaultSettings,
} from '../../lib/types';

type SettingsSectionId =
  'general' | 'appearance' | 'editor' | 'files' | 'hotkeys' | 'backup' | 'about';

export type SettingsSaveState = 'idle' | 'saving' | 'saved' | 'error';

interface SettingsDialogProps {
  settings: VaultSettings;
  appSettings: AppSettings;
  onChange: (next: VaultSettings) => void;
  onAppSettingsChange: (next: AppSettings) => void;
  onCleanupAttachments: () => Promise<string>;
  onCreateBackup: () => Promise<string>;
  onRestoreBackup: (archivePath?: string) => Promise<string>;
  saveState: SettingsSaveState;
  onClose: () => void;
}

interface SectionMeta {
  id: SettingsSectionId;
  title: string;
  icon: typeof SlidersHorizontal;
  keywords: string[];
}

const SECTIONS: SectionMeta[] = [
  {
    id: 'general',
    title: 'Общее',
    icon: SlidersHorizontal,
    keywords: ['общее', 'запуск', 'последнее хранилище', 'открывать', 'приложение'],
  },
  {
    id: 'appearance',
    title: 'Оформление',
    icon: Palette,
    keywords: [
      'оформление',
      'тема',
      'темная',
      'светлая',
      'палитра',
      'цвет',
      'шрифт',
      'размер',
      'заголовки',
      'центр',
      'цветное форматирование',
      'все хранилища',
      'янтарная',
      'полночная',
      'лесная',
      'сливовая',
    ],
  },
  {
    id: 'editor',
    title: 'Редактор',
    icon: PenLine,
    keywords: ['редактор', 'режим', 'чтение', 'редактирование', 'автосохранение', 'задержка'],
  },
  {
    id: 'files',
    title: 'Файлы и вложения',
    icon: Paperclip,
    keywords: [
      'файлы',
      'вложения',
      'attachments',
      'копировать',
      'без копирования',
      'дедупликация',
      'очистить',
      'неиспользуемые',
    ],
  },
  {
    id: 'hotkeys',
    title: 'Горячие клавиши',
    icon: Keyboard,
    keywords: ['горячие клавиши', 'сочетания', 'клавиатура', 'ctrl', 'shortcuts'],
  },
  {
    id: 'backup',
    title: 'Резервные копии',
    icon: Archive,
    keywords: ['резервные копии', 'бэкап', 'восстановление', 'архив', 'экспорт', 'импорт'],
  },
  {
    id: 'about',
    title: 'О программе',
    icon: Info,
    keywords: ['о программе', 'версия', 'лицензия', 'репозиторий', 'обновление'],
  },
];

const chip = (active: boolean) =>
  `rounded-lg border px-3 py-1.5 text-xs transition-colors ${
    active
      ? 'border-accent bg-accent-soft text-ink'
      : 'border-line text-muted hover:border-accent/40 hover:text-ink'
  }`;

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} Б`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} КБ`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} МБ`;
}

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-xs text-ink">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="size-4 accent-[var(--accent)]"
      />
      <span className="sr-only">{label}</span>
      <span className={checked ? 'text-ink' : 'text-muted'}>
        {checked ? 'включено' : 'выключено'}
      </span>
    </label>
  );
}

function SettingRow({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-6 border-b border-line/60 py-3 last:border-b-0">
      <div className="min-w-0 max-w-[62%]">
        <div className="text-sm text-ink">{title}</div>
        {description && <p className="mt-0.5 text-xs leading-relaxed text-muted">{description}</p>}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 pt-0.5">
        {children}
      </div>
    </div>
  );
}

function SectionHeading({
  title,
  description,
  onReset,
}: {
  title: string;
  description?: string;
  onReset?: () => void;
}) {
  return (
    <div className="mb-3 flex items-start justify-between gap-4">
      <div>
        <h3 className="text-base font-semibold text-ink">{title}</h3>
        {description && <p className="mt-1 text-xs text-muted">{description}</p>}
      </div>
      {onReset && (
        <button
          type="button"
          onClick={onReset}
          title="Сбросить раздел к значениям по умолчанию"
          className="flex shrink-0 items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-xs text-muted transition-colors hover:border-accent/50 hover:text-ink"
        >
          <RotateCcw size={12} aria-hidden />
          Сбросить раздел
        </button>
      )}
    </div>
  );
}

function SaveIndicator({ state }: { state: SettingsSaveState }) {
  if (state === 'idle') {
    return <span className="text-[11px] text-muted/60">Изменения применяются сразу</span>;
  }
  if (state === 'saving') {
    return (
      <span className="flex items-center gap-1.5 text-[11px] text-muted">
        <LoaderCircle size={12} className="animate-spin" aria-hidden />
        Сохранение…
      </span>
    );
  }
  if (state === 'saved') {
    return (
      <span className="flex items-center gap-1.5 text-[11px] text-accent">
        <Check size={12} aria-hidden />
        Сохранено
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.5 text-[11px] text-red-400">
      <CircleAlert size={12} aria-hidden />
      Ошибка сохранения
    </span>
  );
}

function GeneralSection({
  appSettings,
  onAppSettingsChange,
}: {
  appSettings: AppSettings;
  onAppSettingsChange: (next: AppSettings) => void;
}) {
  const reset = () =>
    onAppSettingsChange({
      ...DEFAULT_APP_SETTINGS,
      useGlobalAppearance: appSettings.useGlobalAppearance,
      globalPalette: appSettings.globalPalette,
      globalHeadingFont: appSettings.globalHeadingFont,
      globalEditorFontSize: appSettings.globalEditorFontSize,
    });
  return (
    <>
      <SectionHeading
        title="Общее"
        description="Настройки приложения, общие для всех хранилищ."
        onReset={reset}
      />
      <SettingRow
        title="Открывать последнее хранилище при запуске"
        description="Если выключить, при запуске нужно будет выбрать хранилище вручную."
      >
        <Toggle
          checked={appSettings.openLastVault}
          onChange={(checked) => onAppSettingsChange({ ...appSettings, openLastVault: checked })}
          label="Открывать последнее хранилище при запуске"
        />
      </SettingRow>
    </>
  );
}

function AppearanceSection({
  settings,
  appSettings,
  onChange,
  onAppSettingsChange,
}: {
  settings: VaultSettings;
  appSettings: AppSettings;
  onChange: (next: VaultSettings) => void;
  onAppSettingsChange: (next: AppSettings) => void;
}) {
  const { preference, setPreference } = useTheme();
  const appearance = settings.appearance;

  const update = (patch: Partial<AppearanceSettings>) => {
    onChange({ ...settings, appearance: { ...appearance, ...patch } });
  };

  const resetSection = () => {
    onChange({
      ...settings,
      appearance: {
        ...DEFAULT_SETTINGS.appearance,
        sidebarCollapsed: appearance.sidebarCollapsed,
        propertiesCollapsed: appearance.propertiesCollapsed,
      },
    });
    onAppSettingsChange({
      ...appSettings,
      useGlobalAppearance: false,
      globalPalette: DEFAULT_APP_SETTINGS.globalPalette,
      globalHeadingFont: DEFAULT_APP_SETTINGS.globalHeadingFont,
      globalEditorFontSize: DEFAULT_APP_SETTINGS.globalEditorFontSize,
    });
  };

  const themes: Array<{ value: ThemePreference; label: string }> = [
    { value: 'dark', label: 'Тёмная' },
    { value: 'light', label: 'Светлая' },
    { value: 'system', label: 'Как в системе' },
  ];

  return (
    <>
      <SectionHeading
        title="Оформление"
        description="Тема, палитра и шрифты. Изменения применяются сразу."
        onReset={resetSection}
      />
      <SettingRow
        title="Режим темы"
        description="Тёмная или светлая основа; «Как в системе» следует настройке ОС."
      >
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
      </SettingRow>

      <div className="border-b border-line/60 py-3">
        <div className="text-sm text-ink">Тема оформления</div>
        <p className="mt-0.5 text-xs leading-relaxed text-muted">
          Готовые палитры — у каждой есть тёмный и светлый вариант.
        </p>
        <div className="mt-3 grid grid-cols-2 gap-2.5">
          {THEME_PRESETS.map((preset) => {
            const active = appearance.palette === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => update({ palette: preset.id })}
                className={`flex items-center gap-3 rounded-xl border p-2.5 text-left transition-colors ${
                  active
                    ? 'border-accent bg-accent-soft'
                    : 'border-line hover:border-accent/40 hover:bg-line/20'
                }`}
              >
                <span
                  className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-line"
                  style={{ backgroundColor: preset.swatches[0] }}
                  aria-hidden
                >
                  <span
                    className="h-5 w-3 rounded-l"
                    style={{ backgroundColor: preset.swatches[1] }}
                  />
                  <span
                    className="size-3 rounded-full"
                    style={{ backgroundColor: preset.swatches[2] }}
                  />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-xs font-medium text-ink">{preset.name}</span>
                  <span className="block text-[11px] leading-snug text-muted">
                    {preset.description}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <SettingRow
        title="Использовать во всех хранилищах"
        description="Тема оформления, шрифт заголовков и размер текста будут общими для всех хранилищ."
      >
        <Toggle
          checked={appSettings.useGlobalAppearance}
          onChange={(checked) => {
            if (checked) {
              onAppSettingsChange({
                ...appSettings,
                useGlobalAppearance: true,
                globalPalette: appearance.palette,
                globalHeadingFont: appearance.headingFont,
                globalEditorFontSize: appearance.editorFontSize,
              });
            } else {
              onAppSettingsChange({ ...appSettings, useGlobalAppearance: false });
            }
          }}
          label="Использовать во всех хранилищах"
        />
      </SettingRow>

      <SettingRow title="Шрифт заголовков">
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
      </SettingRow>

      <SettingRow title="Размер шрифта заметок" description="От 13 до 28 px.">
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
      </SettingRow>

      <SettingRow
        title="Текст по центру"
        description="Колонка заметки по центру, как в Obsidian; иначе — на всю ширину."
      >
        <Toggle
          checked={appearance.centeredContent}
          onChange={(checked) => update({ centeredContent: checked })}
          label="Текст по центру"
        />
      </SettingRow>

      <SettingRow
        title="Цветное форматирование"
        description="Жирный, курсив, код и выделение окрашиваются в цвете."
      >
        <Toggle
          checked={appearance.coloredFormatting}
          onChange={(checked) => update({ coloredFormatting: checked })}
          label="Цветное форматирование"
        />
      </SettingRow>
    </>
  );
}

function EditorSection({
  settings,
  onChange,
}: {
  settings: VaultSettings;
  onChange: (next: VaultSettings) => void;
}) {
  const editor = settings.editor;
  const update = (patch: Partial<EditorSettings>) => {
    onChange({ ...settings, editor: { ...editor, ...patch } });
  };
  return (
    <>
      <SectionHeading
        title="Редактор"
        description="Поведение редактора заметок в этом хранилище."
        onReset={() => onChange({ ...settings, editor: { ...DEFAULT_SETTINGS.editor } })}
      />
      <SettingRow title="Режим по умолчанию" description="В каком режиме открывается заметка.">
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={() => update({ defaultMode: 'edit' })}
            className={chip(editor.defaultMode === 'edit')}
          >
            Редактирование
          </button>
          <button
            type="button"
            onClick={() => update({ defaultMode: 'read' })}
            className={chip(editor.defaultMode === 'read')}
          >
            Чтение
          </button>
        </div>
      </SettingRow>
      <SettingRow
        title="Задержка автосохранения"
        description="Пауза после последнего ввода перед записью файла на диск."
      >
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={200}
            max={2000}
            step={100}
            value={editor.autosaveDelayMs}
            onChange={(event) => update({ autosaveDelayMs: Number(event.target.value) })}
            className="w-36 accent-[var(--accent)]"
            aria-label="Задержка автосохранения"
          />
          <span className="w-16 text-right font-mono text-xs text-ink">
            {editor.autosaveDelayMs} мс
          </span>
        </div>
      </SettingRow>
    </>
  );
}

function FilesSection({
  settings,
  onChange,
  onCleanupAttachments,
}: {
  settings: VaultSettings;
  onChange: (next: VaultSettings) => void;
  onCleanupAttachments: () => Promise<string>;
}) {
  const files = settings.files;
  const [cleanupState, setCleanupState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle');
  const [cleanupMessage, setCleanupMessage] = useState('');
  const update = (patch: Partial<FilesSettings>) => {
    onChange({ ...settings, files: { ...files, ...patch } });
  };
  const runCleanup = async () => {
    setCleanupState('busy');
    setCleanupMessage('');
    try {
      const message = await onCleanupAttachments();
      setCleanupMessage(message);
      setCleanupState('done');
    } catch (caught) {
      setCleanupMessage(errorMessage(caught));
      setCleanupState('error');
    }
  };
  return (
    <>
      <SectionHeading
        title="Файлы и вложения"
        description="Как TreeNote работает с файлами вложений в этом хранилище."
        onReset={() => onChange({ ...settings, files: { ...DEFAULT_SETTINGS.files } })}
      />
      <SettingRow
        title="Вложение файлов"
        description="Что делать при выборе файла через кнопку вложения."
      >
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={() => update({ attachmentMode: 'ask' })}
            className={chip(files.attachmentMode === 'ask')}
          >
            Спрашивать
          </button>
          <button
            type="button"
            onClick={() => update({ attachmentMode: 'copy' })}
            className={chip(files.attachmentMode === 'copy')}
          >
            Копировать
          </button>
          <button
            type="button"
            onClick={() => update({ attachmentMode: 'link' })}
            className={chip(files.attachmentMode === 'link')}
          >
            Без копирования
          </button>
        </div>
      </SettingRow>
      <SettingRow
        title="Дедупликация вложений"
        description="Не копировать файл повторно, если в attachments/ уже есть файл с тем же содержимым (SHA-256)."
      >
        <Toggle
          checked={files.deduplicateAttachments}
          onChange={(checked) => update({ deduplicateAttachments: checked })}
          label="Дедупликация вложений"
        />
      </SettingRow>
      <SettingRow
        title="Папка вложений"
        description="Вложения хранятся в папке attachments/ внутри папки пространства."
      >
        <code className="rounded-md border border-line bg-canvas/50 px-2 py-1 font-mono text-[11px] text-muted">
          attachments/
        </code>
      </SettingRow>
      <SettingRow
        title="Очистка неиспользуемых вложений"
        description="Удалить из attachments/ файлы, на которые не ссылается ни одна заметка пространства."
      >
        <button
          type="button"
          onClick={() => void runCleanup()}
          disabled={cleanupState === 'busy'}
          className={secondaryButtonClass}
        >
          {cleanupState === 'busy' ? 'Очистка…' : 'Очистить'}
        </button>
      </SettingRow>
      {cleanupState !== 'idle' && cleanupState !== 'busy' && (
        <p className={`mt-2 text-xs ${cleanupState === 'error' ? 'text-red-400' : 'text-muted'}`}>
          {cleanupMessage}
        </p>
      )}
    </>
  );
}

const HOTKEY_GROUPS: Array<{ title: string; items: Array<[string, string]> }> = [
  {
    title: 'Приложение',
    items: [
      ['Ctrl+P', 'Палитра команд'],
      ['Ctrl+Shift+F', 'Поиск по всему хранилищу'],
      ['Ctrl+F', 'Поиск в текущей заметке'],
      ['Ctrl+E', 'Переключение «редактирование ↔ чтение»'],
      ['Ctrl+,', 'Открыть настройки'],
      ['Ctrl+T', 'Новая вкладка графа'],
      ['Ctrl+W', 'Закрыть активную вкладку'],
    ],
  },
  {
    title: 'Граф',
    items: [
      ['Ctrl+N', 'Новая заметка'],
      ['Ctrl+Shift+N', 'Дочерняя заметка'],
      ['Ctrl+G', 'Сгруппировать выбранные карточки'],
      ['Enter', 'Открыть выбранную заметку'],
      ['Delete', 'Удалить выбранное в корзину'],
    ],
  },
  {
    title: 'Редактор и форматирование',
    items: [
      ['Ctrl+B', 'Жирный'],
      ['Ctrl+I', 'Курсив'],
      ['Ctrl+Shift+X', 'Зачёркнутый'],
      ['Ctrl+Shift+Q', 'Цитата'],
      ['Ctrl+Shift+K', 'Блок кода'],
      ['Ctrl+Shift+7', 'Нумерованный список'],
      ['Ctrl+Shift+8', 'Маркированный список'],
      ['Ctrl+Shift+9', 'Список задач'],
      ['Ctrl+Alt+1 / 2 / 3', 'Заголовки 1–3 уровня'],
      ['Ctrl+Z', 'Отменить'],
      ['Ctrl+Shift+Z / Ctrl+Y', 'Повторить'],
      ['Tab', 'Отступ в редакторе'],
    ],
  },
];

function HotkeysSection({ appWide }: { appWide: boolean }) {
  return (
    <>
      <SectionHeading
        title="Горячие клавиши"
        description="Справочник сочетаний. Настройки горячих клавиш хранятся на уровне приложения; переназначение появится позже."
      />
      {appWide && (
        <p className="mb-3 rounded-lg border border-line bg-canvas/40 px-3 py-2 text-xs text-muted">
          Эти сочетания действуют во всех хранилищах.
        </p>
      )}
      <div className="space-y-4">
        {HOTKEY_GROUPS.map((group) => (
          <div key={group.title}>
            <h4 className="mb-1.5 text-[11px] font-medium tracking-[0.14em] text-muted uppercase">
              {group.title}
            </h4>
            <div className="divide-y divide-line/50 rounded-xl border border-line bg-canvas/30">
              {group.items.map(([keys, label]) => (
                <div
                  key={`${group.title}:${keys}`}
                  className="flex items-center justify-between gap-4 px-3 py-2"
                >
                  <span className="text-xs text-muted">{label}</span>
                  <kbd className="shrink-0 rounded-md border border-line bg-panel px-2 py-0.5 font-mono text-[11px] text-ink">
                    {keys}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function BackupSection({
  settings,
  onChange,
  onCreateBackup,
  onRestoreBackup,
}: {
  settings: VaultSettings;
  onChange: (next: VaultSettings) => void;
  onCreateBackup: () => Promise<string>;
  onRestoreBackup: (archivePath?: string) => Promise<string>;
}) {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle');
  const [message, setMessage] = useState('');
  const [entries, setEntries] = useState<BackupEntry[]>([]);
  const [directory, setDirectory] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [confirmRestore, setConfirmRestore] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [effectiveDir, list] = await Promise.all([api.getBackupDirectory(), api.listBackups()]);
      setDirectory(effectiveDir);
      setEntries(list);
    } catch (caught) {
      setMessage(errorMessage(caught));
      setState('error');
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, settings.backup.directory]);

  const chooseDirectory = async () => {
    try {
      const selected = await open({
        title: 'Папка для сохранения резервных копий',
        directory: true,
        multiple: false,
      });
      if (typeof selected === 'string') {
        onChange({ ...settings, backup: { directory: selected } });
      }
    } catch (caught) {
      setMessage(errorMessage(caught));
      setState('error');
    }
  };

  const openBackupDirectory = async () => {
    try {
      await api.openInFileManager(directory, true);
    } catch (caught) {
      setMessage(errorMessage(caught));
      setState('error');
    }
  };

  const revealEntry = async (path: string) => {
    try {
      await api.openInFileManager(path, false);
    } catch (caught) {
      setMessage(errorMessage(caught));
      setState('error');
    }
  };

  const deleteEntry = async (path: string) => {
    try {
      await api.deleteBackup(path);
      setConfirmDelete(null);
      await reload();
    } catch (caught) {
      setMessage(errorMessage(caught));
      setState('error');
    }
  };

  const rollbackEntry = async (path: string) => {
    setState('busy');
    setMessage('');
    try {
      const result = await onRestoreBackup(path);
      setMessage(result);
      setState('done');
      setConfirmRestore(null);
    } catch (caught) {
      setMessage(errorMessage(caught));
      setState('error');
      setConfirmRestore(null);
    }
  };

  const run = async (action: () => Promise<string>) => {
    setState('busy');
    setMessage('');
    try {
      const result = await action();
      setMessage(result);
      setState('done');
      await reload();
    } catch (caught) {
      setMessage(errorMessage(caught));
      setState('error');
    }
  };

  return (
    <>
      <SectionHeading
        title="Резервные копии"
        description="Экспорт и восстановление хранилища в zip-архив с манифестом."
      />
      <div className="space-y-3">
        <SettingRow
          title="Папка для сохранения копий"
          description="Новые копии сохраняются в папку backups внутри хранилища; её можно изменить."
        >
          <div className="flex max-w-[360px] flex-col items-end gap-1.5">
            <code
              title={directory}
              className="max-w-full truncate rounded-md border border-line bg-canvas/50 px-2 py-1 font-mono text-[11px] text-muted"
            >
              {directory || '…'}
            </code>
            <div className="flex flex-wrap justify-end gap-1.5">
              <button
                type="button"
                onClick={() => void chooseDirectory()}
                className="rounded-lg border border-line px-2.5 py-1.5 text-xs text-muted transition-colors hover:border-accent/50 hover:text-ink"
              >
                Изменить…
              </button>
              {settings.backup.directory && (
                <button
                  type="button"
                  onClick={() => onChange({ ...settings, backup: { directory: null } })}
                  className="rounded-lg border border-line px-2.5 py-1.5 text-xs text-muted transition-colors hover:border-accent/50 hover:text-ink"
                >
                  По умолчанию
                </button>
              )}
              <button
                type="button"
                onClick={() => void openBackupDirectory()}
                title="Открыть папку копий в проводнике"
                aria-label="Открыть папку копий в проводнике"
                className="rounded-lg border border-line p-1.5 text-muted transition-colors hover:border-accent/50 hover:text-ink"
              >
                <FolderOpen size={14} aria-hidden />
              </button>
            </div>
          </div>
        </SettingRow>

        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            disabled={state === 'busy'}
            onClick={() => void run(onCreateBackup)}
            className="inline-flex items-center gap-2 rounded-lg bg-accent px-3.5 py-2 text-sm font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <Archive size={15} aria-hidden />
            {state === 'busy' ? 'Подождите…' : 'Создать резервную копию'}
          </button>
        </div>
        {state !== 'idle' && state !== 'busy' && (
          <p className={`text-xs ${state === 'error' ? 'text-red-400' : 'text-muted'}`}>
            {message}
          </p>
        )}

        <div className="pt-2">
          <h4 className="mb-1.5 text-[11px] font-medium tracking-[0.14em] text-muted uppercase">
            Существующие копии <span className="font-mono">{entries.length}</span>
          </h4>
          {entries.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line bg-canvas/30 px-3 py-4 text-xs text-muted">
              В папке копий пока нет архивов. Нажмите «Создать резервную копию».
            </p>
          ) : (
            <div className="divide-y divide-line/50 rounded-xl border border-line bg-canvas/30">
              {entries.map((entry) => (
                <div key={entry.path} className="flex items-center gap-3 px-3 py-2">
                  <Archive size={14} className="shrink-0 text-muted" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs text-ink" title={entry.path}>
                      {entry.fileName}
                    </div>
                    <div className="mt-0.5 text-[11px] text-muted">
                      {new Date(entry.modifiedAt).toLocaleString('ru-RU')} ·{' '}
                      {formatBytes(entry.sizeBytes)}
                      {entry.noteCount !== null ? ` · заметок: ${entry.noteCount}` : ''}
                    </div>
                  </div>
                  {confirmDelete === entry.path ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void deleteEntry(entry.path)}
                        className="rounded-md bg-red-500/90 px-2 py-1 text-[11px] text-white transition-colors hover:bg-red-500"
                      >
                        Удалить
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(null)}
                        className="rounded-md border border-line px-2 py-1 text-[11px] text-muted hover:text-ink"
                      >
                        Отмена
                      </button>
                    </div>
                  ) : confirmRestore === entry.path ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={state === 'busy'}
                        onClick={() => void rollbackEntry(entry.path)}
                        className="rounded-md bg-accent px-2 py-1 text-[11px] font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-50"
                      >
                        {state === 'busy' ? '…' : 'Восстановить'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRestore(null)}
                        className="rounded-md border border-line px-2 py-1 text-[11px] text-muted hover:text-ink"
                      >
                        Отмена
                      </button>
                    </div>
                  ) : (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setConfirmRestore(entry.path)}
                        title="Восстановить из этой копии: рядом с текущим будет создано восстановленное хранилище и открыто"
                        className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[11px] text-muted transition-colors hover:border-accent/60 hover:text-accent"
                      >
                        <RotateCcw size={12} aria-hidden />
                        Восстановить
                      </button>
                      <button
                        type="button"
                        onClick={() => void revealEntry(entry.path)}
                        title="Показать в проводнике"
                        aria-label={`Показать «${entry.fileName}» в проводнике`}
                        className="rounded-md p-1.5 text-muted transition-colors hover:bg-line/50 hover:text-ink"
                      >
                        <FolderOpen size={14} aria-hidden />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(entry.path)}
                        title="Удалить копию"
                        aria-label={`Удалить копию «${entry.fileName}»`}
                        className="rounded-md p-1.5 text-muted transition-colors hover:bg-line/50 hover:text-red-300"
                      >
                        <Trash2 size={14} aria-hidden />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function AboutSection() {
  const [version, setVersion] = useState('');
  useEffect(() => {
    api
      .coreVersion()
      .then((value) => setVersion(value))
      .catch(() => {});
  }, []);
  const openLink = (url: string) => {
    void api.openUrl(url).catch(() => {});
  };
  return (
    <>
      <SectionHeading
        title="О программе"
        description="TreeNote — локальные заметки как визуальное дерево карточек."
      />
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-4 rounded-xl border border-line bg-canvas/30 px-3.5 py-3">
          <span className="text-xs text-muted">Версия</span>
          <span className="font-mono text-xs text-ink">{version ? `v${version}` : '…'}</span>
        </div>
        <div className="rounded-xl border border-line bg-canvas/30 px-3.5 py-3 text-xs leading-relaxed text-muted">
          Заметки хранятся обычными Markdown-файлами и остаются доступными без приложения. Поиск и
          служебные данные — в пересобираемом локальном индексе. Приложение работает полностью
          локально.
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => openLink('https://github.com/po5e1don22/TreeNote')}
            className="inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs text-muted transition-colors hover:border-accent/50 hover:text-ink"
          >
            <ExternalLink size={13} aria-hidden />
            Репозиторий на GitHub
          </button>
          <button
            type="button"
            onClick={() => openLink('https://github.com/po5e1don22/TreeNote/blob/main/LICENSE')}
            className="inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs text-muted transition-colors hover:border-accent/50 hover:text-ink"
          >
            <ExternalLink size={13} aria-hidden />
            Лицензия MIT
          </button>
        </div>
        <p className="px-1 text-[11px] text-muted/70">
          Tauri 2 · React 19 · TypeScript · Rust · CodeMirror 6
        </p>
      </div>
    </>
  );
}

/** Настройки приложения и хранилища: разделы, поиск, сброс, применение сразу. */
export function SettingsDialog({
  settings,
  appSettings,
  onChange,
  onAppSettingsChange,
  onCleanupAttachments,
  onCreateBackup,
  onRestoreBackup,
  saveState,
  onClose,
}: SettingsDialogProps) {
  const [activeSection, setActiveSection] = useState<SettingsSectionId>('general');
  const [query, setQuery] = useState('');
  const contentRef = useRef<HTMLDivElement | null>(null);

  const filteredSections = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) {
      return SECTIONS;
    }
    return SECTIONS.filter((section) => {
      if (section.title.toLowerCase().includes(normalized)) {
        return true;
      }
      return section.keywords.some((keyword) => keyword.includes(normalized));
    });
  }, [query]);

  useEffect(() => {
    if (filteredSections.length > 0 && !filteredSections.some((s) => s.id === activeSection)) {
      setActiveSection(filteredSections[0]?.id ?? 'general');
    }
  }, [filteredSections, activeSection]);

  const selectSection = (id: SettingsSectionId) => {
    setActiveSection(id);
    contentRef.current?.scrollTo({ top: 0 });
  };

  return (
    <Modal title="Настройки" onClose={onClose} widthClass="max-w-4xl">
      <div className="-m-1 flex h-[68vh] min-h-[420px] flex-col overflow-hidden rounded-xl border border-line bg-panel/40 sm:flex-row">
        <nav
          aria-label="Разделы настроек"
          className="flex shrink-0 gap-1 overflow-x-auto border-b border-line p-2 sm:w-52 sm:flex-col sm:overflow-y-auto sm:border-r sm:border-b-0"
        >
          {filteredSections.map((section) => {
            const Icon = section.icon;
            const active = section.id === activeSection;
            return (
              <button
                key={section.id}
                type="button"
                onClick={() => selectSection(section.id)}
                className={`flex shrink-0 items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                  active
                    ? 'bg-accent-soft font-medium text-ink'
                    : 'text-muted hover:bg-line/40 hover:text-ink'
                }`}
              >
                <Icon size={14} className={active ? 'text-accent' : 'text-muted'} aria-hidden />
                <span className="whitespace-nowrap">{section.title}</span>
              </button>
            );
          })}
        </nav>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-2.5">
            <div className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-panel px-2.5 py-1.5">
              <Search size={13} className="shrink-0 text-muted" aria-hidden />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Поиск по настройкам…"
                aria-label="Поиск по настройкам"
                spellCheck={false}
                className="w-full bg-transparent text-xs text-ink outline-none placeholder:text-muted/60"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="rounded px-1 text-[11px] text-muted hover:text-ink"
                  title="Очистить поиск"
                >
                  ×
                </button>
              )}
            </div>
            <SaveIndicator state={saveState} />
          </div>

          <div ref={contentRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
            {filteredSections.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted">
                Ничего не найдено по запросу «{query.trim()}»
              </p>
            ) : activeSection === 'general' ? (
              <GeneralSection appSettings={appSettings} onAppSettingsChange={onAppSettingsChange} />
            ) : activeSection === 'appearance' ? (
              <AppearanceSection
                settings={settings}
                appSettings={appSettings}
                onChange={onChange}
                onAppSettingsChange={onAppSettingsChange}
              />
            ) : activeSection === 'editor' ? (
              <EditorSection settings={settings} onChange={onChange} />
            ) : activeSection === 'files' ? (
              <FilesSection
                settings={settings}
                onChange={onChange}
                onCleanupAttachments={onCleanupAttachments}
              />
            ) : activeSection === 'hotkeys' ? (
              <HotkeysSection appWide />
            ) : activeSection === 'backup' ? (
              <BackupSection
                settings={settings}
                onChange={onChange}
                onCreateBackup={onCreateBackup}
                onRestoreBackup={onRestoreBackup}
              />
            ) : (
              <AboutSection />
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
