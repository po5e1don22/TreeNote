import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Check, ChevronDown, ChevronRight, Pencil, Plus, Trash2, X } from 'lucide-react';

import {
  addFrontmatterProperty,
  formatPropertyValues,
  parseFrontmatter,
  removeFrontmatter,
  removeFrontmatterProperty,
  setFrontmatterProperty,
  type FrontmatterProperty,
  type PropertyKind,
} from '../../lib/frontmatter';

interface PropertiesPanelProps {
  content: string;
  onChange: (next: string) => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** Счётчик запросов «добавить свойство» из панели инструментов. */
  addRequest?: number;
  onOpenTag?: (tag: string) => void;
}

function splitInputValues(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function kindForEdit(previous: PropertyKind, values: string[]): PropertyKind {
  if (previous === 'tags' || previous === 'aliases' || previous === 'list') {
    return values.length > 1 ? previous : previous;
  }
  if (values.length > 1) {
    return 'list';
  }
  return previous;
}

function PropertyValue({
  property,
  onOpenTag,
}: {
  property: FrontmatterProperty;
  onOpenTag?: (tag: string) => void;
}) {
  if (property.values.length === 0) {
    return <span className="text-muted/60">—</span>;
  }
  if (property.kind === 'tags' || property.kind === 'aliases' || property.kind === 'list') {
    return (
      <span className="flex flex-wrap gap-1.5">
        {property.values.map((value, index) =>
          property.kind === 'tags' ? (
            <button
              key={`${value}-${index}`}
              type="button"
              onClick={() => onOpenTag?.(value.replace(/^#/, ''))}
              title="Показать заметки с этим тегом"
              className="property-pill property-pill-accent cursor-pointer transition-opacity hover:opacity-80"
            >
              {value}
            </button>
          ) : (
            <span key={`${value}-${index}`} className="property-pill">
              {value}
            </span>
          ),
        )}
      </span>
    );
  }
  if (property.kind === 'checkbox') {
    const checked = property.values[0] === 'true';
    return (
      <span className="inline-flex items-center gap-1.5">
        <input
          type="checkbox"
          checked={checked}
          readOnly
          tabIndex={-1}
          className="size-3.5 accent-[var(--accent)]"
        />
        <span>{checked ? 'да' : 'нет'}</span>
      </span>
    );
  }
  return <span className="break-words text-ink">{property.values[0]}</span>;
}

/** Панель свойств заметки из YAML-frontmatter (в духе Obsidian). */
export function PropertiesPanel({
  content,
  onChange,
  collapsed,
  onToggleCollapsed,
  addRequest = 0,
  onOpenTag,
}: PropertiesPanelProps) {
  const info = useMemo(() => parseFrontmatter(content), [content]);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [adding, setAdding] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [newValue, setNewValue] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (addRequest > 0) {
      setAdding(true);
    }
  }, [addRequest]);

  useEffect(() => {
    if (!menu) {
      return undefined;
    }
    const close = (event: MouseEvent | globalThis.MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        setMenu(null);
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenu(null);
      }
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);

  if (!info.present && !adding) {
    return null;
  }

  const startEdit = (property: FrontmatterProperty) => {
    setEditingKey(property.key);
    setDraft(formatPropertyValues(property));
  };

  const saveEdit = (property: FrontmatterProperty) => {
    const values = splitInputValues(draft);
    onChange(
      setFrontmatterProperty(content, property.key, values, kindForEdit(property.kind, values)),
    );
    setEditingKey(null);
  };

  const saveNew = () => {
    const key = newKey.trim();
    if (!key) {
      setAdding(false);
      return;
    }
    const values = splitInputValues(newValue);
    const kind: PropertyKind =
      key.toLowerCase() === 'tags'
        ? 'tags'
        : key.toLowerCase() === 'aliases'
          ? 'aliases'
          : values.length > 1
            ? 'list'
            : 'text';
    onChange(addFrontmatterProperty(content, key, values, kind));
    setNewKey('');
    setNewValue('');
    setAdding(false);
  };

  const onInputKey = (event: KeyboardEvent<HTMLInputElement>, commit: () => void) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setEditingKey(null);
      setAdding(false);
    }
  };

  const openMenu = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    const width = 210;
    const height = 92;
    setMenu({
      x: Math.min(event.clientX, window.innerWidth - width - 8),
      y: Math.min(event.clientY, window.innerHeight - height - 8),
    });
  };

  return (
    <section
      ref={panelRef}
      onContextMenu={openMenu}
      className="properties-panel shrink-0 border-b border-line bg-panel/20 px-5 py-2"
      aria-label="Свойства заметки"
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleCollapsed}
          title={collapsed ? 'Показать свойства' : 'Свернуть свойства'}
          aria-label={collapsed ? 'Показать свойства' : 'Свернуть свойства'}
          aria-expanded={!collapsed}
          className="flex items-center gap-1.5 rounded-md px-1 py-0.5 text-[11px] font-medium tracking-[0.14em] text-muted uppercase transition-colors hover:text-ink"
        >
          {collapsed ? (
            <ChevronRight size={13} aria-hidden />
          ) : (
            <ChevronDown size={13} aria-hidden />
          )}
          Свойства
          <span className="font-mono tracking-normal normal-case opacity-60">
            {info.entries.length}
          </span>
        </button>
        {!collapsed && (
          <button
            type="button"
            onClick={() => {
              setAdding(true);
              setEditingKey(null);
            }}
            title="Добавить свойство"
            className="ml-auto flex items-center gap-1 rounded-md border border-line px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-accent/50 hover:text-ink"
          >
            <Plus size={12} aria-hidden />
            Добавить
          </button>
        )}
      </div>

      {!collapsed && (
        <div className="mt-1.5 space-y-1">
          {info.entries.length === 0 && !adding && (
            <p className="px-1 py-1 text-xs text-muted/70">
              Свойств пока нет — нажмите «Добавить» или кликните правой кнопкой по панели.
            </p>
          )}
          {info.entries.map((property) => (
            <div
              key={property.key}
              className="group grid grid-cols-[minmax(90px,32%)_1fr_auto] items-start gap-2 rounded-md px-1 py-1 text-xs hover:bg-line/20"
            >
              <span className="truncate pt-0.5 text-muted">{property.key}</span>
              <div className="min-w-0 pt-0.5">
                {editingKey === property.key ? (
                  <input
                    autoFocus
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onBlur={() => saveEdit(property)}
                    onKeyDown={(event) => onInputKey(event, () => saveEdit(property))}
                    aria-label={`Значение свойства ${property.key}`}
                    className="w-full rounded-md border border-accent/50 bg-panel px-2 py-0.5 text-xs text-ink outline-none"
                  />
                ) : (
                  <PropertyValue property={property} onOpenTag={onOpenTag} />
                )}
              </div>
              <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                {editingKey === property.key ? (
                  <>
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => saveEdit(property)}
                      title="Сохранить"
                      aria-label="Сохранить свойство"
                      className="rounded p-1 text-muted hover:bg-line/50 hover:text-ink"
                    >
                      <Check size={12} aria-hidden />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingKey(null)}
                      title="Отмена"
                      aria-label="Отменить редактирование"
                      className="rounded p-1 text-muted hover:bg-line/50 hover:text-ink"
                    >
                      <X size={12} aria-hidden />
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => startEdit(property)}
                      title="Изменить свойство"
                      aria-label={`Изменить свойство ${property.key}`}
                      className="rounded p-1 text-muted hover:bg-line/50 hover:text-ink"
                    >
                      <Pencil size={12} aria-hidden />
                    </button>
                    <button
                      type="button"
                      onClick={() => onChange(removeFrontmatterProperty(content, property.key))}
                      title="Удалить свойство"
                      aria-label={`Удалить свойство ${property.key}`}
                      className="rounded p-1 text-muted hover:bg-line/50 hover:text-red-300"
                    >
                      <Trash2 size={12} aria-hidden />
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}

          {adding && (
            <div className="grid grid-cols-[minmax(90px,32%)_1fr_auto] items-center gap-2 rounded-md border border-accent/30 bg-panel/50 px-1 py-1 text-xs">
              <input
                autoFocus
                value={newKey}
                onChange={(event) => setNewKey(event.target.value)}
                onKeyDown={(event) => onInputKey(event, saveNew)}
                placeholder="ключ"
                aria-label="Имя нового свойства"
                className="w-full rounded-md border border-line bg-panel px-2 py-0.5 text-xs text-ink outline-none focus:border-accent/60"
              />
              <input
                value={newValue}
                onChange={(event) => setNewValue(event.target.value)}
                onKeyDown={(event) => onInputKey(event, saveNew)}
                placeholder="значение (несколько — через запятую)"
                aria-label="Значение нового свойства"
                className="w-full rounded-md border border-line bg-panel px-2 py-0.5 text-xs text-ink outline-none focus:border-accent/60"
              />
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={saveNew}
                  title="Добавить"
                  aria-label="Добавить свойство"
                  className="rounded p-1 text-muted hover:bg-line/50 hover:text-ink"
                >
                  <Check size={12} aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAdding(false);
                    setNewKey('');
                    setNewValue('');
                  }}
                  title="Отмена"
                  aria-label="Отменить добавление"
                  className="rounded p-1 text-muted hover:bg-line/50 hover:text-ink"
                >
                  <X size={12} aria-hidden />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {menu && (
        <div
          ref={menuRef}
          role="menu"
          className="fixed z-50 min-w-[190px] rounded-xl border border-line bg-panel p-1 text-xs shadow-2xl"
          style={{ left: menu.x, top: menu.y }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <button
            type="button"
            role="menuitem"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setMenu(null);
              if (collapsed) {
                onToggleCollapsed();
              }
              setAdding(true);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ink transition-colors hover:bg-line/40"
          >
            <Plus size={13} aria-hidden />
            Добавить свойство
          </button>
          <button
            type="button"
            role="menuitem"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setMenu(null);
              onChange(removeFrontmatter(content));
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-red-300 transition-colors hover:bg-red-500/15"
          >
            <Trash2 size={13} aria-hidden />
            Удалить свойства
          </button>
        </div>
      )}
    </section>
  );
}
