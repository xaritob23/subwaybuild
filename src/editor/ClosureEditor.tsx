import { useId, useState, type FormEvent } from 'react';
import { fmtDate, genId, readClosurePeriod } from '../geo';
import type { ClosureDates, Line, SectionClosure, Station } from '../types';

const fieldClass = 'mt-1 w-full min-w-0 rounded-md border border-[var(--border)] bg-[var(--input)] px-2 py-1.5 text-xs text-[var(--text)] disabled:opacity-50';
const buttonClass = 'rounded-md border border-[var(--border)] bg-[var(--panel)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text)] hover:bg-[var(--panel-2)]';

interface DateFieldsProps {
  dates: ClosureDates;
  onChange: (dates: ClosureDates) => void;
  prefix?: string;
  required?: boolean;
}

export function ClosureDateFields({ dates, onChange, prefix = '', required }: DateFieldsProps) {
  const warningId = useId();
  const invalidRange = Boolean(dates.closeDate && dates.reopenDate && !readClosurePeriod(dates));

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
              onChange({ closeDate, reopenDate: closeDate ? dates.reopenDate : null });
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
            onChange={(e) => onChange({ closeDate: dates.closeDate, reopenDate: e.target.value || null })}
          />
        </label>
      </div>
      <p id={warningId} className={`mt-1.5 text-[10px] ${invalidRange ? 'text-[var(--danger)]' : 'text-[var(--text-2)]'}`} aria-live="polite">
        {invalidRange ? 'Reopening must be after closing.' : 'Leave reopening blank for a permanent closure.'}
      </p>
    </div>
  );
}

interface SectionEditorProps {
  line: Line;
  stations: Record<string, Station>;
  editorDate: string;
  onChange: (sections: SectionClosure[]) => void;
}

type Draft = Omit<SectionClosure, 'id'> & { id?: string };

export function SectionClosureEditor({ line, stations, editorDate, onChange }: SectionEditorProps) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState('');
  const sections = line.sectionClosures ?? [];
  const stationIds = Array.from(new Set(line.nodes
    .filter((node) => node.type === 'station' && stations[node.id])
    .map((node) => node.id)));

  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!draft) return;
    if (!stationIds.includes(draft.fromStationId) || !stationIds.includes(draft.toStationId) ||
      draft.fromStationId === draft.toStationId) {
      setError('Choose two different stations on this line.');
      return;
    }
    if (!readClosurePeriod(draft)) {
      setError('Enter a valid closure period.');
      return;
    }
    const next = { ...draft, id: draft.id ?? genId() };
    onChange(draft.id ? sections.map((section) => section.id === draft.id ? next : section) : [...sections, next]);
    setDraft(null);
    setError('');
  };

  return (
    <details className="border-t border-[var(--border)] pt-2 text-[11px]">
      <summary className="cursor-pointer font-semibold text-[var(--text)]">
        Section closures{sections.length ? ` (${sections.length})` : ''}
      </summary>
      <p className="my-2 text-[10px] leading-snug text-[var(--text-2)]">
        Close the track between two stations. Station closures are set separately.
        {line.circular && stationIds.length >= 3 ? ' On a loop, the section follows the route order from start to end.' : ''}
      </p>
      {sections.map((section) => {
        const period = readClosurePeriod(section);
        const name = `${stations[section.fromStationId]?.name ?? 'Start'} to ${stations[section.toStationId]?.name ?? 'End'}`;
        return (
          <div key={section.id} className="mb-2 border-b border-[var(--border)] pb-2">
            <div className="font-semibold">{name}</div>
            {period && (
              <div className="text-[10px] text-[var(--text-2)]">
                {fmtDate(period.start)}{period.end === null ? ' | Permanent' : ` to ${fmtDate(period.end)}`}
              </div>
            )}
            <div className="mt-1.5 flex gap-3">
              <button type="button" aria-label={`Edit closure: ${name}`} className="font-semibold text-[var(--accent)] hover:underline"
                onClick={() => { setDraft(section); setError(''); }}>Edit</button>
              <button type="button" aria-label={`Remove closure: ${name}`} className="text-[var(--danger)] hover:underline"
                onClick={() => {
                  onChange(sections.filter((entry) => entry.id !== section.id));
                  if (draft?.id === section.id) { setDraft(null); setError(''); }
                }}>Remove</button>
            </div>
          </div>
        );
      })}

      {stationIds.length < 2 ? (
        <p className="text-[10px] text-[var(--text-2)]">Add at least two stations to define a section.</p>
      ) : draft ? (
        <form className="space-y-2" onSubmit={save}>
          <div className="grid grid-cols-2 gap-2">
            <label className="min-w-0 text-[10px] text-[var(--text-2)]">
              From station
              <select className={fieldClass} value={draft.fromStationId} required
                onChange={(e) => { setDraft({ ...draft, fromStationId: e.target.value }); setError(''); }}>
                <option value="">Select start</option>
                {stationIds.map((id) => <option key={id} value={id} disabled={id === draft.toStationId}>{stations[id].name}</option>)}
              </select>
            </label>
            <label className="min-w-0 text-[10px] text-[var(--text-2)]">
              To station
              <select className={fieldClass} value={draft.toStationId} required
                onChange={(e) => { setDraft({ ...draft, toStationId: e.target.value }); setError(''); }}>
                <option value="">Select end</option>
                {stationIds.map((id) => <option key={id} value={id} disabled={id === draft.fromStationId}>{stations[id].name}</option>)}
              </select>
            </label>
          </div>
          <ClosureDateFields required dates={draft} onChange={(dates) => {
            setDraft({ ...draft, closeDate: dates.closeDate ?? '', reopenDate: dates.reopenDate });
            setError('');
          }} />
          {error && <p role="alert" className="text-[10px] text-[var(--danger)]">{error}</p>}
          <div className="flex gap-2">
            <button type="submit" className="rounded-md bg-[var(--accent)] px-2.5 py-1.5 text-[11px] font-semibold text-white">Save closure</button>
            <button type="button" className={buttonClass} onClick={() => { setDraft(null); setError(''); }}>Cancel</button>
          </div>
        </form>
      ) : (
        <button type="button" className={buttonClass}
          onClick={() => setDraft({ fromStationId: '', toStationId: '', closeDate: editorDate })}>
          Add section closure
        </button>
      )}
    </details>
  );
}