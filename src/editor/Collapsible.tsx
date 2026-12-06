import { useState, type ReactNode } from 'react';

/** Section with a clickable header that folds its content away. */
export default function Collapsible({ title, defaultOpen = true, badge, children }: {
  title: string;
  defaultOpen?: boolean;
  badge?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 px-3.5 pt-3 pb-2 text-left text-[10px] font-bold uppercase tracking-widest text-[var(--text-2)] hover:text-[var(--text)]">
        <span className={'inline-block text-[9px] transition-transform ' + (open ? 'rotate-90' : '')}>▶</span>
        <span>{title}</span>
        {badge !== undefined && <span className="ml-auto text-[10px] font-semibold normal-case tracking-normal">{badge}</span>}
      </button>
      {open && children}
    </div>
  );
}
