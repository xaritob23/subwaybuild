import { useState } from 'react';
import type {
  AppState, ClosureSegment, Line, MapEvent, NetworkClosure, Station, StationStop, WaypointNode,
} from '../types';
import {
  countWaypointMoves, fmtDate, interchangeEffectiveDate, interchangeNaturalDate, lineEffectiveDate,
  lineIdentityAt, parseDate, readClosurePeriod, resolveSharedStretch, sortStationMoves, stationEffectiveDate,
  stationNameAt, stepIsoDate, stopEffectiveStart, stopNaturalStart,
} from '../geo';
import type { AppState as AppStateT, Line as LineT, SharedStretchNode } from '../types';
import { ClosureDateFields, ClosurePickerSection, type ClosureDraft } from './ClosureEditor';

export interface PanelProps {
  state: AppState;
  events: MapEvent[];
  activeLineId: string | null;
  selectedStationId: string | null;
  selectedWaypointId: string | null;
  closureDraft: ClosureDraft | null;
  editMode: 'station' | 'waypoint' | 'shared';
  dark: boolean;
  editorDate: string;
  recordMoves: boolean;
  autoStepMonths: number;
  appearance: { stationScale: number; lineWidth: number };
  mobileOpen: boolean;
  setActiveLineId: (id: string | null) => void;
  setEditMode: (m: 'station' | 'waypoint' | 'shared') => void;
  sharedDraft: { hostLineId: string | null; fromNode: string | null } | null;
  onStartSharedPick: () => void;
  onCancelSharedPick: () => void;
  onAddSharedStretch: (hostLineId: string, fromNode: string, toNode: string) => void;
  onUpdateSharedStretch: (lineId: string, nodeId: string, patch: { fromDate?: string | null; toDate?: string | null }) => void;
  onDeleteSharedStretch: (lineId: string, nodeId: string) => void;
  setSelectedStationId: (id: string | null) => void;
  setSelectedWaypointId: (id: string | null) => void;
  setEditorDate: (d: string) => void;
  setRecordMoves: (record: boolean) => void;
  setAutoStepMonths: (m: number) => void;
  setAppearance: (next: { stationScale: number; lineWidth: number }) => void;
  onToggleDark: () => void;
  onToggleMobile: () => void;
  onSearch: (q: string) => void;
  onAddLine: (def: { label: string; title: string; bg: string; fg: string; openDate: string | null }) => void;
  onUpdateLine: (id: string, patch: Partial<Line>) => void;
  onAddLineRename: (lineId: string) => void;
  onUpdateLineRename: (lineId: string, renameId: string, patch: { date?: string; title?: string; label?: string }) => void;
  onDeleteLineRename: (lineId: string, renameId: string) => void;
  onDeleteLine: (id: string) => void;
  onUpdateStation: (id: string, patch: Partial<Station>) => void;
  onAddStationRename: (stationId: string) => void;
  onUpdateStationRename: (stationId: string, renameId: string, patch: { date?: string; name?: string }) => void;
  onDeleteStationRename: (stationId: string, renameId: string) => void;
  onUpdateStationMoveDate: (stationId: string, moveId: string, date: string) => void;
  onDeleteStationMove: (stationId: string, moveId: string) => void;
  onUpdateStopDate: (lineId: string, stationId: string, date: string | null) => void;
  onUpdateTransferDate: (id: string, date: string | null) => void;
  onAddStationToActiveLine: (sid: string) => void;
  onDeleteStation: (id: string) => void;
  onFocusStation: (id: string) => void;
  onStartClosurePick: () => void;
  onEditClosure: (closure: NetworkClosure) => void;
  onUpdateClosureDraft: (next: ClosureDraft) => void;
  onSelectEntireLineClosure: (lineId: string) => void;
  onToggleClosureStation: (stationId: string) => void;
  onToggleClosureSegment: (segment: ClosureSegment) => void;
  onSaveClosureDraft: () => void;
  onCancelClosureDraft: () => void;
  onDeleteClosure: (id: string) => void;
  onUpdateWaypointEventDate: (lineId: string, wpId: string, idx: number, date: string | null) => void;
  onDeleteWaypointEvent: (lineId: string, wpId: string, idx: number) => void;
  onDeleteWaypoint: (lineId: string, wpId: string) => void;
  onLoadDemo: () => void;
  onHelp: () => void;
  onSave: () => void;
  onLoad: () => void;
  onAnimate: () => void;
  onClearAll: () => void;
}

const inputCls =
  'w-full rounded-md border border-[var(--border)] bg-[var(--input)] px-2.5 py-1.5 text-xs text-[var(--text)] outline-none focus:border-[var(--accent)]';
const btnCls =
  'rounded-md border border-[var(--border)] bg-[var(--panel)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text)] hover:bg-[var(--panel-2)]';

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-[var(--text-2)]">{children}</div>;
}

const APPEARANCE_MIN = 0.5;
const APPEARANCE_MAX = 2.5;

/**
 * Shared stretches of the active line: run along another line's tracks.
 * The stations of the stretch get a gradient of both lines' colours and are not interchanges.
 */
function SharedStretchPanel({ state, line, draft, active, editorDate, onStart, onCancel, onRemove, onUpdate }: {
  state: AppStateT;
  line: LineT;
  draft: { hostLineId: string | null; fromNode: string | null } | null;
  active: boolean;
  editorDate: string;
  onStart: () => void;
  onCancel: () => void;
  onRemove: (nodeId: string) => void;
  onUpdate: (nodeId: string, patch: { fromDate?: string | null; toDate?: string | null }) => void;
}) {
  const stretches = line.nodes.filter((n): n is SharedStretchNode => n.type === 'shared');
  const nameOf = (lineId: string, nodeId: string) => {
    const host = state.lines[lineId];
    const n = host?.nodes.find((x) => x.type !== 'shared' && x.id === nodeId);
    if (!n || n.type === 'shared') return nodeId;
    return n.type === 'station' ? stationNameAt(state.stations[n.id]) : 'waypoint';
  };
  const otherLines = Object.values(state.lines).filter((l) => l.id !== line.id && !l.nodes.some((n) => n.type === 'shared'));
  return (
    <div className="rounded-md border border-[var(--border)] bg-[var(--panel)] p-2 text-[11px]">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="font-semibold text-[var(--text)]">⇉ Run along another line</span>
        {draft && (
          <button type="button" onClick={onCancel} className="text-[10px] font-semibold text-[var(--text-2)] hover:text-[var(--text)]">✕ Cancel</button>
        )}
      </div>
      {!draft ? (
        <>
          <button type="button" onClick={onStart} disabled={!active || otherLines.length === 0}
            className="w-full rounded-md bg-[var(--accent)] py-1.5 text-[11px] font-bold text-white disabled:opacity-40">
            {active ? 'Pick stretch on map…' : 'Select “⇉ Along line” mode first'}
          </button>
          <p className="mt-1 text-[10px] leading-snug text-[var(--text-2)]">
            Then click two nodes (stations or waypoints) of another line. Every station between them is shared:
            both lines run side by side there, the stations get a gradient of both colours and do <b>not</b> become interchanges.
          </p>
        </>
      ) : (
        <div className="rounded border border-[var(--accent)] bg-[var(--accent-soft)] p-2">
          <p className="text-[10px] font-semibold text-[var(--text)]">
            {draft.hostLineId
              ? <>Start: <b>{nameOf(draft.hostLineId, draft.fromNode ?? '')}</b> ({lineIdentityAt(state.lines[draft.hostLineId]).displayName}). Now click the <b>end</b> node on the same line.</>
              : 'Click the START node (station or waypoint) on another line…'}
          </p>
        </div>
      )}
      {stretches.length > 0 && (
        <div className="mt-2 space-y-1.5">
          {stretches.map((n) => {
            const r = resolveSharedStretch(n, state);
            const host = state.lines[n.lineId];
            return (
              <div key={n.id} className="space-y-1 rounded border border-[var(--border)] bg-[var(--panel-2)] p-2">
                <div className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 flex-shrink-0 rounded-full" style={{ background: host?.bg ?? '#888' }} />
                  <span className="min-w-0 flex-1 truncate font-semibold text-[var(--text)]">
                    {host ? `${nameOf(n.lineId, n.fromNode)} – ${nameOf(n.lineId, n.toNode)} · ${lineIdentityAt(host).displayName}` : 'host line missing'}
                  </span>
                  <button type="button" aria-label="Remove shared stretch" onClick={() => onRemove(n.id)} className="px-1 text-xs font-bold text-[var(--danger)]">×</button>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="text-[10px] text-[var(--text-2)]">Runs from
                    <input type="date" aria-label="Shared stretch start date" className={inputCls + ' mt-0.5'} value={n.fromDate ?? ''}
                      onChange={(e) => onUpdate(n.id, { fromDate: e.target.value || null })} />
                  </label>
                  <label className="text-[10px] text-[var(--text-2)]">Leaves (optional)
                    <input type="date" aria-label="Shared stretch end date" className={inputCls + ' mt-0.5'} value={n.toDate ?? ''}
                      onChange={(e) => onUpdate(n.id, { toDate: e.target.value || null })} />
                  </label>
                </div>
                {r && r.members.filter((m) => m.kind === 'station').length === 1 && (
                  <p className="text-[10px] text-[var(--warning)]">A stretch needs at least two host stations.</p>
                )}
                <span className="hidden">{editorDate}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Compact appearance row (0.5× … 2.5×) shared by the editor panel and the player. */
export function AppearanceControls({ value, onChange }: {
  value: { stationScale: number; lineWidth: number };
  onChange: (next: { stationScale: number; lineWidth: number }) => void;
}) {
  const pct = (v: number) => ((v - APPEARANCE_MIN) / (APPEARANCE_MAX - APPEARANCE_MIN)) * 100;
  const Row = ({ id, icon, label, v, set }: { id: string; icon: string; label: string; v: number; set: (n: number) => void }) => (
    <div className="flex items-center gap-2 text-[11px] text-[var(--text-2)]">
      <span className="w-4 text-center" aria-hidden="true">{icon}</span>
      <label htmlFor={id} className="w-[92px]">{label}</label>
      <input id={id} type="range" min={APPEARANCE_MIN} max={APPEARANCE_MAX} step={0.1} value={v}
        onChange={(e) => set(Math.round(Math.min(APPEARANCE_MAX, Math.max(APPEARANCE_MIN, Number(e.target.value))) * 10) / 10)}
        className="tl-range min-w-0 flex-1" style={{ background: `linear-gradient(to right, var(--accent) ${pct(v)}%, var(--switch-off) ${pct(v)}%)` }} />
      <span className="w-[34px] text-right font-semibold tabular-nums text-[var(--text)]">{v.toFixed(1)}×</span>
    </div>
  );
  return (
    <div className="space-y-1.5">
      <Row id="app-station" icon="🚉" label="Station size" v={value.stationScale} set={(n) => onChange({ ...value, stationScale: n })} />
      <Row id="app-linewidth" icon="🚇" label="Line thickness" v={value.lineWidth} set={(n) => onChange({ ...value, lineWidth: n })} />
    </div>
  );
}

export default function Panel(props: PanelProps) {
  const {
    state, events, activeLineId, selectedStationId, selectedWaypointId, editMode, dark, editorDate,
    recordMoves, autoStepMonths, mobileOpen,
  } = props;
  const [searchQ, setSearchQ] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [nf, setNf] = useState({ label: '', title: '', bg: '#e53935', fg: '#ffffff', openDate: '' });
  const [nfDateTouched, setNfDateTouched] = useState(false);
  const [routeOpen, setRouteOpen] = useState(true);

  const activeLine = activeLineId ? state.lines[activeLineId] ?? null : null;
  const selStation = selectedStationId ? state.stations[selectedStationId] ?? null : null;

  let selWaypoint: { line: Line; wp: WaypointNode } | null = null;
  if (selectedWaypointId) {
    for (const l of Object.values(state.lines)) {
      const found = l.nodes.find((n): n is WaypointNode => n.type === 'waypoint' && n.id === selectedWaypointId);
      if (found) { selWaypoint = { line: l, wp: found }; break; }
    }
  }

  const moves = countWaypointMoves(state);
  const stationCount = Object.keys(state.stations).length;
  const lineCount = Object.keys(state.lines).length;
  const effectiveNewLineDate = nfDateTouched ? nf.openDate : editorDate;

  const addLine = () => {
    if (!nf.label.trim()) return;
    props.onAddLine({ label: nf.label.trim().slice(0, 4), title: nf.title.trim() || nf.label.trim(), bg: nf.bg, fg: nf.fg, openDate: effectiveNewLineDate || null });
    setNf({ label: '', title: '', bg: '#0b5fd1', fg: '#ffffff', openDate: '' });
    setNfDateTouched(false);
    setAddOpen(false);
  };

  const activeStop = activeLine?.nodes.find((n): n is StationStop => n.type === 'station' && n.id === selStation?.id);
  const stationLines = selStation ? Object.values(state.lines).filter((line) => line.nodes.some((node) => node.type === 'station' && node.id === selStation.id)) : [];
  const stationTransfers = selStation ? Object.values(state.transfers ?? {}).filter((t) => t.a === selStation.id || t.b === selStation.id) : [];
  const stationMoves = selStation ? sortStationMoves(selStation.moves ?? []) : [];
  const transferInfo = selStation
    ? (() => {
        const explicit = parseDate(selStation.transferDate);
        const natural = interchangeNaturalDate(selStation.id, state);
        const effective = interchangeEffectiveDate(selStation.id, state);
        return { explicit, natural, effective, tooEarly: explicit !== null && natural !== null && natural > explicit };
      })()
    : null;

  return (
    <div
      className={
        'flex h-full w-[330px] max-w-[88vw] flex-shrink-0 flex-col border-l border-[var(--border)] bg-[var(--panel)] shadow-lg transition-transform duration-300 ' +
        'absolute right-0 top-0 bottom-0 z-[850] md:static md:translate-x-0 ' +
        (mobileOpen ? 'translate-x-0' : 'translate-x-full')
      }
    >
      <div className="flex items-center gap-2 border-b border-[var(--border)] bg-[var(--panel-2)] px-3.5 py-3">
        <span className="text-lg">🚇</span>
        <h1 className="flex-1 truncate text-[15px] font-bold text-[var(--text)]">Metro Timeline Studio</h1>
        <button onClick={props.onHelp} className={btnCls} title="Tutorial">❓</button>
        <button onClick={props.onToggleDark} className={btnCls} title="Toggle theme">{dark ? '☀️' : '🌙'}</button>
        <button onClick={props.onToggleMobile} className={btnCls + ' md:hidden'}>✕</button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Search */}
        <div className="border-b border-[var(--border)] px-3.5 py-3">
          <SectionTitle>Search location</SectionTitle>
          <div className="flex gap-1.5">
            <input className={inputCls} placeholder="e.g. Moscow, London, Berlin" value={searchQ} onChange={(e) => setSearchQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') props.onSearch(searchQ); }} />
            <button onClick={() => props.onSearch(searchQ)} className={btnCls + ' !bg-[var(--accent)] !text-white'}>Find</button>
          </div>
        </div>

        {/* Event date */}
        <div className="border-b border-[var(--border)] px-3.5 py-3">
          <SectionTitle>📅 Event date</SectionTitle>
          <input type="date" aria-label="Event date" className={inputCls} value={editorDate} onChange={(e) => props.setEditorDate(e.target.value)} />
          <div className="mt-1.5 flex gap-1">
            {[['+1m', 1], ['+6m', 6], ['+1y', 12], ['+5y', 60]].map(([lbl, m]) => (
              <button key={lbl as string} onClick={() => props.setEditorDate(stepIsoDate(editorDate, m as number))}
                className="flex-1 rounded border border-[var(--border)] bg-[var(--panel-2)] py-1 text-[10px] font-semibold text-[var(--text)] hover:border-[var(--accent)]">
                {lbl}
              </button>
            ))}
          </div>
          <label className="mt-2 flex items-center justify-between text-[11px] text-[var(--text-2)]">
            <span>Auto-advance per new station</span>
            <select value={autoStepMonths} onChange={(e) => props.setAutoStepMonths(Number(e.target.value))}
              className="rounded border border-[var(--border)] bg-[var(--input)] px-1.5 py-0.5 text-[11px] text-[var(--text)]">
              <option value={0}>Off</option><option value={1}>+1 month</option><option value={6}>+6 months</option><option value={12}>+1 year</option>
            </select>
          </label>
          <label className="mt-2 flex items-center gap-2 text-[11px] font-semibold">
            <input type="checkbox" className="accent-[var(--accent)]" checked={recordMoves} onChange={(e) => props.setRecordMoves(e.target.checked)} />
            Record moves (waypoints &amp; stations)
          </label>
          <p className="mt-1.5 text-[10px] leading-snug text-[var(--text-2)]">
            {recordMoves
              ? 'New stations, dragged waypoints and relocated stations get a dated keyframe on the event date.'
              : 'Drags affect only the editor. The animation keeps every recorded keyframe.'}
          </p>
        </div>

        {/* Appearance */}
        <div className="border-b border-[var(--border)] px-3.5 py-3">
          <SectionTitle>🎨 Appearance (animation)</SectionTitle>
          <AppearanceControls value={props.appearance} onChange={props.setAppearance} />
          <button onClick={() => props.setAppearance({ stationScale: 1, lineWidth: 1 })} disabled={props.appearance.stationScale === 1 && props.appearance.lineWidth === 1}
            className={btnCls + ' mt-2 w-full !py-1 !text-[10px]'}>↺ Reset to default</button>
        </div>

        {/* Lines */}
        <div className="border-b border-[var(--border)] px-3.5 py-3">
          <SectionTitle>Lines</SectionTitle>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {Object.values(state.lines).map((l) => {
              const latest = lineIdentityAt(l);
              const init = l.title || l.label;
              return (
                <button key={l.id} onClick={() => props.setActiveLineId(activeLineId === l.id ? null : l.id)}
                  title={latest.displayName !== init ? `${init} → ${latest.displayName}` : latest.displayName}
                  className={'flex h-9 w-9 items-center justify-center rounded-full border-2 text-[13px] font-bold transition-transform hover:scale-110 ' +
                    (activeLineId === l.id ? 'scale-110 border-[var(--text)] shadow-[0_0_0_3px_var(--accent-soft)]' : 'border-transparent')}
                  style={{ background: l.bg, color: l.fg }}>
                  {latest.label}
                </button>
              );
            })}
            {!lineCount && <span className="text-[11px] italic text-[var(--text-2)]">No lines yet — add one or load the demo below.</span>}
          </div>
          <div className="flex gap-1.5">
            <button onClick={() => { setAddOpen((v) => !v); setNfDateTouched(false); }} className={btnCls + ' flex-1 text-left'}>{addOpen ? '− Cancel' : '+ Add Line'}</button>
            {stationCount === 0 && (
              <button onClick={props.onLoadDemo} title="Load a sample multi-line metro with historical dates"
                className="rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent)] hover:opacity-90">✨ Demo Metro</button>
            )}
          </div>
          {addOpen && (
            <div className="mt-2 space-y-2 rounded-md border border-[var(--border)] bg-[var(--panel-2)] p-2.5">
              <input className={inputCls} placeholder="Label (1–4 chars, e.g. 1 or M1)" maxLength={4} value={nf.label} onChange={(e) => setNf({ ...nf, label: e.target.value })} />
              <input className={inputCls} placeholder="Title (e.g. Red Line)" value={nf.title} onChange={(e) => setNf({ ...nf, title: e.target.value })} />
              <div className="flex gap-2">
                <label className="flex-1 text-[10px] text-[var(--text-2)]">Background
                  <input type="color" className="mt-0.5 h-7 w-full cursor-pointer rounded border border-[var(--border)]" value={nf.bg} onChange={(e) => setNf({ ...nf, bg: e.target.value })} />
                </label>
                <label className="flex-1 text-[10px] text-[var(--text-2)]">Text
                  <input type="color" className="mt-0.5 h-7 w-full cursor-pointer rounded border border-[var(--border)]" value={nf.fg} onChange={(e) => setNf({ ...nf, fg: e.target.value })} />
                </label>
              </div>
              <label className="block text-[10px] text-[var(--text-2)]">
                Line opening date (defaults to the event date)
                <input type="date" aria-label="New line opening date" className={inputCls + ' mt-0.5'} value={effectiveNewLineDate}
                  onChange={(e) => { setNfDateTouched(true); setNf({ ...nf, openDate: e.target.value }); }} />
              </label>
              <button onClick={addLine} className="w-full rounded-md bg-[var(--accent)] py-1.5 text-xs font-bold text-white">Add Line</button>
            </div>
          )}

          {activeLine && (
            <div className="mt-2 space-y-2 rounded-md border border-[var(--border)] bg-[var(--panel-2)] p-2.5">
              <div className="flex items-center gap-2">
                <span className="h-3.5 w-3.5 rounded-full" style={{ background: activeLine.bg }} />
                <span className="min-w-0 flex-1 truncate text-xs font-bold text-[var(--text)]">
                  {(() => {
                    const latest = lineIdentityAt(activeLine);
                    const init = activeLine.title || activeLine.label;
                    return latest.displayName !== init ? `${init} → ${latest.displayName}` : latest.displayName;
                  })()}
                </span>
                <button onClick={() => props.setActiveLineId(null)} className={btnCls}>✕</button>
              </div>
              <div className="flex gap-1">
                {([
                  ['station', '+ Station'],
                  ['waypoint', '+ Waypoint'],
                  ['shared', '⇉ Along line'],
                ] as const).map(([mode, label]) => (
                  <button key={mode} onClick={() => { props.setEditMode(mode); if (mode !== 'shared') props.onCancelSharedPick(); }}
                    title={mode === 'shared' ? 'Extend this line along another line: click two nodes (station or waypoint) of the other line' : undefined}
                    className={'flex-1 rounded-md border px-1.5 py-1.5 text-[11px] font-semibold whitespace-nowrap ' +
                      (editMode === mode ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border)] text-[var(--text-2)]')}>
                    {label}
                  </button>
                ))}
              </div>
              <SharedStretchPanel
                state={state}
                line={activeLine}
                draft={props.sharedDraft}
                active={editMode === 'shared'}
                editorDate={editorDate}
                onStart={props.onStartSharedPick}
                onCancel={props.onCancelSharedPick}
                onRemove={(nodeId) => props.onDeleteSharedStretch(activeLine.id, nodeId)}
                onUpdate={(nodeId, patch) => props.onUpdateSharedStretch(activeLine.id, nodeId, patch)}
              />
              <label className="flex items-center justify-between text-[11px] text-[var(--text)]">⟳ Circular
                <input type="checkbox" checked={activeLine.circular} onChange={(e) => props.onUpdateLine(activeLine.id, { circular: e.target.checked })} />
              </label>
              <label className="flex items-center justify-between text-[11px] text-[var(--text)]">〜 Smooth
                <input type="checkbox" checked={activeLine.smooth} onChange={(e) => props.onUpdateLine(activeLine.id, { smooth: e.target.checked })} />
              </label>

              <details className="text-[11px]">
                <summary className="cursor-pointer font-semibold text-[var(--text-2)]">✎ Edit line settings</summary>
                <div className="mt-2 space-y-2">
                  <div className="flex gap-2">
                    <label className="w-20 flex-shrink-0 text-[10px] text-[var(--text-2)]">{(activeLine.renames?.length ?? 0) > 0 ? 'Initial badge' : 'Badge'}
                      <input className={inputCls + ' mt-0.5'} placeholder="Label" maxLength={4} value={activeLine.label}
                        onChange={(e) => props.onUpdateLine(activeLine.id, { label: e.target.value.slice(0, 4) })} />
                    </label>
                    <label className="min-w-0 flex-1 text-[10px] text-[var(--text-2)]">{(activeLine.renames?.length ?? 0) > 0 ? 'Initial title (at opening)' : 'Title'}
                      <input className={inputCls + ' mt-0.5'} placeholder="Title" value={activeLine.title} onChange={(e) => props.onUpdateLine(activeLine.id, { title: e.target.value })} />
                    </label>
                  </div>
                  <div className="border-t border-[var(--border)] pt-2">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-[var(--text)]">🏷️ Line name history (renames)</span>
                      <button type="button" onClick={() => props.onAddLineRename(activeLine.id)} className={btnCls + ' !px-2 !py-0.5 !text-[10px]'}>+ Add rename</button>
                    </div>
                    {!(activeLine.renames && activeLine.renames.length > 0) ? (
                      <p className="text-[10px] text-[var(--text-2)]">No line renamings recorded. Add one to change this line’s name/badge on a specific date in the animation.</p>
                    ) : (
                      <div className="space-y-1.5">
                        {activeLine.renames.map((r, idx) => {
                          const rTs = parseDate(r.date);
                          const openTs = lineEffectiveDate(activeLine, state);
                          return (
                            <div key={r.id} className="space-y-1 rounded border border-[var(--border)] bg-[var(--panel)] p-2">
                              <div className="flex items-center gap-1.5">
                                <span className="text-[10px] font-semibold text-[var(--text-2)]">Line rename #{idx + 1}</span>
                                <input type="date" aria-label={`Line rename ${idx + 1} date`} value={r.date}
                                  className="ml-auto rounded border border-[var(--border)] bg-[var(--input)] px-1.5 py-0.5 text-[11px] text-[var(--text)]"
                                  onChange={(e) => props.onUpdateLineRename(activeLine.id, r.id, { date: e.target.value })} />
                                <button type="button" aria-label={`Remove line rename ${idx + 1}`} onClick={() => props.onDeleteLineRename(activeLine.id, r.id)}
                                  className="px-1 text-xs font-bold text-[var(--danger)]" title="Remove line rename">×</button>
                              </div>
                              <div className="flex gap-1.5">
                                <input type="text" aria-label={`Line rename ${idx + 1} badge`} placeholder={activeLine.label} maxLength={4}
                                  className={inputCls + ' !w-16 flex-shrink-0 text-center'} value={r.label ?? ''}
                                  onChange={(e) => props.onUpdateLineRename(activeLine.id, r.id, { label: e.target.value.slice(0, 4) })}
                                  title="Optional new short badge (leave blank to keep previous)" />
                                <input type="text" aria-label={`Line rename ${idx + 1} new title`} placeholder="New line title" className={inputCls + ' min-w-0 flex-1'}
                                  value={r.title} onChange={(e) => props.onUpdateLineRename(activeLine.id, r.id, { title: e.target.value })} />
                              </div>
                              {rTs !== null && openTs !== null && rTs <= openTs && (
                                <p className="text-[10px] text-[var(--warning)]">Date is on/before line opening — set a later date to animate the rename.</p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <input type="color" aria-label="Line background colour" className="h-7 flex-1 cursor-pointer rounded border border-[var(--border)]" value={activeLine.bg} onChange={(e) => props.onUpdateLine(activeLine.id, { bg: e.target.value })} />
                    <input type="color" aria-label="Line text colour" className="h-7 flex-1 cursor-pointer rounded border border-[var(--border)]" value={activeLine.fg} onChange={(e) => props.onUpdateLine(activeLine.id, { fg: e.target.value })} />
                  </div>
                  <label className="block text-[10px] text-[var(--text-2)]">Description (shown in the animation legend)
                    <input className={inputCls + ' mt-0.5'} placeholder="e.g. North–south trunk through the centre" value={activeLine.description ?? ''}
                      onChange={(e) => props.onUpdateLine(activeLine.id, { description: e.target.value })} />
                  </label>
                  <label className="block text-[10px] text-[var(--text-2)]">Line opening date
                    <input type="date" className={inputCls + ' mt-0.5'} value={activeLine.openDate ?? ''} onChange={(e) => props.onUpdateLine(activeLine.id, { openDate: e.target.value || null })} />
                  </label>
                  <ClosureDateFields prefix="Line " dates={activeLine} onChange={(d) => props.onUpdateLine(activeLine.id, d)} />
                  <button onClick={() => { if (window.confirm('Delete this line? Stations used only by it will be removed.')) props.onDeleteLine(activeLine.id); }}
                    className="w-full rounded-md border border-[var(--danger)] py-1.5 text-[11px] font-bold text-[var(--danger)]">Delete line</button>
                </div>
              </details>
            </div>
          )}
        </div>

        <ClosurePickerSection state={state} activeLine={activeLine} draft={props.closureDraft}
          onStartPick={props.onStartClosurePick} onEditClosure={props.onEditClosure} onUpdateDraft={props.onUpdateClosureDraft}
          onSelectEntireLine={props.onSelectEntireLineClosure} onToggleStation={props.onToggleClosureStation}
          onToggleSegment={props.onToggleClosureSegment} onSaveDraft={props.onSaveClosureDraft}
          onCancelDraft={props.onCancelClosureDraft} onDeleteClosure={props.onDeleteClosure} />

        {/* Station inspector */}
        {selStation && !props.closureDraft && (
          <div className="border-b border-[var(--border)] bg-[var(--panel-2)]/50 px-3.5 py-3">
            <div className="mb-2 flex items-center">
              <SectionTitle>🚉 Station inspector</SectionTitle>
              <button onClick={() => props.setSelectedStationId(null)} className="-mt-2 ml-auto text-xs text-[var(--text-2)]">✕</button>
            </div>
            <div className="space-y-2">
              <label className="block text-[10px] text-[var(--text-2)]">{(selStation.renames?.length ?? 0) > 0 ? 'Initial name (at opening)' : 'Station name'}
                <input className={inputCls + ' mt-0.5'} value={selStation.name} placeholder="Station name" onChange={(e) => props.onUpdateStation(selStation.id, { name: e.target.value })} />
              </label>
              <label className="block text-[10px] text-[var(--text-2)]">Opening date
                <input type="date" className={inputCls + ' mt-0.5'} value={selStation.openDate ?? ''} onChange={(e) => props.onUpdateStation(selStation.id, { openDate: e.target.value || null })} />
              </label>

              {/* Name history */}
              <div className="border-t border-[var(--border)] pt-2">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[var(--text)]">🏷️ Name history (renames)</span>
                  <button type="button" onClick={() => props.onAddStationRename(selStation.id)} className={btnCls + ' !px-2 !py-0.5 !text-[10px]'}>+ Add rename</button>
                </div>
                {!(selStation.renames && selStation.renames.length > 0) ? (
                  <p className="text-[10px] text-[var(--text-2)]">No renamings recorded. Add one to change this station’s name on a specific date in the animation.</p>
                ) : (
                  <div className="space-y-1.5">
                    {selStation.renames.map((r, idx) => {
                      const rTs = parseDate(r.date);
                      const openTs = stationEffectiveDate(selStation.id, state);
                      return (
                        <div key={r.id} className="space-y-1 rounded border border-[var(--border)] bg-[var(--panel)] p-2">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10px] font-semibold text-[var(--text-2)]">Rename #{idx + 1}</span>
                            <input type="date" aria-label={`Rename ${idx + 1} date`} value={r.date}
                              className="ml-auto rounded border border-[var(--border)] bg-[var(--input)] px-1.5 py-0.5 text-[11px] text-[var(--text)]"
                              onChange={(e) => props.onUpdateStationRename(selStation.id, r.id, { date: e.target.value })} />
                            <button type="button" aria-label={`Remove rename ${idx + 1}`} onClick={() => props.onDeleteStationRename(selStation.id, r.id)}
                              className="px-1 text-xs font-bold text-[var(--danger)]" title="Remove rename">×</button>
                          </div>
                          <input type="text" aria-label={`Rename ${idx + 1} new name`} placeholder="New station name" className={inputCls} value={r.name}
                            onChange={(e) => props.onUpdateStationRename(selStation.id, r.id, { name: e.target.value })} />
                          {rTs !== null && openTs !== null && rTs <= openTs && (
                            <p className="text-[10px] text-[var(--warning)]">Date is on/before opening — set a later date to animate the rename.</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Location history */}
              <div className="border-t border-[var(--border)] pt-2">
                <span className="text-[11px] font-semibold text-[var(--text)]">📍 Location history</span>
                {stationMoves.length === 0 ? (
                  <p className="mt-1 text-[10px] leading-snug text-[var(--text-2)]">
                    No relocations recorded. Set an <b>Event date</b> and drag the station on the map to record where it moved — the animation glides it there on that date.
                  </p>
                ) : (
                  <div className="mt-1.5 space-y-1.5">
                    {stationMoves.map((m, idx) => {
                      const isInitial = m.date === null;
                      const no = isInitial ? 0 : stationMoves.slice(0, idx + 1).filter((x) => x.date !== null).length;
                      return (
                        <div key={m.id} className="flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--panel)] px-2 py-1">
                          <span className="w-11 flex-shrink-0 text-[10px] font-semibold text-[var(--text-2)]">{isInitial ? 'Origin' : `Move ${no}`}</span>
                          {isInitial ? (
                            <span className="min-w-0 flex-1 text-[10px] text-[var(--text-2)]">position at opening</span>
                          ) : (
                            <input type="date" aria-label={`Relocation ${no} date`} value={m.date ?? ''}
                              className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--input)] px-1.5 py-0.5 text-[11px] text-[var(--text)]"
                              onChange={(e) => props.onUpdateStationMoveDate(selStation.id, m.id, e.target.value)} />
                          )}
                          <span className="flex-shrink-0 font-mono text-[10px] tabular-nums text-[var(--text)]">{m.latlng[0].toFixed(4)}, {m.latlng[1].toFixed(4)}</span>
                          {!isInitial && (
                            <button type="button" aria-label={`Remove relocation ${no}`} onClick={() => props.onDeleteStationMove(selStation.id, m.id)}
                              className="px-1 text-xs font-bold text-[var(--danger)]" title="Remove this relocation">×</button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {stationMoves.length > 0 && !recordMoves && (
                  <p className="mt-1 text-[10px] text-[var(--warning)]">Move recording is off: drags change only the editor position.</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {stationLines.map((l) => (
                  <span key={l.id} className="flex h-5 w-5 items-center justify-center rounded-full text-[9px] font-bold" style={{ background: l.bg, color: l.fg }}>{lineIdentityAt(l).label}</span>
                ))}
              </div>

              {stationLines.length > 0 && (
                <details className="border-t border-[var(--border)] pt-2 text-[11px]" open={stationLines.length > 1}>
                  <summary className="cursor-pointer font-semibold">{stationLines.length > 1 ? '⇄ Service and transfer' : 'Service by line'}</summary>
                  <div className="mt-2 space-y-2">
                    {stationLines.map((line, idx) => {
                      const stop = line.nodes.find((n): n is StationStop => n.type === 'station' && n.id === selStation.id);
                      const natural = stopNaturalStart(line.id, selStation.id, state);
                      const effective = stopEffectiveStart(line.id, selStation.id, state);
                      const id = lineIdentityAt(line);
                      return (
                        <div key={line.id}>
                          <label className="block text-[10px] text-[var(--text-2)]">
                            <span className="mr-1 inline-flex h-4 w-4 items-center justify-center rounded-full align-middle text-[9px] font-bold" style={{ background: line.bg, color: line.fg }}>{id.label}</span>
                            {id.displayName} — serves this station from
                            <input type="date" aria-label={`Service start on line ${idx + 1} of ${stationLines.length}`} className={inputCls + ' mt-0.5'} value={stop?.openDate ?? ''}
                              onChange={(e) => props.onUpdateStopDate(line.id, selStation.id, e.target.value || null)} />
                          </label>
                          <p className="mt-0.5 text-[10px] text-[var(--text-2)]">
                            {effective === null ? 'In service from the start' : `In service from ${fmtDate(effective)}`}
                            {natural !== effective ? ' · held until the transfer opens' : ''}
                          </p>
                        </div>
                      );
                    })}
                    {stationLines.length > 1 && transferInfo && (
                      <div className="rounded border border-[var(--accent)] bg-[var(--accent-soft)] p-2">
                        <label className="block text-[10px] text-[var(--text-2)]">⇄ Transfer opening date
                          <input type="date" aria-label="Transfer opening date" className={inputCls + ' mt-0.5'} value={selStation.transferDate ?? ''} aria-describedby="transfer-date-help"
                            onChange={(e) => props.onUpdateStation(selStation.id, { transferDate: e.target.value || null })} />
                        </label>
                        <p id="transfer-date-help" className="mt-1 text-[10px] leading-snug text-[var(--text-2)]">
                          Blank: opens when a second line starts serving this station. A later date holds back the other lines until the transfer opens.
                        </p>
                        <p className="mt-1 text-[10px] font-semibold text-[var(--text)]">
                          Transfer opens: {transferInfo.effective === null ? 'from the start' : fmtDate(transferInfo.effective)}
                          {transferInfo.explicit === null ? ' (automatic)' : ''}
                        </p>
                        {transferInfo.tooEarly && transferInfo.natural !== null && (
                          <p className="mt-0.5 text-[10px] text-[var(--warning)]">The second line only reaches this station on {fmtDate(transferInfo.natural)} — the transfer cannot open earlier.</p>
                        )}
                      </div>
                    )}
                    {stationTransfers.map((transfer) => (
                      <label key={transfer.id} className="block text-[10px] text-[var(--text-2)]">Passage to {state.stations[transfer.a === selStation.id ? transfer.b : transfer.a]?.name}
                        <input type="date" className={inputCls + ' mt-0.5'} value={transfer.openDate ?? ''} onChange={(e) => props.onUpdateTransferDate(transfer.id, e.target.value || null)} />
                      </label>
                    ))}
                  </div>
                </details>
              )}
              {activeLine && !activeStop && (
                <button onClick={() => props.onAddStationToActiveLine(selStation.id)}
                  className="w-full rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] py-1.5 text-[11px] font-semibold text-[var(--accent)]">
                  🔗 Add station to Line {lineIdentityAt(activeLine).label} (interchange)
                </button>
              )}
              <button onClick={() => props.onDeleteStation(selStation.id)} className="w-full rounded-md border border-[var(--danger)] py-1.5 text-[11px] font-bold text-[var(--danger)]">Delete station</button>
            </div>
          </div>
        )}

        {/* Waypoint inspector */}
        {selWaypoint && !props.closureDraft && (
          <div className="border-b border-[var(--border)] bg-[var(--panel-2)]/50 px-3.5 py-3">
            <div className="mb-2 flex items-center">
              <SectionTitle>🛠️ Waypoint route history</SectionTitle>
              <button onClick={() => props.setSelectedWaypointId(null)} className="-mt-2 ml-auto text-xs text-[var(--text-2)]">✕</button>
            </div>
            <p className="mb-2 text-[10px] leading-snug text-[var(--text-2)]">
              {recordMoves ? 'Drag to save the position for the event date. A blank date updates the latest keyframe.' : 'Recording is off. Drag to change the editor position without changing any keyframe.'}
            </p>
            <div className="space-y-1.5">
              {selWaypoint.wp.events.map((ev, idx) => (
                <div key={idx} className="flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--panel)] px-2 py-1">
                  <span className="w-14 flex-shrink-0 text-[10px] font-semibold text-[var(--text-2)]">{idx === 0 ? 'Initial' : `Move #${idx}`}</span>
                  <input type="date" aria-label={`Waypoint keyframe ${idx + 1} date`} value={ev.date ?? ''}
                    className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--input)] px-1.5 py-0.5 text-[11px] text-[var(--text)]"
                    onChange={(e) => props.onUpdateWaypointEventDate(selWaypoint!.line.id, selWaypoint!.wp.id, idx, e.target.value || null)} />
                  {selWaypoint.wp.events.length > 1 && (
                    <button onClick={() => props.onDeleteWaypointEvent(selWaypoint!.line.id, selWaypoint!.wp.id, idx)} title="Remove this position keyframe"
                      className="px-1 text-xs font-bold text-[var(--danger)]">×</button>
                  )}
                </div>
              ))}
            </div>
            <button onClick={() => props.onDeleteWaypoint(selWaypoint.line.id, selWaypoint.wp.id)} className="mt-2 w-full rounded-md border border-[var(--danger)] py-1.5 text-[11px] font-bold text-[var(--danger)]">Delete waypoint</button>
          </div>
        )}

        {/* Route diagram */}
        <div className="border-b border-[var(--border)]">
          <button onClick={() => setRouteOpen((v) => !v)} className="flex w-full items-center gap-1.5 px-3.5 py-2.5 text-xs font-bold text-[var(--text)] hover:bg-[var(--panel-2)]">
            <span className={'inline-block text-[9px] transition-transform ' + (routeOpen ? 'rotate-90' : '')}>▶</span>Route diagram
          </button>
          {routeOpen && (
            <div className="max-h-64 overflow-y-auto px-3.5 pb-3">
              {!activeLine && <div className="text-[11px] italic text-[var(--text-2)]">Select a line.</div>}
              {activeLine && activeLine.nodes.filter((n) => n.type === 'station').length === 0 && (
                <div className="text-[11px] italic text-[var(--text-2)]">No stations on this line yet.</div>
              )}
              {activeLine && (
                <div>
                  {activeLine.nodes.map((n, i) => {
                    if (n.type === 'waypoint') {
                      return (
                        <button key={n.id} onClick={() => { props.setSelectedStationId(null); props.setSelectedWaypointId(n.id); }}
                          className="flex w-full items-center gap-2 rounded py-0.5 pl-1 text-left hover:bg-[var(--panel-2)]">
                          <span className="h-1.5 w-4 rounded bg-[var(--text-2)] opacity-40" />
                          <span className="text-[10px] italic text-[var(--text-2)]">waypoint{n.events.length > 2 ? ` · ${n.events.length - 1} move events` : ''}</span>
                        </button>
                      );
                    }
                    const st = state.stations[n.id];
                    if (!st) return null;
                    const d = parseDate(st.openDate);
                    const matching = Object.values(state.closures ?? {}).find((cl) => cl.stationIds.includes(st.id));
                    const closure = (matching ? readClosurePeriod(matching) : null) ?? readClosurePeriod(st);
                    const latest = stationNameAt(st);
                    return (
                      <div key={n.id + '_' + i}>
                        {i > 0 && <div className="ml-[5px] h-3 w-[3px] rounded" style={{ background: activeLine.bg }} />}
                        <button onClick={() => props.onFocusStation(st.id)} className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-[var(--panel-2)]">
                          <span className="h-3 w-3 flex-shrink-0 rounded-full border-2 bg-[var(--panel)]" style={{ borderColor: activeLine.bg }} />
                          <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--text)]">
                            {latest !== st.name ? `${st.name} → ${latest}` : st.name}
                            {closure && (
                              <span className="block truncate text-[10px] text-[var(--text-2)]">
                                Closes {fmtDate(closure.start)}{closure.end !== null ? ` | Reopens ${fmtDate(closure.end)}` : ''}
                              </span>
                            )}
                          </span>
                          <span className={'text-[10px] tabular-nums ' + (d !== null ? 'text-[var(--text-2)]' : 'italic text-[var(--warning)]')}>
                            {d !== null ? fmtDate(d) : 'no date'}
                          </span>
                        </button>
                      </div>
                    );
                  })}
                  {activeLine.circular && <div className="mt-1 text-center text-[10px] text-[var(--text-2)]">⟳ circular line</div>}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Overview */}
        <div className="px-3.5 py-3">
          <SectionTitle>Overview</SectionTitle>
          <div className="grid grid-cols-2 gap-2 text-center">
            {[['🚉', stationCount, 'Stations'], ['🚇', lineCount, 'Lines'], ['🛠️', moves, 'Route edits'], ['🎬', events.length, 'Timeline events']].map(([icon, val, label]) => (
              <div key={label as string} className="rounded-md border border-[var(--border)] bg-[var(--panel-2)] py-2">
                <div className="text-sm">{icon}</div>
                <div className="text-base font-bold text-[var(--text)]">{val}</div>
                <div className="text-[10px] text-[var(--text-2)]">{label}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="flex gap-1.5 border-t border-[var(--border)] bg-[var(--panel-2)] p-2.5">
        <button onClick={props.onAnimate} disabled={!stationCount && !events.length}
          className="flex-1 rounded-md bg-[var(--accent)] py-2 text-xs font-bold text-white disabled:opacity-40"
          title={events.length ? 'Play or record the development animation' : 'Add stations first'}>
          🎬 Animate {events.length > 0 ? `(${events.length})` : ''}
        </button>
        <button onClick={props.onSave} className={btnCls} title="Save to JSON">💾</button>
        <button onClick={props.onLoad} className={btnCls} title="Load JSON">📂</button>
        <button onClick={props.onClearAll} className={btnCls} title="Clear everything">🗑️</button>
      </div>
    </div>
  );
}
