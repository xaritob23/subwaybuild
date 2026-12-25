import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';

/**
 * Desktop-style menu bar: a row of drop-down menus above the editor.
 *
 * Only the desktop build mounts it (the web build keeps its compact header), but it is a
 * plain React component, so it works in any shell — a browser window, Electron or Tauri.
 */

export interface MenuItem {
  label: string;
  /** Shortcut or state hint shown on the right, e.g. "Ctrl+S" or "on". */
  hint?: string;
  onSelect: () => void;
  disabled?: boolean;
}

export interface MenuSeparator {
  separator: true;
}

export type MenuEntry = MenuItem | MenuSeparator;
export interface MenuDef {
  label: string;
  items: MenuEntry[];
}

const isSeparator = (e: MenuEntry): e is MenuSeparator => (e as MenuSeparator).separator === true;

export default function MenuBar({ menus, brand, right }: {
  menus: MenuDef[];
  brand?: React.ReactNode;
  right?: React.ReactNode;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open === null) return;
    const onDown = (e: MouseEvent) => {
      if (!barRef.current?.contains(e.target as Node)) setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={barRef} className="relative z-[900] flex h-9 flex-shrink-0 select-none items-center gap-1 border-b border-[var(--border)] bg-[var(--panel)] px-2 text-xs text-[var(--text)]">
      <span className="mr-2 flex items-center gap-1.5 pl-1 text-[11px] font-bold tracking-tight text-[var(--text)]">
        <span className="text-[13px]">🚇</span>
        {brand ?? t('Metro Timeline Studio')}
      </span>
      {menus.map((menu, i) => (
        <div key={menu.label} className="relative">
          <button
            type="button"
            onMouseDown={(e) => { e.preventDefault(); setOpen(open === i ? null : i); }}
            onMouseEnter={() => { if (open !== null) setOpen(i); }}
            className={'rounded px-2 py-1 text-[11.5px] font-semibold transition-colors ' +
              (open === i ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'hover:bg-[var(--panel-2)]')}
          >
            {menu.label}
          </button>
          {open === i && (
            <div className="absolute left-0 top-full mt-0.5 min-w-[232px] rounded-md border border-[var(--border)] bg-[var(--panel)] py-1 shadow-xl">
              {menu.items.map((entry, j) => isSeparator(entry) ? (
                <div key={`sep-${j}`} className="my-1 border-t border-[var(--border)]" />
              ) : (
                <button
                  key={entry.label}
                  type="button"
                  disabled={entry.disabled}
                  onMouseDown={(e) => { e.preventDefault(); setOpen(null); entry.onSelect(); }}
                  className="flex w-full items-center justify-between gap-6 px-3 py-1.5 text-left text-[11.5px] text-[var(--text)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <span>{entry.label}</span>
                  {entry.hint && <span className="text-[10px] text-[var(--text-2)]">{entry.hint}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
      {right && <div className="ml-auto flex items-center gap-1">{right}</div>}
    </div>
  );
}
