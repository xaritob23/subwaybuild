import { useId } from 'react';
import {
  DISAPPEAR_DELAY_OPTIONS, findRetiredBranch, fmtDate, formatDisappearDelay, lineIdentityAt, parseDate, readClosurePeriod,
  HEAD_ID, isOpenEndId, isRetiredId, RETIRED_PREFIX, segmentKey, stationNameAt, summarizeNetworkClosure, TAIL_ID,
} from '../geo';
import type { AppState, ClosureDates, ClosureSegment, DisappearDelayMonths, Line, NetworkClosure, StationStop } from '../types';
import { t } from '../i18n';

const fieldClass =
  'mt-1 w-full min-w-0 rounded-md border border-[var(--border)] bg-[var(--input)] px-2 py-1.5 text-xs text-[var(--text)] disabled:opacity-50';
const buttonClass =
  'rounded-md border border-[var(--border)] bg-[var(--panel)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text)] hover:bg-[var(--panel-2)]';

export interface ClosureDraft {
  id?: string;
  title?: string;
  closeDate: string;
  reopenDate?: string | null;
  disappearAfterMonths?: DisappearDelayMonths | null;
  disappearDate?: string | null;
  stationIds: string[];
  segments: ClosureSegment[];
}

/** Which "disappear" option the select shows for a set of closure dates. */
const DISAPPEAR_DATE_OPTION = 'date';

export function ClosureDateFields({ dates, onChange, prefix = '', required }: {
  dates: ClosureDates;
  onChange: (dates: ClosureDates) => void;
  prefix?: string;
  required?: boolean;
}) {
  const warningId = useId();
  const invalid = Boolean(dates.closeDate && dates.reopenDate && !readClosurePeriod(dates));
  return (
    <div>
      <div className="grid grid-cols-2 gap-2">
        <label className="min-w-0 text-[10px] text-[var(--text-2)]">
          {prefix ? `${prefix}closing date` : t(t('Closing date'))}
          <input type="date" className={fieldClass} required={required} value={dates.closeDate ?? ''}
            onChange={(e) => {
              const closeDate = e.target.value || null;
              onChange({
                closeDate, reopenDate: closeDate ? dates.reopenDate : null,
                disappearAfterMonths: closeDate ? dates.disappearAfterMonths ?? null : null,
                disappearDate: closeDate ? dates.disappearDate ?? null : null,
              });
            }} />
        </label>
        <label className="min-w-0 text-[10px] text-[var(--text-2)]">
          {prefix ? `${prefix}reopening date` : t(t('Reopening date'))}
          <input type="date" className={fieldClass} disabled={!dates.closeDate} aria-invalid={invalid || undefined} aria-describedby={warningId}
            value={dates.reopenDate ?? ''}
            onChange={(e) => {
              const reopenDate = e.target.value || null;
              onChange({
                closeDate: dates.closeDate, reopenDate,
                disappearAfterMonths: reopenDate ? null : dates.disappearAfterMonths ?? null,
                disappearDate: reopenDate ? null : dates.disappearDate ?? null,
              });
            }} />
        </label>
      </div>
      <p id={warningId} aria-live="polite" className={`mt-1.5 text-[10px] ${invalid ? 'text-[var(--danger)]' : 'text-[var(--text-2)]'}`}>
        {invalid ? t(t('Reopening must be after closing.')) : t('Leave reopening blank for a permanent closure.')}
      </p>
      {!dates.reopenDate && (
        <>
          <label className="mt-2 block text-[10px] text-[var(--text-2)]">
            {prefix ? `${prefix}disappears from map after` : t(t('Disappear from map after'))}
            <select aria-label={t(t('Disappear from map after'))} className={fieldClass} disabled={!dates.closeDate}
              value={dates.disappearDate ? DISAPPEAR_DATE_OPTION : (dates.disappearAfterMonths ?? '')}
              onChange={(e) => {
                const v = e.target.value;
                if (v === DISAPPEAR_DATE_OPTION) {
                  onChange({ closeDate: dates.closeDate, reopenDate: dates.reopenDate, disappearAfterMonths: null, disappearDate: dates.disappearDate ?? dates.closeDate ?? null });
                } else {
                  onChange({ closeDate: dates.closeDate, reopenDate: dates.reopenDate, disappearAfterMonths: (v !== '' ? Number(v) : null) as DisappearDelayMonths | null, disappearDate: null });
                }
              }}>
              <option value="">{t(t('Never (keep grey trace)'))}</option>
              {DISAPPEAR_DELAY_OPTIONS.map((m) => <option key={m} value={m}>{formatDisappearDelay(m)}</option>)}
              <option value={DISAPPEAR_DATE_OPTION}>{t(t('On a specific date…'))}</option>
            </select>
          </label>
          {dates.disappearDate !== undefined && dates.disappearDate !== null && (
            <label className="mt-1.5 block text-[10px] text-[var(--text-2)]">
              {prefix ? `${prefix}disappears on` : t('Disappears on')}
              <input type="date" aria-label={t(t('Disappear on date'))} className={fieldClass} value={dates.disappearDate}
                min={dates.closeDate ?? undefined}
                onChange={(e) => onChange({ closeDate: dates.closeDate, reopenDate: dates.reopenDate, disappearAfterMonths: null, disappearDate: e.target.value || null })} />
            </label>
          )}
        </>
      )}
    </div>
  );
}

interface ClosurePickerProps {
  state: AppState;
  activeLine: Line | null;
  draft: ClosureDraft | null;
  onStartPick: () => void;
  onEditClosure: (closure: NetworkClosure) => void;
  onUpdateDraft: (next: ClosureDraft) => void;
  onSelectEntireLine: (lineId: string) => void;
  onToggleStation: (stationId: string) => void;
  onToggleSegment: (segment: ClosureSegment) => void;
  onSaveDraft: () => void;
  onCancelDraft: () => void;
  onDeleteClosure: (id: string) => void;
  /** Continue a line past a permanently closed section, starting from `fromStationId`. */
  onContinueLine?: (segment: ClosureSegment, fromStationId: string) => void;
  continuation?: { lineId: string; afterStationId: string; originStationId?: string } | null;
  onStopContinuation?: () => void;
}

/** Closure editor: pick any track sections and stations directly on the map. */
export function ClosurePickerSection({ state, activeLine, draft, onStartPick, onEditClosure, onUpdateDraft, onSelectEntireLine, onToggleStation, onToggleSegment, onSaveDraft, onCancelDraft, onDeleteClosure, onContinueLine, continuation, onStopContinuation }: ClosurePickerProps) {
  const contLine = continuation ? state.lines[continuation.lineId] : undefined;
  const contStation = continuation ? state.stations[continuation.originStationId ?? continuation.afterStationId] : undefined;
  const stationCount = Object.keys(state.stations).length;
  const saved = Object.values(state.closures ?? {}).sort((a, b) => (parseDate(a.closeDate) ?? 0) - (parseDate(b.closeDate) ?? 0));
  const selectedCount = draft ? draft.stationIds.length + draft.segments.length : 0;
  const canSave = Boolean(draft && selectedCount > 0 && readClosurePeriod(draft));

  return (
    <div className="border-b border-[var(--border)] px-3.5 py-3">
      {contLine && contStation && onStopContinuation && (
        <div className="mb-2.5 flex items-start gap-2 rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 py-2 text-[11px] text-[var(--text)]">
          <span className="min-w-0 flex-1">
            ↪ Continuing Line {lineIdentityAt(contLine).label} from <b>{stationNameAt(contStation)}</b>. Click the map to add stations or waypoints (+ Waypoint mode); each continues from the last one added.
          </span>
          <button type="button" onClick={onStopContinuation} className="font-bold text-[var(--text-2)] hover:text-[var(--text)]" aria-label={t(t('Stop continuing line'))}>✕</button>
        </div>
      )}
      {!draft ? (
        <button type="button" onClick={onStartPick} disabled={stationCount === 0}
          className="w-full rounded-md border border-orange-500/60 bg-orange-500/10 px-3 py-2 text-xs font-bold text-orange-600 transition-colors hover:bg-orange-500/20 disabled:opacity-40 dark:text-orange-400"
          title={stationCount === 0 ? t('Add stations on the map first') : t('Click stations and track sections on the map to close them')}>
          🚧 Select for closure
        </button>
      ) : (
        <div className="space-y-2.5 rounded-lg border-2 border-orange-500/70 bg-[var(--panel-2)] p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-orange-600 dark:text-orange-400">🚧 {draft.id ? t('Editing closure') : t('Selecting on map')}</span>
            <button type="button" onClick={onCancelDraft} className="text-[11px] font-semibold text-[var(--text-2)] hover:text-[var(--text)]">{t(t('✕ Cancel'))}</button>
          </div>
          <p className="text-[10px] leading-snug text-[var(--text-2)]">
            Click <b>track sections</b>{t(t('and'))}<b>{t(t('stations'))}</b> directly on the map to toggle them. A station-only closure keeps trains passing through; a track-only closure leaves boundary stations open. Track that ends in waypoints (no station at its end) is selectable too — it is shown as “end of line”.
          </p>
          {(activeLine || selectedCount > 0) && (
            <div className="flex flex-wrap gap-1.5">
              {activeLine && (
                <button type="button" onClick={() => onSelectEntireLine(activeLine.id)} className={buttonClass + ' !py-1 !text-[10px]'}>+ Entire Line {lineIdentityAt(activeLine).label}</button>
              )}
              {selectedCount > 0 && (
                <button type="button" onClick={() => onUpdateDraft({ ...draft, stationIds: [], segments: [] })} className={buttonClass + ' !py-1 !text-[10px]'}>Clear ({selectedCount})</button>
              )}
            </div>
          )}
          <div className="max-h-36 space-y-1 overflow-y-auto rounded border border-[var(--border)] bg-[var(--panel)] p-2">
            {selectedCount === 0 ? (
              <div className="text-[10px] italic text-[var(--text-2)]">{t(t('Nothing selected yet — click stations or track sections on the map.'))}</div>
            ) : (
              <>
                {draft.stationIds.map((sid) => {
                  const st = state.stations[sid];
                  if (!st) return null;
                  const label = stationNameAt(st);
                  return (
                    <div key={sid} className="flex items-center justify-between gap-1.5 rounded bg-[var(--panel-2)] px-2 py-1 text-[11px]">
                      <span className="min-w-0 truncate">🚉 {label}</span>
                      <button type="button" onClick={() => onToggleStation(sid)} aria-label={`Unselect station ${label}`} className="px-1 font-bold text-[var(--danger)]">×</button>
                    </div>
                  );
                })}
                {draft.segments.map((seg) => {
                  const line = state.lines[seg.lineId];
                  const a = isOpenEndId(seg.fromStationId) ? undefined : state.stations[seg.fromStationId];
                  const b = isOpenEndId(seg.toStationId) ? undefined : state.stations[seg.toStationId];
                  if (!line || (!isOpenEndId(seg.fromStationId) && !a) || (!isOpenEndId(seg.toStationId) && !b)) return null;
                  const endLabel = (id: string) => {
                    if (id === HEAD_ID) return 'start of line';
                    if (id === TAIL_ID) return 'end of line';
                    if (isRetiredId(id)) {
                      const rb = findRetiredBranch(line, id.slice(RETIRED_PREFIX.length));
                      const lastSt = rb ? [...rb.nodes].reverse().find((n): n is StationStop => n.type === t(t('station')) && Boolean(state.stations[n.id])) : undefined;
                      return lastSt ? `${stationNameAt(state.stations[lastSt.id])} (retired)` : 'end of line (retired)';
                    }
                    return state.stations[id] ? stationNameAt(state.stations[id]) : id;
                  };
                  const title = `${endLabel(seg.fromStationId)} – ${endLabel(seg.toStationId)}`;
                  return (
                    <div key={segmentKey(seg.lineId, seg.fromStationId, seg.toStationId)} className="flex items-center justify-between gap-1.5 rounded bg-[var(--panel-2)] px-2 py-1 text-[11px]">
                      <span className="flex min-w-0 items-center gap-1.5 truncate">
                        <span className="inline-flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full text-[9px] font-bold" style={{ background: line.bg, color: line.fg }}>{lineIdentityAt(line).label}</span>
                        <span className="truncate">{title}</span>
                      </span>
                      <button type="button" onClick={() => onToggleSegment(seg)} aria-label={`Unselect section ${title}`} className="px-1 font-bold text-[var(--danger)]">×</button>
                    </div>
                  );
                })}
              </>
            )}
          </div>
          <input type="text" aria-label={t(t('Closure label'))} className={fieldClass} placeholder={t(t('Custom event label (optional)'))} value={draft.title ?? ''} onChange={(e) => onUpdateDraft({ ...draft, title: e.target.value })} />
          <ClosureDateFields required dates={draft} onChange={(d) => onUpdateDraft({ ...draft, closeDate: d.closeDate ?? '', reopenDate: d.reopenDate, disappearAfterMonths: d.disappearAfterMonths ?? null, disappearDate: d.disappearDate ?? null })} />
          <div className="flex gap-2">
            <button type="button" disabled={!canSave} onClick={onSaveDraft} className="flex-1 rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40">{t(t('Save closure'))}</button>
            <button type="button" onClick={onCancelDraft} className={buttonClass}>{t('Cancel')}</button>
          </div>
        </div>
      )}
      {saved.length > 0 && (
        <div className="mt-2.5 space-y-1.5">
          {saved.map((cl) => {
            const period = readClosurePeriod(cl);
            const sum = summarizeNetworkClosure(cl, state, period?.start);
            const editing = draft?.id === cl.id;
            return (
              <div key={cl.id} className={'rounded-md border px-2.5 py-2 text-[11px] ' + (editing ? 'border-orange-500 bg-orange-500/10' : 'border-[var(--border)] bg-[var(--panel-2)]')}>
                <div className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 flex-shrink-0 rounded-full" style={{ background: sum.color }} />
                  <span className="min-w-0 flex-1 truncate font-semibold text-[var(--text)]">{sum.title}</span>
                </div>
                <div className="mt-0.5 truncate text-[10px] text-[var(--text-2)]">{sum.detail}</div>
                {period && (
                  <div className="mt-0.5 text-[10px] font-medium text-[var(--text-2)]">
                    {fmtDate(period.start)}
                    {period.end === null
                      ? ` · Permanent${period.vanish !== null && cl.disappearDate ? ` · vanishes on ${fmtDate(period.vanish)}` : cl.disappearAfterMonths === 0 ? ' · vanishes immediately' : cl.disappearAfterMonths ? ` · vanishes after ${formatDisappearDelay(cl.disappearAfterMonths)}` : ''}`
                      : ` → ${fmtDate(period.end)}`}
                  </div>
                )}
                {period && period.end === null && onContinueLine && (() => {
                  // Offer clean continuation buttons only from open boundary stations (deduplicated per line+station).
                  const seenBtn = new Set<string>();
                  const actions: { key: string; line: Line; sid: string; seg: ClosureSegment; retired: boolean }[] = [];
                  cl.segments.forEach((seg) => {
                    const line = state.lines[seg.lineId];
                    if (!line) return;
                    const retired = isRetiredId(seg.fromStationId) || isRetiredId(seg.toStationId);
                    const candidates = [seg.fromStationId, seg.toStationId].filter((id) => !isOpenEndId(id) && Boolean(state.stations[id]));
                    const openCandidates = candidates.filter((id) => !cl.stationIds.includes(id));
                    const chosen = openCandidates.length ? openCandidates : (retired ? candidates : []);
                    chosen.forEach((sid) => {
                      const k = `${line.id}:${sid}`;
                      if (seenBtn.has(k)) return;
                      seenBtn.add(k);
                      actions.push({ key: k, line, sid, seg, retired });
                    });
                  });
                  if (!actions.length) return null;
                  return (
                    <div className="mt-1.5 flex flex-wrap gap-1.5 text-[10px]">
                      {actions.map(({ key, line, sid, seg, retired }) => {
                        const s = state.stations[sid];
                        if (!s) return null;
                        return (
                          <button key={key} type="button" onClick={() => onContinueLine(seg, sid)}
                            className="rounded border border-[var(--border)] bg-[var(--panel)] px-1.5 py-0.5 font-semibold text-[var(--accent)] hover:border-[var(--accent)]"
                            title={retired ? t('Resume building this continued route from its current end') : t('Retire the closed track to a grey trace and build a new route from this station')}>
                            ↪ Line {lineIdentityAt(line).label}: {retired ? 'resume' : 'continue'} from {stationNameAt(s)}
                          </button>
                        );
                      })}
                    </div>
                  );
                })()}
                <div className="mt-1.5 flex gap-3 text-[10px]">
                  <button type="button" aria-label={`Edit closure: ${sum.title}`} onClick={() => onEditClosure(cl)} className="font-semibold text-[var(--accent)] hover:underline">{t(t('Edit on map'))}</button>
                  <button type="button" aria-label={`Remove closure: ${sum.title}`} onClick={() => onDeleteClosure(cl.id)} className="font-semibold text-[var(--danger)] hover:underline">{t('Remove')}</button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
