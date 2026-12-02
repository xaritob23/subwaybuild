import type {
  AppState, ClosureDates, ClosureSegment, DisappearDelayMonths, LatLng, Line,
  LineNode, LineRename, MapEvent, NetworkClosure, SectionClosure, Station,
  StationClosureScope, StationMove, StationRename, StationStop, Transfer, WaypointNode, WPEvent,
} from './types';

export const DAY = 86_400_000;

export const genId = () => '_' + Math.random().toString(36).slice(2, 11);

export function wrapLatLng(ll: LatLng): LatLng {
  const lat = Math.max(-85.05112878, Math.min(85.05112878, ll[0]));
  let lng = ll[1];
  if (lng < -180 || lng > 180) {
    lng = ((((lng + 180) % 360) + 360) % 360) - 180;
  }
  return [lat, lng];
}

export function parseDate(s?: string | null): number | null {
  if (!s) return null;
  const t = Date.parse(s.length === 10 ? s + 'T00:00:00' : s);
  return Number.isFinite(t) ? t : null;
}

export function fmtDate(ts: number): string {
  return new Date(ts).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function fmtDateShort(ts: number): string {
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

export function stepIsoDate(iso: string, months: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (m) {
    const y0 = Number(m[1]);
    const mo0 = Number(m[2]) - 1;
    const day0 = Number(m[3]);
    const totalMonths = y0 * 12 + mo0 + months;
    const y1 = Math.floor(totalMonths / 12);
    const mo1 = ((totalMonths % 12) + 12) % 12;
    const maxDay = new Date(y1, mo1 + 1, 0).getDate();
    const d1 = Math.min(day0, maxDay);
    return `${String(y1).padStart(4, '0')}-${String(mo1 + 1).padStart(2, '0')}-${String(d1).padStart(2, '0')}`;
  }
  const base = parseDate(iso) ?? Date.now();
  const d = new Date(base);
  d.setMonth(d.getMonth() + months);
  return isoDate(d.getTime());
}

function isoDate(time: number): string {
  const d = new Date(time);
  const y = String(d.getFullYear()).padStart(4, '0');
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const DISAPPEAR_DELAY_OPTIONS: readonly DisappearDelayMonths[] = [6, 12, 60, 120];

export function normalizeDisappearDelay(val: unknown): DisappearDelayMonths | null {
  const n = typeof val === 'string' && val.trim() ? Number(val) : val;
  return n === 6 || n === 12 || n === 60 || n === 120 ? n : null;
}

export function formatDisappearDelay(months?: DisappearDelayMonths | null): string {
  if (months === 6) return '6 months';
  if (months === 12) return '1 year';
  if (months === 60) return '5 years';
  if (months === 120) return '10 years';
  return '';
}

/** Sort line renames chronologically (invalid/incomplete dates last). */
export function sortLineRenames(renames: LineRename[]): LineRename[] {
  return [...renames].sort((a, b) => {
    const ta = parseDate(a.date);
    const tb = parseDate(b.date);
    if (ta === null && tb === null) return 0;
    if (ta === null) return 1;
    if (tb === null) return -1;
    return ta - tb;
  });
}

export function validLineRenames(
  line: Line,
): { id: string; date: string; ts: number; title: string; label?: string }[] {
  if (!Array.isArray(line.renames) || !line.renames.length) return [];
  const out: { id: string; date: string; ts: number; title: string; label?: string }[] = [];
  for (const r of line.renames) {
    if (!r) continue;
    const title = typeof r.title === 'string' ? r.title.trim() : '';
    const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 4) : undefined;
    const ts = parseDate(r.date);
    if (ts === null || (!title && !label)) continue;
    out.push({ id: r.id, date: isoDate(ts), ts, title, label });
  }
  out.sort((a, b) => a.ts - b.ts);
  return out;
}

/**
 * Line badge & title at simulated timestamp `time`.
 * When `time` is omitted, returns the latest chronological identity (for editor UI).
 */
export function lineIdentityAt(
  line: Line,
  time?: number,
): { label: string; title: string; displayName: string } {
  let label = line.label;
  let title = line.title;
  const renames = validLineRenames(line);
  for (const r of renames) {
    if (time === undefined || r.ts <= time) {
      if (r.label) label = r.label;
      if (r.title) title = r.title;
    } else {
      break;
    }
  }
  return { label, title, displayName: title || `Line ${label}` };
}

/** Sort station renames chronologically (invalid/incomplete dates last). */
export function sortStationRenames(renames: StationRename[]): StationRename[] {
  return [...renames].sort((a, b) => {
    const ta = parseDate(a.date);
    const tb = parseDate(b.date);
    if (ta === null && tb === null) return 0;
    if (ta === null) return 1;
    if (tb === null) return -1;
    return ta - tb;
  });
}

export function validStationRenames(
  st: Station,
): { id: string; date: string; ts: number; name: string }[] {
  if (!Array.isArray(st.renames) || !st.renames.length) return [];
  const out: { id: string; date: string; ts: number; name: string }[] = [];
  for (const r of st.renames) {
    if (!r || typeof r.name !== 'string') continue;
    const name = r.name.trim();
    const ts = parseDate(r.date);
    if (!name || ts === null) continue;
    out.push({ id: r.id, date: isoDate(ts), ts, name });
  }
  out.sort((a, b) => a.ts - b.ts);
  return out;
}

/**
 * Station name at simulated timestamp `time`.
 * When `time` is omitted, returns the latest chronological name (for editor labels).
 */
export function stationNameAt(st: Station, time?: number): string {
  let current = st.name;
  const renames = validStationRenames(st);
  for (const r of renames) {
    if (time === undefined || r.ts <= time) current = r.name;
    else break;
  }
  return current;
}

/** True if `st` undergoes a visible rename at exact timestamp `actionTs`. */
export function stationRenamedAt(
  st: Station,
  state: AppState,
  actionTs: number | null,
): boolean {
  if (actionTs === null) return false;
  const effOpen = stationEffectiveDate(st.id, state);
  if (effOpen !== null && actionTs <= effOpen) return false;
  const renames = validStationRenames(st);
  let prev = st.name;
  for (const r of renames) {
    if (r.ts === actionTs && r.name !== prev) return true;
    if (r.ts <= actionTs) prev = r.name;
  }
  return false;
}

export interface StationPosition {
  id: string;
  /** null for the initial position (where the station was built) */
  date: string | null;
  ts: number | null;
  latlng: LatLng;
}

/** Station positions in chronological order: undated origin first, then dated relocations. */
export function sortStationMoves(moves: StationMove[]): StationMove[] {
  const key = (m: StationMove) => (m.date === null ? -Infinity : parseDate(m.date) ?? Infinity);
  return [...moves].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    return ka === kb ? 0 : ka < kb ? -1 : 1;
  });
}

/** Valid station positions in chronological order; empty when the station never moved. */
export function validStationMoves(st: Station): StationPosition[] {
  if (!Array.isArray(st.moves) || !st.moves.length) return [];
  let initial: StationPosition | null = null;
  const dated: StationPosition[] = [];
  for (const m of st.moves) {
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

/**
 * Station position at simulated time `time`.
 * While the beat for one of its relocations is playing (`activeMoveTs`), the station
 * glides from its previous position to the new one following `progress` (0..1).
 */
export function stationPositionAt(
  st: Station,
  time: number,
  activeMoveTs?: number | null,
  progress = 1,
): LatLng {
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

/** True if `st` takes a new position at exact timestamp `actionTs`. */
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

/**
 * Record a station drop. A dated drop adds (or updates) the position keyframe for that date;
 * a blank date only updates the latest known position without adding an event.
 * `origin` is the position before this drag — it becomes the initial position of the history.
 */
export function recordStationPosition(
  st: Station,
  latlng: LatLng,
  date: string | null,
  origin?: LatLng,
): Station {
  const valid = validStationMoves(st).map((m) => ({ id: m.id, date: m.date, latlng: m.latlng }));
  const kept: StationMove[] = valid.length
    ? valid
    : [{ id: genId(), date: null, latlng: origin ?? st.latlng }];
  // Keep entries whose date is being retyped in the inspector (invalid for now).
  const pending: StationMove[] = (Array.isArray(st.moves) ? st.moves : []).filter(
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

/** Sort waypoint events chronologically (undated first). */
export function sortWPEvents(events: WPEvent[]): WPEvent[] {
  return [...events].sort((a, b) => {
    const ta = parseDate(a.date);
    const tb = parseDate(b.date);
    if (ta === null && tb === null) return 0;
    if (ta === null) return -1;
    if (tb === null) return 1;
    return ta - tb;
  });
}

export function recordWaypointPosition(wp: WaypointNode, latlng: LatLng, date: string | null): WaypointNode {
  const events = wp.events.length ? [...wp.events] : [{ date: null, latlng: wp.latlng }];
  const ts = parseDate(date);
  if (ts === null) {
    const latest = events.length - 1;
    events[latest] = { ...events[latest], latlng };
  } else {
    let index = events.length - 1;
    while (index >= 0 && parseDate(events[index].date) !== ts) index--;
    if (index < 0) events.push({ date, latlng });
    else events[index] = { date, latlng };
  }
  // The editor shows the last drop, not necessarily the last date in the video.
  return { ...wp, latlng, events: sortWPEvents(events) };
}

/** Catmull–Rom spline through points (each segment has `steps` subdivisions). */
export function catmullRom(pts: LatLng[], closed: boolean, steps = 16): LatLng[] {
  if (pts.length < 2) return pts;
  const ext: LatLng[] = closed
    ? [pts[pts.length - 1], ...pts, pts[0], pts[1]]
    : [pts[0], ...pts, pts[pts.length - 1]];
  const out: LatLng[] = [];
  for (let i = 1; i < ext.length - 2; i++) {
    const p0 = ext[i - 1], p1 = ext[i], p2 = ext[i + 1], p3 = ext[i + 2];
    for (let t = 0; t < steps; t++) {
      const s = t / steps, s2 = s * s, s3 = s2 * s;
      const lat =
        0.5 *
        (2 * p1[0] +
          (-p0[0] + p2[0]) * s +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * s2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * s3);
      const lng =
        0.5 *
        (2 * p1[1] +
          (-p0[1] + p2[1]) * s +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * s2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * s3);
      out.push([lat, lng]);
    }
  }
  out.push(closed ? out[0] : pts[pts.length - 1]);
  return out;
}

export const lerpLL = (a: LatLng, b: LatLng, t: number): LatLng => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
];

/** Slice a polyline smoothly between fractional vertex indices [startIdx, endIdx]. */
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

  const out: LatLng[] = [];
  out.push(f0 > 0 && i0 + 1 <= max ? lerpLL(pts[i0], pts[i0 + 1], f0) : pts[i0]);
  for (let i = i0 + 1; i <= Math.min(i1, max); i++) {
    out.push(pts[i]);
  }
  if (f1 > 0 && i1 + 1 <= max) {
    out.push(lerpLL(pts[i1], pts[i1 + 1], f1));
  }
  return out;
}

export const smoothstep = (t: number) => {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
};

/**
 * Waypoint position at simulated time `t`.
 * If `activeMoveTs` matches an event on `wp`, `morphProgress` (0..1) morphs
 * smoothly from the previous waypoint coordinate to the new coordinate.
 */
export function wpPositionAt(
  wp: WaypointNode,
  t: number,
  activeMoveTs?: number | null,
  morphProgress = 1,
): LatLng {
  const es = wp.events;
  if (!es || !es.length) return wp.latlng;
  let idx = 0;
  for (let i = 0; i < es.length; i++) {
    const d = parseDate(es[i].date);
    if (d === null || d <= t) idx = i;
    else break;
  }
  if (idx > 0 && activeMoveTs != null && morphProgress < 1) {
    const d = parseDate(es[idx].date);
    if (d !== null && d === activeMoveTs) {
      return lerpLL(es[idx - 1].latlng, es[idx].latlng, smoothstep(morphProgress));
    }
  }
  return es[idx].latlng;
}

export function nodePos(n: LineNode, state: AppState, t?: number): LatLng | null {
  if (n.type === 'station') {
    const st = state.stations[n.id];
    if (!st) return null;
    return t === undefined ? st.latlng : stationPositionAt(st, t);
  }
  return t === undefined ? n.latlng : wpPositionAt(n, t);
}

/** Drawn path for a line in the editor (all nodes, smoothed, optionally closed). */
export function linePath(line: Line, state: AppState, t?: number): LatLng[] {
  const pts: LatLng[] = [];
  line.nodes.forEach((n) => {
    const p = nodePos(n, state, t);
    if (p) pts.push(p);
  });
  if (pts.length < 2) return pts;
  const closed = line.circular && pts.length > 2;
  return line.smooth ? catmullRom(pts, closed, 16) : closed ? [...pts, pts[0]] : pts;
}

type Opening = number | null;

interface ServiceSchedule {
  lines: Map<string, Opening>;
  stations: Map<string, Opening>;
  /** natural start = latest of line opening, station opening and per-stop date */
  naturalStops: Map<string, Map<string, Opening>>;
  /** effective start: additional lines can be held back by the station's transfer opening date */
  stops: Map<string, Map<string, Opening>>;
  interchanges: Map<string, Opening>;
}

const latestOpening = (...dates: Opening[]): Opening => {
  const valid = dates.filter((date): date is number => date !== null);
  return valid.length ? Math.max(...valid) : null;
};

const firstService = (memberships?: Map<string, Opening>): Opening => {
  const dates = Array.from(memberships?.values() ?? []);
  return dates.length && dates.every((date): date is number => date !== null) ? Math.min(...dates) : null;
};

const byOpening = (a: Opening, b: Opening): number =>
  a === b ? 0 : a === null ? -1 : b === null ? 1 : a - b;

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
    const dated = localDates.filter((date): date is number => date !== null);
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
      effective.set(
        lineId,
        transferTs === null || start === first ? start : latestOpening(start, transferTs),
      );
    }
    stops.set(id, effective);
  }
  const schedule = { lines, stations, naturalStops, stops, interchanges };
  // The editor replaces project state instead of mutating it between frames.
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

export function interchangeStartedAt(sid: string, state: AppState, time: number): boolean {
  const start = scheduleFor(state).interchanges.get(sid);
  return start !== undefined && (start === null || start <= time);
}

/** When a line would start serving a station from the dates alone (no transfer delay). */
export function stopNaturalStart(lineId: string, sid: string, state: AppState): Opening {
  return scheduleFor(state).naturalStops.get(sid)?.get(lineId) ?? null;
}

/** When a line actually starts serving a station (after any transfer delay). */
export function stopEffectiveStart(lineId: string, sid: string, state: AppState): Opening {
  return scheduleFor(state).stops.get(sid)?.get(lineId) ?? null;
}

/** When the station becomes an interchange, taking its transfer opening date into account. */
export function interchangeEffectiveDate(sid: string, state: AppState): Opening {
  return scheduleFor(state).interchanges.get(sid) ?? null;
}

/** When the station would become an interchange from the line dates alone. */
export function interchangeNaturalDate(sid: string, state: AppState): Opening {
  const natural = scheduleFor(state).naturalStops.get(sid);
  if (!natural || natural.size < 2) return null;
  return [...natural.values()].sort(byOpening)[1];
}

export function linesOfStation(state: AppState, sid: string, time?: number): string[] {
  const entries = scheduleFor(state).stops.get(sid);
  return entries ? Array.from(entries).filter(([, date]) => time === undefined || date === null || date <= time)
    .map(([id]) => id) : [];
}

export function lineEffectiveDate(line: Line, state: AppState): Opening {
  return scheduleFor(state).lines.get(line.id) ?? null;
}

export function transferEffectiveDate(transfer: Transfer, state: AppState): Opening {
  const { stations, stops } = scheduleFor(state);
  return latestOpening(parseDate(transfer.openDate), stations.get(transfer.a) ?? null, stations.get(transfer.b) ?? null,
    firstService(stops.get(transfer.a)), firstService(stops.get(transfer.b)));
}

export function transferStartedAt(transfer: Transfer, state: AppState, time: number): boolean {
  const opening = transferEffectiveDate(transfer, state);
  return (opening === null || opening <= time) && stationVisibleAt(transfer.a, state, time) &&
    stationVisibleAt(transfer.b, state, time);
}

export function readClosurePeriod(
  dates: ClosureDates,
): { start: number; end: number | null; vanish: number | null } | null {
  const start = parseDate(dates.closeDate);
  const end = parseDate(dates.reopenDate);
  if (start === null || (dates.reopenDate && (end === null || end <= start))) return null;
  const delay = normalizeDisappearDelay(dates.disappearAfterMonths);
  const vanish =
    end === null && dates.closeDate && delay !== null
      ? parseDate(stepIsoDate(dates.closeDate, delay))
      : null;
  return { start, end, vanish };
}

export function closureActiveAt(dates: ClosureDates, time: number): boolean {
  const period = readClosurePeriod(dates);
  return period !== null && time >= period.start && (period.end === null || time < period.end);
}

/**
 * Remaining opacity (0..1) of the grey closed trace for an active closure at `time`.
 * Returns 1 when permanent trace is kept forever or before the fade window,
 * smoothly fades 1 -> 0 right before `vanish`, and returns 0 at `time >= vanish`.
 */
export function closureTraceOpacity(dates: ClosureDates, time: number): number {
  const period = readClosurePeriod(dates);
  if (!period || time < period.start) return 1;
  if (period.end !== null || period.vanish === null) return 1;
  if (time >= period.vanish) return 0;
  const fadeSpan = Math.max(DAY, Math.min(20 * DAY, (period.vanish - period.start) * 0.16));
  if (time <= period.vanish - fadeSpan) return 1;
  return Math.max(0, Math.min(1, (period.vanish - time) / fadeSpan));
}

export function closureVanishedAt(dates: ClosureDates, time: number): boolean {
  const period = readClosurePeriod(dates);
  return period !== null && period.end === null && period.vanish !== null && time >= period.vanish;
}

export function maxClosureVanishDate(state: AppState): number | null {
  let max: number | null = null;
  const check = (dates: ClosureDates) => {
    const p = readClosurePeriod(dates);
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

export function stationClosureScope(station: Station): StationClosureScope {
  // The historical method is kept as the fallback for projects saved without an explicit scope:
  // an undated station is "station only"; a dated station closes its adjacent tracks too.
  return station.closeScope ?? (station.closeDate ? 'adjacent' : 'station');
}

export const segmentKey = (lineId: string, fromStationId: string, toStationId: string) =>
  `${lineId}:${fromStationId}:${toStationId}`;

export function sameClosureSegment(
  a: ClosureSegment,
  b: ClosureSegment,
  circular = false,
): boolean {
  if (a.lineId !== b.lineId) return false;
  if (a.fromStationId === b.fromStationId && a.toStationId === b.toStationId) return true;
  return !circular && a.fromStationId === b.toStationId && a.toStationId === b.fromStationId;
}

export interface DrawableSegment extends ClosureSegment {
  key: string;
  pts: LatLng[];
}

/** Elementary station-to-station curves of `line` (matching `linePath` exactly). */
export function lineElementarySegments(line: Line, state: AppState): DrawableSegment[] {
  const validNodes = line.nodes.filter(
    (n) => n.type === 'waypoint' || Boolean(state.stations[n.id]),
  );
  const stIdx: number[] = [];
  validNodes.forEach((n, idx) => {
    if (n.type === 'station') stIdx.push(idx);
  });
  if (stIdx.length < 2) return [];

  const nodePts = validNodes.map((n) =>
    n.type === 'station' ? state.stations[n.id].latlng : n.latlng,
  );
  const closed = Boolean(line.circular && stIdx.length >= 3);
  const stepMul = line.smooth ? 16 : 1;
  const fullPath = line.smooth
    ? catmullRom(nodePts, closed, 16)
    : closed
      ? [...nodePts, nodePts[0]]
      : nodePts;

  const out: DrawableSegment[] = [];
  for (let i = 0; i < stIdx.length - 1; i++) {
    const aIdx = stIdx[i];
    const bIdx = stIdx[i + 1];
    const fromStationId = (validNodes[aIdx] as StationStop).id;
    const toStationId = (validNodes[bIdx] as StationStop).id;
    const pts = fullPath.slice(aIdx * stepMul, bIdx * stepMul + 1);
    if (pts.length >= 2) {
      out.push({
        key: segmentKey(line.id, fromStationId, toStationId),
        lineId: line.id,
        fromStationId,
        toStationId,
        pts,
      });
    }
  }
  if (closed) {
    const aIdx = stIdx[stIdx.length - 1];
    const bIdx = stIdx[0];
    const fromStationId = (validNodes[aIdx] as StationStop).id;
    const toStationId = (validNodes[bIdx] as StationStop).id;
    const tail = fullPath.slice(aIdx * stepMul, nodePts.length * stepMul + 1);
    const head = bIdx > 0 ? fullPath.slice(1, bIdx * stepMul + 1) : [];
    const pts = [...tail, ...head];
    if (pts.length >= 2) {
      out.push({
        key: segmentKey(line.id, fromStationId, toStationId),
        lineId: line.id,
        fromStationId,
        toStationId,
        pts,
      });
    }
  }
  return out;
}

/** Expand a multi-station span `fromStationId -> toStationId` into elementary station pairs. */
export function expandSectionToElementarySegments(
  line: Line,
  section: Pick<SectionClosure, 'fromStationId' | 'toStationId'>,
  stations: Record<string, Station>,
): ClosureSegment[] {
  const stIds = line.nodes
    .filter((n): n is StationStop => n.type === 'station' && Boolean(stations[n.id]))
    .map((n) => n.id);
  const from = stIds.indexOf(section.fromStationId);
  const to = stIds.indexOf(section.toStationId);
  if (from < 0 || to < 0 || from === to) return [];

  const out: ClosureSegment[] = [];
  const closed = Boolean(line.circular && stIds.length >= 3);
  if (closed && from > to) {
    for (let i = from; i < stIds.length; i++) {
      out.push({
        lineId: line.id,
        fromStationId: stIds[i],
        toStationId: stIds[(i + 1) % stIds.length],
      });
    }
    for (let i = 0; i < to; i++) {
      out.push({ lineId: line.id, fromStationId: stIds[i], toStationId: stIds[i + 1] });
    }
    return out;
  }
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  for (let i = lo; i < hi; i++) {
    out.push({ lineId: line.id, fromStationId: stIds[i], toStationId: stIds[i + 1] });
  }
  return out;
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

/**
 * For a closed station at `simT`, returns its grey trace opacity (0..1).
 * 0 means the permanently closed station has completely vanished from the map.
 */
export function stationClosureOpacity(sid: string, state: AppState, simT: number): number {
  const st = state.stations[sid];
  if (!st) return 0;
  const opacities: number[] = [];
  if (closureActiveAt(st, simT)) {
    opacities.push(closureTraceOpacity(st, simT));
  }
  for (const cl of Object.values(state.closures ?? {})) {
    if (closureActiveAt(cl, simT) && cl.stationIds.includes(sid)) {
      opacities.push(closureTraceOpacity(cl, simT));
    }
  }
  const lineIds = linesOfStation(state, sid, simT);
  if (lineIds.length > 0 && lineIds.every((id) => closureActiveAt(state.lines[id], simT))) {
    opacities.push(Math.max(...lineIds.map((id) => closureTraceOpacity(state.lines[id], simT))));
  }
  return opacities.length ? Math.max(...opacities) : 1;
}

export function stationVanishedAt(sid: string, state: AppState, simT: number): boolean {
  return stationClosedAt(sid, state, simT) && stationClosureOpacity(sid, state, simT) <= 0;
}

export function nodesInSection(
  line: Line,
  section: Pick<SectionClosure, 'fromStationId' | 'toStationId'>,
): LineNode[] {
  const from = line.nodes.findIndex((node) => node.type === 'station' && node.id === section.fromStationId);
  const to = line.nodes.findIndex((node) => node.type === 'station' && node.id === section.toStationId);
  if (from < 0 || to < 0 || from === to) return [];
  if (line.circular && from > to && line.nodes.filter((node) => node.type === 'station').length >= 3) {
    return [...line.nodes.slice(from), ...line.nodes.slice(0, to + 1)];
  }
  return line.nodes.slice(Math.min(from, to), Math.max(from, to) + 1);
}

function linkIndicesBetween(
  stIds: string[],
  closedLoop: boolean,
  fromId: string,
  toId: string,
): number[] {
  const from = stIds.indexOf(fromId);
  const to = stIds.indexOf(toId);
  if (from < 0 || to < 0 || from === to) return [];
  const out: number[] = [];
  if (closedLoop && from > to) {
    for (let i = from; i < stIds.length; i++) out.push(i);
    for (let i = 0; i < to; i++) out.push(i);
    return out;
  }
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  for (let i = lo; i < hi; i++) out.push(i);
  return out;
}

export function lineClosureState(line: Line, state: AppState, time: number) {
  const wholeLine = closureActiveAt(line, time);
  const wholeLineOpacity = wholeLine ? closureTraceOpacity(line, time) : 1;
  const stIds = line.nodes
    .filter((n): n is StationStop => n.type === 'station' && Boolean(state.stations[n.id]))
    .map((n) => n.id);
  const closedLoop = Boolean(line.circular && stIds.length >= 3);
  const linkOpacity = new Map<number, number>();

  const markLink = (idx: number, opacity: number) => {
    const prev = linkOpacity.get(idx);
    if (prev === undefined || opacity > prev) linkOpacity.set(idx, opacity);
  };

  // Legacy adjacent-scope station closures
  for (let i = 0; i < stIds.length; i++) {
    const st = state.stations[stIds[i]];
    if (st && stationClosureScope(st) === 'adjacent' && closureActiveAt(st, time)) {
      const op = closureTraceOpacity(st, time);
      if (i > 0) markLink(i - 1, op);
      else if (closedLoop) markLink(stIds.length - 1, op);
      if (i < stIds.length - 1) markLink(i, op);
      else if (closedLoop) markLink(stIds.length - 1, op);
    }
  }

  // Legacy per-line sectionClosures
  for (const section of line.sectionClosures ?? []) {
    if (!closureActiveAt(section, time)) continue;
    const op = closureTraceOpacity(section, time);
    for (const idx of linkIndicesBetween(stIds, closedLoop, section.fromStationId, section.toStationId)) {
      markLink(idx, op);
    }
  }

  // Interactive network closures
  for (const cl of Object.values(state.closures ?? {})) {
    if (!closureActiveAt(cl, time)) continue;
    const op = closureTraceOpacity(cl, time);
    for (const seg of cl.segments) {
      if (seg.lineId !== line.id) continue;
      for (const idx of linkIndicesBetween(stIds, closedLoop, seg.fromStationId, seg.toStationId)) {
        markLink(idx, op);
      }
    }
  }

  const trackClosed = (from: string, to: string): boolean => {
    if (wholeLine) return true;
    if (!linkOpacity.size) return false;
    const links = linkIndicesBetween(stIds, closedLoop, from, to);
    return links.some((idx) => linkOpacity.has(idx));
  };

  /** Grey trace opacity (0..1) for a closed track; 0 means vanished completely. */
  const trackClosureOpacity = (from: string, to: string): number => {
    const ops: number[] = [];
    if (wholeLine) ops.push(wholeLineOpacity);
    if (linkOpacity.size) {
      const links = linkIndicesBetween(stIds, closedLoop, from, to);
      for (const idx of links) {
        const op = linkOpacity.get(idx);
        if (op !== undefined) ops.push(op);
      }
    }
    return ops.length ? Math.max(...ops) : 1;
  };

  return {
    wholeLine,
    wholeLineVanished: wholeLine && wholeLineOpacity <= 0,
    trackClosed,
    trackClosureOpacity,
    trackVanished: (from: string, to: string) =>
      trackClosed(from, to) && trackClosureOpacity(from, to) <= 0,
  };
}

function centroid(pts: LatLng[]): LatLng {
  let la = 0, ln = 0;
  pts.forEach((p) => { la += p[0]; ln += p[1]; });
  return [la / pts.length, ln / pts.length];
}

export function summarizeNetworkClosure(
  cl: NetworkClosure,
  state: AppState,
  time?: number,
): {
  title: string;
  detail: string;
  color: string;
  lineId?: string;
  stationId?: string;
  points: LatLng[];
  highlightPts: LatLng[];
} {
  const stationIds = Array.from(new Set(cl.stationIds.filter((id) => Boolean(state.stations[id]))));
  const segments = cl.segments.filter(
    (s) =>
      Boolean(state.lines[s.lineId]) &&
      Boolean(state.stations[s.fromStationId]) &&
      Boolean(state.stations[s.toStationId]),
  );
  const nameOf = (id: string) => stationNameAt(state.stations[id], time);

  const lineIdSet = new Set<string>(segments.map((s) => s.lineId));
  if (!lineIdSet.size) {
    stationIds.forEach((sid) => {
      linesOfStation(state, sid, time).forEach((lid) => lineIdSet.add(lid));
    });
  }
  const involvedLines = [...lineIdSet].map((id) => state.lines[id]).filter(Boolean);
  const color = involvedLines[0]?.bg ?? '#8a8f98';
  const lineNames = involvedLines
    .slice(0, 2)
    .map((l) => lineIdentityAt(l, time).displayName)
    .join(' / ');

  let title = cl.title?.trim() || '';
  let detail = '';

  if (!title) {
    if (stationIds.length === 1 && segments.length === 0) {
      title = nameOf(stationIds[0]);
      detail = lineNames ? `${lineNames} · Station only` : 'Station only';
    } else if (stationIds.length > 1 && segments.length === 0) {
      title =
        stationIds.length === 2
          ? `${nameOf(stationIds[0])}, ${nameOf(stationIds[1])}`
          : `${nameOf(stationIds[0])} + ${stationIds.length - 1} stations`;
      detail = lineNames ? `${lineNames} · ${stationIds.length} stations` : `${stationIds.length} stations`;
    } else if (segments.length === 1 && stationIds.length === 0) {
      title = `${nameOf(segments[0].fromStationId)} – ${nameOf(segments[0].toStationId)}`;
      detail = lineNames ? `${lineNames} · Track section` : 'Track section';
    } else if (
      segments.length === 1 &&
      stationIds.length === 1 &&
      (stationIds[0] === segments[0].fromStationId || stationIds[0] === segments[0].toStationId)
    ) {
      title = nameOf(stationIds[0]);
      detail = `${lineNames ? lineNames + ' · ' : ''}Station & track (${nameOf(segments[0].fromStationId)} – ${nameOf(segments[0].toStationId)})`;
    } else if (segments.length > 0 && new Set(segments.map((s) => s.lineId)).size === 1) {
      // Check if segments form a single contiguous chain start -> end
      const outNext = new Map<string, string>();
      const inPrev = new Map<string, string>();
      segments.forEach((s) => {
        outNext.set(s.fromStationId, s.toStationId);
        inPrev.set(s.toStationId, s.fromStationId);
      });
      const starts = segments.map((s) => s.fromStationId).filter((id) => !inPrev.has(id));
      const ends = segments.map((s) => s.toStationId).filter((id) => !outNext.has(id));
      if (starts.length === 1 && ends.length === 1) {
        title = `${nameOf(starts[0])} – ${nameOf(ends[0])}`;
      } else {
        title = `${segments.length} track sections`;
      }
      const parts = [`${segments.length} track${segments.length === 1 ? '' : 's'}`];
      if (stationIds.length) {
        parts.push(`${stationIds.length} station${stationIds.length === 1 ? '' : 's'}`);
      }
      detail = lineNames ? `${lineNames} · ${parts.join(', ')}` : parts.join(', ');
    } else {
      const parts: string[] = [];
      if (stationIds.length) parts.push(`${stationIds.length} station${stationIds.length === 1 ? '' : 's'}`);
      if (segments.length) parts.push(`${segments.length} section${segments.length === 1 ? '' : 's'}`);
      title = parts.join(' & ') || 'Closure';
      detail = lineNames || 'Network closure';
    }
  } else {
    const parts: string[] = [];
    if (stationIds.length) parts.push(`${stationIds.length} station${stationIds.length === 1 ? '' : 's'}`);
    if (segments.length) parts.push(`${segments.length} track${segments.length === 1 ? '' : 's'}`);
    detail = [lineNames, parts.join(', ')].filter(Boolean).join(' · ');
  }

  const points: LatLng[] = [];
  const positionOf = (sid: string): LatLng | null => {
    const st = state.stations[sid];
    if (!st) return null;
    return time === undefined ? st.latlng : stationPositionAt(st, time);
  };
  stationIds.forEach((sid) => {
    const p = positionOf(sid);
    if (p) points.push(p);
  });
  segments.forEach((seg) => {
    const line = state.lines[seg.lineId];
    if (!line) return;
    const nodes = nodesInSection(line, seg);
    nodes.forEach((n) => {
      const p = nodePos(n, state, time);
      if (p) points.push(p);
    });
  });

  const highlightStationSet = new Set<string>(stationIds);
  if (!highlightStationSet.size) {
    segments.forEach((seg) => {
      highlightStationSet.add(seg.fromStationId);
      highlightStationSet.add(seg.toStationId);
    });
  }
  const highlightPts = [...highlightStationSet]
    .map((id) => positionOf(id))
    .filter((p): p is LatLng => p !== null);

  return {
    title,
    detail,
    color,
    lineId: involvedLines[0]?.id,
    stationId: stationIds.length === 1 && segments.length === 0 ? stationIds[0] : undefined,
    points,
    highlightPts,
  };
}

function appendClosureEvents(
  events: MapEvent[],
  dates: ClosureDates,
  targetAt: (time: number) => {
    id: string;
    title: string;
    detail: string;
    color: string;
    lineId?: string;
    stationId?: string;
    points: LatLng[];
    highlightPts?: LatLng[];
  },
  stillClosedAt?: (time: number) => boolean,
) {
  const period = readClosurePeriod(dates);
  if (!period || !dates.closeDate) return;
  const vanishSuffix =
    period.end === null && dates.disappearAfterMonths
      ? ` · vanishes after ${formatDisappearDelay(dates.disappearAfterMonths)}`
      : '';
  const append = (kind: 'close' | 'reopen', date: string, ts: number) => {
    const target = targetAt(ts);
    if (!target.points.length) return;
    const stillClosed = kind === 'reopen' && stillClosedAt?.(ts);
    const detail = stillClosed
      ? `${target.detail} | Another closure remains`
      : kind === 'close'
        ? `${target.detail}${vanishSuffix}`
        : target.detail;
    events.push({
      id: `ev_${kind}_${target.id}`,
      title: stillClosed
        ? `${target.title}: closure ended`
        : `${target.title} ${kind === 'close' ? 'closed' : 'reopened'}`,
      detail,
      kind,
      date,
      ts,
      latlng: centroid(target.points),
      focusPoints: target.points.length > 1 ? target.points : undefined,
      highlightPts: target.highlightPts,
      lineId: target.lineId,
      stationId: target.stationId,
      color: kind === 'close' || stillClosed ? '#8a8f98' : target.color,
    });
  };
  append('close', dates.closeDate, period.start);
  if (dates.reopenDate && period.end !== null) append('reopen', dates.reopenDate, period.end);
}

/** Derive service changes, renames, closures, reopenings and waypoint moves from the project. */
export function deriveEvents(state: AppState): MapEvent[] {
  const evs: MapEvent[] = [];

  Object.values(state.lines).forEach((l) => {
    const d = lineEffectiveDate(l, state);
    if (d !== null) {
      const starts = l.nodes.flatMap((n, i) => n.type === 'station' && stopStartedAt(l.id, n.id, state, d) ? [i] : []);
      const stationsTellTheStory = starts.some((i) => parseDate(state.stations[l.nodes[i].id]?.openDate) === d);
      if (starts.length && !stationsTellTheStory) {
        const route = l.nodes.slice(starts[0], starts[starts.length - 1] + 1);
        const pts = route.map((n) => nodePos(n, state, d)).filter((p): p is LatLng => p !== null);
        const stPts = route
          .filter((n): n is StationStop => n.type === 'station')
          .map((n) => state.stations[n.id]?.latlng)
          .filter((p): p is LatLng => Boolean(p));
        const openId = lineIdentityAt(l, d);
        evs.push({
          id: 'ev_line_' + l.id,
          date: isoDate(d),
          ts: d,
          kind: 'line',
          title: `Line ${openId.label} opens`,
          detail: openId.displayName,
          latlng: centroid(pts),
          focusPoints: pts,
          highlightPts: stPts,
          lineId: l.id,
          color: l.bg,
        });
      }
    }
    const pointsAt = (nodes: LineNode[], time: number) =>
      nodes.map((n) => nodePos(n, state, time)).filter((p): p is LatLng => p !== null);
    const stationPtsOf = (nodes: LineNode[]) =>
      nodes
        .filter((n): n is StationStop => n.type === 'station')
        .map((n) => state.stations[n.id]?.latlng)
        .filter((p): p is LatLng => Boolean(p));

    // Line renamings
    const lineRenames = validLineRenames(l);
    let prevLabel = l.label;
    let prevTitle = l.title;
    for (const r of lineRenames) {
      const nextLabel = r.label ?? prevLabel;
      const nextTitle = r.title || prevTitle;
      const prevDisplay = prevTitle || `Line ${prevLabel}`;
      const nextDisplay = nextTitle || `Line ${nextLabel}`;
      if (nextTitle !== prevTitle || nextLabel !== prevLabel) {
        if (d === null || r.ts > d) {
          const startedIdx = l.nodes.flatMap((n, i) =>
            n.type === 'station' && stopStartedAt(l.id, n.id, state, r.ts) ? [i] : [],
          );
          const activeNodes =
            startedIdx.length >= 2
              ? l.nodes.slice(startedIdx[0], startedIdx[startedIdx.length - 1] + 1)
              : l.nodes;
          const pts = pointsAt(activeNodes, r.ts);
          const stPts = stationPtsOf(activeNodes);
          if (pts.length) {
            const eventTitle =
              nextDisplay !== prevDisplay
                ? `${prevDisplay} → ${nextDisplay}`
                : `${nextDisplay} (${prevLabel} → ${nextLabel})`;
            const badgeNote =
              nextLabel !== prevLabel && nextDisplay !== prevDisplay
                ? `Badge ${prevLabel} → ${nextLabel} | Line renamed`
                : 'Line renamed';
            evs.push({
              id: `ev_linerename_${l.id}_${r.id}`,
              date: r.date,
              ts: r.ts,
              kind: 'rename',
              title: eventTitle,
              detail: badgeNote,
              latlng: centroid(pts),
              focusPoints: pts.length > 1 ? pts : undefined,
              highlightPts: stPts,
              lineId: l.id,
              color: l.bg,
            });
          }
        }
        prevLabel = nextLabel;
        prevTitle = nextTitle;
      }
    }

    appendClosureEvents(evs, l, (time) => ({
      id: `line_${l.id}`,
      title: lineIdentityAt(l, time).displayName,
      detail: 'Entire line',
      lineId: l.id,
      color: l.bg,
      points: pointsAt(l.nodes, time),
      highlightPts: stationPtsOf(l.nodes),
    }));

    for (const section of l.sectionClosures ?? []) {
      const from = state.stations[section.fromStationId];
      const to = state.stations[section.toStationId];
      if (!from || !to) continue;
      const nodes = nodesInSection(l, section);
      const stops = nodes.filter((node) => node.type === 'station');
      appendClosureEvents(
        evs,
        section,
        (time) => ({
          id: `section_${l.id}_${section.id}`,
          title: `${stationNameAt(from, time)} to ${stationNameAt(to, time)}`,
          detail: `${lineIdentityAt(l, time).displayName} | Track section`,
          lineId: l.id,
          color: l.bg,
          points: pointsAt(nodes, time),
          highlightPts: [from.latlng, to.latlng],
        }),
        (time) => {
          const status = lineClosureState(l, state, time);
          return stops.some((stop, i) => i > 0 && status.trackClosed(stops[i - 1].id, stop.id));
        },
      );
    }

    l.nodes.forEach((n) => {
      if (n.type !== 'waypoint' || !Array.isArray(n.events)) return;
      n.events.forEach((e, i) => {
        const dWp = parseDate(e.date);
        if (dWp !== null && i > 0) {
          evs.push({
            id: `ev_${n.id}_${i}`,
            date: e.date as string,
            ts: dWp,
            kind: 'wpmove',
            title: 'Alignment update',
            detail: `${lineIdentityAt(l, dWp).displayName} route adjusted`,
            latlng: e.latlng,
            highlightPts: [],
            lineId: l.id,
            waypointId: n.id,
            wpEventIndex: i,
            color: l.bg,
          });
        }
      });
    });
  });

  // Interactive network closures
  for (const cl of Object.values(state.closures ?? {})) {
    appendClosureEvents(
      evs,
      cl,
      (time) => {
        const sum = summarizeNetworkClosure(cl, state, time);
        return {
          id: `closure_${cl.id}`,
          title: sum.title,
          detail: sum.detail,
          color: sum.color,
          lineId: sum.lineId,
          stationId: sum.stationId,
          points: sum.points,
          highlightPts: sum.highlightPts,
        };
      },
      (time) => {
        if (cl.stationIds.some((sid) => stationClosedAt(sid, state, time))) return true;
        return cl.segments.some((seg) => {
          const line = state.lines[seg.lineId];
          return line ? lineClosureState(line, state, time).trackClosed(seg.fromStationId, seg.toStationId) : false;
        });
      },
    );
  }

  Object.values(state.stations).forEach((st) => {
    const lids = linesOfStation(state, st.id);
    const firstLine = lids.length ? state.lines[lids[0]] : undefined;
    const color = firstLine?.bg ?? '#888';
    appendClosureEvents(
      evs,
      st,
      (time) => {
        const pos = stationPositionAt(st, time);
        return {
          id: `station_${st.id}`,
          title: stationNameAt(st, time),
          detail: stationClosureScope(st) === 'adjacent' ? 'Station and adjacent tracks' : 'Station only',
          stationId: st.id,
          lineId: firstLine?.id,
          color,
          points: [pos],
          highlightPts: [pos],
        };
      },
      (time) => stationClosedAt(st.id, state, time),
    );

    const d = parseDate(st.openDate);
    if (d !== null) {
      const ready = linesOfStation(state, st.id, d).map((id) => state.lines[id]);
      const lineDetail = ready.map((l) => lineIdentityAt(l, d).displayName).join(' / ');
      evs.push({
        id: 'ev_st_' + st.id,
        date: isoDate(d),
        ts: d,
        kind: 'station',
        title: stationNameAt(st, d),
        detail: lineDetail ? `${lineDetail} | Station opened` : 'Station opened',
        latlng: stationPositionAt(st, d),
        highlightPts: [stationPositionAt(st, d)],
        lineId: ready[0]?.id,
        stationId: st.id,
        color: ready[0]?.bg ?? '#888',
      });
    }

    // Station renamings
    const effOpen = stationEffectiveDate(st.id, state);
    const renames = validStationRenames(st);
    let prevName = st.name;
    for (const r of renames) {
      if (r.name !== prevName) {
        if (effOpen === null || r.ts > effOpen) {
          const ready = linesOfStation(state, st.id, r.ts)
            .map((id) => state.lines[id])
            .filter(Boolean);
          const lineDetail = ready.map((l) => lineIdentityAt(l, r.ts).displayName).join(' / ');
          evs.push({
            id: `ev_rename_${st.id}_${r.id}`,
            date: r.date,
            ts: r.ts,
            kind: 'rename',
            title: `${prevName} → ${r.name}`,
            detail: lineDetail ? `${lineDetail} | Station renamed` : 'Station renamed',
            latlng: stationPositionAt(st, r.ts),
            highlightPts: [stationPositionAt(st, r.ts)],
            stationId: st.id,
            lineId: ready[0]?.id ?? firstLine?.id,
            color: ready[0]?.bg ?? color,
          });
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
      if (from[0] === to[0] && from[1] === to[1]) continue;
      if (effOpen !== null && moveTs <= effOpen) continue;
      const ready = linesOfStation(state, st.id, moveTs)
        .map((id) => state.lines[id])
        .filter(Boolean);
      const lineDetail = ready.map((l) => lineIdentityAt(l, moveTs).displayName).join(' / ');
      evs.push({
        id: `ev_move_${st.id}_${positions[i].id}`,
        date: positions[i].date as string,
        ts: moveTs,
        kind: 'relocate',
        title: `${stationNameAt(st, moveTs)}: relocated`,
        detail: lineDetail ? `${lineDetail} | Station relocated` : 'Station relocated',
        latlng: to,
        focusPoints: [from, to],
        highlightPts: [to],
        stationId: st.id,
        lineId: ready[0]?.id ?? firstLine?.id,
        color: ready[0]?.bg ?? color,
      });
    }

    const entries = Array.from(scheduleFor(state).stops.get(st.id) ?? []);
    const interchange = scheduleFor(state).interchanges.get(st.id);
    if (interchange !== undefined && interchange !== null && interchange !== d) {
      const ready = linesOfStation(state, st.id, interchange).map((id) => state.lines[id]);
      const newLine = ready.find((line) => !stopStartedAt(line.id, st.id, state, interchange - 1));
      evs.push({
        id: `ev_interchange_${st.id}`,
        date: isoDate(interchange),
        ts: interchange,
        kind: 'transfer',
        title: `${stationNameAt(st, interchange)}: transfer opens`,
        detail: ready.map((line) => lineIdentityAt(line, interchange).displayName).join(' / '),
        latlng: stationPositionAt(st, interchange),
        highlightPts: [stationPositionAt(st, interchange)],
        stationId: st.id,
        lineId: newLine?.id,
        color: newLine?.bg ?? color,
      });
    }

    const dates = new Set(entries.map(([, date]) => date));
    for (const time of dates) {
      if (time === null || time === d || time === interchange) continue;
      const newLines = entries.filter(([, date]) => date === time).map(([id]) => state.lines[id]);
      const addedStop = newLines.some((line) => lineEffectiveDate(line, state) !== time);
      if (!addedStop) continue;
      evs.push({
        id: `ev_stop_${st.id}_${time}`,
        date: isoDate(time),
        ts: time,
        kind: 'station',
        title: `${stationNameAt(st, time)}: service begins`,
        detail: newLines.map((line) => lineIdentityAt(line, time).displayName).join(' / '),
        latlng: stationPositionAt(st, time),
        highlightPts: [stationPositionAt(st, time)],
        stationId: st.id,
        lineId: newLines[0].id,
        color: newLines[0].bg,
      });
    }
  });

  for (const transfer of Object.values(state.transfers ?? {})) {
    const a = state.stations[transfer.a];
    const b = state.stations[transfer.b];
    const time = transferEffectiveDate(transfer, state);
    if (!a || !b || time === null) continue;
    evs.push({
      id: `ev_transfer_${transfer.id}`,
      date: isoDate(time),
      ts: time,
      kind: 'transfer',
      title: `${stationNameAt(a, time)} to ${stationNameAt(b, time)}`,
      detail: 'Transfer passage opens',
      latlng: centroid([stationPositionAt(a, time), stationPositionAt(b, time)]),
      focusPoints: [stationPositionAt(a, time), stationPositionAt(b, time)],
      highlightPts: [stationPositionAt(a, time), stationPositionAt(b, time)],
      color: '#465764',
    });
  }

  evs.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
  return evs;
}

export function timeRange(evs: MapEvent[]): [number, number] | null {
  if (!evs.length) return null;
  return [evs[0].ts - 10 * DAY, evs[evs.length - 1].ts + 20 * DAY];
}

export function countWaypointMoves(state: AppState): number {
  let n = 0;
  Object.values(state.lines).forEach((l) =>
    l.nodes.forEach((nd) => {
      if (nd.type === 'waypoint' && Array.isArray(nd.events)) {
        n += Math.max(0, nd.events.length - 1);
      }
    }),
  );
  return n;
}

// ---------- Web Mercator projection for the canvas renderer ----------

export const worldSize = (zoom: number) => 256 * Math.pow(2, zoom);

export function projectLL(ll: LatLng, zoom: number): { x: number; y: number } {
  const s = worldSize(zoom);
  const lat = Math.max(-85.05112878, Math.min(85.05112878, ll[0]));
  const sn = Math.sin((lat * Math.PI) / 180);
  return {
    x: ((ll[1] + 180) / 360) * s,
    y: (0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI)) * s,
  };
}

export function unprojectLL(pt: { x: number; y: number }, zoom: number): LatLng {
  const s = worldSize(zoom);
  const lng = (pt.x / s) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * pt.y) / s;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return wrapLatLng([lat, lng]);
}

export interface Bounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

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
  if (minLat > maxLat) return null;
  return { minLat, maxLat, minLng, maxLng };
}

export function boundsCenter(b: Bounds): LatLng {
  return [(b.minLat + b.maxLat) / 2, (b.minLng + b.maxLng) / 2];
}

/** Zoom level that fits `b` into w×h px (with padding on each side). */
export function fitZoom(b: Bounds, w: number, h: number, pad = 90): number {
  const z0 = 10;
  const nw = projectLL([b.maxLat, b.minLng], z0);
  const se = projectLL([b.minLat, b.maxLng], z0);
  const spanX = Math.abs(se.x - nw.x);
  const spanY = Math.abs(se.y - nw.y);
  if (spanX < 1e-5 && spanY < 1e-5) return 14;
  const availW = Math.max(80, w - pad * 2);
  const availH = Math.max(80, h - pad * 2);
  const rx = spanX > 1e-5 ? availW / spanX : Infinity;
  const ry = spanY > 1e-5 ? availH / spanY : Infinity;
  const ratio = Math.min(rx, ry);
  if (!Number.isFinite(ratio) || ratio <= 0) return 14;
  const z = z0 + Math.log2(ratio);
  return Math.max(1.5, Math.min(17.2, z));
}

export function allPoints(state: AppState): LatLng[] {
  const pts: LatLng[] = [];
  Object.values(state.stations).forEach((s) => {
    if (Array.isArray(s.latlng) && Number.isFinite(s.latlng[0]) && Number.isFinite(s.latlng[1])) {
      pts.push(s.latlng);
    }
    if (Array.isArray(s.moves)) {
      s.moves.forEach((m) => {
        if (m && Array.isArray(m.latlng)) pts.push(m.latlng);
      });
    }
  });
  Object.values(state.lines).forEach((l) =>
    l.nodes.forEach((n) => {
      if (n.type === 'waypoint') {
        if (n.events?.length) n.events.forEach((ev) => pts.push(ev.latlng));
        else pts.push(n.latlng);
      }
    }),
  );
  return pts;
}
