import { useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';

export interface PaletteCommand {
  id: string;
  title: string;
  hint?: string;
  run: () => void;
}

interface CommandPaletteProps {
  commands: PaletteCommand[];
  onClose: () => void;
}

/** Палитра команд (Ctrl/Cmd+P): фильтр по подстроке, выбор стрелками и Enter. */
export function CommandPalette({ commands, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return commands;
    }
    return commands.filter(
      (command) =>
        command.title.toLowerCase().includes(q) || (command.hint ?? '').toLowerCase().includes(q),
    );
  }, [commands, query]);

  const activeIndex = filtered.length === 0 ? 0 : Math.min(index, filtered.length - 1);

  const run = (command: PaletteCommand | undefined) => {
    if (!command) {
      return;
    }
    onClose();
    command.run();
  };

  return (
    <div
      data-command-palette
      className="fixed inset-0 z-[80] flex items-start justify-center bg-black/45 px-4 pt-[16vh] backdrop-blur-sm"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Палитра команд"
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-line bg-panel text-ink shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
          <Search size={15} className="shrink-0 text-muted" aria-hidden />
          <input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setIndex(Math.min(filtered.length - 1, activeIndex + 1));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setIndex(Math.max(0, activeIndex - 1));
              } else if (event.key === 'Enter') {
                event.preventDefault();
                run(filtered[activeIndex]);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                onClose();
              }
            }}
            placeholder="Команда или действие…"
            aria-label="Поиск команды"
            spellCheck={false}
            className="w-full bg-transparent text-sm outline-none placeholder:text-muted/70"
          />
          <kbd className="shrink-0 rounded border border-line px-1.5 py-0.5 font-mono text-[10px] text-muted">
            Esc
          </kbd>
        </div>
        <div ref={listRef} className="max-h-80 overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted">Ничего не найдено</p>
          ) : (
            filtered.map((command, i) => (
              <button
                key={command.id}
                type="button"
                onPointerMove={() => setIndex(i)}
                onClick={() => run(command)}
                className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                  i === activeIndex ? 'bg-accent-soft text-ink' : 'text-muted hover:text-ink'
                }`}
              >
                <span className="truncate">{command.title}</span>
                {command.hint && (
                  <span className="shrink-0 font-mono text-[10px] text-muted">{command.hint}</span>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
