import { useState } from 'react';
import type {
  AppState, ClosureSegment, Line, LineDrawStyle, MapEvent, NetworkClosure, Station, StationStop, Vehicle, WaypointNode,
} from '../types';
import {
  ALONG_DEFAULT_GAP, allLineNodes, countWaypointMoves, fmtDate, interchangeEffectiveDate, interchangeNaturalDate, LINE_DRAW_STYLES, lineEffectiveDate,
  lineIdentityAt, parseDate, permanentClosuresForStation, readClosurePeriod, sortStationMoves, stationEffectiveDate,
  stationNameAt, stationNeighbors, stopEffectiveStart, stopNaturalStart, lineStyleAt,
} from '../geo';
import { ClosureDateFields, ClosurePickerSection, type ClosureDraft } from './ClosureEditor';
import Collapsible from './Collapsible';
import { photoBytes, readPhotoFile } from './photoFile';
import { servicePeriodText } from '../vehiclePeriod';
import { getLang, t, useT } from '../i18n';

export interface PanelProps {
  state: AppState;
  events: MapEvent[];
  activeLineId: string | null;
  selectedStationId: string | null;
  selectedWaypointId: string | null;
  closureDraft: ClosureDraft | null;
  editMode: 'station' | 'waypoint';
  dark: boolean;
  editorDate: string;
  recordMoves: boolean;
  autoStepMonths: number;
  mobileOpen: boolean;
  setActiveLineId: (id: string | null) => void;
  setEditMode: (m: 'station' | 'waypoint') => void;
  setSelectedStationId: (id: string | null) => void;
  setSelectedWaypointId: (id: string | null) => void;
  setEditorDate: (d: string) => void;
  setRecordMoves: (record: boolean) => void;
  setAutoStepMonths: (m: number) => void;
  onToggleDark: () => void;
  onToggleLang: () => void;
  onToggleMobile: () => void;
  onSearch: (q: string) => void;
  onAddLine: (def: { label: string; title: string; bg: string; fg: string; lineStyle: LineDrawStyle; openDate: string | null }) => void;
  onUpdateLine: (id: string, patch: Partial<Line>) => void;
  /** Make `lineId` run alongside `refLineId` between two of its stations. */
  onAddAlongSection: (lineId: string, refLineId: string, fromStationId: string, toStationId: string, opts?: { gap?: number; side?: 1 | -1 }) => void;
  onUpdateAlongSection: (lineId: string, sectionId: string, patch: { gap?: number; side?: 1 | -1 }) => void;
  onRemoveAlongSection: (lineId: string, sectionId: string) => void;
  onAddLineRename: (lineId: string) => void;
  onUpdateLineRename: (lineId: string, renameId: string, patch: { date?: string; title?: string; label?: string; bg?: string | undefined; fg?: string | undefined }) => void;
  continuation?: { lineId: string; afterStationId: string; originStationId?: string } | null;
  onContinueLine?: (segment: ClosureSegment, fromStationId: string) => void;
  onBuildFromStation?: (lineId: string, stationId: string, dir?: 'after' | 'before') => void;
  onStopContinuation?: () => void;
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
  onUpdateTransferClosure: (id: string, patch: { closeDate?: string | null; reopenDate?: string | null }) => void;
  onAddTransfer: (a: string, b: string, openingDate?: string | null) => void;
  onDeleteTransfer: (id: string) => void;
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
  onAddVehicle: () => void;
  onUpdateVehicle: (id: string, patch: Partial<Vehicle>) => void;
  onDeleteVehicle: (id: string) => void;
  onAddNote: () => void;
  onUpdateNote: (id: string, patch: { date?: string; text?: string }) => void;
  onDeleteNote: (id: string) => void;
  onUpdateEventCaption: (date: string, text: string) => void;
  onUpdateWaypointEventDate: (lineId: string, wpId: string, idx: number, date: string | null) => void;
  onDeleteWaypointEvent: (lineId: string, wpId: string, idx: number) => void;
  onDeleteWaypoint: (lineId: string, wpId: string) => void;
  onLoadDemo: () => void;
  onHelp: () => void;
  /** Opens the list of changes; `hasNews` shows a dot while this version's list is unread. */
  onWhatsNew: () => void;
  hasNews: boolean;
  /** Version of the app, printed next to the list of changes. */
  version: string;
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

function LineStyleSwatch({ style, color, dark }: { style: LineDrawStyle; color: string; dark: boolean }) {
  const inner = dark ? '#1e2126' : '#ffffff';
  return (
    <svg viewBox="0 0 36 10" className="h-2.5 w-9 flex-shrink-0" aria-hidden="true">
      {style === 'solid' && <line x1="3" y1="5" x2="33" y2="5" stroke={color} strokeWidth="4" strokeLinecap="round" />}
      {style === 'dashed' && <line x1="3" y1="5" x2="33" y2="5" stroke={color} strokeWidth="4" strokeLinecap="round" strokeDasharray="7 6" />}
      {style === 'dotted' && <line x1="3" y1="5" x2="33" y2="5" stroke={color} strokeWidth="4" strokeLinecap="round" strokeDasharray="0.1 7" />}
      {style === 'dashdot' && <line x1="3" y1="5" x2="33" y2="5" stroke={color} strokeWidth="4" strokeLinecap="round" strokeDasharray="8 5 0.1 5" />}
      {style === 'hollow' && (
        <>
          <line x1="3" y1="5" x2="33" y2="5" stroke={color} strokeWidth="5.2" strokeLinecap="round" />
          <line x1="3" y1="5" x2="33" y2="5" stroke={inner} strokeWidth="2.3" strokeLinecap="round" />
        </>
      )}
      {style === 'rail' && (
        <>
          <line x1="3" y1="5" x2="33" y2="5" stroke={color} strokeWidth="5.2" strokeLinecap="round" />
          <line x1="3" y1="5" x2="33" y2="5" stroke={inner} strokeWidth="2.4" strokeLinecap="butt" strokeDasharray="6 6" />
        </>
      )}
      {style === 'double-dashed' && (
        <>
          <line x1="2" y1="5" x2="34" y2="5" stroke={color} strokeWidth="5.2" strokeLinecap="butt" strokeDasharray="9 5" />
          <line x1="2" y1="5" x2="34" y2="5" stroke={inner} strokeWidth="2.3" strokeLinecap="butt" strokeDasharray="9 5" />
        </>
      )}
    </svg>
  );
}

function LineStylePicker({ value, color, dark, onChange }: {
  value: LineDrawStyle;
  color: string;
  dark: boolean;
  onChange: (next: LineDrawStyle) => void;
}) {
  return (
    <div>
      <div className="mb-1 text-[10px] font-semibold text-[var(--text-2)]">{t('Line style')}</div>
      <div className="grid grid-cols-2 gap-1" role="radiogroup" aria-label={t('Line style')}>
        {LINE_DRAW_STYLES.map((opt) => {
          const active = value === opt.id;
          return (
            <button key={opt.id} type="button" role="radio" aria-checked={active}
              onClick={() => onChange(opt.id)}
              className={'flex items-center gap-1.5 rounded border px-2 py-1 text-left text-[10px] font-semibold transition-colors ' +
                (active
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border)] bg-[var(--panel)] text-[var(--text-2)] hover:text-[var(--text)]')}>
              <LineStyleSwatch style={opt.id} color={color} dark={dark} />
              <span className="min-w-0 truncate">{t(opt.label)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function Panel(props: PanelProps) {
  const t = useT();
  const {
    state, events, activeLineId, selectedStationId, selectedWaypointId, editMode, dark, editorDate,
    recordMoves, autoStepMonths, mobileOpen,
  } = props;
  const [searchQ, setSearchQ] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [nf, setNf] = useState<{ label: string; title: string; bg: string; fg: string; lineStyle: LineDrawStyle; openDate: string }>({
    label: '', title: '', bg: '#e53935', fg: '#ffffff', lineStyle: 'solid', openDate: '',
  });
  const [nfDateTouched, setNfDateTouched] = useState(false);
  const [routeOpen, setRouteOpen] = useState(true);
  const [transferTarget, setTransferTarget] = useState('');
  /** "Along another line" tool: which line to mirror, the two stations of it, and the gap. */
  const [alongRef, setAlongRef] = useState('');
  const [alongFrom, setAlongFrom] = useState('');
  const [alongTo, setAlongTo] = useState('');
  const [alongGap, setAlongGap] = useState(ALONG_DEFAULT_GAP);
  /** Explicit opening date for the new passage; blank means "follow the Event date". */
  const [transferOpenDate, setTransferOpenDate] = useState('');

  const activeLine = activeLineId ? state.lines[activeLineId] ?? null : null;
  /** Timeline date: line badges/colours in the panel match what the map shows on this day. */
  const editorT = parseDate(editorDate) ?? Date.now();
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
    props.onAddLine({ label: nf.label.trim().slice(0, 4), title: nf.title.trim() || nf.label.trim(), bg: nf.bg, fg: nf.fg, lineStyle: nf.lineStyle, openDate: effectiveNewLineDate || null });
    setNf({ label: '', title: '', bg: '#0b5fd1', fg: '#ffffff', lineStyle: 'solid', openDate: '' });
    setNfDateTouched(false);
    setAddOpen(false);
  };

  const activeStop = activeLine ? allLineNodes(activeLine).find((n): n is StationStop => n.type === 'station' && n.id === selStation?.id) : undefined;
  const activeNodeIdx = activeLine && selStation ? activeLine.nodes.findIndex((n) => n.type === 'station' && n.id === selStation.id) : -1;
  const stationLines = selStation ? Object.values(state.lines).filter((line) => allLineNodes(line).some((node) => node.type === 'station' && node.id === selStation.id)) : [];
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
        <h1 className="flex-1 truncate text-[15px] font-bold text-[var(--text)]">{t('Metro Timeline Studio')}</h1>
        <button onClick={props.onHelp} className={btnCls} title={t('Tutorial')}>❓</button>
        <button onClick={props.onWhatsNew} className={btnCls + ' relative'}
          title={t('What’s new — version {v}', { v: props.version })}>ℹ️
          {props.hasNews && <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-[var(--danger)]" />}
        </button>
        <button onClick={props.onToggleDark} className={btnCls} title={t('Toggle theme')}>{dark ? '☀️' : '🌙'}</button>
        <button onClick={props.onToggleLang} className={btnCls} title={t('Language')}>{getLang() === 'ru' ? 'EN' : 'RU'}</button>
        <button onClick={props.onToggleMobile} className={btnCls + ' md:hidden'}>✕</button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Search */}
        <div className="border-b border-[var(--border)] px-3.5 py-3">
          <SectionTitle>{t('Search location')}</SectionTitle>
          <div className="flex gap-1.5">
            <input className={inputCls} placeholder={t('e.g. Moscow, London, Berlin')} value={searchQ} onChange={(e) => setSearchQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') props.onSearch(searchQ); }} />
            <button onClick={() => props.onSearch(searchQ)} className={btnCls + ' !bg-[var(--accent)] !text-white'}>{t('Find')}</button>
          </div>
        </div>

        {/* Editing options (the date itself is chosen on the Timeline under the map) */}
        <div className="border-b border-[var(--border)] px-3.5 py-3">
          <SectionTitle>{t('⚙ Editing')}</SectionTitle>
          <label className="flex items-center justify-between text-[11px] text-[var(--text-2)]">
            <span>{t('Auto-advance per new station')}</span>
            <select value={autoStepMonths} onChange={(e) => props.setAutoStepMonths(Number(e.target.value))}
              className="rounded border border-[var(--border)] bg-[var(--input)] px-1.5 py-0.5 text-[11px] text-[var(--text)]">
              <option value={0}>{t('Off')}</option><option value={1}>{t('+1 month')}</option><option value={6}>{t('+6 months')}</option><option value={12}>{t('+1 year')}</option>
            </select>
          </label>
          <label className="mt-2 flex items-center gap-2 text-[11px] font-semibold">
            <input type="checkbox" className="accent-[var(--accent)]" checked={recordMoves} onChange={(e) => props.setRecordMoves(e.target.checked)} />{t('Record moves (waypoints &amp; stations)')}</label>
          <p className="mt-1.5 text-[10px] leading-snug text-[var(--text-2)]">
            {recordMoves
              ? t('New stations, dragged waypoints and relocated stations get a dated keyframe on the Timeline date.')
              : t('Drags affect only the editor. The animation keeps every recorded keyframe.')}
          </p>
        </div>

        {/* Lines */}
        <div className="border-b border-[var(--border)] px-3.5 py-3">
          <SectionTitle>{t('Lines')}</SectionTitle>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {Object.values(state.lines).map((l) => {
              const latest = lineIdentityAt(l);
              const init = l.title || l.label;
              // badge and colour as of the Timeline date (renames can change both)
              const nowId = lineIdentityAt(l, editorT);
              const nowStyle = lineStyleAt(l, editorT);
              return (
                <button key={l.id} onClick={() => props.setActiveLineId(activeLineId === l.id ? null : l.id)}
                  title={latest.displayName !== init ? `${init} → ${latest.displayName}` : latest.displayName}
                  className={'flex h-9 w-9 items-center justify-center rounded-full border-2 text-[13px] font-bold transition-transform hover:scale-110 ' +
                    (activeLineId === l.id ? 'scale-110 border-[var(--text)] shadow-[0_0_0_3px_var(--accent-soft)]' : 'border-transparent')}
                  style={{ background: nowStyle.bg, color: nowStyle.fg }}>
                  {nowId.label}
                </button>
              );
            })}
            {!lineCount && <span className="text-[11px] italic text-[var(--text-2)]">{t('No lines yet — add one or load the demo below.')}</span>}
          </div>
          <div className="flex gap-1.5">
            <button onClick={() => { setAddOpen((v) => !v); setNfDateTouched(false); }} className={btnCls + ' flex-1 text-left'}>{addOpen ? t('− Cancel') : t('+ Add Line')}</button>
            {stationCount === 0 && (
              <button onClick={props.onLoadDemo} title={t('Load a sample multi-line metro with historical dates')}
                className="rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent)] hover:opacity-90">{t('✨ Demo Metro')}</button>
            )}
          </div>
          {addOpen && (
            <div className="mt-2 space-y-2 rounded-md border border-[var(--border)] bg-[var(--panel-2)] p-2.5">
              <input className={inputCls} placeholder={t('Label (1–4 chars, e.g. 1 or M1)')} maxLength={4} value={nf.label} onChange={(e) => setNf({ ...nf, label: e.target.value })} />
              <input className={inputCls} placeholder={t('Title (e.g. Red Line)')} value={nf.title} onChange={(e) => setNf({ ...nf, title: e.target.value })} />
              <div className="flex gap-2">
                <label className="flex-1 text-[10px] text-[var(--text-2)]">{t('Background')}<input type="color" className="mt-0.5 h-7 w-full cursor-pointer rounded border border-[var(--border)]" value={nf.bg} onChange={(e) => setNf({ ...nf, bg: e.target.value })} />
                </label>
                <label className="flex-1 text-[10px] text-[var(--text-2)]">{t('Text')}<input type="color" className="mt-0.5 h-7 w-full cursor-pointer rounded border border-[var(--border)]" value={nf.fg} onChange={(e) => setNf({ ...nf, fg: e.target.value })} />
                </label>
              </div>
              <LineStylePicker value={nf.lineStyle} color={nf.bg} dark={dark} onChange={(lineStyle) => setNf({ ...nf, lineStyle })} />
              <label className="block text-[10px] text-[var(--text-2)]">{t('Line opening date (defaults to the event date)')}<input type="date" aria-label={t('New line opening date')} className={inputCls + ' mt-0.5'} value={effectiveNewLineDate}
                  onChange={(e) => { setNfDateTouched(true); setNf({ ...nf, openDate: e.target.value }); }} />
              </label>
              <button onClick={addLine} className="w-full rounded-md bg-[var(--accent)] py-1.5 text-xs font-bold text-white">{t('Add Line')}</button>
            </div>
          )}

          {activeLine && (
            <div className="mt-2 space-y-2 rounded-md border border-[var(--border)] bg-[var(--panel-2)] p-2.5">
              <div className="flex items-center gap-2">
                <span className="h-3.5 w-3.5 rounded-full" style={{ background: lineStyleAt(activeLine, editorT).bg }} />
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
                {(['station', 'waypoint'] as const).map((mode) => (
                  <button key={mode} onClick={() => props.setEditMode(mode)}
                    className={'flex-1 rounded-md border px-2 py-1.5 text-[11px] font-semibold ' +
                      (editMode === mode ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border)] text-[var(--text-2)]')}>
                    + {mode === 'station' ? 'Station' : 'Waypoint'}
                    <span className="ml-1 rounded border border-current px-1 text-[9px] opacity-70">{mode === 'station' ? '1' : '2'}</span>
                  </button>
                ))}
              </div>
              <label className="flex items-center justify-between text-[11px] text-[var(--text)]">{t('⟳ Circular')}<input type="checkbox" checked={activeLine.circular} onChange={(e) => props.onUpdateLine(activeLine.id, { circular: e.target.checked })} />
              </label>
              <label className="flex items-center justify-between text-[11px] text-[var(--text)]">{t('〜 Smooth')}<input type="checkbox" checked={activeLine.smooth} onChange={(e) => props.onUpdateLine(activeLine.id, { smooth: e.target.checked })} />
              </label>
              {(() => {
                const others = Object.values(state.lines).filter((l) => l.id !== activeLine.id);
                const ref = alongRef ? state.lines[alongRef] ?? null : null;
                const refStops = ref
                  ? ref.nodes.filter((n): n is StationStop => n.type === 'station' && Boolean(state.stations[n.id]))
                  : [];
                const nameOf = (sid: string) => { const st = state.stations[sid]; return st ? stationNameAt(st, editorT) : sid; };
                const sections = activeLine.along ?? [];
                return (
                  <details className="text-[11px]">
                    <summary className="cursor-pointer font-semibold text-[var(--text-2)]">
                      {t('⇉ Run alongside another line')}{sections.length ? ` (${sections.length})` : ''}
                    </summary>
                    <div className="mt-2 space-y-1.5">
                      {sections.map((section) => {
                        const owner = state.lines[section.refLineId];
                        return (
                          <div key={section.id} className="flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--panel)] px-1.5 py-1">
                            <span className="h-2.5 w-2.5 flex-shrink-0 rounded-full" style={{ background: owner ? lineStyleAt(owner, editorT).bg : '#888' }} />
                            <span className="min-w-0 flex-1 truncate text-[10px] text-[var(--text)]">
                              {owner ? owner.label : '?'} · {nameOf(section.fromStationId)} → {nameOf(section.toStationId)}
                            </span>
                            <button type="button" className="px-1 text-[10px] text-[var(--text-2)] hover:text-[var(--text)]"
                              title={t('Mirror the other side')}
                              onClick={() => props.onUpdateAlongSection(activeLine.id, section.id, { side: (section.side ?? 1) === 1 ? -1 : 1 })}>⇄</button>
                            <button type="button" className="px-1 text-[10px] font-bold text-[var(--text-2)] hover:text-[var(--text)]"
                              title={t('Remove this stretch')}
                              onClick={() => props.onRemoveAlongSection(activeLine.id, section.id)}>✕</button>
                          </div>
                        );
                      })}
                      {others.length === 0 || refStops.length < 2 ? (
                        <p className="text-[10px] leading-snug text-[var(--text-2)]">
                          {t('Another line with at least two stations is needed: this line copies its track.')}
                        </p>
                      ) : (
                        <>
                          <label className="block text-[10px] text-[var(--text-2)]">{t('Line to copy')}
                            <select className={inputCls + ' mt-0.5'} value={alongRef}
                              onChange={(e) => { setAlongRef(e.target.value); setAlongFrom(''); setAlongTo(''); }}>
                              <option value="">—</option>
                              {others.map((l) => <option key={l.id} value={l.id}>{l.label} · {lineIdentityAt(l, editorT).displayName}</option>)}
                            </select>
                          </label>
                          {ref && (
                            <div className="flex gap-1">
                              <label className="min-w-0 flex-1 text-[10px] text-[var(--text-2)]">{t('From')}
                                <select className={inputCls + ' mt-0.5'} value={alongFrom} onChange={(e) => setAlongFrom(e.target.value)}>
                                  <option value="">—</option>
                                  {refStops.map((n, i) => <option key={`${n.id}_${i}`} value={n.id}>{nameOf(n.id)}</option>)}
                                </select>
                              </label>
                              <label className="min-w-0 flex-1 text-[10px] text-[var(--text-2)]">{t('To')}
                                <select className={inputCls + ' mt-0.5'} value={alongTo} onChange={(e) => setAlongTo(e.target.value)}>
                                  <option value="">—</option>
                                  {refStops.map((n, i) => <option key={`${n.id}_${i}`} value={n.id}>{nameOf(n.id)}</option>)}
                                </select>
                              </label>
                            </div>
                          )}
                          {ref && (
                            <div className="flex items-end gap-1">
                              <label className="w-20 flex-shrink-0 text-[10px] text-[var(--text-2)]">{t('Gap, px')}
                                <input type="number" min={1} max={40} step={1} className={inputCls + ' mt-0.5'} value={alongGap}
                                  onChange={(e) => setAlongGap(Math.max(1, Math.min(40, Number(e.target.value) || ALONG_DEFAULT_GAP)))} />
                              </label>
                              <button type="button" disabled={!alongFrom || !alongTo || alongFrom === alongTo}
                                onClick={() => { props.onAddAlongSection(activeLine.id, alongRef, alongFrom, alongTo, { gap: alongGap }); setAlongFrom(''); setAlongTo(''); }}
                                className="flex-1 rounded-md bg-[var(--accent)] py-1.5 text-[11px] font-bold text-white disabled:opacity-40">
                                {t('Run alongside')}
                              </button>
                            </div>
                          )}
                          <p className="text-[10px] leading-snug text-[var(--text-2)]">
                            {t('The stretch copies the other line\'s track, shifted by the gap and pulled back onto both stations. Stations in between stay the other line\'s only: counted once, never a transfer.')}
                          </p>
                        </>
                      )}
                    </div>
                  </details>
                );
              })()}
              {props.continuation && props.continuation.lineId === activeLine.id && props.onStopContinuation && (() => {
                const orig = state.stations[props.continuation.originStationId ?? props.continuation.afterStationId];
                return (
                  <div className="flex items-start gap-2 rounded border border-[var(--accent)] bg-[var(--accent-soft)] px-2 py-1.5 text-[10px] text-[var(--text)]">
                    <span className="min-w-0 flex-1">{t('↪ Building from')}<b>{orig ? stationNameAt(orig, editorT) : t('selected station')}</b>{t('. Click the map to chain stations or waypoints.')}</span>
                    <button type="button" onClick={props.onStopContinuation} className="font-bold text-[var(--text-2)] hover:text-[var(--text)]" title={t('Stop building from this station')}>✕</button>
                  </div>
                );
              })()}

              <details className="text-[11px]">
                <summary className="cursor-pointer font-semibold text-[var(--text-2)]">{t('✎ Edit line settings')}</summary>
                <div className="mt-2 space-y-2">
                  <div className="flex gap-2">
                    <label className="w-20 flex-shrink-0 text-[10px] text-[var(--text-2)]">{(activeLine.renames?.length ?? 0) > 0 ? t('Initial badge') : t('Badge')}
                      <input className={inputCls + ' mt-0.5'} placeholder={t('Label')} maxLength={4} value={activeLine.label}
                        onChange={(e) => props.onUpdateLine(activeLine.id, { label: e.target.value.slice(0, 4) })} />
                    </label>
                    <label className="min-w-0 flex-1 text-[10px] text-[var(--text-2)]">{(activeLine.renames?.length ?? 0) > 0 ? t('Initial title (at opening)') : 'Title'}
                      <input className={inputCls + ' mt-0.5'} placeholder={t('Title')} value={activeLine.title} onChange={(e) => props.onUpdateLine(activeLine.id, { title: e.target.value })} />
                    </label>
                  </div>
                  <div className="border-t border-[var(--border)] pt-2">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-[var(--text)]">{t('🏷️ Line name history (renames)')}</span>
                      <button type="button" onClick={() => props.onAddLineRename(activeLine.id)} className={btnCls + ' !px-2 !py-0.5 !text-[10px]'}>{t('+ Add rename')}</button>
                    </div>
                    {!(activeLine.renames && activeLine.renames.length > 0) ? (
                      <p className="text-[10px] text-[var(--text-2)]">{t('No line renamings recorded. Add one to change this line’s name/badge on a specific date in the animation.')}</p>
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
                                  className="px-1 text-xs font-bold text-[var(--danger)]" title={t('Remove line rename')}>×</button>
                              </div>
                              <div className="flex gap-1.5">
                                <input type="text" aria-label={`Line rename ${idx + 1} badge`} placeholder={activeLine.label} maxLength={4}
                                  className={inputCls + ' !w-16 flex-shrink-0 text-center'} value={r.label ?? ''}
                                  onChange={(e) => props.onUpdateLineRename(activeLine.id, r.id, { label: e.target.value.slice(0, 4) })}
                                  title={t('Optional new short badge (leave blank to keep previous)')} />
                                <input type="text" aria-label={`Line rename ${idx + 1} new title`} placeholder={t('New line title')} className={inputCls + ' min-w-0 flex-1'}
                                  value={r.title} onChange={(e) => props.onUpdateLineRename(activeLine.id, r.id, { title: e.target.value })} />
                              </div>
                              <div className="flex items-center gap-2 text-[10px] text-[var(--text-2)]">
                                <label className="flex items-center gap-1" title={t('Colour from this date on (together with the new name/number)')}>{t('Colour')}<input type="color" aria-label={`Line rename ${idx + 1} colour`} className="h-6 w-9 cursor-pointer rounded border border-[var(--border)]"
                                    value={r.bg ?? activeLine.bg} onChange={(e) => props.onUpdateLineRename(activeLine.id, r.id, { bg: e.target.value })} />
                                </label>
                                <label className="flex items-center gap-1">{t('Text')}<input type="color" aria-label={`Line rename ${idx + 1} text colour`} className="h-6 w-9 cursor-pointer rounded border border-[var(--border)]"
                                    value={r.fg ?? activeLine.fg} onChange={(e) => props.onUpdateLineRename(activeLine.id, r.id, { fg: e.target.value })} />
                                </label>
                                {(r.bg || r.fg) && (
                                  <button type="button" onClick={() => props.onUpdateLineRename(activeLine.id, r.id, { bg: undefined, fg: undefined })}
                                    className="ml-auto text-[10px] font-semibold text-[var(--accent)] hover:underline">{t('Keep previous colour')}</button>
                                )}
                              </div>
                              {rTs !== null && openTs !== null && rTs <= openTs && (
                                <p className="text-[10px] text-[var(--warning)]">{t('Date is on/before line opening — set a later date to animate the rename.')}</p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <input type="color" aria-label={t('Line background colour')} className="h-7 flex-1 cursor-pointer rounded border border-[var(--border)]" value={activeLine.bg} onChange={(e) => props.onUpdateLine(activeLine.id, { bg: e.target.value })} />
                    <input type="color" aria-label={t('Line text colour')} className="h-7 flex-1 cursor-pointer rounded border border-[var(--border)]" value={activeLine.fg} onChange={(e) => props.onUpdateLine(activeLine.id, { fg: e.target.value })} />
                  </div>
                  <LineStylePicker value={activeLine.lineStyle ?? 'solid'} color={lineStyleAt(activeLine, editorT).bg} dark={dark}
                    onChange={(lineStyle) => props.onUpdateLine(activeLine.id, { lineStyle })} />
                  <label className="block text-[10px] text-[var(--text-2)]">{t('Description (shown in the animation legend)')}<input className={inputCls + ' mt-0.5'} placeholder={t('e.g. North–south trunk through the centre')} value={activeLine.description ?? ''}
                      onChange={(e) => props.onUpdateLine(activeLine.id, { description: e.target.value })} />
                  </label>
                  <label className="block text-[10px] text-[var(--text-2)]">{t('Network (groups lines in the animation\'s statistics panel)')}<input className={inputCls + ' mt-0.5'} placeholder={t('e.g. Underground, DLR, Metro')} value={activeLine.network ?? ''}
                      onChange={(e) => props.onUpdateLine(activeLine.id, { network: e.target.value })} />
                  </label>
                  <label className="block text-[10px] text-[var(--text-2)]">{t('Line opening date')}<input type="date" className={inputCls + ' mt-0.5'} value={activeLine.openDate ?? ''} onChange={(e) => props.onUpdateLine(activeLine.id, { openDate: e.target.value || null })} />
                  </label>
                  <ClosureDateFields prefix="Line " dates={activeLine} onChange={(d) => props.onUpdateLine(activeLine.id, d)} />
                  <button onClick={() => { if (window.confirm(t('Delete this line? Stations used only by it will be removed.'))) props.onDeleteLine(activeLine.id); }}
                    className="w-full rounded-md border border-[var(--danger)] py-1.5 text-[11px] font-bold text-[var(--danger)]">{t('Delete line')}</button>
                </div>
              </details>
            </div>
          )}
        </div>

        <div className="border-b border-[var(--border)]">
          <Collapsible title={t('🚧 Closures')} badge={Object.keys(state.closures ?? {}).length || undefined}>
            <ClosurePickerSection state={state} activeLine={activeLine} draft={props.closureDraft}
              onStartPick={props.onStartClosurePick} onEditClosure={props.onEditClosure} onUpdateDraft={props.onUpdateClosureDraft}
              onSelectEntireLine={props.onSelectEntireLineClosure} onToggleStation={props.onToggleClosureStation}
              onToggleSegment={props.onToggleClosureSegment} onSaveDraft={props.onSaveClosureDraft}
              onCancelDraft={props.onCancelClosureDraft} onDeleteClosure={props.onDeleteClosure}
              onContinueLine={props.onContinueLine} continuation={props.continuation} onStopContinuation={props.onStopContinuation} />
          </Collapsible>
        </div>

        {/* Notes ("Примечание"): on their date the camera surveys the whole system */}
        <div className="border-b border-[var(--border)]">
        <Collapsible title={t('📝 Notes')} badge={Object.keys(state.notes ?? {}).length || undefined}>
        <div className="px-3.5 pb-3">
          <p className="mb-2 text-[10px] leading-snug text-[var(--text-2)]">{t('On a note&apos;s date the animation camera shows the whole network. New notes use the current Timeline date.')}</p>
          {(() => {
            const notes = Object.values(state.notes ?? {}).sort((a, b) => (parseDate(a.date) ?? 0) - (parseDate(b.date) ?? 0));
            return (
              <>
                {notes.length > 0 && (
                  <div className="mb-2 space-y-1.5">
                    {notes.map((n, idx) => (
                      <div key={n.id} className="space-y-1 rounded-md border border-[var(--border)] bg-[var(--panel-2)] p-2">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] font-semibold text-[var(--text-2)]">Note #{idx + 1}</span>
                          <input type="date" aria-label={`Note ${idx + 1} date`} value={n.date}
                            className="ml-auto rounded border border-[var(--border)] bg-[var(--input)] px-1.5 py-0.5 text-[11px] text-[var(--text)]"
                            onChange={(e) => props.onUpdateNote(n.id, { date: e.target.value })} />
                          <button type="button" aria-label={`Remove note ${idx + 1}`} onClick={() => props.onDeleteNote(n.id)}
                            className="px-1 text-xs font-bold text-[var(--danger)]" title={t('Remove note')}>×</button>
                        </div>
                        <input type="text" aria-label={`Note ${idx + 1} text`} placeholder={t('Note text shown in the animation')} className={inputCls} value={n.text}
                          onChange={(e) => props.onUpdateNote(n.id, { text: e.target.value })} />
                        {n.date && <div className="text-[10px] text-[var(--text-2)]">{fmtDate(parseDate(n.date) ?? 0)}</div>}
                      </div>
                    ))}
                  </div>
                )}
                <button type="button" onClick={props.onAddNote} className={btnCls + ' w-full text-left'}>{t('+ Add note')}</button>
              </>
            );
          })()}
        </div>
        </Collapsible>
        </div>

        {/* Working rolling stock: a photo card per model, shown on its own date */}
        <div className="border-b border-[var(--border)]">
        <Collapsible title={t('🚋 Working rolling stock')} badge={Object.keys(state.vehicles ?? {}).length || undefined}>
        <div className="px-3.5 pb-3">
          <p className="mb-2 text-[10px] leading-snug text-[var(--text-2)]">{t('A card with a photo of a vehicle, its model name and the badges of the lines it runs on. It takes the stage on its own date, and the camera frames those lines.')}</p>
          <p className="mb-2 text-[10px] leading-snug text-[var(--text-2)]">{t('Here you set what the card says; how it looks — size, colours, badges, position — is in the animation settings (Animation ▸ Design ▸ Rolling stock).')}</p>
          {(() => {
            const vehicles = Object.values(state.vehicles ?? {}).sort((a, b) => (parseDate(a.date) ?? 0) - (parseDate(b.date) ?? 0));
            const allLines = Object.values(state.lines);
            return (
              <>
                {vehicles.length > 0 && (
                  <div className="mb-2 space-y-1.5">
                    {vehicles.map((v, idx) => {
                      const label = v.name.trim() || `${t('Model')} #${idx + 1}`;
                      const toggleLine = (lineId: string) => {
                        const next = v.lineIds.includes(lineId) ? v.lineIds.filter((id) => id !== lineId) : [...v.lineIds, lineId];
                        props.onUpdateVehicle(v.id, { lineIds: next });
                      };
                      return (
                        <div key={v.id} className="space-y-1.5 rounded-md border border-[var(--border)] bg-[var(--panel-2)] p-2">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[10px] font-semibold text-[var(--text-2)]">{label}</span>
                            <button type="button" aria-label={`${t('Remove')} ${label}`} onClick={() => props.onDeleteVehicle(v.id)}
                              className="ml-auto px-1 text-xs font-bold text-[var(--danger)]" title={t('Remove the rolling stock card')}>×</button>
                          </div>
                          <input type="text" aria-label={`${label} model`} placeholder={t('Model, e.g. МБ Brush')} className={inputCls} value={v.name}
                            onChange={(e) => props.onUpdateVehicle(v.id, { name: e.target.value })} />
                          <div className="flex items-center gap-2">
                            <label className="cursor-pointer rounded border border-[var(--border)] bg-[var(--panel)] px-2 py-1 text-[10px] font-semibold text-[var(--text)] hover:bg-[var(--panel-2)]">
                              {v.photo ? t('Replace photo') : t('+ Photo')}
                              <input type="file" accept="image/*" className="hidden" aria-label={`${label} ${t('photo')}`}
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  e.target.value = '';
                                  if (!file) return;
                                  void readPhotoFile(file).then((dataUrl) => {
                                    if (dataUrl) props.onUpdateVehicle(v.id, { photo: dataUrl });
                                  });
                                }} />
                            </label>
                            {v.photo && (
                              <>
                                <img src={v.photo} alt="" className="h-9 w-14 flex-shrink-0 rounded object-cover" />
                                <span className="text-[10px] text-[var(--text-2)]">{Math.round(photoBytes(v.photo) / 1024)} KB</span>
                                <button type="button" onClick={() => props.onUpdateVehicle(v.id, { photo: undefined })}
                                  className="ml-auto text-[10px] font-semibold text-[var(--danger)]">{t('Remove photo')}</button>
                              </>
                            )}
                          </div>
                          {/* Dates of service: the card prints the years by itself, so nobody types them. */}
                          <div className="grid grid-cols-2 gap-1.5">
                            <label className="block space-y-0.5">
                              <span className="block text-[10px] font-semibold text-[var(--text-2)]">{t('In service from')}</span>
                              <input type="date" aria-label={`${label} ${t('in service from')}`} value={v.from ?? ''} max={v.to || undefined}
                                className="w-full rounded border border-[var(--border)] bg-[var(--input)] px-1.5 py-0.5 text-[11px] text-[var(--text)]"
                                onChange={(e) => props.onUpdateVehicle(v.id, { from: e.target.value || undefined })} />
                            </label>
                            <label className="block space-y-0.5">
                              <span className="block text-[10px] font-semibold text-[var(--text-2)]">{t('Withdrawn')}</span>
                              <input type="date" aria-label={`${label} ${t('withdrawn')}`} value={v.to ?? ''} min={v.from || undefined}
                                className="w-full rounded border border-[var(--border)] bg-[var(--input)] px-1.5 py-0.5 text-[11px] text-[var(--text)]"
                                onChange={(e) => props.onUpdateVehicle(v.id, { to: e.target.value || undefined })} />
                            </label>
                          </div>
                          <div className="text-[10px] leading-snug text-[var(--text-2)]">
                            {servicePeriodText(v)
                              ? t('The card prints {years}, above the second line.', { years: servicePeriodText(v) })
                              : t('Set the dates and the card prints the years by itself, above the second line.')}
                          </div>
                          {/* When the card takes the stage is a different thing from when the cars ran. */}
                          <label className="block space-y-0.5">
                            <span className="block text-[10px] font-semibold text-[var(--text-2)]">{t('Card date — the day it takes the stage')}</span>
                            <input type="date" aria-label={`${label} ${t('card date')}`} value={v.date}
                              className="w-full rounded border border-[var(--border)] bg-[var(--input)] px-1.5 py-0.5 text-[11px] text-[var(--text)]"
                              onChange={(e) => props.onUpdateVehicle(v.id, { date: e.target.value })} />
                          </label>
                          <input type="text" aria-label={`${label} ${t('second line')}`} placeholder={t('Second line: depot, notes…')} className={inputCls} value={v.detail ?? ''}
                            onChange={(e) => props.onUpdateVehicle(v.id, { detail: e.target.value })} />
                          <div>
                            <div className="mb-1 text-[10px] font-semibold text-[var(--text-2)]">{t('Works on the lines')}</div>
                            {allLines.length === 0 && <div className="text-[10px] text-[var(--text-2)]">{t('No lines yet')}</div>}
                            <div className="flex flex-wrap gap-1">
                              {allLines.map((line) => {
                                const on = v.lineIds.includes(line.id);
                                return (
                                  <button key={line.id} type="button" onClick={() => toggleLine(line.id)}
                                    aria-pressed={on}
                                    className={'flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ' +
                                      (on ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border)] text-[var(--text-2)]')}>
                                    <span className="h-2 w-2 rounded-full" style={{ background: line.bg }} />
                                    {line.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                <button type="button" onClick={props.onAddVehicle} className={btnCls + ' w-full text-left'}>{t('+ Add rolling stock')}</button>
              </>
            );
          })()}
        </div>
        </Collapsible>
        </div>

        {/* Event captions: optional text displayed at the bottom of the screen during an event */}
        <div className="border-b border-[var(--border)]">
          <Collapsible
            title={t('💬 Event captions')}
            badge={Object.values(state.captions ?? {}).filter((v) => v.trim().length > 0).length || undefined}
          >
            <div className="px-3.5 pb-3">
              <p className="mb-2 text-[10px] leading-snug text-[var(--text-2)]">{t('Optional caption shown at the bottom of the animation for any event date (leave blank for none).')}</p>
              {(() => {
                const byDate = new Map<string, { date: string; ts: number; color: string; titles: string[] }>();
                events.forEach((ev) => {
                  const row = byDate.get(ev.date) ?? { date: ev.date, ts: ev.ts, color: ev.color, titles: [] };
                  if (row.titles.length < 3) row.titles.push(ev.title);
                  byDate.set(ev.date, row);
                });
                const rows = [...byDate.values()].sort((a, b) => a.ts - b.ts);
                if (!rows.length) {
                  return <div className="text-[11px] italic text-[var(--text-2)]">{t('No dated events yet.')}</div>;
                }
                return (
                  <div className="max-h-60 space-y-1.5 overflow-y-auto pr-0.5">
                    {rows.map((row) => {
                      const val = state.captions?.[row.date] ?? '';
                      return (
                        <div key={row.date} className="space-y-1 rounded-md border border-[var(--border)] bg-[var(--panel-2)] p-2">
                          <button
                            type="button"
                            onClick={() => props.setEditorDate(row.date)}
                            className="flex w-full items-center gap-1.5 text-left"
                            title={t('Jump Timeline to this event date')}
                          >
                            <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{ background: row.color }} />
                            <span className="text-[10px] font-bold text-[var(--text)]">{fmtDate(row.ts)}</span>
                            <span className="min-w-0 flex-1 truncate text-[10px] text-[var(--text-2)]">· {row.titles.join(' / ')}</span>
                          </button>
                          <input
                            type="text"
                            aria-label={`Caption for ${row.date}`}
                            placeholder={t('Caption shown at the bottom…')}
                            className={inputCls}
                            value={val}
                            onChange={(e) => props.onUpdateEventCaption(row.date, e.target.value)}
                          />
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          </Collapsible>
        </div>

        {/* Station inspector */}
        {selStation && !props.closureDraft && (
          <div className="border-b border-[var(--border)] bg-[var(--panel-2)]/50 px-3.5 py-3">
            <div className="mb-2 flex items-center">
              <SectionTitle>{t('🚉 Station inspector')}</SectionTitle>
              <button onClick={() => props.setSelectedStationId(null)} className="-mt-2 ml-auto text-xs text-[var(--text-2)]">✕</button>
            </div>
            <div className="space-y-2">
              <label className="block text-[10px] text-[var(--text-2)]">{(selStation.renames?.length ?? 0) > 0 ? t('Initial name (at opening)') : t('Station name')}
                <input className={inputCls + ' mt-0.5'} value={selStation.name} placeholder={t('Station name')} onChange={(e) => props.onUpdateStation(selStation.id, { name: e.target.value })} />
              </label>
              <label className="block text-[10px] text-[var(--text-2)]">{t('Opening date')}<input type="date" className={inputCls + ' mt-0.5'} value={selStation.openDate ?? ''} onChange={(e) => props.onUpdateStation(selStation.id, { openDate: e.target.value || null })} />
              </label>

              {/* Direct build / continue past closure from the selected station */}
              {(() => {
                const targetLine = activeLine && activeNodeIdx >= 0
                  ? activeLine
                  : stationLines.find((l) => l.nodes.some((n) => n.type === 'station' && n.id === selStation.id)) ?? null;
                if (!targetLine) return null;
                const closureActions = props.onContinueLine ? permanentClosuresForStation(state, targetLine.id, selStation.id) : [];
                const stopIndices = targetLine.nodes.flatMap((n, i) => (n.type === 'station' && state.stations[n.id] ? [i] : []));
                const myNodeIdx = targetLine.nodes.findIndex((n) => n.type === 'station' && n.id === selStation.id);
                const isFirst = stopIndices.length > 0 && myNodeIdx === stopIndices[0];
                const isLast = stopIndices.length > 0 && myNodeIdx === stopIndices[stopIndices.length - 1];
                const lineLbl = lineIdentityAt(targetLine, editorT).label;
                return (
                  <div className="space-y-1">
                    {closureActions.map(({ closure, seg }) => (
                      <button key={closure.id} type="button"
                        onClick={() => props.onContinueLine?.(seg, selStation.id)}
                        className="w-full rounded-md border border-[var(--accent)] bg-[var(--accent)] py-1.5 text-[11px] font-semibold text-white hover:opacity-90">
                        ↪ Continue Line {lineLbl} from {stationNameAt(selStation, editorT)}
                      </button>
                    ))}
                    {props.onBuildFromStation && closureActions.length === 0 && (
                      isFirst && !isLast ? (
                        <button type="button" onClick={() => props.onBuildFromStation?.(targetLine.id, selStation.id, 'before')}
                          className="w-full rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] py-1.5 text-[11px] font-semibold text-[var(--accent)]">
                          ↪ Extend Line {lineLbl} from {stationNameAt(selStation, editorT)}
                        </button>
                      ) : isLast ? (
                        <button type="button" onClick={() => props.onBuildFromStation?.(targetLine.id, selStation.id, 'after')}
                          className="w-full rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] py-1.5 text-[11px] font-semibold text-[var(--accent)]">
                          ↪ Extend Line {lineLbl} from {stationNameAt(selStation, editorT)}
                        </button>
                      ) : (
                        <div className="grid grid-cols-2 gap-1">
                          <button type="button" onClick={() => props.onBuildFromStation?.(targetLine.id, selStation.id, 'before')}
                            className="rounded-md border border-[var(--border)] bg-[var(--panel)] py-1 text-[10px] font-semibold text-[var(--accent)] hover:border-[var(--accent)]">{t('← Build before')}</button>
                          <button type="button" onClick={() => props.onBuildFromStation?.(targetLine.id, selStation.id, 'after')}
                            className="rounded-md border border-[var(--border)] bg-[var(--panel)] py-1 text-[10px] font-semibold text-[var(--accent)] hover:border-[var(--accent)]">{t('Build after →')}</button>
                        </div>
                      )
                    )}
                  </div>
                );
              })()}

              {/* One-way station */}
              {(() => {
                const isOneWay = selStation.oneWay === 'forward' || selStation.oneWay === 'backward';
                const { prevName, nextName } = stationNeighbors(state, selStation.id, editorT);
                return (
                  <div className="rounded border border-[var(--border)] bg-[var(--panel)] p-2">
                    <label className="flex cursor-pointer items-center justify-between text-[11px] font-semibold text-[var(--text)]">
                      <span>{t('➤ One-way station')}</span>
                      <input type="checkbox" aria-label={t('One-way station')} checked={isOneWay}
                        onChange={(e) => props.onUpdateStation(selStation.id, { oneWay: e.target.checked ? 'forward' : null })} />
                    </label>
                    {isOneWay && (
                      <div className="mt-2 space-y-1.5">
                        <div className="grid grid-cols-2 gap-1" role="radiogroup" aria-label={t('One-way direction')}>
                          <button type="button" role="radio" aria-checked={selStation.oneWay === 'forward'}
                            onClick={() => props.onUpdateStation(selStation.id, { oneWay: 'forward' })}
                            className={'rounded border px-2 py-1 text-left text-[10px] font-semibold ' +
                              (selStation.oneWay === 'forward'
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                : 'border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text)]')}>
                            <span className="block">{t('→ Forward')}</span>
                            {nextName && <span className="block truncate font-normal opacity-80">to {nextName}</span>}
                          </button>
                          <button type="button" role="radio" aria-checked={selStation.oneWay === 'backward'}
                            onClick={() => props.onUpdateStation(selStation.id, { oneWay: 'backward' })}
                            className={'rounded border px-2 py-1 text-left text-[10px] font-semibold ' +
                              (selStation.oneWay === 'backward'
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                : 'border-[var(--border)] text-[var(--text-2)] hover:text-[var(--text)]')}>
                            <span className="block">{t('← Backward')}</span>
                            {prevName && <span className="block truncate font-normal opacity-80">to {prevName}</span>}
                          </button>
                        </div>
                        <button type="button"
                          onClick={() => props.onUpdateStation(selStation.id, { oneWay: selStation.oneWay === 'backward' ? 'forward' : 'backward' })}
                          className={btnCls + ' w-full !py-1 !text-[10px]'}>{t('⇄ Flip direction')}</button>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Name history */}
              <div className="border-t border-[var(--border)] pt-2">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[var(--text)]">{t('🏷️ Name history (renames)')}</span>
                  <button type="button" onClick={() => props.onAddStationRename(selStation.id)} className={btnCls + ' !px-2 !py-0.5 !text-[10px]'}>{t('+ Add rename')}</button>
                </div>
                {!(selStation.renames && selStation.renames.length > 0) ? (
                  <p className="text-[10px] text-[var(--text-2)]">{t('No renamings recorded. Add one to change this station’s name on a specific date in the animation.')}</p>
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
                              className="px-1 text-xs font-bold text-[var(--danger)]" title={t('Remove rename')}>×</button>
                          </div>
                          <input type="text" aria-label={`Rename ${idx + 1} new name`} placeholder={t('New station name')} className={inputCls} value={r.name}
                            onChange={(e) => props.onUpdateStationRename(selStation.id, r.id, { name: e.target.value })} />
                          {rTs !== null && openTs !== null && rTs <= openTs && (
                            <p className="text-[10px] text-[var(--warning)]">{t('Date is on/before opening — set a later date to animate the rename.')}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Location history */}
              <div className="border-t border-[var(--border)] pt-2">
                <span className="text-[11px] font-semibold text-[var(--text)]">{t('📍 Location history')}</span>
                {stationMoves.length === 0 ? (
                  <p className="mt-1 text-[10px] leading-snug text-[var(--text-2)]">{t('No relocations recorded. Set an')}<b>{t('Event date')}</b>{t('and drag the station on the map to record where it moved — the animation glides it there on that date.')}</p>
                ) : (
                  <div className="mt-1.5 space-y-1.5">
                    {stationMoves.map((m, idx) => {
                      const isInitial = m.date === null;
                      const no = isInitial ? 0 : stationMoves.slice(0, idx + 1).filter((x) => x.date !== null).length;
                      return (
                        <div key={m.id} className="flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--panel)] px-2 py-1">
                          <span className="w-11 flex-shrink-0 text-[10px] font-semibold text-[var(--text-2)]">{isInitial ? 'Origin' : `Move ${no}`}</span>
                          {isInitial ? (
                            <span className="min-w-0 flex-1 text-[10px] text-[var(--text-2)]">{t('position at opening')}</span>
                          ) : (
                            <input type="date" aria-label={`Relocation ${no} date`} value={m.date ?? ''}
                              className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--input)] px-1.5 py-0.5 text-[11px] text-[var(--text)]"
                              onChange={(e) => props.onUpdateStationMoveDate(selStation.id, m.id, e.target.value)} />
                          )}
                          <span className="flex-shrink-0 font-mono text-[10px] tabular-nums text-[var(--text)]">{m.latlng[0].toFixed(4)}, {m.latlng[1].toFixed(4)}</span>
                          {!isInitial && (
                            <button type="button" aria-label={`Remove relocation ${no}`} onClick={() => props.onDeleteStationMove(selStation.id, m.id)}
                              className="px-1 text-xs font-bold text-[var(--danger)]" title={t('Remove this relocation')}>×</button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {stationMoves.length > 0 && !recordMoves && (
                  <p className="mt-1 text-[10px] text-[var(--warning)]">{t('Move recording is off: drags change only the editor position.')}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {stationLines.map((l) => (
                  <span key={l.id} className="flex h-5 w-5 items-center justify-center rounded-full text-[9px] font-bold" style={{ background: lineStyleAt(l, editorT).bg, color: lineStyleAt(l, editorT).fg }}>{lineIdentityAt(l, editorT).label}</span>
                ))}
              </div>

              {stationLines.length > 0 && (
                <details className="border-t border-[var(--border)] pt-2 text-[11px]" open={stationLines.length > 1}>
                  <summary className="cursor-pointer font-semibold">{stationLines.length > 1 ? t('⇄ Service and transfer') : t('Service by line')}</summary>
                  <div className="mt-2 space-y-2">
                    {stationLines.map((line, idx) => {
                      const stop = allLineNodes(line).find((n): n is StationStop => n.type === 'station' && n.id === selStation.id);
                      const natural = stopNaturalStart(line.id, selStation.id, state);
                      const effective = stopEffectiveStart(line.id, selStation.id, state);
                      const id = lineIdentityAt(line);
                      return (
                        <div key={line.id}>
                          <label className="block text-[10px] text-[var(--text-2)]">
                            <span className="mr-1 inline-flex h-4 w-4 items-center justify-center rounded-full align-middle text-[9px] font-bold" style={{ background: lineStyleAt(line, editorT).bg, color: lineStyleAt(line, editorT).fg }}>{id.label}</span>
                            {id.displayName} — serves this station from
                            <input type="date" aria-label={`Service start on line ${idx + 1} of ${stationLines.length}`} className={inputCls + ' mt-0.5'} value={stop?.openDate ?? ''}
                              onChange={(e) => props.onUpdateStopDate(line.id, selStation.id, e.target.value || null)} />
                          </label>
                          <p className="mt-0.5 text-[10px] text-[var(--text-2)]">
                            {effective === null ? t('In service from the start') : `In service from ${fmtDate(effective)}`}
                            {natural !== effective ? ' · held until the transfer opens' : ''}
                          </p>
                        </div>
                      );
                    })}
                    {stationLines.length > 1 && transferInfo && (
                      <div className="rounded border border-[var(--accent)] bg-[var(--accent-soft)] p-2">
                        <label className="block text-[10px] text-[var(--text-2)]">{t('⇄ Transfer opening date')}<input type="date" aria-label={t('Transfer opening date')} className={inputCls + ' mt-0.5'} value={selStation.transferDate ?? ''} aria-describedby="transfer-date-help"
                            onChange={(e) => props.onUpdateStation(selStation.id, { transferDate: e.target.value || null })} />
                        </label>
                        <p id="transfer-date-help" className="mt-1 text-[10px] leading-snug text-[var(--text-2)]">{t('Blank: opens when a second line starts serving this station. A later date holds back the other lines until the transfer opens.')}</p>
                        <p className="mt-1 text-[10px] font-semibold text-[var(--text)]">
                          Transfer opens: {transferInfo.effective === null ? t('from the start') : fmtDate(transferInfo.effective)}
                          {transferInfo.explicit === null ? ' (automatic)' : ''}
                        </p>
                        {transferInfo.tooEarly && transferInfo.natural !== null && (
                          <p className="mt-0.5 text-[10px] text-[var(--warning)]">{t('The second line only reaches this station on {date} — the transfer cannot open earlier.', { date: fmtDate(transferInfo.natural) })}</p>
                        )}
                      </div>
                    )}
                  </div>
                </details>
              )}
              <details className="border-t border-[var(--border)] pt-2 text-[11px]" open>
                <summary className="cursor-pointer font-semibold">⇄ Transfers and passages{stationTransfers.length ? ` (${stationTransfers.length})` : ''}</summary>
                <div className="mt-2 space-y-2">
                  <div className="rounded border border-dashed border-[var(--accent)] bg-[var(--accent-soft)] p-2">
                    <p className="text-[10px] font-semibold text-[var(--accent)]">{t('⇄ New passage to another station')}</p>
                    <select aria-label={t('Station to connect by transfer')} value={transferTarget} onChange={(e) => setTransferTarget(e.target.value)}
                      className={inputCls + ' mt-1'}>
                      <option value="">{t('Select a station…')}</option>
                      {Object.values(state.stations)
                        .filter((s) => s.id !== selStation.id && !stationTransfers.some((t) => t.a === s.id || t.b === s.id))
                        .sort((a, b) => stationNameAt(a).localeCompare(stationNameAt(b)))
                        .map((s) => <option key={s.id} value={s.id}>{stationNameAt(s)}</option>)}
                    </select>
                    <label className="mt-1 block text-[10px] text-[var(--text-2)]">{t('Opening date')}<span className="text-[var(--accent)]">{t('(from Event date)')}</span>
                      <input type="date" aria-label={t('New transfer opening date')} className={inputCls + ' mt-0.5'}
                        value={transferOpenDate || editorDate}
                        onChange={(e) => setTransferOpenDate(e.target.value)} />
                    </label>
                    <p className="mt-1 text-[10px] leading-snug text-[var(--text-2)]">{t('Pre-filled with the current')}<b className="text-[var(--text)]">{t('Event date')}</b>
                      {editorDate ? ` (${fmtDate(editorT)})` : ''}; change it here if the passage opens later.
                    </p>
                    <button type="button" disabled={!transferTarget}
                      onClick={() => {
                        props.onAddTransfer(selStation.id, transferTarget, transferOpenDate || editorDate || null);
                        setTransferTarget('');
                        setTransferOpenDate('');
                      }}
                      className="mt-1.5 w-full rounded-md border border-[var(--accent)] bg-[var(--accent)] py-1.5 text-[11px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40">{t('＋ Add transfer')}</button>
                  </div>
                  {stationTransfers.length === 0 && (
                    <p className="text-[10px] leading-snug text-[var(--text-2)]">{t('No passages yet. A transfer can link this station to any other station, even on another line or in another part of the network.')}</p>
                  )}
                  {stationTransfers.map((transfer) => {
                    const other = state.stations[transfer.a === selStation.id ? transfer.b : transfer.a];
                    const invalid = Boolean(transfer.closeDate && transfer.reopenDate && !readClosurePeriod(transfer));
                    return (
                      <div key={transfer.id} className="space-y-1 rounded border border-[var(--border)] bg-[var(--panel)] p-2">
                        <div className="flex items-center justify-between gap-2">
                          <p className="min-w-0 truncate text-[10px] font-semibold text-[var(--text)]">{t('⇄ Passage to {name}', { name: other ? stationNameAt(other) : t('station') })}</p>
                          <button type="button" onClick={() => props.onDeleteTransfer(transfer.id)}
                            className="flex-shrink-0 text-[10px] font-semibold text-[var(--danger)] hover:underline">{t('Remove')}</button>
                        </div>
                        <label className="block text-[10px] text-[var(--text-2)]">{t('Opening date')}<input type="date" aria-label={`Passage to ${other?.name ?? 'station'} opening date`} className={inputCls + ' mt-0.5'} value={transfer.openDate ?? ''} onChange={(e) => props.onUpdateTransferDate(transfer.id, e.target.value || null)} />
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="min-w-0 text-[10px] text-[var(--text-2)]">{t('Closing date')}<input type="date" aria-label={`Passage to ${other?.name ?? 'station'} closing date`} className={inputCls + ' mt-0.5'} value={transfer.closeDate ?? ''}
                              onChange={(e) => props.onUpdateTransferClosure(transfer.id, { closeDate: e.target.value || null, reopenDate: e.target.value ? transfer.reopenDate : null })} />
                          </label>
                          <label className="min-w-0 text-[10px] text-[var(--text-2)]">{t('Reopening date')}<input type="date" aria-label={`Passage to ${other?.name ?? 'station'} reopening date`} className={inputCls + ' mt-0.5'} disabled={!transfer.closeDate} value={transfer.reopenDate ?? ''}
                              onChange={(e) => props.onUpdateTransferClosure(transfer.id, { reopenDate: e.target.value || null })} />
                          </label>
                        </div>
                        <p className={'text-[10px] ' + (invalid ? 'text-[var(--danger)]' : 'text-[var(--text-2)]')}>
                          {invalid ? t('Reopening must be after closing.') : t('Blank closing = passage always open after opening. Blank reopening = permanent closure.')}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </details>
              {activeLine && !activeStop && (
                <button onClick={() => props.onAddStationToActiveLine(selStation.id)}
                  className="w-full rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] py-1.5 text-[11px] font-semibold text-[var(--accent)]">
                  🔗 Add station to Line {lineIdentityAt(activeLine).label} (interchange)
                </button>
              )}
              <button onClick={() => props.onDeleteStation(selStation.id)} className="w-full rounded-md border border-[var(--danger)] py-1.5 text-[11px] font-bold text-[var(--danger)]">{t('Delete station')}</button>
            </div>
          </div>
        )}

        {/* Waypoint inspector */}
        {selWaypoint && !props.closureDraft && (
          <div className="border-b border-[var(--border)] bg-[var(--panel-2)]/50 px-3.5 py-3">
            <div className="mb-2 flex items-center">
              <SectionTitle>{t('🛠️ Waypoint route history')}</SectionTitle>
              <button onClick={() => props.setSelectedWaypointId(null)} className="-mt-2 ml-auto text-xs text-[var(--text-2)]">✕</button>
            </div>
            <p className="mb-2 text-[10px] leading-snug text-[var(--text-2)]">
              {recordMoves ? t('Drag to save the position for the event date. A blank date updates the latest keyframe.') : t('Recording is off. Drag to change the editor position without changing any keyframe.')}
            </p>
            <div className="space-y-1.5">
              {selWaypoint.wp.events.map((ev, idx) => (
                <div key={idx} className="flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--panel)] px-2 py-1">
                  <span className="w-14 flex-shrink-0 text-[10px] font-semibold text-[var(--text-2)]" title={idx === 0 ? t('Date this waypoint appears (blank = from the start)') : undefined}>{idx === 0 ? t('Appears') : `Move #${idx}`}</span>
                  <input type="date" aria-label={`Waypoint keyframe ${idx + 1} date`} value={ev.date ?? ''}
                    className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--input)] px-1.5 py-0.5 text-[11px] text-[var(--text)]"
                    onChange={(e) => props.onUpdateWaypointEventDate(selWaypoint!.line.id, selWaypoint!.wp.id, idx, e.target.value || null)} />
                  {selWaypoint.wp.events.length > 1 && (
                    <button onClick={() => props.onDeleteWaypointEvent(selWaypoint!.line.id, selWaypoint!.wp.id, idx)} title={t('Remove this position keyframe')}
                      className="px-1 text-xs font-bold text-[var(--danger)]">×</button>
                  )}
                </div>
              ))}
            </div>
            <button onClick={() => props.onDeleteWaypoint(selWaypoint.line.id, selWaypoint.wp.id)} className="mt-2 w-full rounded-md border border-[var(--danger)] py-1.5 text-[11px] font-bold text-[var(--danger)]">{t('Delete waypoint')}</button>
          </div>
        )}

        {/* Route diagram */}
        <div className="border-b border-[var(--border)]">
          <button onClick={() => setRouteOpen((v) => !v)} className="flex w-full items-center gap-1.5 px-3.5 py-2.5 text-xs font-bold text-[var(--text)] hover:bg-[var(--panel-2)]">
            <span className={'inline-block text-[9px] transition-transform ' + (routeOpen ? 'rotate-90' : '')}>▶</span>{t('Route diagram')}</button>
          {routeOpen && (
            <div className="max-h-64 overflow-y-auto px-3.5 pb-3">
              {!activeLine && <div className="text-[11px] italic text-[var(--text-2)]">{t('Select a line.')}</div>}
              {activeLine && activeLine.nodes.filter((n) => n.type === 'station').length === 0 && (
                <div className="text-[11px] italic text-[var(--text-2)]">{t('No stations on this line yet.')}</div>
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
                        {i > 0 && <div className="ml-[5px] h-3 w-[3px] rounded" style={{ background: lineStyleAt(activeLine, editorT).bg }} />}
                        <button onClick={() => props.onFocusStation(st.id)} className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-[var(--panel-2)]">
                          <span className="h-3 w-3 flex-shrink-0 rounded-full border-2 bg-[var(--panel)]" style={{ borderColor: lineStyleAt(activeLine, editorT).bg }} />
                          <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--text)]">
                            {latest !== st.name ? `${st.name} → ${latest}` : st.name}
                            {st.oneWay && (
                              <span className="ml-1 text-[10px] font-bold text-[var(--accent)]" title={`One-way (${st.oneWay})`}>
                                {st.oneWay === 'backward' ? '↑' : '↓'}
                              </span>
                            )}
                            {closure && (
                              <span className="block truncate text-[10px] text-[var(--text-2)]">
                                Closes {fmtDate(closure.start)}{closure.end !== null ? ` | Reopens ${fmtDate(closure.end)}` : ''}
                              </span>
                            )}
                          </span>
                          <span className={'text-[10px] tabular-nums ' + (d !== null ? 'text-[var(--text-2)]' : 'italic text-[var(--warning)]')}>
                            {d !== null ? fmtDate(d) : t('no date')}
                          </span>
                        </button>
                      </div>
                    );
                  })}
                  {activeLine.circular && <div className="mt-1 text-center text-[10px] text-[var(--text-2)]">{t('⟳ circular line')}</div>}
                  {(activeLine.retiredBranches?.length ?? 0) > 0 && (
                    <div className="mt-2 border-t border-[var(--border)] pt-1.5 text-[10px] text-[var(--text-2)]">
                      {(activeLine.retiredBranches ?? []).map((rb) => {
                        const cl = state.closures?.[rb.closureId];
                        const anchor = state.stations[rb.anchorId];
                        const stNames = rb.nodes
                          .filter((n): n is StationStop => n.type === 'station' && Boolean(state.stations[n.id]))
                          .map((n) => stationNameAt(state.stations[n.id], editorT));
                        return (
                          <div key={rb.id} className="truncate">
                            🚧 Retired from {anchor ? stationNameAt(anchor, editorT) : 'station'}
                            {stNames.length ? `: ${stNames.join(' → ')}` : ' (waypoints)'}
                            {cl?.closeDate ? ` · ${cl.closeDate}` : ''}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Overview */}
        <div className="px-3.5 py-3">
          <SectionTitle>{t('Overview')}</SectionTitle>
          <div className="grid grid-cols-2 gap-2 text-center">
            {[['🚉', stationCount, 'Stations'], ['🚇', lineCount, t('Lines')], ['🛠️', moves, 'Route edits'], ['🎬', events.length, 'Timeline events']].map(([icon, val, label]) => (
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
          title={events.length ? t('Play or record the development animation') : t('Add stations first')}>
          🎬 Animate {events.length > 0 ? `(${events.length})` : ''}
        </button>
        <button onClick={props.onSave} className={btnCls} title={t('Save as .metromap')}>💾</button>
        <button onClick={props.onLoad} className={btnCls} title={t('Open a .metromap or .json project')}>📂</button>
        <button onClick={props.onClearAll} className={btnCls} title={t('Clear everything')}>🗑️</button>
      </div>
    </div>
  );
}
