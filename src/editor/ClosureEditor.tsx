import { useId } from 'react';
import {
  fmtDate,
  formatDisappearDelay,
  lineIdentityAt,
  normalizeDisappearDelay,
  parseDate,
  readClosurePeriod,
  segmentKey,
  stationNameAt,
  summarizeNetworkClosure,
} from '../geo';
import type {
  AppState,
  ClosureDates,
  ClosureSegment,
  DisappearDelayMonths,
  Line,
  NetworkClosure,
} from '../types';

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
  stationIds: string[];
  segments: ClosureSegment[];
}

interface DateFieldsProps {
  dates: ClosureDates;
  onChange: (dates: ClosureDates) => void;
  prefix?: string;
  required?: boolean;
}

export function ClosureDateFields({ dates, onChange, prefix = '', required }: DateFieldsProps) {
  const warningId = useId();
  const invalidRange = Boolean(dates.closeDate && dates.reopenDate && !readClosurePeriod(dates));
  const isPermanent = !dates.reopenDate;

  return (
    <div>
      <div className="grid grid-cols-2 gap-2">
        <label className="min-w-0 text-[10px] text-[var(--text-2)]">
          {prefix ? `${prefix}closing date` : 'Closing date'}
          <input
            type="date"
            className={fieldClass}
            required={required}
            value={dates.closeDate ?? ''}
            onChange={(e) => {
              const closeDate = e.target.value || null;
              onChange({
                closeDate,
                reopenDate: closeDate ? dates.reopenDate : null,
                disappearAfterMonths: closeDate ? dates.disappearAfterMonths ?? null : null,
              });
            }}
          />
        </label>
        <label className="min-w-0 text-[10px] text-[var(--text-2)]">
          {prefix ? `${prefix}reopening date` : 'Reopening date'}
          <input
            type="date"
            className={fieldClass}
            disabled={!dates.closeDate}
            aria-invalid={invalidRange || undefined}
            aria-describedby={warningId}
            value={dates.reopenDate ?? ''}
            onChange={(e) => {
              const reopenDate = e.target.value || null;
              onChange({
                closeDate: dates.closeDate,
                reopenDate,
                disappearAfterMonths: reopenDate ? null : dates.disappearAfterMonths ?? null,
              });
            }}
          />
        </label>
      </div>
      <p
        id={warningId}
        className={`mt-1.5 text-[10px] ${
          invalidRange ? 'text-[var(--danger)]' : 'text-[var(--text-2)]'
        }`}
        aria-live="polite"
      >
        {invalidRange
          ? 'Reopening must be after closing.'
          : 'Leave reopening blank for a permanent closure.'}
      </p>

      {isPermanent && (
        <label className="mt-2 block text-[10px] text-[var(--text-2)]">
          {prefix ? `${prefix}disappears from map after` : 'Disappear from map after'}
          <select
            className={fieldClass}
            disabled={!dates.closeDate}
            value={dates.disappearAfterMonths ?? ''}
            onChange={(e) =>
              onChange({
                closeDate: dates.closeDate,
                reopenDate: dates.reopenDate,
                disappearAfterMonths: normalizeDisappearDelay(e.target.value),
              })
            }
          >
            <option value="">Never (keep grey trace)</option>
            <option value="6">6 months</option>
            <option value="12">1 year</option>
            <option value="60">5 years</option>
            <option value="120">10 years</option>
          </select>
        </label>
      )}
    </div>
  );
}

interface ClosurePickerProps {
  state: AppState;
  activeLine: Line | null;
  editorDate: string;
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
}

export function ClosurePickerSection({
  state,
  activeLine,
  draft,
  onStartPick,
  onEditClosure,
  onUpdateDraft,
  onSelectEntireLine,
  onToggleStation,
  onToggleSegment,
  onSaveDraft,
  onCancelDraft,
  onDeleteClosure,
}: ClosurePickerProps) {
  const stationCount = Object.keys(state.stations).length;
  const savedClosures = Object.values(state.closures ?? {}).sort(
    (a, b) => (parseDate(a.closeDate) ?? 0) - (parseDate(b.closeDate) ?? 0),
  );

  const selectedCount = draft ? draft.stationIds.length + draft.segments.length : 0;
  const validDates = draft ? Boolean(readClosurePeriod(draft)) : false;
  const canSave = Boolean(draft && selectedCount > 0 && validDates);

  return (
    <div className="border-b border-[var(--border)] px-3.5 py-3">
      <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-[var(--text-2)]">
        🚧 Closures
      </div>

      {!draft ? (
        <button
          type="button"
          onClick={onStartPick}
          disabled={stationCount === 0}
          className="w-full rounded-md border border-orange-500/60 bg-orange-500/10 px-3 py-2 text-xs font-bold text-orange-600 transition-colors hover:bg-orange-500/20 disabled:opacity-40 dark:text-orange-400"
          title={
            stationCount === 0
              ? 'Add stations on the map first'
              : 'Click stations and track sections on the map to close them'
          }
        >
          🚧 Select for closure
        </button>
      ) : (
        <div className="space-y-2.5 rounded-lg border-2 border-orange-500/70 bg-[var(--panel-2)] p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-orange-600 dark:text-orange-400">
              🚧 {draft.id ? 'Editing closure' : 'Selecting on map'}
            </span>
            <button
              type="button"
              onClick={onCancelDraft}
              className="text-[11px] font-semibold text-[var(--text-2)] hover:text-[var(--text)]"
            >
              ✕ Cancel
            </button>
          </div>

          <p className="text-[10px] leading-snug text-[var(--text-2)]">
            Click <b>track sections</b> and <b>stations</b> directly on the map to toggle them.
            Closing only a station leaves trains passing through; closing only a track section
            leaves boundary stations open.
          </p>

          {(activeLine || selectedCount > 0) && (
            <div className="flex flex-wrap gap-1.5">
              {activeLine && (
                <button
                  type="button"
                  onClick={() => onSelectEntireLine(activeLine.id)}
                  className={buttonClass + ' !py-1 !text-[10px]'}
                >
                  + Entire Line {activeLine.label}
                </button>
              )}
              {selectedCount > 0 && (
                <button
                  type="button"
                  onClick={() => onUpdateDraft({ ...draft, stationIds: [], segments: [] })}
                  className={buttonClass + ' !py-1 !text-[10px]'}
                >
                  Clear ({selectedCount})
                </button>
              )}
            </div>
          )}

          {/* Selected stations & track segments */}
          <div className="max-h-36 space-y-1 overflow-y-auto rounded border border-[var(--border)] bg-[var(--panel)] p-2">
            {selectedCount === 0 ? (
              <div className="text-[10px] italic text-[var(--text-2)]">
                Nothing selected yet — click stations or track segments on the map.
              </div>
            ) : (
              <>
                {draft.stationIds.map((sid) => {
                  const st = state.stations[sid];
                  if (!st) return null;
                  const label = stationNameAt(st);
                  return (
                    <div
                      key={sid}
                      className="flex items-center justify-between gap-1.5 rounded bg-[var(--panel-2)] px-2 py-1 text-[11px]"
                    >
                      <span className="min-w-0 truncate">🚉 {label}</span>
                      <button
                        type="button"
                        onClick={() => onToggleStation(sid)}
                        aria-label={`Unselect station ${label}`}
                        className="px-1 font-bold text-[var(--danger)]"
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
                {draft.segments.map((seg) => {
                  const line = state.lines[seg.lineId];
                  const fromSt = state.stations[seg.fromStationId];
                  const toSt = state.stations[seg.toStationId];
                  if (!line || !fromSt || !toSt) return null;
                  const segTitle = `${stationNameAt(fromSt)} – ${stationNameAt(toSt)}`;
                  return (
                    <div
                      key={segmentKey(seg.lineId, seg.fromStationId, seg.toStationId)}
                      className="flex items-center justify-between gap-1.5 rounded bg-[var(--panel-2)] px-2 py-1 text-[11px]"
                    >
                      <span className="flex min-w-0 items-center gap-1.5 truncate">
                        <span
                          className="inline-flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full text-[9px] font-bold"
                          style={{ background: line.bg, color: line.fg }}
                        >
                          {lineIdentityAt(line).label}
                        </span>
                        <span className="truncate">{segTitle}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => onToggleSegment(seg)}
                        aria-label={`Unselect section ${segTitle}`}
                        className="px-1 font-bold text-[var(--danger)]"
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </>
            )}
          </div>

          <input
            type="text"
            className={fieldClass}
            placeholder="Custom event label (optional)"
            value={draft.title ?? ''}
            onChange={(e) => onUpdateDraft({ ...draft, title: e.target.value })}
          />

          <ClosureDateFields
            required
            dates={draft}
            onChange={(dates) =>
              onUpdateDraft({
                ...draft,
                closeDate: dates.closeDate ?? '',
                reopenDate: dates.reopenDate,
                disappearAfterMonths: dates.disappearAfterMonths ?? null,
              })
            }
          />

          <div className="flex gap-2">
            <button
              type="button"
              disabled={!canSave}
              onClick={onSaveDraft}
              className="flex-1 rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40"
            >
              Save closure
            </button>
            <button type="button" onClick={onCancelDraft} className={buttonClass}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {savedClosures.length > 0 && (
        <div className="mt-2.5 space-y-1.5">
          {savedClosures.map((cl) => {
            const period = readClosurePeriod(cl);
            const sum = summarizeNetworkClosure(cl, state, period?.start);
            const isEditing = draft?.id === cl.id;
            return (
              <div
                key={cl.id}
                className={
                  'rounded-md border px-2.5 py-2 text-[11px] ' +
                  (isEditing
                    ? 'border-orange-500 bg-orange-500/10'
                    : 'border-[var(--border)] bg-[var(--panel-2)]')
                }
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className="h-2.5 w-2.5 flex-shrink-0 rounded-full"
                    style={{ background: sum.color }}
                  />
                  <span className="min-w-0 flex-1 truncate font-semibold text-[var(--text)]">
                    {sum.title}
                  </span>
                </div>
                <div className="mt-0.5 truncate text-[10px] text-[var(--text-2)]">
                  {sum.detail}
                </div>
                {period && (
                  <div className="mt-0.5 text-[10px] font-medium text-[var(--text-2)]">
                    {fmtDate(period.start)}
                    {period.end === null
                      ? ` · Permanent${
                          cl.disappearAfterMonths
                            ? ` · vanishes after ${formatDisappearDelay(cl.disappearAfterMonths)}`
                            : ''
                        }`
                      : ` → ${fmtDate(period.end)}`}
                  </div>
                )}
                <div className="mt-1.5 flex gap-3 text-[10px]">
                  <button
                    type="button"
                    aria-label={`Edit closure: ${sum.title}`}
                    onClick={() => onEditClosure(cl)}
                    className="font-semibold text-[var(--accent)] hover:underline"
                  >
                    Edit on map
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove closure: ${sum.title}`}
                    onClick={() => onDeleteClosure(cl.id)}
                    className="font-semibold text-[var(--danger)] hover:underline"
                  >
                    Remove
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
