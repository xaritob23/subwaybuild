import { useEffect, useMemo, useRef, useState } from 'react';
import type L from 'leaflet';
import type {
  Appearance, AppState, ClosureSegment, LatLng, Line, LineNode, LineRename, MapEvent,
  NetworkClosure, Station, StationMove, Transfer, WPEvent,
} from './types';
import {
  deriveEvents, expandSectionToElementarySegments, genId, lineElementarySegments, lineIdentityAt,
  normalizeDisappearDelay, parseDate, readClosurePeriod, recordStationPosition,
  recordWaypointPosition, sameClosureSegment, segmentKey, sortLineRenames, sortStationMoves,
  sortStationRenames, sortWPEvents, stationClosureScope, stepIsoDate, validStationMoves, wrapLatLng,
} from './geo';
import type { ClosureDraft } from './editor/ClosureEditor';
import MapView, { findInsertion, type TilesKey } from './editor/MapView';
import Panel, { type PanelProps } from './editor/Panel';
import Playback from './playback/Playback';
import Tutorial, { TUTORIAL_SEEN_KEY } from './Tutorial';

const today = () => new Date().toISOString().slice(0, 10);

const DEFAULT_APPEARANCE: Appearance = { stationScale: 1, lineWidth: 1 };

/** Clamp & round a loaded appearance value to the supported 0.5–2.5 range. */
function cleanAppearance(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(2.5, Math.max(0.5, n)) * 10) / 10;
}

function tutorialSeen(): boolean {
  try { return localStorage.getItem(TUTORIAL_SEEN_KEY) === '1'; } catch { return false; }
}

function nextName(prefix: string, obj: Record<string, { name: string }>): string {
  const used = new Set(Object.values(obj).map((o) => o.name));
  let i = Object.keys(obj).length + 1;
  while (used.has(`${prefix} ${i}`)) i++;
  return `${prefix} ${i}`;
}

function insertNode<T>(nodes: T[], node: T, after: number): T[] {
  const out = [...nodes];
  if (after < 0) out.unshift(node);
  else out.splice(Math.min(after + 1, out.length), 0, node);
  return out;
}

/** Sample network demonstrating every feature. Dates are illustrative, not historical. */
function buildDemoState(): AppState {
  const stations: Record<string, Station> = {
    s_sok: { id: 's_sok', name: 'Sokolniki', latlng: [55.7892, 37.6797], openDate: '1935-05-15' },
    s_kras: { id: 's_kras', name: 'Krasnoselskaya', latlng: [55.7801, 37.6663], openDate: '1935-05-15' },
    s_kom: {
      id: 's_kom', name: 'Komsomolskaya', latlng: [55.7755, 37.6553], openDate: '1935-05-15',
      transferDate: '1952-01-30', // Line 5 (1950) only reaches this Line 1 station when the transfer opens
    },
    s_lub: { id: 's_lub', name: 'Lubyanka', latlng: [55.7594, 37.6258], openDate: '1935-05-15' },
    s_okh: {
      id: 's_okh', name: 'Okhotny Ryad', renames: [{ id: 'rn_okh_1957', date: '1957-11-30', name: 'Prospekt Marksa' }],
      latlng: [55.7571, 37.6156], openDate: '1935-05-15',
    },
    s_pk: { id: 's_pk', name: 'Park Kultury', latlng: [55.7354, 37.5934], openDate: '1935-05-15' },
    s_spor: {
      id: 's_spor', name: 'Sportivnaya', openDate: '1957-05-01',
      moves: [
        { id: 'mv_spor_origin', date: null, latlng: [55.7235, 37.5629] },
        { id: 'mv_spor_1964', date: '1964-07-01', latlng: [55.7205, 37.5589] },
      ],
      latlng: [55.7205, 37.5589],
    },
    s_univ: { id: 's_univ', name: 'Universitet', latlng: [55.6931, 37.5344], openDate: '1959-01-12' },
    s_bel: { id: 's_bel', name: 'Belorusskaya', latlng: [55.7768, 37.5835], openDate: '1938-09-11' },
    s_may: { id: 's_may', name: 'Mayakovskaya', latlng: [55.7697, 37.5963], openDate: '1938-09-11' },
    s_tver: { id: 's_tver', name: 'Teatralnaya', latlng: [55.7586, 37.6194], openDate: '1938-09-11' },
    s_nov: { id: 's_nov', name: 'Novokuznetskaya', latlng: [55.7422, 37.6292], openDate: '1943-11-20' },
    s_pav: { id: 's_pav', name: 'Paveletskaya', latlng: [55.7313, 37.6378], openDate: '1943-11-20' },
    s_zat: { id: 's_zat', name: 'Zatsepa (temporary)', latlng: [55.7228, 37.6438], openDate: '1943-11-20' },
    s_kurs: { id: 's_kurs', name: 'Kurskaya', latlng: [55.7584, 37.6594], openDate: '1950-01-01' },
    s_tag: { id: 's_tag', name: 'Taganskaya', latlng: [55.7425, 37.6533], openDate: '1950-01-01' },
    s_kiev: { id: 's_kiev', name: 'Kievskaya', latlng: [55.7438, 37.5665], openDate: '1954-03-14' },
  };
  const lines: Record<string, Line> = {
    L1: {
      id: 'L1', label: '1', title: 'Line 1 · Kirovskaya',
      renames: [{ id: 'lr_l1_1958', date: '1958-06-01', title: 'Line 1 · Sokolnicheskaya' }],
      description: 'First line, NE–SW trunk', bg: '#e53935', fg: '#ffffff', openDate: '1935-05-15', circular: false, smooth: true,
      nodes: [
        { type: 'station', id: 's_sok' }, { type: 'station', id: 's_kras' }, { type: 'station', id: 's_kom' },
        { type: 'waypoint', id: 'wp_red_bend', latlng: [55.7668, 37.6462],
          events: [{ date: '1935-05-15', latlng: [55.7705, 37.6345] }, { date: '1952-06-15', latlng: [55.7668, 37.6462] }] },
        { type: 'station', id: 's_lub' }, { type: 'station', id: 's_okh' }, { type: 'station', id: 's_pk' },
        { type: 'station', id: 's_spor' }, { type: 'station', id: 's_univ' },
      ],
    },
    L2: {
      id: 'L2', label: '2', title: 'Line 2 · Green', description: 'Wartime extension south', bg: '#2e7d32', fg: '#ffffff',
      openDate: '1938-09-11', circular: false, smooth: true,
      nodes: [
        { type: 'station', id: 's_bel' }, { type: 'station', id: 's_may' }, { type: 'station', id: 's_tver' },
        { type: 'station', id: 's_nov' }, { type: 'station', id: 's_pav' }, { type: 'station', id: 's_zat' },
        // From 1966 line 2 also runs along line 1 between Lubyanka and Park Kultury
        // (side by side, gradient stations, no interchange).
        { type: 'shared', id: 'sh_l2_on_l1', lineId: 'L1', fromNode: 's_lub', toNode: 's_pk', fromDate: '1966-03-01', toDate: null },
      ],
    },
    L5: {
      id: 'L5', label: '5', title: 'Line 5 · Circle', description: 'Ring line connecting the radial lines', bg: '#8d5524', fg: '#ffffff',
      openDate: '1950-01-01', circular: true, smooth: true,
      nodes: [
        { type: 'station', id: 's_pk' }, { type: 'station', id: 's_pav' }, { type: 'station', id: 's_tag' },
        { type: 'station', id: 's_kurs' }, { type: 'station', id: 's_kom' },
        { type: 'waypoint', id: 'wp_ring_north', latlng: [55.7835, 37.618], events: [{ date: null, latlng: [55.7835, 37.618] }] },
        { type: 'station', id: 's_bel' }, { type: 'station', id: 's_kiev' },
      ],
    },
  };
  const transfers: Record<string, Transfer> = { tr1: { id: 'tr1', a: 's_okh', b: 's_tver', openDate: '1944-01-01' } };
  const closures: Record<string, NetworkClosure> = {
    cl_may: { id: 'cl_may', closeDate: '1955-04-01', reopenDate: '1955-08-01', stationIds: ['s_may'], segments: [] },
    cl_red_works: { id: 'cl_red_works', closeDate: '1956-02-01', reopenDate: '1956-06-01', stationIds: [], segments: [{ lineId: 'L1', fromStationId: 's_kom', toStationId: 's_lub' }] },
    cl_zat: { id: 'cl_zat', closeDate: '1960-05-01', reopenDate: null, disappearAfterMonths: 12, stationIds: ['s_zat'], segments: [{ lineId: 'L2', fromStationId: 's_pav', toStationId: 's_zat' }] },
  };
  return { stations, lines, transfers, closures };
}

export default function App() {
  const [state, setState] = useState<AppState>({ stations: {}, lines: {}, transfers: {}, closures: {} });
  const [activeLineId, setActiveLineId] = useState<string | null>(null);
  const [selectedStationId, setSelectedStationId] = useState<string | null>(null);
  const [selectedWaypointId, setSelectedWaypointId] = useState<string | null>(null);
  const [closureDraft, setClosureDraft] = useState<ClosureDraft | null>(null);
  const [editMode, setEditMode] = useState<'station' | 'waypoint' | 'shared'>('station');
  const [sharedDraft, setSharedDraft] = useState<{ hostLineId: string | null; fromNode: string | null } | null>(null);
  const [editorDate, setEditorDate] = useState<string>(today());
  const [recordMoves, setRecordMoves] = useState(true);
  const [autoStepMonths, setAutoStepMonths] = useState<number>(0);
  const [appearance, setAppearance] = useState<Appearance>(DEFAULT_APPEARANCE);
  const [dark, setDark] = useState(false);
  const [tilesKey, setTilesKey] = useState<TilesKey>('osm');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [showPlayback, setShowPlayback] = useState(false);
  const [tutorialOpen, setTutorialOpen] = useState<boolean>(() => !tutorialSeen());
  const [tutorialStep, setTutorialStep] = useState(0);
  const [toast, setToast] = useState<{ msg: string; id: number } | null>(null);

  const openTutorial = (step = 0) => { setTutorialStep(step); setTutorialOpen(true); };

  const mapRef = useRef<L.Map | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const events: MapEvent[] = useMemo(() => deriveEvents(state), [state]);

  useEffect(() => { document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light'); }, [dark]);

  useEffect(() => {
    if (!closureDraft || showPlayback || tutorialOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setClosureDraft(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closureDraft, showPlayback, tutorialOpen]);

  const showToast = (msg: string) => {
    setToast({ msg, id: Date.now() });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2700);
  };

  // ---------- Lines ----------
  const addLine: PanelProps['onAddLine'] = (def) => {
    const id = 'CX_' + genId();
    const line: Line = { id, label: def.label, title: def.title, bg: def.bg, fg: def.fg, openDate: def.openDate, circular: false, smooth: true, nodes: [] };
    setState((p) => ({ ...p, lines: { ...p.lines, [id]: line } }));
    setActiveLineId(id);
    showToast(`Line ${def.label} added — click the map to place stations`);
  };
  const updateLine = (id: string, patch: Partial<Line>) => {
    setState((p) => {
      const l = p.lines[id];
      return l ? { ...p, lines: { ...p.lines, [id]: { ...l, ...patch } } } : p;
    });
  };
  const addLineRename = (lineId: string) => {
    const date = editorDate || today();
    setState((p) => {
      const l = p.lines[lineId];
      return l ? { ...p, lines: { ...p.lines, [lineId]: { ...l, renames: sortLineRenames([...(l.renames ?? []), { id: genId(), date, title: '' }]) } } } : p;
    });
  };
  const updateLineRename = (lineId: string, renameId: string, patch: { date?: string; title?: string; label?: string }) => {
    setState((p) => {
      const l = p.lines[lineId];
      if (!l?.renames) return p;
      const updated = l.renames.map((r) => (r.id === renameId ? { ...r, ...patch } : r));
      return { ...p, lines: { ...p.lines, [lineId]: { ...l, renames: patch.date !== undefined ? sortLineRenames(updated) : updated } } };
    });
  };
  const deleteLineRename = (lineId: string, renameId: string) => {
    setState((p) => {
      const l = p.lines[lineId];
      return l?.renames ? { ...p, lines: { ...p.lines, [lineId]: { ...l, renames: l.renames.filter((r) => r.id !== renameId) } } } : p;
    });
  };
  const deleteLine = (id: string) => {
    setState((p) => {
      const lines = { ...p.lines };
      delete lines[id];
      const used = new Set<string>();
      Object.values(lines).forEach((l) => l.nodes.forEach((n) => { if (n.type === 'station') used.add(n.id); }));
      const stations: Record<string, Station> = {};
      Object.values(p.stations).forEach((s) => { if (used.has(s.id)) stations[s.id] = s; });
      const transfers: Record<string, Transfer> = {};
      Object.values(p.transfers ?? {}).forEach((t) => { if (stations[t.a] && stations[t.b]) transfers[t.id] = t; });
      // lines that borrowed this line's tracks lose that stretch
      Object.values(lines).forEach((l) => {
        l.nodes = l.nodes.filter((n) => !(n.type === 'shared' && n.lineId === id));
      });
      const closures: Record<string, NetworkClosure> = {};
      Object.values(p.closures ?? {}).forEach((cl) => {
        const stationIds = cl.stationIds.filter((sid) => Boolean(stations[sid]));
        const segments = cl.segments.filter((s) => s.lineId !== id && stations[s.fromStationId] && stations[s.toStationId]);
        if (stationIds.length || segments.length) closures[cl.id] = { ...cl, stationIds, segments };
      });
      return { stations, lines, transfers, closures };
    });
    if (activeLineId === id) setActiveLineId(null);
    setSelectedWaypointId(null);
    showToast('Line deleted');
  };

  // ---------- Stations ----------
  const addStation = (latlng: LatLng, insertAfter: number) => {
    const sid = genId();
    const openDate = editorDate || null;
    setState((p) => {
      const line = activeLineId ? p.lines[activeLineId] : null;
      if (!line) return p;
      const st: Station = { id: sid, name: nextName('Station', p.stations), latlng: wrapLatLng(latlng), openDate };
      return { ...p, stations: { ...p.stations, [sid]: st }, lines: { ...p.lines, [line.id]: { ...line, nodes: insertNode(line.nodes, { type: 'station', id: sid } as LineNode, insertAfter) } } };
    });
    setSelectedWaypointId(null);
    setSelectedStationId(sid);
    if (autoStepMonths > 0 && editorDate) setEditorDate(stepIsoDate(editorDate, autoStepMonths));
    showToast(`Station added · opens ${openDate || '(no date)'}`);
  };
  const addStationToActiveLine = (sid: string) => {
    if (!activeLineId) return;
    setState((p) => {
      const line = p.lines[activeLineId];
      const st = p.stations[sid];
      if (!line || !st || line.nodes.some((n) => n.type === 'station' && n.id === sid)) return p;
      const idx = mapRef.current ? findInsertion(mapRef.current, p, line, st.latlng) : line.nodes.length - 1;
      return { ...p, lines: { ...p.lines, [line.id]: { ...line, nodes: insertNode(line.nodes, { type: 'station', id: sid } as LineNode, idx) } } };
    });
    setSelectedWaypointId(null);
    setSelectedStationId(sid);
    showToast('Interchange added — set its Transfer opening date if it opens later');
  };
  const updateStation = (id: string, patch: Partial<Station>) => {
    setState((p) => {
      const st = p.stations[id];
      return st ? { ...p, stations: { ...p.stations, [id]: { ...st, ...patch } } } : p;
    });
  };
  /** Station drag: with move recording on, a dated drop adds/updates a location keyframe. */
  const dragStation = (id: string, latlng: LatLng, commit: boolean, origin?: LatLng) => {
    const clean = wrapLatLng(latlng);
    const date = editorDate || null;
    setState((p) => {
      const st = p.stations[id];
      if (!st) return p;
      const next = commit && recordMoves ? recordStationPosition(st, clean, date, origin) : { ...st, latlng: clean };
      return { ...p, stations: { ...p.stations, [id]: next } };
    });
    if (commit) {
      showToast(!recordMoves ? 'Station moved in the editor. Location history unchanged.'
        : date ? `Station position saved for ${date}` : 'Latest station position updated');
    }
  };
  const updateStationMoveDate = (stationId: string, moveId: string, date: string) => {
    setState((p) => {
      const st = p.stations[stationId];
      if (!st?.moves) return p;
      return { ...p, stations: { ...p.stations, [stationId]: { ...st, moves: sortStationMoves(st.moves.map((m) => (m.id === moveId ? { ...m, date } : m))) } } };
    });
  };
  const deleteStationMove = (stationId: string, moveId: string) => {
    setState((p) => {
      const st = p.stations[stationId];
      if (!st?.moves) return p;
      const remaining = validStationMoves({ ...st, moves: st.moves.filter((m) => m.id !== moveId) });
      if (remaining.length <= 1) {
        return { ...p, stations: { ...p.stations, [stationId]: { ...st, latlng: remaining[0]?.latlng ?? st.latlng, moves: undefined } } };
      }
      return { ...p, stations: { ...p.stations, [stationId]: { ...st, latlng: remaining[remaining.length - 1].latlng, moves: st.moves.filter((m) => m.id !== moveId) } } };
    });
    showToast('Relocation removed');
  };
  const addStationRename = (stationId: string) => {
    const date = editorDate || today();
    setState((p) => {
      const st = p.stations[stationId];
      return st ? { ...p, stations: { ...p.stations, [stationId]: { ...st, renames: sortStationRenames([...(st.renames ?? []), { id: genId(), date, name: '' }]) } } } : p;
    });
  };
  const updateStationRename = (stationId: string, renameId: string, patch: { date?: string; name?: string }) => {
    setState((p) => {
      const st = p.stations[stationId];
      if (!st?.renames) return p;
      const updated = st.renames.map((r) => (r.id === renameId ? { ...r, ...patch } : r));
      return { ...p, stations: { ...p.stations, [stationId]: { ...st, renames: patch.date !== undefined ? sortStationRenames(updated) : updated } } };
    });
  };
  const deleteStationRename = (stationId: string, renameId: string) => {
    setState((p) => {
      const st = p.stations[stationId];
      return st?.renames ? { ...p, stations: { ...p.stations, [stationId]: { ...st, renames: st.renames.filter((r) => r.id !== renameId) } } } : p;
    });
  };
  const updateStopDate = (lineId: string, stationId: string, openDate: string | null) => {
    setState((p) => {
      const line = p.lines[lineId];
      if (!line) return p;
      const nodes = line.nodes.map((n) => (n.type === 'station' && n.id === stationId ? { ...n, openDate } : n));
      return { ...p, lines: { ...p.lines, [lineId]: { ...line, nodes } } };
    });
  };
  const updateTransferDate = (id: string, openDate: string | null) => {
    setState((p) => {
      const transfer = p.transfers?.[id];
      return transfer ? { ...p, transfers: { ...p.transfers, [id]: { ...transfer, openDate } } } : p;
    });
  };
  const deleteStation = (id: string) => {
    setState((p) => {
      const stations = { ...p.stations };
      delete stations[id];
      const lines: Record<string, Line> = {};
      Object.values(p.lines).forEach((l) => {
        lines[l.id] = { ...l, nodes: l.nodes.filter((n) => !(n.type === 'station' && n.id === id)), sectionClosures: l.sectionClosures?.filter((s) => s.fromStationId !== id && s.toStationId !== id) };
      });
      const transfers: Record<string, Transfer> = {};
      Object.values(p.transfers ?? {}).forEach((t) => { if (t.a !== id && t.b !== id) transfers[t.id] = t; });
      const closures: Record<string, NetworkClosure> = {};
      Object.values(p.closures ?? {}).forEach((cl) => {
        const stationIds = cl.stationIds.filter((sid) => sid !== id);
        const segments = cl.segments.filter((s) => s.fromStationId !== id && s.toStationId !== id);
        if (stationIds.length || segments.length) closures[cl.id] = { ...cl, stationIds, segments };
      });
      return { stations, lines, transfers, closures };
    });
    if (selectedStationId === id) setSelectedStationId(null);
    showToast('Station deleted');
  };
  const focusStation = (id: string) => {
    setSelectedWaypointId(null);
    setSelectedStationId(id);
    const st = state.stations[id];
    if (st && mapRef.current) mapRef.current.flyTo(st.latlng, Math.max(mapRef.current.getZoom(), 13), { duration: 0.7 });
  };

  // ---------- Waypoints ----------
  const addWaypoint = (latlng: LatLng, insertAfter: number) => {
    const wpId = genId();
    const clean = wrapLatLng(latlng);
    setState((p) => {
      const line = activeLineId ? p.lines[activeLineId] : null;
      if (!line) return p;
      const node: LineNode = { type: 'waypoint', id: wpId, latlng: clean, events: [{ date: editorDate || null, latlng: clean }] };
      return { ...p, lines: { ...p.lines, [line.id]: { ...line, nodes: insertNode(line.nodes, node, insertAfter) } } };
    });
    setSelectedStationId(null);
    setSelectedWaypointId(wpId);
    showToast(recordMoves ? 'Waypoint added. Set an event date to record a route shift.' : 'Waypoint added. Move recording is off.');
  };
  const moveWaypoint = (lineId: string, wpId: string, latlng: LatLng, commit: boolean) => {
    const clean = wrapLatLng(latlng);
    const date = editorDate || null;
    setState((p) => {
      const line = p.lines[lineId];
      if (!line) return p;
      const idx = line.nodes.findIndex((n) => n.type === 'waypoint' && n.id === wpId);
      const wp = line.nodes[idx];
      if (idx < 0 || wp.type !== 'waypoint') return p;
      const nodes = [...line.nodes];
      nodes[idx] = commit && recordMoves ? recordWaypointPosition(wp, clean, date) : { ...wp, latlng: clean };
      return { ...p, lines: { ...p.lines, [lineId]: { ...line, nodes } } };
    });
    if (commit) {
      showToast(!recordMoves ? 'Waypoint moved in the editor. History unchanged.'
        : date ? `Waypoint position saved for ${date}` : 'Latest waypoint position updated');
    }
  };
  const updateWaypointEventDate = (lineId: string, wpId: string, evIdx: number, date: string | null) => {
    setState((p) => {
      const line = p.lines[lineId];
      if (!line) return p;
      const idx = line.nodes.findIndex((n) => n.type === 'waypoint' && n.id === wpId);
      const wp = line.nodes[idx];
      if (idx < 0 || wp.type !== 'waypoint' || !wp.events[evIdx]) return p;
      const nodes = [...line.nodes];
      nodes[idx] = { ...wp, events: sortWPEvents(wp.events.map((ev, i) => (i === evIdx ? { ...ev, date } : ev))) };
      return { ...p, lines: { ...p.lines, [lineId]: { ...line, nodes } } };
    });
  };
  const deleteWaypointEvent = (lineId: string, wpId: string, evIdx: number) => {
    setState((p) => {
      const line = p.lines[lineId];
      if (!line) return p;
      const idx = line.nodes.findIndex((n) => n.type === 'waypoint' && n.id === wpId);
      const wp = line.nodes[idx];
      if (idx < 0 || wp.type !== 'waypoint' || wp.events.length <= 1 || !wp.events[evIdx]) return p;
      const filtered = wp.events.filter((_, i) => i !== evIdx);
      const matches = (ev: WPEvent) => ev.latlng[0] === wp.latlng[0] && ev.latlng[1] === wp.latlng[1];
      const removedCurrent = matches(wp.events[evIdx]) && !filtered.some(matches);
      const nodes = [...line.nodes];
      nodes[idx] = { ...wp, latlng: removedCurrent ? filtered[filtered.length - 1].latlng : wp.latlng, events: filtered };
      return { ...p, lines: { ...p.lines, [lineId]: { ...line, nodes } } };
    });
  };
  const deleteWaypoint = (lineId: string, wpId: string) => {
    setState((p) => {
      const line = p.lines[lineId];
      return line ? { ...p, lines: { ...p.lines, [lineId]: { ...line, nodes: line.nodes.filter((n) => !(n.type === 'waypoint' && n.id === wpId)) } } } : p;
    });
    if (selectedWaypointId === wpId) setSelectedWaypointId(null);
    showToast('Waypoint deleted');
  };

  // ---------- Shared stretches (run along another line) ----------
  const startSharedPick = () => {
    if (!activeLineId) return;
    const line = state.lines[activeLineId];
    if (!line || line.nodes.some((n) => n.type === 'shared')) {
      showToast('This line already runs along another line — remove that stretch first');
      setEditMode(line ? 'station' : editMode);
      return;
    }
    setSelectedStationId(null);
    setSelectedWaypointId(null);
    setSharedDraft({ hostLineId: null, fromNode: null });
    setEditMode('shared');
    showToast('Click the START node (station or waypoint) on another line');
  };
  const cancelSharedPick = () => {
    setSharedDraft(null);
    if (editMode === 'shared') setEditMode('station');
  };
  const pickSharedNode = (hostLineId: string, nodeId: string) => {
    if (!sharedDraft || !sharedDraft.hostLineId) {
      setSharedDraft({ hostLineId, fromNode: nodeId });
      showToast('Now click the END node on the same line');
      return;
    }
    if (sharedDraft.hostLineId !== hostLineId) {
      setSharedDraft({ hostLineId, fromNode: nodeId });
      showToast('Both ends must be on the same line — picked a new start');
      return;
    }
    const fromNode = sharedDraft.fromNode;
    if (!fromNode) {
      setSharedDraft({ hostLineId, fromNode: nodeId });
      return;
    }
    if (fromNode === nodeId) {
      showToast('Pick a different end node');
      return;
    }
    addSharedStretch(hostLineId, fromNode, nodeId);
  };
  const addSharedStretch = (hostLineId: string, fromNode: string, toNode: string) => {
    if (!activeLineId) return;
    setState((p) => {
      const line = p.lines[activeLineId];
      const host = p.lines[hostLineId];
      if (!line || !host) return p;
      const node: LineNode = { type: 'shared', id: genId(), lineId: hostLineId, fromNode, toNode, fromDate: editorDate || null, toDate: null };
      // append at the end of the line (or before a trailing own waypoint so the path stays continuous)
      const nodes = [...line.nodes];
      nodes.push(node);
      return { ...p, lines: { ...p.lines, [activeLineId]: { ...line, nodes } } };
    });
    setSharedDraft(null);
    setEditMode('station');
    const host = state.lines[hostLineId];
    showToast(`Now runs along ${host ? lineIdentityAt(host).displayName : 'the other line'} — stations get a gradient, no interchange`);
  };
  const updateSharedStretch = (lineId: string, nodeId: string, patch: { fromDate?: string | null; toDate?: string | null }) => {
    setState((p) => {
      const line = p.lines[lineId];
      if (!line) return p;
      const nodes = line.nodes.map((n): LineNode => (n.type === 'shared' && n.id === nodeId ? { ...n, ...patch } : n));
      return { ...p, lines: { ...p.lines, [lineId]: { ...line, nodes } } };
    });
  };
  const deleteSharedStretch = (lineId: string, nodeId: string) => {
    setState((p) => {
      const line = p.lines[lineId];
      if (!line) return p;
      return { ...p, lines: { ...p.lines, [lineId]: { ...line, nodes: line.nodes.filter((n) => !(n.type === 'shared' && n.id === nodeId)) } } };
    });
    showToast('Shared stretch removed');
  };

  // ---------- Interactive closures ----------
  const expandSegmentsForState = (segments: ClosureSegment[], st: AppState): ClosureSegment[] => {
    const seen = new Set<string>();
    const out: ClosureSegment[] = [];
    segments.forEach((seg) => {
      const line = st.lines[seg.lineId];
      if (!line) return;
      expandSectionToElementarySegments(line, seg, st).forEach((el) => {
        const k = segmentKey(el.lineId, el.fromStationId, el.toStationId);
        if (!seen.has(k)) { seen.add(k); out.push(el); }
      });
    });
    return out;
  };
  const startClosurePick = () => {
    setSelectedStationId(null);
    setSelectedWaypointId(null);
    setClosureDraft({ closeDate: editorDate || today(), reopenDate: null, disappearAfterMonths: null, stationIds: [], segments: [] });
    showToast('Click track sections and stations on the map to select them for closure');
  };
  const editClosure = (cl: NetworkClosure) => {
    setSelectedStationId(null);
    setSelectedWaypointId(null);
    setClosureDraft({
      id: cl.id, title: cl.title ?? '', closeDate: cl.closeDate, reopenDate: cl.reopenDate ?? null,
      disappearAfterMonths: cl.reopenDate ? null : normalizeDisappearDelay(cl.disappearAfterMonths),
      stationIds: cl.stationIds.filter((id) => Boolean(state.stations[id])), segments: expandSegmentsForState(cl.segments, state),
    });
  };
  const toggleClosureStation = (stationId: string) => {
    setClosureDraft((prev) => {
      if (!prev) return prev;
      const exists = prev.stationIds.includes(stationId);
      return { ...prev, stationIds: exists ? prev.stationIds.filter((id) => id !== stationId) : [...prev.stationIds, stationId] };
    });
  };
  const toggleClosureSegment = (segment: ClosureSegment) => {
    setClosureDraft((prev) => {
      if (!prev) return prev;
      const line = state.lines[segment.lineId];
      const circular = Boolean(line?.circular && line.nodes.filter((n) => n.type === 'station').length >= 3);
      const exists = prev.segments.some((s) => sameClosureSegment(s, segment, circular));
      return { ...prev, segments: exists ? prev.segments.filter((s) => !sameClosureSegment(s, segment, circular)) : [...prev.segments, segment] };
    });
  };
  const selectEntireLineClosure = (lineId: string) => {
    const line = state.lines[lineId];
    if (!line) return;
    const ids = line.nodes.filter((n): n is Extract<LineNode, { type: 'station' }> => n.type === 'station' && Boolean(state.stations[n.id])).map((n) => n.id);
    const segs = lineElementarySegments(line, state).map((s) => ({ lineId: s.lineId, fromStationId: s.fromStationId, toStationId: s.toStationId }));
    setClosureDraft((prev) => {
      if (!prev) return prev;
      const stationIds = Array.from(new Set([...prev.stationIds, ...ids]));
      const seen = new Set(prev.segments.map((s) => segmentKey(s.lineId, s.fromStationId, s.toStationId)));
      const segments = [...prev.segments];
      segs.forEach((s) => { const k = segmentKey(s.lineId, s.fromStationId, s.toStationId); if (!seen.has(k)) { seen.add(k); segments.push(s); } });
      return { ...prev, stationIds, segments };
    });
  };
  const saveClosureDraft = () => {
    if (!closureDraft) return;
    if (!readClosurePeriod(closureDraft)) { showToast('Enter a valid closing/reopening date range'); return; }
    if (!closureDraft.stationIds.length && !closureDraft.segments.length) { showToast('Select at least one station or track section on the map'); return; }
    const id = closureDraft.id ?? genId();
    const reopen = closureDraft.reopenDate || null;
    const next: NetworkClosure = {
      id, title: closureDraft.title?.trim() || undefined, closeDate: closureDraft.closeDate, reopenDate: reopen,
      disappearAfterMonths: reopen ? null : normalizeDisappearDelay(closureDraft.disappearAfterMonths),
      stationIds: closureDraft.stationIds, segments: closureDraft.segments,
    };
    setState((p) => ({ ...p, closures: { ...(p.closures ?? {}), [id]: next } }));
    setClosureDraft(null);
    showToast('Closure saved');
  };
  const deleteClosure = (id: string) => {
    setState((p) => {
      const closures = { ...(p.closures ?? {}) };
      delete closures[id];
      return { ...p, closures };
    });
    if (closureDraft?.id === id) setClosureDraft(null);
    showToast('Closure removed');
  };

  // ---------- Auto dates & Demo ----------
  const autoAssignDates = () => {
    setState((p) => {
      const stations = { ...p.stations };
      let cursor = '1960-01-01';
      const assigned = new Set<string>();
      Object.values(p.lines).forEach((line) => line.nodes.forEach((n) => {
        if (n.type !== 'station') return;
        const st = stations[n.id];
        if (!st || assigned.has(st.id)) return;
        assigned.add(st.id);
        if (!st.openDate) { stations[st.id] = { ...st, openDate: cursor }; cursor = stepIsoDate(cursor, 6); }
      }));
      Object.values(stations).forEach((st) => {
        if (!st.openDate) { stations[st.id] = { ...st, openDate: cursor }; cursor = stepIsoDate(cursor, 6); }
      });
      return { ...p, stations };
    });
    showToast('Sequential opening dates assigned!');
  };
  const loadDemo = () => {
    const demo = buildDemoState();
    setState(demo);
    setActiveLineId('L1');
    setSelectedStationId(null);
    setSelectedWaypointId(null);
    setClosureDraft(null);
    setEditorDate('1962-01-01');
    if (mapRef.current) {
      const pts = Object.values(demo.stations).map((s) => s.latlng);
      mapRef.current.fitBounds([[Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))], [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))]], { padding: [50, 50], maxZoom: 13 });
    }
    showToast('Demo Metro loaded — click "🎬 Animate" to watch!');
  };

  // ---------- Search / Save / Load ----------
  const searchCity = async (q: string) => {
    const query = q.trim();
    if (!query || !mapRef.current) return;
    try {
      const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=1`);
      const data = await r.json();
      const f = data.features?.[0];
      const coords = f?.geometry?.coordinates;
      if (f && coords?.length >= 2) {
        mapRef.current.flyTo([coords[1], coords[0]], 12, { duration: 1.2 });
        showToast('Moved to ' + (f.properties?.name || query));
      } else showToast('Not found');
    } catch { showToast('Search failed'); }
  };

  const saveToFile = () => {
    const data = {
      version: 28,
      savedAt: new Date().toISOString(),
      stations: state.stations, lines: state.lines, transfers: state.transfers ?? {}, closures: state.closures ?? {},
      appearance,
      settings: { dark, tilesKey, editorDate, recordMoves },
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'metro-timeline-' + Date.now() + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showToast('Saved');
  };

  const loadFromFile = () => fileRef.current?.click();

  const handleFileLoad = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => showToast('Could not read file');
    reader.onload = (ev) => {
      try {
        const data = JSON.parse(String(ev.target?.result));
        if (!data || typeof data !== 'object' || (!data.lines && !data.lineMeta && !data.stations)) throw new Error('Not a subway map file');

        // 1. Stations
        const stations: Record<string, Station> = {};
        const stList: Record<string, unknown>[] = Array.isArray(data.stations) ? data.stations : Object.values((data.stations ?? {}) as Record<string, Record<string, unknown>>);
        stList.forEach((s) => {
          if (!s || typeof s.id !== 'string') return;
          const ll = s.latlng;
          if (!Array.isArray(ll) || ll.length < 2) return;
          const lat = Number(ll[0]);
          const lng = Number(ll[1]);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
          const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
          const renames = sortStationRenames(
            ((Array.isArray(s.renames) ? s.renames : []) as (Record<string, unknown> | null)[]).flatMap((r) =>
              r && typeof r.date === 'string' && typeof r.name === 'string' ? [{ id: typeof r.id === 'string' && r.id ? r.id : genId(), date: r.date, name: r.name }] : []),
          );
          const byDate = new Map<number, StationMove>();
          let origin: StationMove | null = null;
          ((Array.isArray(s.moves) ? s.moves : []) as (Record<string, unknown> | null)[]).forEach((m) => {
            if (!m || !Array.isArray(m.latlng) || m.latlng.length < 2) return;
            const mlat = Number(m.latlng[0]);
            const mlng = Number(m.latlng[1]);
            if (!Number.isFinite(mlat) || !Number.isFinite(mlng)) return;
            const id = typeof m.id === 'string' && m.id ? m.id : genId();
            const pos = wrapLatLng([mlat, mlng]);
            if (m.date === null) { if (!origin) origin = { id, date: null, latlng: pos }; return; }
            if (typeof m.date !== 'string') return;
            const mts = parseDate(m.date);
            if (mts === null) return;
            byDate.set(mts, { id, date: m.date, latlng: pos });
          });
          const dated = sortStationMoves([...byDate.values()]);
          const allMoves = dated.length > 0 ? sortStationMoves([origin ?? { id: genId(), date: null, latlng: dated[0].latlng }, ...dated]) : [];
          stations[s.id] = {
            id: s.id, name: String(s.name ?? 'Station'),
            renames: renames.length ? renames : undefined, moves: allMoves.length > 1 ? allMoves : undefined,
            latlng: wrapLatLng([lat, lng]),
            openDate: str(s.openDate), transferDate: str(s.transferDate),
            closeDate: str(s.closeDate), reopenDate: str(s.reopenDate),
            closeScope: s.closeScope === 'station' || s.closeScope === 'adjacent' ? s.closeScope : undefined,
          };
        });

        // 2. Lines
        const lines: Record<string, Line> = {};
        const normalizeNode = (raw: Record<string, unknown>): LineNode | null => {
          if (!raw || typeof raw !== 'object') return null;
          if (raw.type === 'shared' && typeof raw.lineId === 'string' && typeof raw.fromNode === 'string' && typeof raw.toNode === 'string') {
            return { type: 'shared', id: typeof raw.id === 'string' && raw.id ? raw.id : genId(), lineId: raw.lineId, fromNode: raw.fromNode, toNode: raw.toNode, fromDate: typeof raw.fromDate === 'string' && raw.fromDate ? raw.fromDate : null, toDate: typeof raw.toDate === 'string' && raw.toDate ? raw.toDate : null };
          }
          if (raw.type === 'station' && typeof raw.id === 'string' && stations[raw.id]) {
            return { type: 'station', id: raw.id, openDate: typeof raw.openDate === 'string' && raw.openDate ? raw.openDate : undefined };
          }
          if (raw.type === 'waypoint') {
            const ll = raw.latlng;
            if (!Array.isArray(ll) || ll.length < 2) return null;
            const clean = wrapLatLng([Number(ll[0]), Number(ll[1])]);
            if (!Number.isFinite(clean[0]) || !Number.isFinite(clean[1])) return null;
            const evs: WPEvent[] = ((Array.isArray(raw.events) ? raw.events : []) as (Record<string, unknown> | null)[])
              .map((item) => {
                if (!item || !Array.isArray(item.latlng) || item.latlng.length < 2) return null;
                const pt = wrapLatLng([Number(item.latlng[0]), Number(item.latlng[1])]);
                if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) return null;
                return { date: typeof item.date === 'string' && item.date ? item.date : null, latlng: pt };
              })
              .filter((x): x is WPEvent => x !== null);
            const sorted = evs.length ? sortWPEvents(evs) : [{ date: null, latlng: clean }];
            return { type: 'waypoint', id: typeof raw.id === 'string' && raw.id ? raw.id : genId(), latlng: clean, events: sorted };
          }
          return null;
        };
        if (data.lines && typeof data.lines === 'object') {
          Object.values(data.lines as Record<string, Record<string, unknown>>).forEach((l) => {
            if (!l || typeof l.id !== 'string') return;
            const rawNodes = Array.isArray(l.nodes) ? (l.nodes as Record<string, unknown>[]) : [];
            const renames: LineRename[] = sortLineRenames(
              ((Array.isArray(l.renames) ? l.renames : []) as (Record<string, unknown> | null)[]).flatMap((r) => {
                if (!r || typeof r.date !== 'string') return [];
                return [{ id: typeof r.id === 'string' && r.id ? r.id : genId(), date: r.date, title: typeof r.title === 'string' ? r.title : '', label: typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 4) : undefined }];
              }),
            );
            const reopenDate = typeof l.reopenDate === 'string' && l.reopenDate ? l.reopenDate : null;
            const line: Line = {
              id: l.id, label: String(l.label ?? '?').slice(0, 4), title: String(l.title ?? ''),
              renames: renames.length ? renames : undefined,
              bg: String(l.bg ?? '#888888'), fg: String(l.fg ?? '#ffffff'),
              openDate: typeof l.openDate === 'string' && l.openDate ? l.openDate : null,
              closeDate: typeof l.closeDate === 'string' && l.closeDate ? l.closeDate : null,
              reopenDate, disappearAfterMonths: reopenDate ? null : normalizeDisappearDelay(l.disappearAfterMonths),
              description: typeof l.description === 'string' ? l.description : '',
              circular: Boolean(l.circular), smooth: l.smooth !== false,
              nodes: rawNodes.map(normalizeNode).filter((n): n is LineNode => n !== null),
            };
            if (Array.isArray(l.sectionClosures)) {
              line.sectionClosures = (l.sectionClosures as (Record<string, unknown> | null)[]).flatMap((sc) => {
                if (!sc || typeof sc.fromStationId !== 'string' || typeof sc.toStationId !== 'string' || typeof sc.closeDate !== 'string') return [];
                const section = {
                  id: typeof sc.id === 'string' && sc.id ? sc.id : genId(), fromStationId: sc.fromStationId, toStationId: sc.toStationId,
                  closeDate: sc.closeDate, reopenDate: typeof sc.reopenDate === 'string' && sc.reopenDate ? sc.reopenDate : null,
                  disappearAfterMonths: normalizeDisappearDelay(sc.disappearAfterMonths),
                };
                return readClosurePeriod(section) ? [section] : [];
              });
            }
            lines[l.id] = line;
          });
        } else if (data.lineMeta && typeof data.lineMeta === 'object') {
          const meta = data.lineMeta as Record<string, Record<string, unknown>>;
          const lsMap = (data.lineStates ?? {}) as Record<string, Record<string, unknown>>;
          Object.entries(meta).forEach(([id, m]) => {
            const ls = lsMap[id] ?? {};
            const rawNodes = Array.isArray(ls.nodes) ? (ls.nodes as Record<string, unknown>[]) : [];
            lines[id] = {
              id, label: String(m?.label ?? id).slice(0, 4), title: String(m?.title ?? ''), bg: String(m?.bg ?? '#888888'), fg: String(m?.fg ?? '#ffffff'),
              openDate: typeof m?.openDate === 'string' ? m.openDate : null, circular: Boolean(ls.circular), smooth: ls.smooth !== false,
              nodes: rawNodes.map(normalizeNode).filter((n): n is LineNode => n !== null),
            };
          });
        }

        // 3. Transfers
        const transfers: Record<string, Transfer> = {};
        const rawTransfers: Record<string, unknown>[] = Array.isArray(data.transfers) ? data.transfers : Object.values((data.transfers ?? {}) as Record<string, Record<string, unknown>>);
        rawTransfers.forEach((t) => {
          if (!t || typeof t.a !== 'string' || typeof t.b !== 'string') return;
          if (t.a === t.b || !stations[t.a] || !stations[t.b]) return;
          const id = typeof t.id === 'string' && t.id ? t.id : genId();
          transfers[id] = { id, a: t.a, b: t.b, openDate: typeof t.openDate === 'string' && t.openDate ? t.openDate : undefined };
        });

        // 4. Closures
        const closures: Record<string, NetworkClosure> = {};
        const tempState: AppState = { stations, lines, transfers };
        const rawClosures: Record<string, unknown>[] = Array.isArray(data.closures) ? data.closures : Object.values((data.closures ?? {}) as Record<string, Record<string, unknown>>);
        rawClosures.forEach((cl) => {
          if (!cl || typeof cl.closeDate !== 'string') return;
          const reopenDate = typeof cl.reopenDate === 'string' && cl.reopenDate ? cl.reopenDate : null;
          if (!readClosurePeriod({ closeDate: cl.closeDate, reopenDate })) return;
          const id = typeof cl.id === 'string' && cl.id ? cl.id : genId();
          const stationIds = Array.isArray(cl.stationIds) ? cl.stationIds.filter((sid): sid is string => typeof sid === 'string' && Boolean(stations[sid])) : [];
          const validSegs: ClosureSegment[] = ((Array.isArray(cl.segments) ? cl.segments : []) as (Record<string, unknown> | null)[]).flatMap((sg) => {
            if (!sg || typeof sg.lineId !== 'string' || typeof sg.fromStationId !== 'string' || typeof sg.toStationId !== 'string' || !lines[sg.lineId]) return [];
            return expandSectionToElementarySegments(lines[sg.lineId], { fromStationId: sg.fromStationId, toStationId: sg.toStationId }, { stations, lines, transfers });
          });
          if (stationIds.length || validSegs.length) {
            closures[id] = { id, title: typeof cl.title === 'string' && cl.title.trim() ? cl.title.trim() : undefined, closeDate: cl.closeDate, reopenDate, disappearAfterMonths: reopenDate ? null : normalizeDisappearDelay(cl.disappearAfterMonths), stationIds, segments: validSegs };
          }
        });
        // legacy line.sectionClosures → closures
        Object.values(lines).forEach((line) => {
          line.sectionClosures?.forEach((sc) => {
            const segments = expandSectionToElementarySegments(line, sc, tempState);
            if (!segments.length) return;
            const id = 'cl_sec_' + sc.id;
            closures[id] = { id, closeDate: sc.closeDate, reopenDate: sc.reopenDate ?? null, disappearAfterMonths: sc.reopenDate ? null : normalizeDisappearDelay(sc.disappearAfterMonths), stationIds: [], segments };
          });
          line.sectionClosures = undefined;
        });
        // legacy station closeDate/reopenDate/closeScope → closures
        Object.values(stations).forEach((st) => {
          if (!st.closeDate || !readClosurePeriod(st)) return;
          const segments: ClosureSegment[] = [];
          if (stationClosureScope(st) === 'adjacent') {
            Object.values(lines).forEach((line) => lineElementarySegments(line, tempState).forEach((seg) => {
              if (seg.fromStationId === st.id || seg.toStationId === st.id) segments.push({ lineId: seg.lineId, fromStationId: seg.fromStationId, toStationId: seg.toStationId });
            }));
          }
          closures['cl_st_' + st.id] = { id: 'cl_st_' + st.id, closeDate: st.closeDate, reopenDate: st.reopenDate ?? null, disappearAfterMonths: st.reopenDate ? null : normalizeDisappearDelay(st.disappearAfterMonths), stationIds: [st.id], segments };
          st.closeDate = undefined; st.reopenDate = undefined; st.closeScope = undefined;
        });

        setState({ stations, lines, transfers, closures });
        setActiveLineId(null);
        setSelectedStationId(null);
        setSelectedWaypointId(null);
        setClosureDraft(null);

        const s = data.settings ?? {};
        if (typeof s.dark === 'boolean') setDark(s.dark);
        else if (s.theme === 'dark' || s.theme === 'light') setDark(s.theme === 'dark');
        if (s.tilesKey === 'osm' || s.tilesKey === 'carto-dark' || s.tilesKey === 'esri') setTilesKey(s.tilesKey);
        if (typeof s.editorDate === 'string') setEditorDate(s.editorDate);
        setRecordMoves(s.recordMoves !== false && s.recordWaypointMoves !== false);
        const ap = (data.appearance ?? {}) as Record<string, unknown>;
        setAppearance({ stationScale: cleanAppearance(ap.stationScale, 1), lineWidth: cleanAppearance(ap.lineWidth, 1) });

        const pts = Object.values(stations).map((st) => st.latlng);
        if (pts.length && mapRef.current) {
          mapRef.current.fitBounds([[Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))], [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))]], { padding: [45, 45], maxZoom: 14 });
        }
        showToast(`Loaded ${Object.keys(stations).length} stations, ${Object.keys(lines).length} lines`);
      } catch (err) {
        showToast('Load failed: ' + (err instanceof Error ? err.message : 'unknown error'));
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const clearAll = () => {
    if (!window.confirm('Clear the whole map?')) return;
    setState({ stations: {}, lines: {}, transfers: {}, closures: {} });
    setActiveLineId(null);
    setSelectedStationId(null);
    setSelectedWaypointId(null);
    setClosureDraft(null);
    showToast('Cleared');
  };

  const toggleDark = () => setDark((d) => !d);

  const activeLine = activeLineId ? state.lines[activeLineId] : null;
  const modeLabel = closureDraft
    ? '🚧 Closure selection — click track sections and stations on the map to toggle them (Esc = cancel)'
    : !activeLine
      ? 'Select or create a line, then click the map'
      : editMode === 'shared'
        ? `Line ${activeLine.label} — ⇉ click two nodes of another line to run along it`
        : `Line ${activeLine.label} — click to add ${editMode === 'waypoint' ? 'waypoints' : 'stations'} · drag markers to move`;

  return (
    <div className="flex h-dvh w-screen overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      <div className="relative isolate min-w-0 flex-1">
        <MapView
          state={state} activeLineId={activeLineId} selectedStationId={selectedStationId} selectedWaypointId={selectedWaypointId}
          closureSelection={closureDraft} editMode={editMode} tilesKey={tilesKey} dark={dark}
          onMapReady={(m) => { mapRef.current = m; }}
          onSelectStation={setSelectedStationId} onSelectWaypoint={setSelectedWaypointId}
          onToggleClosureStation={toggleClosureStation} onToggleClosureSegment={toggleClosureSegment}
          onAddStation={addStation} onAddWaypoint={addWaypoint}
          sharedDraft={sharedDraft}
          onPickSharedNode={pickSharedNode}
          onDragStation={dragStation} onMoveWaypoint={moveWaypoint}
        />

        <div className="absolute right-3 top-3 z-[750]">
          <select aria-label="Map tiles" value={tilesKey} onChange={(e) => setTilesKey(e.target.value as TilesKey)}
            className="rounded-md border border-[var(--border)] bg-[var(--panel)] px-2 py-1 text-[11px] font-semibold text-[var(--text)] shadow">
            <option value="osm">OSM</option>
            <option value="carto-dark">Carto Dark</option>
            <option value="esri">Esri Satellite</option>
          </select>
        </div>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[750] flex items-center justify-between border-t border-[var(--border)] bg-[var(--panel)]/85 px-3 py-1 text-[10px] text-[var(--text-2)] backdrop-blur">
          <span>{modeLabel}</span>
          <span className="hidden sm:inline">click station/waypoint = edit dates · drag = move</span>
        </div>

        <button onClick={() => setMobileOpen(true)}
          className="absolute bottom-10 right-3 z-[750] flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--panel)] text-lg shadow-lg md:hidden">☰</button>

        {toast && (
          <div key={toast.id}
            className="toast-pop pointer-events-none absolute left-1/2 top-4 z-[800] -translate-x-1/2 whitespace-nowrap rounded-full bg-black/80 px-4 py-1.5 text-xs text-white shadow-lg">
            {toast.msg}
          </div>
        )}
      </div>

      <Panel
        state={state} events={events} activeLineId={activeLineId}
        selectedStationId={selectedStationId} selectedWaypointId={selectedWaypointId}
        closureDraft={closureDraft} editMode={editMode} dark={dark} editorDate={editorDate}
        recordMoves={recordMoves} autoStepMonths={autoStepMonths} appearance={appearance} mobileOpen={mobileOpen}
        setActiveLineId={(id) => { setActiveLineId(id); setSelectedWaypointId(null); }}
        setEditMode={setEditMode}
        sharedDraft={sharedDraft}
        onStartSharedPick={startSharedPick}
        onCancelSharedPick={cancelSharedPick}
        onAddSharedStretch={addSharedStretch}
        onUpdateSharedStretch={updateSharedStretch}
        onDeleteSharedStretch={deleteSharedStretch}
        setSelectedStationId={setSelectedStationId} setSelectedWaypointId={setSelectedWaypointId}
        setEditorDate={setEditorDate} setRecordMoves={setRecordMoves} setAutoStepMonths={setAutoStepMonths}
        setAppearance={setAppearance}
        onToggleDark={toggleDark} onToggleMobile={() => setMobileOpen(false)}
        onSearch={searchCity}
        onAddLine={addLine} onUpdateLine={updateLine}
        onAddLineRename={addLineRename} onUpdateLineRename={updateLineRename} onDeleteLineRename={deleteLineRename}
        onDeleteLine={deleteLine}
        onUpdateStation={updateStation}
        onAddStationRename={addStationRename} onUpdateStationRename={updateStationRename} onDeleteStationRename={deleteStationRename}
        onUpdateStationMoveDate={updateStationMoveDate} onDeleteStationMove={deleteStationMove}
        onUpdateStopDate={updateStopDate} onUpdateTransferDate={updateTransferDate}
        onAddStationToActiveLine={addStationToActiveLine}
        onDeleteStation={deleteStation} onFocusStation={focusStation}
        onStartClosurePick={startClosurePick} onEditClosure={editClosure} onUpdateClosureDraft={setClosureDraft}
        onSelectEntireLineClosure={selectEntireLineClosure}
        onToggleClosureStation={toggleClosureStation} onToggleClosureSegment={toggleClosureSegment}
        onSaveClosureDraft={saveClosureDraft} onCancelClosureDraft={() => setClosureDraft(null)} onDeleteClosure={deleteClosure}
        onUpdateWaypointEventDate={updateWaypointEventDate} onDeleteWaypointEvent={deleteWaypointEvent} onDeleteWaypoint={deleteWaypoint}
        onLoadDemo={loadDemo} onHelp={() => openTutorial(0)}
        onSave={saveToFile} onLoad={loadFromFile} onAnimate={() => setShowPlayback(true)} onClearAll={clearAll}
      />

      {showPlayback && (
        <Playback state={state} dark={dark} appearance={appearance} onAppearanceChange={setAppearance}
          onClose={() => setShowPlayback(false)} onAutoAssignDates={autoAssignDates} onHelp={() => openTutorial(6)} />
      )}

      <Tutorial open={tutorialOpen} initialStep={tutorialStep} onClose={() => setTutorialOpen(false)} />

      <input ref={fileRef} type="file" accept=".json" className="hidden" onChange={handleFileLoad} />
    </div>
  );
}
