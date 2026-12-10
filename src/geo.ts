import type {
  AppState, ClosureDates, ClosureSegment, DisappearDelayMonths, LatLng, Line, LineDrawStyle, LineNode,
  LineRename, MapEvent, NetworkClosure, SectionClosure, Station,
  StationClosureScope, StationMove, StationRename, StationStop, Transfer, WaypointNode, WPEvent,
} from './types';

export const LINE_DRAW_STYLES: readonly { id: LineDrawStyle; label: string }[] = [
  { id: 'solid', label: 'Solid' },
  { id: 'dashed', label: 'Dashed' },
  { id: 'dotted', label: 'Dotted' },
  { id: 'dashdot', label: 'Dash-dot' },
  { id: 'hollow', label: 'Hollow' },
  { id: 'rail', label: 'Rail' },
  { id: 'double-dashed', label: 'Twin dash' },
];

export function normalizeLineDrawStyle(v: unknown): LineDrawStyle {
  return LINE_DRAW_STYLES.some((s) => s.id === v) ? (v as LineDrawStyle) : 'solid';
}

export const DAY = 86_400_000;
export const STEPS = 16; // spline subdivisions per segment

export const genId = () => '_' + Math.random().toString(36).slice(2, 11);

export function wrapLatLng(ll: LatLng): LatLng {
  const lat = Math.max(-85.05112878, Math.min(85.05112878, ll[0]));
  let lng = ll[1];
  if (lng < -180 || lng > 180) lng = ((((lng + 180) % 360) + 360) % 360) - 180;
  return [lat, lng];
}

export function parseDate(s?: string | null): number | null {
  if (!s) return null;
  const t = Date.parse(s.length === 10 ? s + 'T00:00:00' : s);
  return Number.isFinite(t) ? t : null;
}

export function fmtDate(ts: number): string {
  return new Date(ts).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function isoDate(time: number): string {
  const d = new Date(time);
  return `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Calendar-exact month arithmetic on 'YYYY-MM-DD' (clamps day-of-month). */
export function stepIsoDate(iso: string, months: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (m) {
    const total = Number(m[1]) * 12 + (Number(m[2]) - 1) + months;
    const y = Math.floor(total / 12);
    const mo = ((total % 12) + 12) % 12;
    const maxDay = new Date(y, mo + 1, 0).getDate();
    return `${String(y).padStart(4, '0')}-${String(mo + 1).padStart(2, '0')}-${String(Math.min(Number(m[3]), maxDay)).padStart(2, '0')}`;
  }
  const base = parseDate(iso) ?? Date.now();
  const d = new Date(base);
  d.setMonth(d.getMonth() + months);
  return isoDate(d.getTime());
}

const byTime = <T extends { date: string | null }>(a: T, b: T): number => {
  const ta = parseDate(a.date);
  const tb = parseDate(b.date);
  if (ta === null && tb === null) return 0;
  if (ta === null) return -1;
  if (tb === null) return 1;
  return ta - tb;
};

// ---------- renames ----------
export function sortStationRenames(r: StationRename[]): StationRename[] {
  return [...r].sort(byTime);
}

export function sortLineRenames(r: LineRename[]): LineRename[] {
  return [...r].sort(byTime);
}

export function validStationRenames(st: Station): { id: string; date: string; ts: number; name: string }[] {
  const out: { id: string; date: string; ts: number; name: string }[] = [];
  for (const r of st.renames ?? []) {
    if (!r || typeof r.name !== 'string') continue;
    const name = r.name.trim();
    const ts = parseDate(r.date);
    if (!name || ts === null) continue;
    out.push({ id: r.id, date: isoDate(ts), ts, name });
  }
  out.sort((a, b) => a.ts - b.ts);
  return out;
}

/** Station name at `time` (latest chronological name when omitted). */
export function stationNameAt(st: Station, time?: number): string {
  let current = st.name;
  for (const r of validStationRenames(st)) {
    if (time === undefined || r.ts <= time) current = r.name;
    else break;
  }
  return current;
}

export function stationRenamedAt(st: Station, actionTs: number | null): boolean {
  if (actionTs === null) return false;
  let prev = st.name;
  for (const r of validStationRenames(st)) {
    if (r.ts === actionTs && r.name !== prev) return true;
    prev = r.name;
  }
  return false;
}

export function validLineRenames(line: Line): { id: string; date: string; ts: number; title: string; label?: string; bg?: string; fg?: string }[] {
  const out: { id: string; date: string; ts: number; title: string; label?: string; bg?: string; fg?: string }[] = [];
  for (const r of line.renames ?? []) {
    if (!r) continue;
    const title = typeof r.title === 'string' ? r.title.trim() : '';
    const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 4) : undefined;
    const bg = typeof r.bg === 'string' && /^#[0-9a-fA-F]{6}$/.test(r.bg) ? r.bg : undefined;
    const fg = typeof r.fg === 'string' && /^#[0-9a-fA-F]{6}$/.test(r.fg) ? r.fg : undefined;
    const ts = parseDate(r.date);
    if (ts === null || (!title && !label && !bg && !fg)) continue;
    out.push({ id: r.id, date: isoDate(ts), ts, title, label, bg, fg });
  }
  out.sort((a, b) => a.ts - b.ts);
  return out;
}

/** Line badge & title at `time` (latest identity when omitted). */
export function lineIdentityAt(line: Line, time?: number): { label: string; title: string; displayName: string } {
  let label = line.label;
  let title = line.title;
  for (const r of validLineRenames(line)) {
    if (time === undefined || r.ts <= time) {
      if (r.label) label = r.label;
      if (r.title) title = r.title;
    } else break;
  }
  return { label, title, displayName: title || `Line ${label}` };
}

/** Line colours at `time`: a rename may change the colour together with the name/number. */
export function lineStyleAt(line: Line, time?: number): { bg: string; fg: string } {
  let bg = line.bg;
  let fg = line.fg;
  for (const r of validLineRenames(line)) {
    if (time === undefined || r.ts <= time) {
      if (r.bg) bg = r.bg;
      if (r.fg) fg = r.fg;
    } else break;
  }
  return { bg, fg };
}

/** A copy of the line carrying its colours at `time` (lets drawing code keep using `line.bg`). */
export function styledLineAt(line: Line, time: number): Line {
  if (!line.renames?.length) return line;
  const { bg, fg } = lineStyleAt(line, time);
  return bg === line.bg && fg === line.fg ? line : { ...line, bg, fg };
}

// ---------- station location history ----------
export interface StationPosition {
  id: string;
  date: string | null;
  ts: number | null;
  latlng: LatLng;
}

export function sortStationMoves(moves: StationMove[]): StationMove[] {
  return [...moves].sort(byTime);
}

export function validStationMoves(st: Station): StationPosition[] {
  let initial: StationPosition | null = null;
  const dated: StationPosition[] = [];
  for (const m of st.moves ?? []) {
    if (!m || !Array.isArray(m.latlng) || m.latlng.length < 2) continue;
    const lat = Number(m.latlng[0]);
    const lng = Number(m.latlng[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const latlng: LatLng = [lat, lng];
    if (m.date === null) {
      if (!initial) initial = { id: m.id, date: null, ts: null, latlng };
      continue;
    }
    const ts = parseDate(m.date);
    if (ts === null) continue;
    dated.push({ id: m.id, date: m.date, ts, latlng });
  }
  if (!dated.length) return [];
  dated.sort((a, b) => (a.ts as number) - (b.ts as number));
  return [initial ?? { id: 'initial', date: null, ts: null, latlng: dated[0].latlng }, ...dated];
}

export const lerpLL = (a: LatLng, b: LatLng, t: number): LatLng => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const smoothstep = (t: number) => {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
};

/** Station position at `time`; glides from the previous position while its relocation beat plays. */
export function stationPositionAt(st: Station, time: number, activeMoveTs?: number | null, progress = 1): LatLng {
  const moves = validStationMoves(st);
  if (!moves.length) return st.latlng;
  let idx = 0;
  for (let i = 1; i < moves.length; i++) {
    if ((moves[i].ts as number) <= time) idx = i;
    else break;
  }
  const cur = moves[idx].latlng;
  if (idx > 0 && activeMoveTs != null && progress < 1 && moves[idx].ts === activeMoveTs) {
    return lerpLL(moves[idx - 1].latlng, cur, smoothstep(progress));
  }
  return cur;
}

export function stationRelocatedAt(st: Station, actionTs: number | null): boolean {
  if (actionTs === null) return false;
  const moves = validStationMoves(st);
  for (let i = 1; i < moves.length; i++) {
    if (moves[i].ts === actionTs) {
      const from = moves[i - 1].latlng;
      const to = moves[i].latlng;
      return from[0] !== to[0] || from[1] !== to[1];
    }
  }
  return false;
}

/** Record a station drop: dated → new/updated keyframe; blank → latest position only. */
export function recordStationPosition(st: Station, latlng: LatLng, date: string | null, origin?: LatLng): Station {
  const valid = validStationMoves(st).map((m) => ({ id: m.id, date: m.date, latlng: m.latlng }));
  const kept: StationMove[] = valid.length ? valid : [{ id: genId(), date: null, latlng: origin ?? st.latlng }];
  const pending: StationMove[] = (st.moves ?? []).filter(
    (m) => m && m.date !== null && valid.every((v) => v.id !== m.id),
  );
  const ts = parseDate(date);
  if (ts === null) {
    kept[kept.length - 1].latlng = latlng;
  } else {
    let index = kept.length - 1;
    while (index >= 1 && parseDate(kept[index].date) !== ts) index--;
    const last = kept[kept.length - 1].latlng;
    const unchanged = last[0] === latlng[0] && last[1] === latlng[1];
    if (index >= 1) kept[index].latlng = latlng;
    else if (!unchanged) kept.push({ id: genId(), date: date as string, latlng });
  }
  if (kept.length === 1 && !pending.length) return { ...st, latlng, moves: undefined };
  return { ...st, latlng, moves: sortStationMoves([...kept, ...pending]) };
}

// ---------- waypoints & geometry ----------
export function sortWPEvents(events: WPEvent[]): WPEvent[] {
  return [...events].sort(byTime);
}

export function recordWaypointPosition(wp: WaypointNode, latlng: LatLng, date: string | null): WaypointNode {
  const events = wp.events.length ? [...wp.events] : [{ date: null, latlng: wp.latlng }];
  const ts = parseDate(date);
  if (ts === null) {
    events[events.length - 1] = { ...events[events.length - 1], latlng };
  } else {
    let index = events.length - 1;
    while (index >= 0 && parseDate(events[index].date) !== ts) index--;
    if (index < 0) events.push({ date, latlng });
    else events[index] = { date, latlng };
  }
  return { ...wp, latlng, events: sortWPEvents(events) };
}

export function catmullRom(pts: LatLng[], closed: boolean, steps = STEPS): LatLng[] {
  if (pts.length < 2) return pts;
  const ext: LatLng[] = closed ? [pts[pts.length - 1], ...pts, pts[0], pts[1]] : [pts[0], ...pts, pts[pts.length - 1]];
  const out: LatLng[] = [];
  for (let i = 1; i < ext.length - 2; i++) {
    const p0 = ext[i - 1], p1 = ext[i], p2 = ext[i + 1], p3 = ext[i + 2];
    for (let t = 0; t < steps; t++) {
      const s = t / steps, s2 = s * s, s3 = s2 * s;
      out.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * s + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * s2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * s3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * s + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * s2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * s3),
      ]);
    }
  }
  out.push(closed ? out[0] : pts[pts.length - 1]);
  return out;
}

/** Smooth each side of a severed link independently; a closed branch must not bend its replacement. */
export function lineSpline(pts: LatLng[], closed: boolean, cuts: ReadonlySet<number>, steps = STEPS): LatLng[] {
  if (!cuts.size || closed || pts.length < 2) return catmullRom(pts, closed, steps);
  const out: LatLng[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p1 = pts[i], p2 = pts[i + 1];
    const p0 = i === 0 || cuts.has(i - 1) ? p1 : pts[i - 1];
    const p3 = i + 2 >= pts.length || cuts.has(i + 1) ? p2 : pts[i + 2];
    for (let j = 0; j < steps; j++) {
      const t = j / steps, t2 = t * t, t3 = t2 * t;
      out.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** Slice a polyline between fractional vertex indices. */
export function slicePolyline(pts: LatLng[], startIdx: number, endIdx: number): LatLng[] {
  if (pts.length < 2) return pts;
  const max = pts.length - 1;
  const a = Math.max(0, Math.min(max, startIdx));
  const b = Math.max(0, Math.min(max, endIdx));
  if (b <= a + 1e-5) return [];
  const i0 = Math.floor(a);
  const f0 = a - i0;
  const i1 = Math.floor(b);
  const f1 = b - i1;
  const out: LatLng[] = [f0 > 0 && i0 + 1 <= max ? lerpLL(pts[i0], pts[i0 + 1], f0) : pts[i0]];
  for (let i = i0 + 1; i <= Math.min(i1, max); i++) out.push(pts[i]);
  if (f1 > 0 && i1 + 1 <= max) out.push(lerpLL(pts[i1], pts[i1 + 1], f1));
  return out;
}

export function wpPositionAt(wp: WaypointNode, t: number, activeMoveTs?: number | null, morphProgress = 1): LatLng {
  const es = wp.events;
  if (!es?.length) return wp.latlng;
  let idx = 0;
  for (let i = 0; i < es.length; i++) {
    const d = parseDate(es[i].date);
    if (d === null || d <= t) idx = i;
    else break;
  }
  if (idx > 0 && activeMoveTs != null && morphProgress < 1 && parseDate(es[idx].date) === activeMoveTs) {
    return lerpLL(es[idx - 1].latlng, es[idx].latlng, smoothstep(morphProgress));
  }
  return es[idx].latlng;
}

/** Date a waypoint appears on the map (its first keyframe); null = from the line's start. */
export function waypointAppearTs(wp: WaypointNode): number | null {
  return parseDate(wp.events?.[0]?.date ?? null);
}
export function waypointVisibleAt(wp: WaypointNode, t: number): boolean {
  const d = waypointAppearTs(wp);
  return d === null || d <= t;
}

/**
 * Node index range drawn around in-service stations [first..last]. Waypoint runs that hang
 * beyond them (an open end, or track toward a station that is not open yet) grow outward only
 * while each waypoint has already appeared — so track is never shown before its own date.
 */
export function hangingRange(nodes: LineNode[], first: number, last: number, t: number): [number, number] {
  let s = first;
  let e = last;
  while (s > 0 && nodes[s - 1].type === 'waypoint' && waypointVisibleAt(nodes[s - 1] as WaypointNode, t)) s--;
  while (e + 1 < nodes.length && nodes[e + 1].type === 'waypoint' && waypointVisibleAt(nodes[e + 1] as WaypointNode, t)) e++;
  return [s, e];
}

export function nodePos(n: LineNode, state: AppState, t?: number): LatLng | null {
  if (n.type === 'station') {
    const st = state.stations[n.id];
    if (!st) return null;
    return t === undefined ? st.latlng : stationPositionAt(st, t);
  }
  return t === undefined ? n.latlng : wpPositionAt(n, t);
}

/** Drawn path for a line in the editor. */
export function linePath(line: Line, state: AppState): LatLng[] {
  const pts: LatLng[] = [];
  line.nodes.forEach((n) => {
    const p = nodePos(n, state);
    if (p) pts.push(p);
  });
  if (pts.length < 2) return pts;
  const closed = line.circular && pts.length > 2;
  return line.smooth ? catmullRom(pts, closed) : closed ? [...pts, pts[0]] : pts;
}

// ---------- service schedule ----------
type Opening = number | null;

interface ServiceSchedule {
  lines: Map<string, Opening>;
  stations: Map<string, Opening>;
  naturalStops: Map<string, Map<string, Opening>>;
  stops: Map<string, Map<string, Opening>>;
  interchanges: Map<string, Opening>;
}

const latestOpening = (...dates: Opening[]): Opening => {
  const valid = dates.filter((d): d is number => d !== null);
  return valid.length ? Math.max(...valid) : null;
};
const firstService = (m?: Map<string, Opening>): Opening => {
  const dates = Array.from(m?.values() ?? []);
  return dates.length && dates.every((d): d is number => d !== null) ? Math.min(...dates) : null;
};
const byOpening = (a: Opening, b: Opening): number => (a === b ? 0 : a === null ? -1 : b === null ? 1 : a - b);

const schedules = new WeakMap<AppState, ServiceSchedule>();

function scheduleFor(state: AppState): ServiceSchedule {
  const cached = schedules.get(state);
  if (cached) return cached;
  const lines = new Map<string, Opening>();
  const naturalStops = new Map<string, Map<string, Opening>>();
  const stations = new Map(Object.values(state.stations).map((st) => [st.id, parseDate(st.openDate)] as const));

  for (const line of Object.values(state.lines)) {
    const members = line.nodes.filter((n): n is StationStop => n.type === 'station' && stations.has(n.id));
    const localDates = members.map((n) => latestOpening(stations.get(n.id) ?? null, parseDate(n.openDate)));
    const dated = localDates.filter((d): d is number => d !== null);
    const opening = parseDate(line.openDate) ?? (dated.length ? Math.min(...dated) : null);
    lines.set(line.id, opening);
    members.forEach((node, i) => {
      const service = latestOpening(opening, localDates[i]);
      const entries = naturalStops.get(node.id) ?? new Map<string, Opening>();
      const existing = entries.get(line.id);
      entries.set(line.id, existing === undefined ? service : existing === null || service === null ? null : Math.min(existing, service));
      naturalStops.set(node.id, entries);
    });
  }
  for (const [id, opening] of stations) {
    if (opening === null) stations.set(id, firstService(naturalStops.get(id)));
  }

  // An explicit transfer opening date holds back every line after the first one:
  // until the transfer opens, the other lines do not reach this station at all.
  const stops = new Map<string, Map<string, Opening>>();
  const interchanges = new Map<string, Opening>();
  for (const [id, natural] of naturalStops) {
    if (natural.size < 2) {
      stops.set(id, new Map(natural));
      continue;
    }
    const sorted = [...natural.values()].sort(byOpening);
    const transferTs = parseDate(state.stations[id]?.transferDate);
    interchanges.set(id, latestOpening(sorted[1], transferTs));
    const first = sorted[0];
    const effective = new Map<string, Opening>();
    for (const [lineId, start] of natural) {
      effective.set(lineId, transferTs === null || start === first ? start : latestOpening(start, transferTs));
    }
    stops.set(id, effective);
  }
  const schedule = { lines, stations, naturalStops, stops, interchanges };
  schedules.set(state, schedule);
  return schedule;
}

export function stationEffectiveDate(sid: string, state: AppState): number | null {
  return scheduleFor(state).stations.get(sid) ?? null;
}
export function stationVisibleAt(sid: string, state: AppState, time: number): boolean {
  const date = scheduleFor(state).stations.get(sid);
  return date !== undefined && (date === null || date <= time);
}
export function stopStartedAt(lineId: string, sid: string, state: AppState, time: number): boolean {
  const start = scheduleFor(state).stops.get(sid)?.get(lineId);
  return start !== undefined && (start === null || start <= time);
}
export function stopNaturalStart(lineId: string, sid: string, state: AppState): Opening {
  return scheduleFor(state).naturalStops.get(sid)?.get(lineId) ?? null;
}
export function stopEffectiveStart(lineId: string, sid: string, state: AppState): Opening {
  return scheduleFor(state).stops.get(sid)?.get(lineId) ?? null;
}
export function interchangeStartedAt(sid: string, state: AppState, time: number): boolean {
  const start = scheduleFor(state).interchanges.get(sid);
  return start !== undefined && (start === null || start <= time);
}
export function interchangeEffectiveDate(sid: string, state: AppState): Opening {
  return scheduleFor(state).interchanges.get(sid) ?? null;
}
export function interchangeNaturalDate(sid: string, state: AppState): Opening {
  const natural = scheduleFor(state).naturalStops.get(sid);
  if (!natural || natural.size < 2) return null;
  return [...natural.values()].sort(byOpening)[1];
}
export function linesOfStation(state: AppState, sid: string, time?: number): string[] {
  const entries = scheduleFor(state).stops.get(sid);
  const own = entries ? Array.from(entries).filter(([, d]) => time === undefined || d === null || d <= time).map(([id]) => id) : [];
  return own;
}

export function lineEffectiveDate(line: Line, state: AppState): Opening {
  return scheduleFor(state).lines.get(line.id) ?? null;
}
export function transferEffectiveDate(tr: Transfer, state: AppState): Opening {
  const { stations, stops } = scheduleFor(state);
  return latestOpening(parseDate(tr.openDate), stations.get(tr.a) ?? null, stations.get(tr.b) ?? null,
    firstService(stops.get(tr.a)), firstService(stops.get(tr.b)));
}
export function transferStartedAt(tr: Transfer, state: AppState, time: number): boolean {
  const opening = transferEffectiveDate(tr, state);
  return (opening === null || opening <= time) && stationVisibleAt(tr.a, state, time) && stationVisibleAt(tr.b, state, time);
}

/** A transfer passage can be closed independently of its two stations. */
export function transferClosedAt(tr: Transfer, state: AppState, time: number): boolean {
  return transferStartedAt(tr, state, time) && closureActiveAt(tr, time);
}

// ---------- closures ----------
export const DISAPPEAR_DELAY_OPTIONS: readonly DisappearDelayMonths[] = [0, 6, 12, 60, 120];

export function normalizeDisappearDelay(val: unknown): DisappearDelayMonths | null {
  const n = typeof val === 'string' && val.trim() ? Number(val) : val;
  return n === 0 || n === 6 || n === 12 || n === 60 || n === 120 ? n : null;
}

export function formatDisappearDelay(months?: DisappearDelayMonths | null): string {
  if (months === 0) return 'Immediately';
  if (months === 6) return '6 months';
  if (months === 12) return '1 year';
  if (months === 60) return '5 years';
  if (months === 120) return '10 years';
  return '';
}

export function readClosurePeriod(dates: ClosureDates): { start: number; end: number | null; vanish: number | null } | null {
  const start = parseDate(dates.closeDate);
  const end = parseDate(dates.reopenDate);
  if (start === null || (dates.reopenDate && (end === null || end <= start))) return null;
  const delay = normalizeDisappearDelay(dates.disappearAfterMonths);
  const exact = parseDate(dates.disappearDate);
  let vanish: number | null = null;
  if (end === null && dates.closeDate) {
    if (exact !== null) vanish = Math.max(exact, start + DAY); // exact date chosen by the user
    else if (delay !== null) {
      // delay === 0: vanish right after the closing beat (grey trace only during the
      // closing animation itself, gone by the next beat) instead of lingering for months.
      vanish = delay === 0 ? start + DAY : parseDate(stepIsoDate(dates.closeDate, delay));
    }
  }
  return { start, end, vanish };
}

export function closureActiveAt(dates: ClosureDates, time: number): boolean {
  const p = readClosurePeriod(dates);
  return p !== null && time >= p.start && (p.end === null || time < p.end);
}

/** Remaining opacity of a permanent closure's grey trace right before it vanishes. */
export function closureTraceOpacity(dates: ClosureDates, time: number): number {
  const p = readClosurePeriod(dates);
  if (!p || time < p.start) return 1;
  if (p.end !== null || p.vanish === null) return 1;
  if (time >= p.vanish) return 0;
  // Fade out over the last part of the closure's lifetime (between 1 and 20 days).
  const fadeSpan = Math.max(DAY, Math.min(20 * DAY, p.vanish - p.start));
  if (time <= p.vanish - fadeSpan) return 1;
  return Math.max(0, Math.min(1, (p.vanish - time) / fadeSpan));
}

export function maxClosureVanishDate(state: AppState): number | null {
  let max: number | null = null;
  const check = (d: ClosureDates) => {
    const p = readClosurePeriod(d);
    if (p?.vanish != null && (max === null || p.vanish > max)) max = p.vanish;
  };
  Object.values(state.lines).forEach((l) => {
    check(l);
    (l.sectionClosures ?? []).forEach(check);
  });
  Object.values(state.stations).forEach(check);
  Object.values(state.closures ?? {}).forEach(check);
  return max;
}

export function stationClosureScope(st: Station): StationClosureScope {
  return st.closeScope ?? (st.closeDate ? 'adjacent' : 'station');
}

export const segmentKey = (lineId: string, from: string, to: string) => `${lineId}:${from}:${to}`;

export function sameClosureSegment(a: ClosureSegment, b: ClosureSegment, circular = false): boolean {
  if (a.lineId !== b.lineId) return false;
  if (a.fromStationId === b.fromStationId && a.toStationId === b.toStationId) return true;
  return !circular && a.fromStationId === b.toStationId && a.toStationId === b.fromStationId;
}

export interface DrawableSegment extends ClosureSegment {
  key: string;
  pts: LatLng[];
}

/**
 * Id used as the far end of a closure segment for a section that ends in waypoints
 * instead of a second station (an "open end" of the line).
 */
export const TAIL_ID = '__tail__';
/** Far end of a section that starts with waypoints and has no station before them. */
export const HEAD_ID = '__head__';

/** Index (in expandedNodes) of the last station when waypoints trail it, otherwise -1. Circular lines have no open end. */
export function tailAfter(line: Line, state: AppState): number {
  if (line.circular) return -1;
  const nodes = expandedNodes(line, state);
  let last = -1;
  nodes.forEach((n, i) => { if (n.type === 'station') last = i; });
  return last >= 0 && last < nodes.length - 1 ? last : -1;
}

/** Id of the station from which the open-ended section starts, or null. */
export function tailStationId(line: Line, state: AppState): string | null {
  const i = tailAfter(line, state);
  return i < 0 ? null : (expandedNodes(line, state)[i] as StationStop).id;
}

/** Station ids of the line, plus TAIL_ID when the line ends in an open (waypoint-only) section. */
export function stationIdsWithTail(line: Line, state: AppState): string[] {
  const base = stationIdsOfLine(line, state);
  return tailAfter(line, state) >= 0 ? [...base, TAIL_ID] : base;
}

export function stationIdsOfLine(line: Line, state: AppState): string[] {
  return expandedNodes(line, state).filter((n): n is StationStop => n.type === 'station').map((n) => n.id);
}

/** Closure id marker used as the far end of a section whose waypoints were retired (line continued elsewhere). */
export const RETIRED_PREFIX = '__retired__:';
export const isRetiredId = (id: string) => id.startsWith(RETIRED_PREFIX);
export const isOpenEndId = (id: string) => id === TAIL_ID || id === HEAD_ID || isRetiredId(id);

/** Start date of the closure that retired a waypoint, or null if it is not retired (or the closure is gone). */
export function waypointRetireTs(wp: WaypointNode, state: AppState): number | null {
  if (!wp.retiredBy) return null;
  const cl = state.closures?.[wp.retiredBy];
  return cl ? parseDate(cl.closeDate) : null;
}
/** Retired waypoints are no longer part of the line from their closure's date. */
export function waypointRetiredAt(wp: WaypointNode, state: AppState, t: number): boolean {
  const r = waypointRetireTs(wp, state);
  return r !== null && r <= t;
}

/** A line's own nodes (stations with a known station record, and waypoints that are not retired). */
export function expandedNodes(line: Line, state: AppState): LineNode[] {
  return line.nodes.filter((n) => (n.type === 'station' ? Boolean(state.stations[n.id]) : waypointRetireTs(n, state) === null));
}

/**
 * Nodes of a line in their order as of date `t`: every known station (open or not), waypoints that
 * are not retired yet, and — outside the span of in-service stations — only waypoints that have
 * already appeared. Index math in the renderer works on this list.
 */
export function lineNodesAt(line: Line, state: AppState, t: number): LineNode[] {
  const branched = (n: LineNode) => {
    const b = parseDate(n.branchFrom);
    return b === null || b <= t;
  };
  const base = line.nodes.filter((n) => (n.type === 'station'
    ? Boolean(state.stations[n.id]) && branched(n)
    : !waypointRetiredAt(n, state, t) && branched(n)));
  if (line.circular) return base;
  const open = base.flatMap((n, i) => (n.type === 'station' && stopStartedAt(line.id, n.id, state, t) ? [i] : []));
  if (!open.length) return base.filter((n) => n.type === 'station' || waypointVisibleAt(n, t));
  const first = open[0];
  const last = open[open.length - 1];
  return base.filter((n, i) => n.type === 'station' || (i > first && i < last) || waypointVisibleAt(n, t));
}

/**
 * Grey traces of retired waypoint runs (a permanently closed open end after the line was continued
 * from its last open station). Points are ordered from the anchor station outward.
 */
export function retiredTracesAt(line: Line, state: AppState, t: number): { closureId: string; pts: LatLng[]; opacity: number; start: number }[] {
  const out: { closureId: string; pts: LatLng[]; opacity: number; start: number }[] = [];
  const groups = new Map<string, number[]>();
  line.nodes.forEach((n, i) => {
    if (n.type !== 'waypoint' || !n.retiredBy || !waypointRetiredAt(n, state, t)) return;
    const arr = groups.get(n.retiredBy) ?? [];
    arr.push(i);
    groups.set(n.retiredBy, arr);
  });
  for (const [clId, idxs] of groups) {
    const cl = state.closures?.[clId];
    const p = cl ? readClosurePeriod(cl) : null;
    if (!cl || !p || !closureActiveAt(cl, t)) continue;
    const opacity = closureTraceOpacity(cl, t);
    if (opacity <= 0) continue;
    const seg = cl.segments.find((s) => s.lineId === line.id && (isRetiredId(s.fromStationId) || isRetiredId(s.toStationId)));
    // Waypoints retired together with a cut station-to-station link are drawn with that link below.
    if (!seg && cl.continuations?.some((c) => c.lineId === line.id)) continue;
    const anchorId = seg ? (isRetiredId(seg.toStationId) ? seg.fromStationId : seg.toStationId) : null;
    const anchorIdx = anchorId ? line.nodes.findIndex((n) => n.type === 'station' && n.id === anchorId) : -1;
    const wpPts = idxs.map((i) => wpPositionAt(line.nodes[i] as WaypointNode, t));
    const anchorPt = anchorId && state.stations[anchorId] ? stationPositionAt(state.stations[anchorId], t) : null;
    const tail = anchorIdx < 0 || idxs[0] > anchorIdx;
    let pts = anchorPt ? (tail ? [anchorPt, ...wpPts] : [...wpPts, anchorPt].reverse()) : wpPts;
    if (line.smooth && pts.length >= 3) pts = catmullRom(pts, false);
    if (pts.length >= 2) out.push({ closureId: clId, pts, opacity, start: p.start });
  }
  // Station-to-station links cut when the line was continued from one of their stations: the old
  // route (anchor, its retired waypoints, far station) stays as a grey trace until it vanishes.
  for (const cl of Object.values(state.closures ?? {})) {
    for (const c of cl.continuations ?? []) {
      if (c.lineId !== line.id) continue;
      const p = readClosurePeriod(cl);
      if (!p || p.end !== null || !closureActiveAt(cl, t)) continue;
      const opacity = closureTraceOpacity(cl, t);
      const anchor = state.stations[c.anchorId];
      const far = state.stations[c.farId];
      if (opacity <= 0 || !anchor || !far) continue;
      const ai = line.nodes.findIndex((n) => n.type === 'station' && n.id === c.anchorId);
      const fi = line.nodes.findIndex((n) => n.type === 'station' && n.id === c.farId);
      if (ai < 0 || fi < 0) continue;
      const interior = line.nodes
        .slice(Math.min(ai, fi) + 1, Math.max(ai, fi))
        .filter((n): n is WaypointNode => n.type === 'waypoint' && n.retiredBy === cl.id);
      if (ai > fi) interior.reverse();
      let pts: LatLng[] = [stationPositionAt(anchor, t), ...interior.map((w) => wpPositionAt(w, t)), stationPositionAt(far, t)];
      if (line.smooth && pts.length >= 3) pts = catmullRom(pts, false);
      out.push({ closureId: cl.id, pts, opacity, start: p.start });
    }
  }
  return out;
}

/**
 * Which way new waypoints inside a cut link hang: 'after' = from the station before the cut link,
 * 'before' = from the station that carries the cut. Null when the link was not cut by a continuation.
 */
export function cutHangDir(state: AppState, lineId: string, from: string, to: string, time: number): 'after' | 'before' | null {
  for (const cl of Object.values(state.closures ?? {})) {
    if ((parseDate(cl.closeDate) ?? Infinity) > time) continue;
    const c = (cl.continuations ?? []).find((x) => x.lineId === lineId &&
      (x.dir === 'after' ? x.farId === to : x.farId === from));
    if (c) return c.dir;
  }
  return null;
}

/** Vertex immediately before each severed edge, in the current dated node list. */
export function cutNodeIndices(line: Line, state: AppState, nodes: LineNode[], time: number): Set<number> {
  const result = new Set<number>();
  const handled = new Set<string>();
  for (const cl of Object.values(state.closures ?? {})) {
    if ((parseDate(cl.closeDate) ?? Infinity) > time) continue;
    for (const c of cl.continuations ?? []) {
      if (c.lineId !== line.id) continue;
      const far = nodes.findIndex((n) => n.type === 'station' && n.id === c.farId);
      if (far < 0) continue;
      const edge = c.dir === 'after' ? far - 1 : far;
      if (edge >= 0 && edge < nodes.length - 1) result.add(edge);
      handled.add(c.cutId);
    }
  }
  // Projects saved by older versions may have breakFrom but no continuation metadata.
  nodes.forEach((n, i) => {
    if (n.type === 'station' && !handled.has(n.id) && i > 0 &&
      (parseDate(n.breakFrom) ?? Infinity) <= time) result.add(i - 1);
  });
  return result;
}

/** Elementary station-to-station curves of `line` (matching `linePath`). */
export function lineElementarySegments(line: Line, state: AppState): DrawableSegment[] {
  const validNodes = expandedNodes(line, state);
  const stIdx: number[] = [];
  validNodes.forEach((n, idx) => {
    if (n.type === 'station') stIdx.push(idx);
  });
  // A single station plus waypoints is a valid open-ended section (no second station).
  if (stIdx.length < 1 || (stIdx.length < 2 && line.circular)) return [];
  const nodePts: LatLng[] = validNodes.map((n): LatLng => (n.type === 'station' ? state.stations[n.id].latlng : (n as WaypointNode).latlng));
  const closed = Boolean(line.circular && stIdx.length >= 3);
  const stepMul = line.smooth ? STEPS : 1;
  const fullPath = line.smooth && nodePts.length >= 2 ? catmullRom(nodePts, closed) : closed ? [...nodePts, nodePts[0]] : nodePts;
  const idAt = (i: number) => (validNodes[i] as StationStop).id;
  const out: DrawableSegment[] = [];
  for (let i = 0; i < stIdx.length - 1; i++) {
    const pts = fullPath.slice(stIdx[i] * stepMul, stIdx[i + 1] * stepMul + 1);
    if (pts.length >= 2) out.push({ key: segmentKey(line.id, idAt(stIdx[i]), idAt(stIdx[i + 1])), lineId: line.id, fromStationId: idAt(stIdx[i]), toStationId: idAt(stIdx[i + 1]), pts });
  }
  // Open end: waypoints after the last station (works with a single station too).
  if (!line.circular) {
    const last = stIdx[stIdx.length - 1];
    if (last < validNodes.length - 1) {
      const pts = fullPath.slice(last * stepMul);
      if (pts.length >= 2) out.push({ key: segmentKey(line.id, idAt(last), TAIL_ID), lineId: line.id, fromStationId: idAt(last), toStationId: TAIL_ID, pts });
    }
    // Waypoints before the first station — same kind of open end, so the line is visible and closable.
    if (stIdx[0] > 0) {
      const pts = fullPath.slice(0, stIdx[0] * stepMul + 1);
      if (pts.length >= 2) out.push({ key: segmentKey(line.id, HEAD_ID, idAt(stIdx[0])), lineId: line.id, fromStationId: HEAD_ID, toStationId: idAt(stIdx[0]), pts });
    }
  }
  if (closed) {
    const aIdx = stIdx[stIdx.length - 1];
    const bIdx = stIdx[0];
    const tail = fullPath.slice(aIdx * stepMul, nodePts.length * stepMul + 1);
    const head = bIdx > 0 ? fullPath.slice(1, bIdx * stepMul + 1) : [];
    const pts = [...tail, ...head];
    if (pts.length >= 2) out.push({ key: segmentKey(line.id, idAt(aIdx), idAt(bIdx)), lineId: line.id, fromStationId: idAt(aIdx), toStationId: idAt(bIdx), pts });
  }
  return out;
}

/**
 * Track links of a line as they exist on date `t` (editor view): only stations already in service,
 * positions at `t`, cut links skipped. `closed` marks links inside a closure active at `t`.
 */
/**
 * Nodes of a line that exist on date `t`: stations in service, waypoints between them, and
 * hanging waypoint runs that have already appeared (each waypoint has its own appearance date).
 */
export function linePresentNodes(line: Line, state: AppState, t: number): LineNode[] {
  const all = lineNodesAt(line, state, t);
  const started = (n: LineNode) => n.type === 'station' && stopStartedAt(line.id, n.id, state, t);
  const openIdx = all.flatMap((n, i) => (started(n) ? [i] : []));
  if (!openIdx.length) {
    // a pure waypoint drawing (no stations at all) shows the waypoints that already exist
    if (all.some((n) => n.type === 'station')) return [];
    return all.filter((n) => n.type === 'waypoint' && waypointVisibleAt(n, t));
  }
  if (line.circular) return all.filter((n) => n.type === 'waypoint' || started(n));
  const [s, e] = hangingRange(all, openIdx[0], openIdx[openIdx.length - 1], t);
  return all.slice(s, e + 1).filter((n) => n.type === 'waypoint' || started(n));
}

export function lineLinksAt(line: Line, state: AppState, t: number): { key: string; pts: LatLng[]; closed: boolean }[] {
  const nodes = linePresentNodes(line, state, t);
  if (nodes.length < 2) return [];
  const stIdx: number[] = [];
  nodes.forEach((n, i) => { if (n.type === 'station') stIdx.push(i); });
  const pos: LatLng[] = nodes.map((n) => (n.type === 'station' ? stationPositionAt(state.stations[n.id], t) : wpPositionAt(n, t)));
  const closedLoop = Boolean(line.circular && stIdx.length >= 3);
  const stepMul = line.smooth ? STEPS : 1;
  const cuts = cutNodeIndices(line, state, nodes, t);
  const fullPath = line.smooth && pos.length >= 2 ? lineSpline(pos, closedLoop, cuts) : closedLoop ? [...pos, pos[0]] : pos;
  const closures = lineClosureState(line, state, t);
  const out: { key: string; pts: LatLng[]; closed: boolean }[] = [];
  const idAt = (i: number) => (nodes[i] as StationStop).id;
  const slice = (fromNode: number, toNode: number): LatLng[] => fullPath.slice(fromNode * stepMul, toNode * stepMul + 1);
  // Waypoints only (no station in service yet): still draw the alignment so it can be edited.
  if (!stIdx.length) {
    if (fullPath.length >= 2) out.push({ key: segmentKey(line.id, HEAD_ID, TAIL_ID), pts: fullPath, closed: false });
    return out;
  }
  // Waypoints before the first station already in service.
  if (!closedLoop && stIdx[0] > 0) {
    const sid = idAt(stIdx[0]);
    const pts = slice(0, stIdx[0]);
    if (pts.length >= 2 && !closures.trackVanished(HEAD_ID, sid)) {
      out.push({ key: segmentKey(line.id, HEAD_ID, sid), pts, closed: closures.trackClosed(HEAD_ID, sid) });
    }
  }
  const stopIds = stIdx.map(idAt);
  for (let i = 0; i < stIdx.length - 1; i++) {
    const a = stopIds[i];
    const b = stopIds[i + 1];
    if ([...cuts].some((edge) => edge >= stIdx[i] && edge < stIdx[i + 1])) {
      // The link is cut (the line was continued from one of its stations). Waypoints added for the
      // new route still hang from the continuing station; only the old link itself is gone.
      const dir = cutHangDir(state, line.id, a, b, t);
      if (dir) {
        let lo = stIdx[i];
        let hi = stIdx[i + 1];
        if (dir === 'after') {
          let k = lo + 1;
          while (k < hi && nodes[k].type === 'waypoint' && !cuts.has(k - 1)) k++;
          hi = k - 1;
        } else {
          let k = hi - 1;
          while (k > lo && nodes[k].type === 'waypoint' && !cuts.has(k)) k--;
          lo = k + 1;
        }
        const run = hi > lo ? slice(lo, hi) : [];
        if (run.length >= 2) out.push({ key: segmentKey(line.id, a, b) + ':branch', pts: run, closed: false });
      }
      continue;
    }
    if (closures.trackVanished(a, b)) continue;
    const pts = slice(stIdx[i], stIdx[i + 1]);
    if (pts.length >= 2) out.push({ key: segmentKey(line.id, a, b), pts, closed: closures.trackClosed(a, b) });
  }
  // Waypoints after the last station already in service (a later station may not be open yet).
  const lastSt = stIdx[stIdx.length - 1];
  if (!closedLoop && lastSt < nodes.length - 1) {
    const sid = idAt(lastSt);
    const pts = slice(lastSt, nodes.length - 1);
    if (pts.length >= 2 && !closures.trackVanished(sid, TAIL_ID)) {
      out.push({ key: segmentKey(line.id, sid, TAIL_ID), pts, closed: closures.trackClosed(sid, TAIL_ID) });
    }
  }
  return out;
}

function linkIndicesBetween(stIds: string[], closedLoop: boolean, fromId: string, toId: string): number[] {
  const from = stIds.indexOf(fromId);
  const to = stIds.indexOf(toId);
  if (from < 0 || to < 0 || from === to) return [];
  const out: number[] = [];
  if (closedLoop && from > to) {
    for (let i = from; i < stIds.length; i++) out.push(i);
    for (let i = 0; i < to; i++) out.push(i);
    return out;
  }
  for (let i = Math.min(from, to); i < Math.max(from, to); i++) out.push(i);
  return out;
}

export function expandSectionToElementarySegments(line: Line, section: Pick<SectionClosure, 'fromStationId' | 'toStationId'>, state: AppState): ClosureSegment[] {
  const stIds = stationIdsWithTail(line, state);
  const closed = Boolean(line.circular && stIds.length >= 3);
  return linkIndicesBetween(stIds, closed, section.fromStationId, section.toStationId).map((i) => ({
    lineId: line.id,
    fromStationId: stIds[i],
    toStationId: stIds[(i + 1) % stIds.length],
  }));
}

/** Nodes of `line` from the first to the last station of the section (wraps on a loop when needed). */
/**
 * Nodes of `line` from the first to the last station of a section, in travel order.
 * On a loop the shorter arc is used unless the section wraps past the last station.
 */
export function nodesInSection(line: Line, section: Pick<SectionClosure, 'fromStationId' | 'toStationId'>, state: AppState): LineNode[] {
  // Retired open end: the anchor station plus the waypoints that closure retired.
  if (isRetiredId(section.fromStationId) || isRetiredId(section.toStationId)) {
    const rid = isRetiredId(section.toStationId) ? section.toStationId : section.fromStationId;
    const clId = rid.slice(RETIRED_PREFIX.length);
    const sid = rid === section.toStationId ? section.fromStationId : section.toStationId;
    return line.nodes.filter((n) => (n.type === 'station' ? n.id === sid && Boolean(state.stations[sid]) : n.retiredBy === clId));
  }
  const nodes = expandedNodes(line, state);
  if (section.fromStationId === HEAD_ID || section.toStationId === HEAD_ID) {
    const sid = section.fromStationId === HEAD_ID ? section.toStationId : section.fromStationId;
    const idx = nodes.findIndex((n) => n.type === 'station' && n.id === sid);
    if (idx < 0) return [];
    return nodes.slice(0, idx + 1);
  }
  if (section.toStationId === TAIL_ID || section.fromStationId === TAIL_ID) {
    // open-ended section: from the station to the end of the line (or from the line's start to it)
    const sid = section.toStationId === TAIL_ID ? section.fromStationId : section.toStationId;
    const idx = nodes.findIndex((n) => n.type === 'station' && n.id === sid);
    if (idx < 0) return [];
    return section.toStationId === TAIL_ID ? nodes.slice(idx) : nodes.slice(0, idx + 1);
  }
  const idxOf = new Map<string, number>();
  nodes.forEach((n, i) => {
    if (n.type === 'station' && !idxOf.has(n.id)) idxOf.set(n.id, i);
  });
  const ordered = [...idxOf.keys()];
  const from = ordered.indexOf(section.fromStationId);
  const to = ordered.indexOf(section.toStationId);
  if (from < 0 || to < 0 || from === to) return [];
  const wraps = Boolean(line.circular && ordered.length >= 3) && from > to;
  if (!wraps && from > to) return nodes.slice(idxOf.get(ordered[to])!, idxOf.get(ordered[from])! + 1);
  if (wraps) return [...nodes.slice(idxOf.get(ordered[from])!), ...nodes.slice(0, idxOf.get(ordered[to])! + 1)];
  return nodes.slice(idxOf.get(ordered[from])!, idxOf.get(ordered[to])! + 1);
}

export function stationClosedAt(sid: string, state: AppState, simT: number): boolean {
  const st = state.stations[sid];
  if (!st || !stationVisibleAt(sid, state, simT)) return false;
  if (closureActiveAt(st, simT)) return true;
  for (const cl of Object.values(state.closures ?? {})) {
    if (closureActiveAt(cl, simT) && cl.stationIds.includes(sid)) return true;
  }
  const lineIds = linesOfStation(state, sid, simT);
  return lineIds.length > 0 && lineIds.every((id) => closureActiveAt(state.lines[id], simT));
}

export function stationClosureOpacity(sid: string, state: AppState, simT: number): number {
  const st = state.stations[sid];
  if (!st) return 0;
  const ops: number[] = [];
  if (closureActiveAt(st, simT)) ops.push(closureTraceOpacity(st, simT));
  for (const cl of Object.values(state.closures ?? {})) {
    if (closureActiveAt(cl, simT) && cl.stationIds.includes(sid)) ops.push(closureTraceOpacity(cl, simT));
  }
  const lineIds = linesOfStation(state, sid, simT);
  if (lineIds.length > 0 && lineIds.every((id) => closureActiveAt(state.lines[id], simT))) {
    ops.push(Math.max(...lineIds.map((id) => closureTraceOpacity(state.lines[id], simT))));
  }
  return ops.length ? Math.max(...ops) : 1;
}

export function stationVanishedAt(sid: string, state: AppState, simT: number): boolean {
  return stationClosedAt(sid, state, simT) && stationClosureOpacity(sid, state, simT) <= 0;
}

/**
 * Link indices (link i joins stations i and i+1 of the line) that are cut at `t`
 * by a continuation break. A cut link no longer exists for the line.
 */
export function brokenLinks(line: Line, state: AppState, t: number): Set<number> {
  const nodes = lineNodesAt(line, state, t);
  const stops = nodes.flatMap((n, idx) => n.type === 'station' ? [idx] : []);
  const cuts = cutNodeIndices(line, state, nodes, t);
  return new Set(stops.flatMap((from, i) => i + 1 < stops.length &&
    [...cuts].some((edge) => edge >= from && edge < stops[i + 1]) ? [i] : []));
}

export function lineClosureState(line: Line, state: AppState, time: number) {
  const wholeLine = closureActiveAt(line, time);
  const wholeLineOpacity = wholeLine ? closureTraceOpacity(line, time) : 1;
  const stIds = lineNodesAt(line, state, time).filter((n): n is StationStop => n.type === 'station').map((n) => n.id);
  if (tailAfter(line, state) >= 0) stIds.push(TAIL_ID);
  const closedLoop = Boolean(line.circular && stIds.length >= 3);
  const broken = brokenLinks(line, state, time);
  /** A closed section is only drawn while it is still one piece of the line (no cut inside it). */
  const closureLinks = (from: string, to: string): number[] => {
    // A closure was selected on the original line. Do not project it onto new branch links
    // inserted between the original endpoints after the line was continued.
    const originals = stIds.filter((id) => id === TAIL_ID || !line.nodes.some((n) => n.type === 'station' && n.id === id && n.branchFrom));
    const base = linkIndicesBetween(originals, closedLoop, from, to);
    return base.flatMap((i) => {
      const a = originals[i], b = originals[(i + 1) % originals.length];
      const idx = stIds.indexOf(a);
      return idx >= 0 && stIds[(idx + 1) % stIds.length] === b && !broken.has(idx) ? [idx] : [];
    });
  };
  const linkOpacity = new Map<number, number>();
  const mark = (idx: number, op: number) => {
    const prev = linkOpacity.get(idx);
    if (prev === undefined || op > prev) linkOpacity.set(idx, op);
  };
  for (let i = 0; i < stIds.length; i++) {
    const st = state.stations[stIds[i]];
    if (st && stationClosureScope(st) === 'adjacent' && closureActiveAt(st, time)) {
      const op = closureTraceOpacity(st, time);
      if (i > 0) mark(i - 1, op);
      else if (closedLoop) mark(stIds.length - 1, op);
      if (i < stIds.length - 1) mark(i, op);
      else if (closedLoop) mark(stIds.length - 1, op);
    }
  }
  for (const section of line.sectionClosures ?? []) {
    if (!closureActiveAt(section, time)) continue;
    const op = closureTraceOpacity(section, time);
    for (const idx of closureLinks(section.fromStationId, section.toStationId)) mark(idx, op);
  }
  // A leading waypoint section (HEAD_ID) is not a station-to-station link, so track it aside.
  let headOpacity: number | null = null;
  const noteHead = (from: string, to: string, op: number) => {
    if (from === HEAD_ID || to === HEAD_ID) headOpacity = headOpacity === null ? op : Math.max(headOpacity, op);
  };
  for (const section of line.sectionClosures ?? []) {
    if (closureActiveAt(section, time)) noteHead(section.fromStationId, section.toStationId, closureTraceOpacity(section, time));
  }
  for (const cl of Object.values(state.closures ?? {})) {
    if (!closureActiveAt(cl, time)) continue;
    const op = closureTraceOpacity(cl, time);
    for (const seg of cl.segments) {
      if (seg.lineId !== line.id) continue;
      noteHead(seg.fromStationId, seg.toStationId, op);
      for (const idx of closureLinks(seg.fromStationId, seg.toStationId)) mark(idx, op);
    }
  }
  const linksOf = (from: string, to: string) => closureLinks(from, to);
  const isHead = (from: string, to: string) => from === HEAD_ID || to === HEAD_ID;
  const trackClosed = (from: string, to: string) => {
    if (wholeLine) return true;
    if (isHead(from, to)) return headOpacity !== null;
    if (!linkOpacity.size) return false;
    return linksOf(from, to).some((idx) => linkOpacity.has(idx));
  };
  const trackClosureOpacity = (from: string, to: string) => {
    const ops: number[] = [];
    if (wholeLine) ops.push(wholeLineOpacity);
    if (isHead(from, to) && headOpacity !== null) ops.push(headOpacity);
    for (const idx of linksOf(from, to)) {
      const op = linkOpacity.get(idx);
      if (op !== undefined) ops.push(op);
    }
    return ops.length ? Math.max(...ops) : 1;
  };
  return {
    wholeLine,
    wholeLineVanished: wholeLine && wholeLineOpacity <= 0,
    trackClosed,
    trackClosureOpacity,
    trackVanished: (from: string, to: string) => trackClosed(from, to) && trackClosureOpacity(from, to) <= 0,
  };
}

// ---------- events ----------
function centroid(pts: LatLng[]): LatLng {
  let la = 0, ln = 0;
  pts.forEach((p) => { la += p[0]; ln += p[1]; });
  return [la / pts.length, ln / pts.length];
}

export function summarizeNetworkClosure(cl: NetworkClosure, state: AppState, time?: number): {
  title: string; detail: string; color: string; lineId?: string; stationId?: string; points: LatLng[]; highlightPts: LatLng[];
} {
  const stationIds = Array.from(new Set(cl.stationIds.filter((id) => Boolean(state.stations[id]))));
  const endOk = (id: string) => isOpenEndId(id) || Boolean(state.stations[id]);
  const segments = cl.segments.filter((s) => state.lines[s.lineId] && endOk(s.fromStationId) && endOk(s.toStationId));
  const nameOf = (id: string) => (id === HEAD_ID ? 'start of line' : id === TAIL_ID || isRetiredId(id) ? 'end of line' : stationNameAt(state.stations[id], time));
  const lineIdSet = new Set<string>(segments.map((s) => s.lineId));
  if (!lineIdSet.size) stationIds.forEach((sid) => linesOfStation(state, sid, time).forEach((lid) => lineIdSet.add(lid)));
  const involved = [...lineIdSet].map((id) => state.lines[id]).filter(Boolean);
  const color = involved[0]?.bg ?? '#8a8f98';
  const lineNames = involved.slice(0, 2).map((l) => lineIdentityAt(l, time).displayName).join(' / ');

  let title = cl.title?.trim() || '';
  let detail = '';
  if (!title) {
    if (stationIds.length === 1 && segments.length === 0) {
      title = nameOf(stationIds[0]);
      detail = lineNames ? `${lineNames} · Station only` : 'Station only';
    } else if (stationIds.length > 1 && segments.length === 0) {
      title = stationIds.length === 2 ? `${nameOf(stationIds[0])}, ${nameOf(stationIds[1])}` : `${nameOf(stationIds[0])} + ${stationIds.length - 1} stations`;
      detail = lineNames ? `${lineNames} · ${stationIds.length} stations` : `${stationIds.length} stations`;
    } else if (segments.length === 1 && stationIds.length === 0) {
      title = `${nameOf(segments[0].fromStationId)} – ${nameOf(segments[0].toStationId)}`;
      detail = lineNames ? `${lineNames} · Track section` : 'Track section';
    } else if (segments.length === 1 && stationIds.length === 1 && (stationIds[0] === segments[0].fromStationId || stationIds[0] === segments[0].toStationId)) {
      title = nameOf(stationIds[0]);
      detail = `${lineNames ? lineNames + ' · ' : ''}Station & track (${nameOf(segments[0].fromStationId)} – ${nameOf(segments[0].toStationId)})`;
    } else {
      const parts: string[] = [];
      if (stationIds.length) parts.push(`${stationIds.length} station${stationIds.length === 1 ? '' : 's'}`);
      if (segments.length) parts.push(`${segments.length} track${segments.length === 1 ? '' : 's'}`);
      title = parts.join(' & ') || 'Closure';
      detail = lineNames || 'Network closure';
    }
  } else {
    const parts: string[] = [];
    if (stationIds.length) parts.push(`${stationIds.length} station${stationIds.length === 1 ? '' : 's'}`);
    if (segments.length) parts.push(`${segments.length} track${segments.length === 1 ? '' : 's'}`);
    detail = [lineNames, parts.join(', ')].filter(Boolean).join(' · ');
  }
  const positionOf = (sid: string): LatLng | null => {
    const st = state.stations[sid];
    return st ? (time === undefined ? st.latlng : stationPositionAt(st, time)) : null;
  };
  const points: LatLng[] = [];
  stationIds.forEach((sid) => {
    const p = positionOf(sid);
    if (p) points.push(p);
  });
  segments.forEach((seg) => {
    nodesInSection(state.lines[seg.lineId], seg, state).forEach((n) => {
      const p = nodePos(n, state, time);
      if (p) points.push(p);
    });
  });
  const hl = new Set<string>(stationIds);
  if (!hl.size) segments.forEach((s) => { hl.add(s.fromStationId); hl.add(s.toStationId); });
  return {
    title, detail, color, lineId: involved[0]?.id,
    stationId: stationIds.length === 1 && segments.length === 0 ? stationIds[0] : undefined,
    points,
    highlightPts: [...hl].map(positionOf).filter((p): p is LatLng => p !== null),
  };
}

interface EventTarget { id: string; title: string; detail: string; color: string; lineId?: string; stationId?: string; points: LatLng[]; highlightPts?: LatLng[]; }

function appendClosureEvents(events: MapEvent[], dates: ClosureDates, targetAt: (time: number) => EventTarget, stillClosedAt?: (time: number) => boolean) {
  const period = readClosurePeriod(dates);
  if (!period || !dates.closeDate) return;
  const append = (kind: 'close' | 'reopen', date: string, ts: number) => {
    const target = targetAt(ts);
    if (!target.points.length) return;
    const stillClosed = kind === 'reopen' && stillClosedAt?.(ts);
    events.push({
      id: `ev_${kind}_${target.id}`,
      title: stillClosed ? `${target.title}: closure ended` : `${target.title} ${kind === 'close' ? 'closed' : 'reopened'}`,
      detail: stillClosed ? `${target.detail} | Another closure remains` : target.detail,
      kind, date, ts,
      latlng: centroid(target.points),
      focusPoints: target.points.length > 1 ? target.points : undefined,
      highlightPts: target.highlightPts,
      lineId: target.lineId, stationId: target.stationId,
      color: kind === 'close' || stillClosed ? '#8a8f98' : target.color,
    });
  };
  append('close', dates.closeDate, period.start);
  if (dates.reopenDate && period.end !== null) append('reopen', dates.reopenDate, period.end);
}

/** Derive openings, transfers, renames, relocations, closures, reopenings and waypoint moves. */
export function deriveEvents(state: AppState): MapEvent[] {
  const evs: MapEvent[] = [];
  const pointsAt = (nodes: LineNode[], time: number) => nodes.map((n) => nodePos(n, state, time)).filter((p): p is LatLng => p !== null);
  const stationPtsOf = (nodes: LineNode[]) => nodes.filter((n): n is StationStop => n.type === 'station').map((n) => nodePos(n, state)).filter((p): p is LatLng => p !== null);

  Object.values(state.lines).forEach((l) => {
    const d = lineEffectiveDate(l, state);
    if (d !== null) {
      const starts = l.nodes.flatMap((n, i) => (n.type === 'station' && stopStartedAt(l.id, n.id, state, d) ? [i] : []));
      const stationsTellTheStory = starts.some((i) => parseDate(state.stations[l.nodes[i].id]?.openDate) === d);
      if (starts.length && !stationsTellTheStory) {
        const route = l.nodes.slice(starts[0], starts[starts.length - 1] + 1);
        const pts = pointsAt(route, d);
        const openId = lineIdentityAt(l, d);
        evs.push({ id: 'ev_line_' + l.id, date: isoDate(d), ts: d, kind: 'line', title: `Line ${openId.label} opens`, detail: openId.displayName,
          latlng: centroid(pts), focusPoints: pts, highlightPts: stationPtsOf(route), lineId: l.id, color: l.bg });
      }
    }

    // Line renames
    let prevLabel = l.label;
    let prevTitle = l.title;
    for (const r of validLineRenames(l)) {
      const nextLabel = r.label ?? prevLabel;
      const nextTitle = r.title || prevTitle;
      if (nextTitle !== prevTitle || nextLabel !== prevLabel) {
        if (d === null || r.ts > d) {
          const started = l.nodes.flatMap((n, i) => (n.type === 'station' && stopStartedAt(l.id, n.id, state, r.ts) ? [i] : []));
          const activeNodes = started.length >= 2 ? l.nodes.slice(started[0], started[started.length - 1] + 1) : l.nodes;
          const pts = pointsAt(activeNodes, r.ts);
          if (pts.length) {
            const prevDisplay = prevTitle || `Line ${prevLabel}`;
            const nextDisplay = nextTitle || `Line ${nextLabel}`;
            evs.push({
              id: `ev_linerename_${l.id}_${r.id}`, date: r.date, ts: r.ts, kind: 'rename',
              title: nextDisplay !== prevDisplay ? `${prevDisplay} → ${nextDisplay}` : `${nextDisplay} (${prevLabel} → ${nextLabel})`,
              detail: nextLabel !== prevLabel && nextDisplay !== prevDisplay ? `Badge ${prevLabel} → ${nextLabel} | Line renamed` : 'Line renamed',
              latlng: centroid(pts), focusPoints: pts.length > 1 ? pts : undefined, highlightPts: stationPtsOf(activeNodes), lineId: l.id, color: l.bg,
            });
          }
        }
        prevLabel = nextLabel;
        prevTitle = nextTitle;
      }
    }

    appendClosureEvents(evs, l, (time) => ({
      id: `line_${l.id}`, title: lineIdentityAt(l, time).displayName, detail: 'Entire line', lineId: l.id, color: l.bg,
      points: pointsAt(l.nodes, time), highlightPts: stationPtsOf(l.nodes),
    }));
    for (const section of l.sectionClosures ?? []) {
      const from = state.stations[section.fromStationId];
      const to = state.stations[section.toStationId];
      if (!from || !to) continue;
      const nodes = nodesInSection(l, section, state);
      appendClosureEvents(evs, section, (time) => ({
        id: `section_${l.id}_${section.id}`, title: `${stationNameAt(from, time)} to ${stationNameAt(to, time)}`,
        detail: `${lineIdentityAt(l, time).displayName} | Track section`, lineId: l.id, color: l.bg,
        points: pointsAt(nodes, time), highlightPts: [nodePos({ type: 'station', id: from.id }, state, time) ?? from.latlng, nodePos({ type: 'station', id: to.id }, state, time) ?? to.latlng],
      }));
    }
    // Track extensions: waypoint runs that appear on their own date (after the neighbouring
    // station is already open) get a beat, so the stripe grows exactly then — not earlier.
    if (!l.circular) {
      const lineOpen = lineEffectiveDate(l, state);
      const stationStarts = new Set<number>();
      l.nodes.forEach((n) => {
        if (n.type !== 'station') return;
        const s = stopEffectiveStart(l.id, n.id, state);
        if (s !== null) stationStarts.add(s);
      });
      const wpDates = new Set<number>();
      l.nodes.forEach((n) => {
        if (n.type !== 'waypoint') return;
        const d = waypointAppearTs(n);
        if (d !== null) wpDates.add(d);
      });
      for (const t0 of wpDates) {
        if (lineOpen !== null && t0 <= lineOpen) continue;
        if (stationStarts.has(t0)) continue; // that station's opening beat already grows the track
        const before = new Set(linePresentNodes(l, state, t0 - 1).filter((n) => n.type === 'waypoint').map((n) => n.id));
        const now = linePresentNodes(l, state, t0);
        const fresh = now.flatMap((n, i) => (n.type === 'waypoint' && !before.has(n.id) ? [i] : []));
        if (!fresh.length) continue;
        const pts: LatLng[] = [];
        fresh.forEach((i) => [i - 1, i, i + 1].forEach((k) => {
          const p = now[k] ? nodePos(now[k], state, t0) : null;
          if (p) pts.push(p);
        }));
        const id = lineIdentityAt(l, t0);
        evs.push({
          id: `ev_track_${l.id}_${t0}`, date: isoDate(t0), ts: t0, kind: 'line',
          title: `Line ${id.label}: track extended`, detail: id.displayName,
          latlng: centroid(pts), focusPoints: pts, highlightPts: [], lineId: l.id, color: lineStyleAt(l, t0).bg,
        });
      }
    }

    l.nodes.forEach((n) => {
      if (n.type !== 'waypoint' || !Array.isArray(n.events)) return;
      n.events.forEach((e, i) => {
        const ts = parseDate(e.date);
        if (ts !== null && i > 0) {
          evs.push({ id: `ev_${n.id}_${i}`, date: e.date as string, ts, kind: 'wpmove', title: 'Alignment update',
            detail: `${lineIdentityAt(l, ts).displayName} route adjusted`, latlng: e.latlng, highlightPts: [], lineId: l.id, waypointId: n.id, wpEventIndex: i, color: l.bg });
        }
      });
    });
  });

  for (const cl of Object.values(state.closures ?? {})) {
    appendClosureEvents(evs, cl, (time) => {
      const sum = summarizeNetworkClosure(cl, state, time);
      return { id: `closure_${cl.id}`, title: sum.title, detail: sum.detail, color: sum.color, lineId: sum.lineId, stationId: sum.stationId, points: sum.points, highlightPts: sum.highlightPts };
    }, (time) => cl.stationIds.some((sid) => stationClosedAt(sid, state, time)) ||
      cl.segments.some((seg) => state.lines[seg.lineId] && lineClosureState(state.lines[seg.lineId], state, time).trackClosed(seg.fromStationId, seg.toStationId)));
  }

  Object.values(state.stations).forEach((st) => {
    const lids = linesOfStation(state, st.id);
    const firstLine = lids.length ? state.lines[lids[0]] : undefined;
    const color = firstLine?.bg ?? '#888';
    const posAt = (time: number) => stationPositionAt(st, time);
    appendClosureEvents(evs, st, (time) => ({
      id: `station_${st.id}`, title: stationNameAt(st, time),
      detail: stationClosureScope(st) === 'adjacent' ? 'Station and adjacent tracks' : 'Station only',
      stationId: st.id, lineId: firstLine?.id, color, points: [posAt(time)], highlightPts: [posAt(time)],
    }), (time) => stationClosedAt(st.id, state, time));

    const d = parseDate(st.openDate);
    if (d !== null) {
      const ready = linesOfStation(state, st.id, d).map((id) => state.lines[id]).filter(Boolean);
      evs.push({ id: 'ev_st_' + st.id, date: isoDate(d), ts: d, kind: 'station', title: stationNameAt(st, d),
        detail: ready.length ? `${ready.map((l) => lineIdentityAt(l, d).displayName).join(' / ')} | Station opened` : 'Station opened',
        latlng: posAt(d), highlightPts: [posAt(d)], lineId: ready[0]?.id, stationId: st.id, color: ready[0]?.bg ?? '#888' });
    }

    // Station renames
    const effOpen = stationEffectiveDate(st.id, state);
    let prevName = st.name;
    for (const r of validStationRenames(st)) {
      if (r.name !== prevName) {
        if (effOpen === null || r.ts > effOpen) {
          const ready = linesOfStation(state, st.id, r.ts).map((id) => state.lines[id]).filter(Boolean);
          evs.push({ id: `ev_rename_${st.id}_${r.id}`, date: r.date, ts: r.ts, kind: 'rename', title: `${prevName} → ${r.name}`,
            detail: ready.length ? `${ready.map((l) => lineIdentityAt(l, r.ts).displayName).join(' / ')} | Station renamed` : 'Station renamed',
            latlng: posAt(r.ts), highlightPts: [posAt(r.ts)], stationId: st.id, lineId: ready[0]?.id ?? firstLine?.id, color: ready[0]?.bg ?? color });
        }
        prevName = r.name;
      }
    }

    // Station relocations
    const positions = validStationMoves(st);
    for (let i = 1; i < positions.length; i++) {
      const moveTs = positions[i].ts as number;
      const from = positions[i - 1].latlng;
      const to = positions[i].latlng;
      if ((from[0] === to[0] && from[1] === to[1]) || (effOpen !== null && moveTs <= effOpen)) continue;
      const ready = linesOfStation(state, st.id, moveTs).map((id) => state.lines[id]).filter(Boolean);
      evs.push({ id: `ev_move_${st.id}_${positions[i].id}`, date: positions[i].date as string, ts: moveTs, kind: 'relocate',
        title: `${stationNameAt(st, moveTs)}: relocated`,
        detail: ready.length ? `${ready.map((l) => lineIdentityAt(l, moveTs).displayName).join(' / ')} | Station relocated` : 'Station relocated',
        latlng: to, focusPoints: [from, to], highlightPts: [to], stationId: st.id, lineId: ready[0]?.id ?? firstLine?.id, color: ready[0]?.bg ?? color });
    }

    const entries = Array.from(scheduleFor(state).stops.get(st.id) ?? []);
    const interchange = scheduleFor(state).interchanges.get(st.id);
    if (interchange !== undefined && interchange !== null && interchange !== d) {
      const ready = linesOfStation(state, st.id, interchange).map((id) => state.lines[id]).filter(Boolean);
      const newLine = ready.find((line) => !stopStartedAt(line.id, st.id, state, interchange - 1));
      evs.push({ id: `ev_interchange_${st.id}`, date: isoDate(interchange), ts: interchange, kind: 'transfer',
        title: `${stationNameAt(st, interchange)}: transfer opens`,
        detail: ready.map((line) => lineIdentityAt(line, interchange).displayName).join(' / '),
        latlng: posAt(interchange), highlightPts: [posAt(interchange)], stationId: st.id, lineId: newLine?.id, color: newLine?.bg ?? color });
    }
    const dates = new Set(entries.map(([, date]) => date));
    for (const time of dates) {
      if (time === null || time === d || time === interchange) continue;
      const newLines = entries.filter(([, date]) => date === time).map(([id]) => state.lines[id]);
      if (!newLines.some((line) => lineEffectiveDate(line, state) !== time)) continue;
      evs.push({ id: `ev_stop_${st.id}_${time}`, date: isoDate(time), ts: time, kind: 'station', title: `${stationNameAt(st, time)}: service begins`,
        detail: newLines.map((line) => lineIdentityAt(line, time).displayName).join(' / '),
        latlng: posAt(time), highlightPts: [posAt(time)], stationId: st.id, lineId: newLines[0].id, color: newLines[0].bg });
    }
  });

  for (const tr of Object.values(state.transfers ?? {})) {
    const a = state.stations[tr.a];
    const b = state.stations[tr.b];
    if (!a || !b) continue;
    const time = transferEffectiveDate(tr, state);
    if (time !== null) {
      const pa = stationPositionAt(a, time);
      const pb = stationPositionAt(b, time);
      evs.push({ id: `ev_transfer_${tr.id}`, date: isoDate(time), ts: time, kind: 'transfer', title: `${stationNameAt(a, time)} to ${stationNameAt(b, time)}`,
        detail: 'Transfer passage opens', latlng: centroid([pa, pb]), focusPoints: [pa, pb], highlightPts: [pa, pb], color: '#465764' });
    }
    // Passage closing/reopening is its own dated event, independent of station closures.
    appendClosureEvents(evs, tr, (when) => {
      const pa = stationPositionAt(a, when);
      const pb = stationPositionAt(b, when);
      return {
        id: `transfer_${tr.id}`, title: `${stationNameAt(a, when)} to ${stationNameAt(b, when)}`,
        detail: 'Transfer passage', color: '#465764', points: [pa, pb], highlightPts: [pa, pb],
      };
    });
  }

  // "Note" events: on their date the camera surveys the whole system (see timeline.ts).
  const allPts = allPoints(state);
  const noteCenter: LatLng = allPts.length ? centroid(allPts) : [55.75, 37.62];
  for (const note of Object.values(state.notes ?? {})) {
    if (!note || typeof note.text !== 'string') continue;
    const text = note.text.trim();
    const ts = parseDate(note.date);
    if (!text || ts === null) continue;
    evs.push({ id: `ev_note_${note.id}`, date: isoDate(ts), ts, kind: 'note', title: text,
      detail: 'Note', latlng: noteCenter, highlightPts: [], color: '#0b5fd1' });
  }

  // Event colours follow the line's colour at the event date (a rename can change the colour).
  for (const ev of evs) {
    const l = ev.lineId ? state.lines[ev.lineId] : undefined;
    if (l && ev.color.toLowerCase() === l.bg.toLowerCase()) ev.color = lineStyleAt(l, ev.ts).bg;
  }

  evs.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
  return evs;
}

export function countWaypointMoves(state: AppState): number {
  let n = 0;
  Object.values(state.lines).forEach((l) => l.nodes.forEach((nd) => {
    if (nd.type === 'waypoint' && Array.isArray(nd.events)) n += Math.max(0, nd.events.length - 1);
  }));
  return n;
}

// ---------- Web Mercator ----------
export const worldSize = (zoom: number) => 256 * Math.pow(2, zoom);

export function projectLL(ll: LatLng, zoom: number): { x: number; y: number } {
  const s = worldSize(zoom);
  const lat = Math.max(-85.05112878, Math.min(85.05112878, ll[0]));
  const sn = Math.sin((lat * Math.PI) / 180);
  return { x: ((ll[1] + 180) / 360) * s, y: (0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI)) * s };
}

export function unprojectLL(pt: { x: number; y: number }, zoom: number): LatLng {
  const s = worldSize(zoom);
  const lng = (pt.x / s) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * pt.y) / s;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return wrapLatLng([lat, lng]);
}

export interface Bounds { minLat: number; maxLat: number; minLng: number; maxLng: number }

export function boundsOfPoints(pts: LatLng[]): Bounds | null {
  if (!pts.length) return null;
  let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
  pts.forEach(([la, ln]) => {
    if (!Number.isFinite(la) || !Number.isFinite(ln)) return;
    if (la < minLat) minLat = la;
    if (la > maxLat) maxLat = la;
    if (ln < minLng) minLng = ln;
    if (ln > maxLng) maxLng = ln;
  });
  return minLat > maxLat ? null : { minLat, maxLat, minLng, maxLng };
}

export function boundsCenter(b: Bounds): LatLng {
  return [(b.minLat + b.maxLat) / 2, (b.minLng + b.maxLng) / 2];
}

export function fitZoom(b: Bounds, w: number, h: number, pad = 90): number {
  const z0 = 10;
  const nw = projectLL([b.maxLat, b.minLng], z0);
  const se = projectLL([b.minLat, b.maxLng], z0);
  const spanX = Math.abs(se.x - nw.x);
  const spanY = Math.abs(se.y - nw.y);
  if (spanX < 1e-5 && spanY < 1e-5) return 14;
  const availW = Math.max(80, w - pad * 2);
  const availH = Math.max(80, h - pad * 2);
  const ratio = Math.min(spanX > 1e-5 ? availW / spanX : Infinity, spanY > 1e-5 ? availH / spanY : Infinity);
  if (!Number.isFinite(ratio) || ratio <= 0) return 14;
  return Math.max(1.5, Math.min(17.2, z0 + Math.log2(ratio)));
}

export function allPoints(state: AppState): LatLng[] {
  const pts: LatLng[] = [];
  Object.values(state.stations).forEach((s) => {
    if (Array.isArray(s.latlng)) pts.push(s.latlng);
    (s.moves ?? []).forEach((m) => {
      if (m && Array.isArray(m.latlng)) pts.push(m.latlng);
    });
  });
  Object.values(state.lines).forEach((l) => l.nodes.forEach((n) => {
    if (n.type === 'waypoint') {
      if (n.events?.length) n.events.forEach((ev) => pts.push(ev.latlng));
      else pts.push(n.latlng);
    }
  }));
  return pts;
}

/**
 * Forward track tangent angle (radians in screen space, +x right / +y down) at a station
 * along its primary line at `time`. Used to orient one-way station markers.
 */
export function stationTrackAngle(state: AppState, stId: string, time: number): number {
  const st = state.stations[stId];
  if (!st) return 0;
  const activeLids = linesOfStation(state, stId, time);
  const allLines = Object.values(state.lines);
  const line =
    (activeLids.length ? state.lines[activeLids[0]] : undefined) ??
    allLines.find((l) => l.nodes.some((n) => n.type === 'station' && n.id === stId));
  if (!line) return 0;
  const nodes = lineNodesAt(line, state, time);
  const idx = nodes.findIndex((n) => n.type === 'station' && n.id === stId);
  if (idx < 0 || nodes.length < 2) return 0;
  const circular = Boolean(line.circular && nodes.filter((n) => n.type === 'station').length >= 3);
  const pts: LatLng[] = [];
  let myPosIdx = -1;
  nodes.forEach((n, i) => {
    const p = nodePos(n, state, time);
    if (!p) return;
    if (i === idx) myPosIdx = pts.length;
    pts.push(p);
  });
  if (myPosIdx < 0 || pts.length < 2) return 0;
  const projected = (line.smooth ? catmullRom(pts, circular) : circular ? [...pts, pts[0]] : pts)
    .map((p) => projectLL(p, 14));
  const stepMul = line.smooth ? STEPS : 1;
  const v = myPosIdx * stepMul;
  const maxV = projected.length - 1;
  const delta = line.smooth ? Math.min(3, stepMul) : 1;
  const cur = projected[Math.min(maxV, v)];
  const prevIdx = v >= delta ? v - delta : circular ? maxV - delta : -1;
  const nextIdx = v + delta <= maxV ? v + delta : circular ? delta : -1;
  let tx = 0;
  let ty = 0;
  if (prevIdx >= 0 && prevIdx <= maxV) {
    const dx = cur.x - projected[prevIdx].x;
    const dy = cur.y - projected[prevIdx].y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-6) { tx += dx / len; ty += dy / len; }
  }
  if (nextIdx >= 0 && nextIdx <= maxV) {
    const dx = projected[nextIdx].x - cur.x;
    const dy = projected[nextIdx].y - cur.y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-6) { tx += dx / len; ty += dy / len; }
  }
  if (Math.hypot(tx, ty) < 1e-6 && nextIdx >= 0 && nextIdx <= maxV) {
    tx = projected[nextIdx].x - cur.x;
    ty = projected[nextIdx].y - cur.y;
  }
  return Math.hypot(tx, ty) > 1e-6 ? Math.atan2(ty, tx) : 0;
}

/** Names of the neighbouring stations along the station's primary line (for one-way UI labels). */
export function stationNeighbors(state: AppState, stId: string, time?: number): { prevName: string | null; nextName: string | null } {
  const line = Object.values(state.lines).find((l) => l.nodes.some((n) => n.type === 'station' && n.id === stId));
  if (!line) return { prevName: null, nextName: null };
  const stops = line.nodes.filter((n): n is StationStop => n.type === 'station' && Boolean(state.stations[n.id]));
  const i = stops.findIndex((s) => s.id === stId);
  if (i < 0) return { prevName: null, nextName: null };
  const circular = Boolean(line.circular && stops.length >= 3);
  const prevStop = i > 0 ? stops[i - 1] : circular ? stops[stops.length - 1] : null;
  const nextStop = i < stops.length - 1 ? stops[i + 1] : circular ? stops[0] : null;
  const nameOf = (stop: StationStop | null) => (stop && state.stations[stop.id] ? stationNameAt(state.stations[stop.id], time) : null);
  return { prevName: nameOf(prevStop), nextName: nameOf(nextStop) };
}
