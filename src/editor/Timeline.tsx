import { t } from '../i18n';
import { useMemo } from 'react';
import type { AppState } from '../types';
import { DAY, deriveEvents, fmtDate, parseDate } from '../geo';

/**
 * Editor timeline: the map shows the network as it is on the selected date.
 * Dates that have planned events are marked with ticks (click = jump to that date);
 * today has a taller, accent tick.
 */

const pad = (n: number) => String(n).padStart(2, '0');
const isoOfDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const startOfDay = (ts: number) => {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
};
const shiftDays = (base: Date, days: number) => new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);

interface MarkEvent { title: string; detail: string }
interface Mark { ts: number; color: string; titles: string[]; items: MarkEvent[]; count: number }

export interface TimelineProps {
  state: AppState;
  /** 'YYYY-MM-DD' */
  value: string;
  onChange: (iso: string) => void;
  onUpdateEventCaption?: (date: string, text: string) => void;
}

export default function Timeline({ state, value, onChange, onUpdateEventCaption }: TimelineProps) {
  const todayDate = startOfDay(Date.now());
  const todayTs = todayDate.getTime();
  const curDate = startOfDay(parseDate(value) ?? todayTs);
  const curTs = curDate.getTime();

  const marks = useMemo<Mark[]>(() => {
    const map = new Map<number, Mark>();
    deriveEvents(state).forEach((ev) => {
      const ts = startOfDay(ev.ts).getTime();
      const m = map.get(ts) ?? { ts, color: ev.color, titles: [], items: [], count: 0 };
      m.count++;
      m.titles.push(ev.title);
      m.items.push({ title: ev.title, detail: ev.detail ?? '' });
      map.set(ts, m);
    });
    return [...map.values()].sort((a, b) => a.ts - b.ts);
  }, [state]);

  // Range: all planned dates + today + the current date, padded on both sides.
  const { startDate, days } = useMemo(() => {
    const all = [...marks.map((m) => m.ts), todayTs, curTs];
    const minTs = Math.min(...all) - 90 * DAY;
    const maxTs = Math.max(...all) + 90 * DAY;
    const span = Math.max(365 * 2, Math.round((maxTs - minTs) / DAY));
    return { startDate: startOfDay(minTs), days: span };
  }, [marks, todayTs, curTs]);

  const dayOf = (ts: number) => Math.round((startOfDay(ts).getTime() - startDate.getTime()) / DAY);
  const pct = (ts: number) => Math.max(0, Math.min(100, (dayOf(ts) / days) * 100));
  const curIdx = Math.max(0, Math.min(days, dayOf(curTs)));

  const prevMark = [...marks].reverse().find((m) => m.ts < curTs);
  const nextMark = marks.find((m) => m.ts > curTs);
  const onCurrentDay = marks.find((m) => m.ts === curTs);

  const go = (ts: number) => onChange(isoOfDate(new Date(ts)));

  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--panel)]/95 px-3 py-2 shadow-lg backdrop-blur" aria-label={t('Editor timeline')}>
      <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
        <span className="text-[10px] font-bold uppercase tracking-widest text-[var(--text-2)]">{t('🕒 Timeline')}</span>
        <label className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-2)]" title={t('Opening/event date assigned to subsequently placed stations, waypoints, renames, notes and closures')}>{t('Event date')}<input type="date" aria-label={t('Event date')} value={value} onChange={(e) => onChange(e.target.value)}
            className="rounded border border-[var(--border)] bg-[var(--input)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--text)]" />
        </label>
        <span className="text-xs font-bold text-[var(--text)]">{fmtDate(curTs)}</span>
        {onCurrentDay && (
          <span className="truncate text-[10px] text-[var(--text-2)]" title={onCurrentDay.titles.join(' · ')}>
            · {onCurrentDay.count === 1 ? t('1 change') : t('{n} changes', { n: onCurrentDay.count })}
          </span>
        )}
        {onCurrentDay && onUpdateEventCaption && (
          <input
            type="text"
            aria-label={`Event caption for ${value}`}
            placeholder={t('💬 Event caption (bottom)…')}
            value={state.captions?.[value] ?? ''}
            onChange={(e) => onUpdateEventCaption(value, e.target.value)}
            className="min-w-[140px] max-w-[240px] flex-1 rounded border border-[var(--border)] bg-[var(--input)] px-2 py-0.5 text-[11px] text-[var(--text)] outline-none focus:border-[var(--accent)]"
          />
        )}
        <div className="ml-auto flex gap-1">
          <button type="button" onClick={() => prevMark && go(prevMark.ts)} disabled={!prevMark}
            className="rounded border border-[var(--border)] bg-[var(--panel-2)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40"
            title={t('Previous planned event date')}>{t('◀ event')}</button>
          <button type="button" onClick={() => go(todayTs)} disabled={curTs === todayTs}
            className="rounded border border-[var(--accent)] bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)] disabled:opacity-40"
            title={t('Jump to today')}>{t('Today')}</button>
          <button type="button" onClick={() => nextMark && go(nextMark.ts)} disabled={!nextMark}
            className="rounded border border-[var(--border)] bg-[var(--panel-2)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40"
            title={t('Next planned event date')}>{t('event ▶')}</button>
        </div>
      </div>

      {/* Every change of the selected date, one chip each: clicking a date shows all of them. */}
      {onCurrentDay && onCurrentDay.items.length > 1 && (
        <div className="mb-1 flex flex-wrap gap-1" aria-label={t('Changes on this date')}>
          {onCurrentDay.items.slice(0, 12).map((item, index) => (
            <span key={`${item.title}_${index}`} title={item.detail || item.title}
              className="max-w-[220px] truncate rounded border border-[var(--border)] bg-[var(--panel-2)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text)]">
              {index + 1}. {item.title}
            </span>
          ))}
          {onCurrentDay.items.length > 12 && (
            <span className="px-1 py-0.5 text-[10px] text-[var(--text-2)]">+{onCurrentDay.items.length - 12}</span>
          )}
        </div>
      )}

      {/* Ticks: planned dates (click to jump) and today (taller, accent) */}
      <div className="relative h-4">
        {marks.map((m) => (
          <button key={m.ts} type="button" onClick={() => go(m.ts)} title={`${fmtDate(m.ts)} — ${m.titles
            .map((title, i) => `${i + 1}. ${title}`)
            .join(' · ')}`}
            aria-label={`Go to ${fmtDate(m.ts)}: ${m.titles.join(', ')}`}
            className="absolute top-0 h-3 w-[3px] -translate-x-1/2 rounded-sm opacity-90 hover:scale-y-125"
            style={{ left: `${pct(m.ts)}%`, background: m.color }} />
        ))}
        <button type="button" onClick={() => go(todayTs)} title={t('Today')}
          aria-label={t('Today')}
          className="absolute -top-0.5 h-4 w-[5px] -translate-x-1/2 rounded bg-[var(--accent)] ring-2 ring-[var(--accent-soft)]"
          style={{ left: `${pct(todayTs)}%` }} />
      </div>

      <input type="range" aria-label={t('Timeline date')} min={0} max={days} step={1} value={curIdx}
        onChange={(e) => {
          const d = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + Number(e.target.value));
          onChange(isoOfDate(shiftDays(d, 0)));
        }}
        className="tl-range w-full"
        style={{ background: `linear-gradient(to right, var(--accent) ${(curIdx / days) * 100}%, var(--switch-off) ${(curIdx / days) * 100}%)` }} />

      <div className="mt-0.5 flex justify-between gap-2 text-[10px] text-[var(--text-2)]">
        <span>{fmtDate(startDate.getTime())}</span>
        <span className="hidden truncate sm:inline">{t('Event date is assigned to newly placed objects')}</span>
        <span>{marks.length} planned date{marks.length === 1 ? '' : 's'}</span>
        <span>{fmtDate(startDate.getTime() + days * DAY)}</span>
      </div>
    </div>
  );
}
