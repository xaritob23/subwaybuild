import type {
  AppState, ClosureDates, ClosureSegment, DisappearDelayMonths, LatLng, Line, LineNode,
  LineRename, MapEvent, NetworkClosure, SectionClosure, SharedStretchNode, Station,
  StationClosureScope, StationMove, StationRename, StationStop, Transfer, WaypointNode, WPEvent,
} from './types';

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

export function validLineRenames(line: Line): { id: string; date: string; ts: number; title: string; label?: string }[] {
  const out: { id: string; date: string; ts: number; title: string; label?: string }[] = [];
  for (const r of line.renames ?? []) {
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

export function nodePos(n: LineNode, state: AppState, t?: number): LatLng | null {
  if (n.type === 'station') {
    const st = state.stations[n.id];
    if (!st) return null;
    return t === undefined ? st.latlng : stationPositionAt(st, t);
  }
  if (n.type === 'shared') return null; // shared stretches borrow the host's geometry
  return t === undefined ? n.latlng : wpPositionAt(n, t);
}

// ---------- shared stretches (a line running along another line) ----------
export interface SharedMember {
  kind: 'station' | 'waypoint';
  /** id of the host station / waypoint */
  refId: string;
  /** index inside the host line's node list */
  hostIndex: number;
}

export interface ResolvedStretch {
  node: SharedStretchNode;
  hostLine: Line;
  /** host nodes between fromNode and toNode inclusive, in host order */
  members: SharedMember[];
  /** true when the guest travels the stretch against the host's order */
  reversed: boolean;
  fromTs: number | null;
  toTs: number | null;
}

/** Positions of a resolved stretch's host nodes, in the owner's travel order. */
export function stretchPositions(r: ResolvedStretch, state: AppState, time?: number): LatLng[] {
  const out: LatLng[] = [];
  r.hostLine.nodes.slice(0).forEach((n, i) => {
    if (i < r.members[0].hostIndex || i > r.members[r.members.length - 1].hostIndex) return;
    if (n.type === 'shared') return;
    const p = nodePos(n, state, time);
    if (p) out.push(p);
  });
  return r.reversed ? out.reverse() : out;
}

const refIdOf = (n: LineNode): string | null => (n.type === 'shared' ? null : n.id);

/** Resolve a shared-stretch node against the host line; null when host/endpoints are missing. */
export function resolveSharedStretch(node: LineNode, state: AppState): ResolvedStretch | null {
  if (node.type !== 'shared') return null;
  const host = state.lines[node.lineId];
  if (!host || host.id === undefined) return null;
  if (host.nodes.some((n) => n.type === 'shared')) return null; // nested sharing is not supported
  const idx = new Map<string, number>();
  host.nodes.forEach((n, i) => {
    const id = refIdOf(n);
    if (id !== null && !idx.has(id)) idx.set(id, i);
  });
  const a = idx.get(node.fromNode);
  const b = idx.get(node.toNode);
  if (a === undefined || b === undefined || a === b) return null;
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const members: SharedMember[] = [];
  for (let i = lo; i <= hi; i++) {
    const n = host.nodes[i];
    if (n.type === 'station') members.push({ kind: 'station', refId: n.id, hostIndex: i });
    else if (n.type === 'waypoint') members.push({ kind: 'waypoint', refId: n.id, hostIndex: i });
  }
  if (!members.some((m) => m.kind === 'station')) return null;
  return {
    node,
    hostLine: host,
    members,
    reversed: refIdOf(host.nodes[lo]) !== node.fromNode,
    fromTs: parseDate(node.fromDate),
    toTs: node.toDate ? parseDate(node.toDate) : null,
  };
}

/** Is the shared stretch in service for its owner at `time`? */
export function stretchActiveAt(node: SharedStretchNode, state: AppState, time: number): boolean {
  const r = resolveSharedStretch(node, state);
  if (!r) return false;
  if (r.fromTs !== null && time < r.fromTs) return false;
  if (r.toTs !== null && time >= r.toTs) return false;
  return true;
}

/** Lines that lend their tracks to `lineId` at `time`. */
export function hostLinesOfAt(state: AppState, lineId: string, time: number): string[] {
  const line = state.lines[lineId];
  if (!line) return [];
  return line.nodes.filter((n): n is SharedStretchNode => n.type === 'shared' && stretchActiveAt(n, state, time)).map((n) => n.lineId);
}

/** Lines that run over `hostId`'s tracks at `time`. */
export function guestLinesOfAt(state: AppState, hostId: string, time: number): string[] {
  return Object.values(state.lines)
    .filter((l) => l.id !== hostId && l.nodes.some((n) => n.type === 'shared' && n.lineId === hostId && stretchActiveAt(n, state, time)))
    .map((l) => l.id);
}

/**
 * For every elementary station-to-station link of `host` (key "a>b" in host order),
 * the guest lines running side by side with it at `time`.
 */
export function coRunnersByLink(state: AppState, host: Line, time: number): Map<string, { line: Line; stretch: ResolvedStretch }[]> {
  const out = new Map<string, { line: Line; stretch: ResolvedStretch }[]>();
  Object.values(state.lines).forEach((guest) => {
    if (guest.id === host.id) return;
    guest.nodes.forEach((n) => {
      if (n.type !== 'shared' || n.lineId !== host.id) return;
      const r = resolveSharedStretch(n, state);
      if (!r) return;
      if (r.fromTs !== null && r.fromTs > time) return;
      if (r.toTs !== null && r.toTs <= time) return;
      const st = r.members.filter((m) => m.kind === 'station').map((m) => m.refId);
      for (let i = 0; i < st.length - 1; i++) {
        const key = `${st[i]}>${st[i + 1]}`;
        const list = out.get(key);
        if (list) {
          if (!list.some((x) => x.line.id === guest.id)) list.push({ line: guest, stretch: r });
        } else out.set(key, [{ line: guest, stretch: r }]);
      }
    });
  });
  return out;
}

/** All lines a station is served by at `time`; `shared` = only via a shared stretch (no interchange). */
export function stationLinesAt(state: AppState, sid: string, time: number): { line: Line; shared: boolean }[] {
  const out: { line: Line; shared: boolean }[] = [];
  linesOfStation(state, sid, time).forEach((id) => {
    const line = state.lines[id];
    if (line) out.push({ line, shared: false });
  });
  sharedPassThroughLines(state, sid, time).forEach((id) => {
    const line = state.lines[id];
    if (line && !out.some((x) => x.line.id === id)) out.push({ line, shared: true });
  });
  return out;
}

/** Drawn path for a line in the editor (shared stretches borrow the host's geometry). */
export function linePath(line: Line, state: AppState): LatLng[] {
  const pts: LatLng[] = [];
  line.nodes.forEach((n) => {
    if (n.type === 'shared') {
      const r = resolveSharedStretch(n, state);
      if (r) stretchPositions(r, state).forEach((p) => pts.push(p));
      return;
    }
    const p = nodePos(n, state);
    if (p) pts.push(p);
  });
  if (pts.length < 2) return pts;
  const closed = line.circular && pts.length > 2;
  return line.smooth ? catmullRom(pts, closed) : closed ? [...pts, pts[0]] : pts;
}

/** Control points of a line at `time` with shared stretches expanded (for the animation). */
export function lineControlPoints(line: Line, state: AppState, time?: number): LatLng[] {
  const pts: LatLng[] = [];
  line.nodes.forEach((n) => {
    if (n.type === 'shared') {
      const r = resolveSharedStretch(n, state);
      if (r && (time === undefined || stretchActiveAt(n, state, time))) stretchPositions(r, state, time).forEach((p) => pts.push(p));
      return;
    }
    const p = nodePos(n, state, time);
    if (p) pts.push(p);
  });
  return pts;
}

// ---------- service schedule ----------
type Opening = number | null;

interface ServiceSchedule {
  lines: Map<string, Opening>;
  stations: Map<string, Opening>;
  naturalStops: Map<string, Map<string, Opening>>;
  stops: Map<string, Map<string, Opening>>;
  interchanges: Map<string, Opening>;
  /** stations a line only passes through via a shared stretch (never an interchange) */
  sharedStops: Map<string, Map<string, [Opening, Opening | null]>>;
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
  const sharedStops = new Map<string, Map<string, [Opening, Opening | null]>>();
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
    // Shared stretches: every host station of the stretch is served from the date
    // the line starts running over the stretch (and until it leaves it).
    line.nodes.forEach((n) => {
      if (n.type !== 'shared') return;
      const r = resolveSharedStretch(n, state);
      if (!r) return;
      const from = latestOpening(opening, r.fromTs);
      r.members.forEach((m) => {
        if (m.kind !== 'station') return;
        const entries = sharedStops.get(m.refId) ?? new Map<string, [Opening, Opening | null]>();
        const existing = entries.get(line.id);
        // keep the widest window if the line shares this station through several stretches
        if (!existing) entries.set(line.id, [from, r.toTs]);
        else entries.set(line.id, [existing[0] === null ? null : from === null ? existing[0] : Math.min(existing[0], from), existing[1] ?? r.toTs]);
        sharedStops.set(m.refId, entries);
      });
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
  const schedule = { lines, stations, naturalStops, stops, interchanges, sharedStops };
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
/** Is `lineId` running over `sid` through a shared stretch at `time`? */
export function stopSharedAt(lineId: string, sid: string, state: AppState, time: number): boolean {
  const w = scheduleFor(state).sharedStops.get(sid)?.get(lineId);
  if (!w) return false;
  const [from, to] = w;
  if (from !== null && time < from) return false;
  if (to !== null && time >= to) return false;
  return true;
}

/** Lines that pass through `sid` on a shared stretch at `time` (not stopping on their own). */
export function sharedLinesAt(sid: string, state: AppState, time: number): string[] {
  const out: string[] = [];
  scheduleFor(state).sharedStops.get(sid)?.forEach((w, lineId) => {
    const [from, to] = w;
    if ((from === null || from <= time) && (to === null || time < to)) out.push(lineId);
  });
  return out;
}

export function stopStartedAt(lineId: string, sid: string, state: AppState, time: number): boolean {
  const start = scheduleFor(state).stops.get(sid)?.get(lineId);
  if (start !== undefined) return start === null || start <= time;
  return stopSharedAt(lineId, sid, state, time);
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

/** Lines that only PASS THROUGH the station on a shared stretch (no stop of their own) — never an interchange. */
export function sharedPassThroughLines(state: AppState, sid: string, time: number): string[] {
  return sharedLinesAt(sid, state, time).filter((id) => !linesOfStation(state, sid, time).includes(id));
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

// ---------- closures ----------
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

export function readClosurePeriod(dates: ClosureDates): { start: number; end: number | null; vanish: number | null } | null {
  const start = parseDate(dates.closeDate);
  const end = parseDate(dates.reopenDate);
  if (start === null || (dates.reopenDate && (end === null || end <= start))) return null;
  const delay = normalizeDisappearDelay(dates.disappearAfterMonths);
  const vanish = end === null && dates.closeDate && delay !== null ? parseDate(stepIsoDate(dates.closeDate, delay)) : null;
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

export function stationIdsOfLine(line: Line, state: AppState): string[] {
  return expandedNodes(line, state).filter((n): n is StationStop => n.type === 'station').map((n) => n.id);
}

/** A line's nodes with every shared stretch expanded into the host's stations & waypoints. */
export function expandedNodes(line: Line, state: AppState, time?: number): LineNode[] {
  const out: LineNode[] = [];
  line.nodes.forEach((n) => {
    if (n.type === 'shared') {
      const r = resolveSharedStretch(n, state);
      if (r && (time === undefined || stretchActiveAt(n, state, time))) {
        const slice = r.hostLine.nodes.slice(r.members[0].hostIndex, r.members[r.members.length - 1].hostIndex + 1).filter((x) => x.type !== 'shared');
        (r.reversed ? slice.reverse() : slice).forEach((x) => out.push(x));
      }
      return;
    }
    if (n.type === 'station' && !state.stations[n.id]) return;
    out.push(n);
  });
  return out;
}

/** Elementary station-to-station curves of `line` (matching `linePath`). */
export function lineElementarySegments(line: Line, state: AppState): DrawableSegment[] {
  const validNodes = expandedNodes(line, state);
  const stIdx: number[] = [];
  validNodes.forEach((n, idx) => {
    if (n.type === 'station') stIdx.push(idx);
  });
  if (stIdx.length < 2) return [];
  const nodePts: LatLng[] = validNodes.map((n): LatLng => (n.type === 'station' ? state.stations[n.id].latlng : (n as WaypointNode).latlng));
  const closed = Boolean(line.circular && stIdx.length >= 3);
  const stepMul = line.smooth ? STEPS : 1;
  const fullPath = line.smooth ? catmullRom(nodePts, closed) : closed ? [...nodePts, nodePts[0]] : nodePts;
  const idAt = (i: number) => (validNodes[i] as StationStop).id;
  const out: DrawableSegment[] = [];
  for (let i = 0; i < stIdx.length - 1; i++) {
    const pts = fullPath.slice(stIdx[i] * stepMul, stIdx[i + 1] * stepMul + 1);
    if (pts.length >= 2) out.push({ key: segmentKey(line.id, idAt(stIdx[i]), idAt(stIdx[i + 1])), lineId: line.id, fromStationId: idAt(stIdx[i]), toStationId: idAt(stIdx[i + 1]), pts });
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
  const stIds = stationIdsOfLine(line, state);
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
 * Shared stretches are expanded first, so a section may start/end on host stations.
 * On a loop the shorter arc is used unless the section wraps past the last station.
 */
export function nodesInSection(line: Line, section: Pick<SectionClosure, 'fromStationId' | 'toStationId'>, state: AppState): LineNode[] {
  const nodes = expandedNodes(line, state);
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

export function lineClosureState(line: Line, state: AppState, time: number) {
  const wholeLine = closureActiveAt(line, time);
  const wholeLineOpacity = wholeLine ? closureTraceOpacity(line, time) : 1;
  const stIds = stationIdsOfLine(line, state);
  const closedLoop = Boolean(line.circular && stIds.length >= 3);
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
    for (const idx of linkIndicesBetween(stIds, closedLoop, section.fromStationId, section.toStationId)) mark(idx, op);
  }
  for (const cl of Object.values(state.closures ?? {})) {
    if (!closureActiveAt(cl, time)) continue;
    const op = closureTraceOpacity(cl, time);
    for (const seg of cl.segments) {
      if (seg.lineId !== line.id) continue;
      for (const idx of linkIndicesBetween(stIds, closedLoop, seg.fromStationId, seg.toStationId)) mark(idx, op);
    }
  }
  const linksOf = (from: string, to: string) => linkIndicesBetween(stIds, closedLoop, from, to);
  const trackClosed = (from: string, to: string) => {
    if (wholeLine) return true;
    if (!linkOpacity.size) return false;
    return linksOf(from, to).some((idx) => linkOpacity.has(idx));
  };
  const trackClosureOpacity = (from: string, to: string) => {
    const ops: number[] = [];
    if (wholeLine) ops.push(wholeLineOpacity);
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
  const segments = cl.segments.filter((s) => state.lines[s.lineId] && state.stations[s.fromStationId] && state.stations[s.toStationId]);
  const nameOf = (id: string) => stationNameAt(state.stations[id], time);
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
  const suffix = period.end === null && dates.disappearAfterMonths ? ` · vanishes after ${formatDisappearDelay(dates.disappearAfterMonths)}` : '';
  const append = (kind: 'close' | 'reopen', date: string, ts: number) => {
    const target = targetAt(ts);
    if (!target.points.length) return;
    const stillClosed = kind === 'reopen' && stillClosedAt?.(ts);
    events.push({
      id: `ev_${kind}_${target.id}`,
      title: stillClosed ? `${target.title}: closure ended` : `${target.title} ${kind === 'close' ? 'closed' : 'reopened'}`,
      detail: stillClosed ? `${target.detail} | Another closure remains` : kind === 'close' ? `${target.detail}${suffix}` : target.detail,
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

    // Shared stretches: this line starts running along another line / leaves it again
    l.nodes.forEach((n) => {
      if (n.type !== 'shared') return;
      const r = resolveSharedStretch(n, state);
      if (!r) return;
      const startTs = latestOpening(d, r.fromTs);
      const hostStations = r.members.filter((m) => m.kind === 'station').map((m) => state.stations[m.refId]).filter(Boolean);
      if (startTs !== null && hostStations.length) {
        const pts = stretchPositions(r, state, startTs);
        evs.push({
          id: `ev_shared_${l.id}_${n.id}`, date: isoDate(startTs), ts: startTs, kind: 'shared',
          title: `${lineIdentityAt(l, startTs).displayName} runs along ${lineIdentityAt(r.hostLine, startTs).displayName}`,
          detail: `${hostStations[0].name} – ${hostStations[hostStations.length - 1].name} | Shared tracks, not an interchange`,
          latlng: centroid(pts), focusPoints: pts, highlightPts: pts,
          lineId: l.id, otherLineId: r.hostLine.id, color: l.bg,
        });
      }
      if (r.toTs !== null && (startTs === null || r.toTs > startTs)) {
        const pts = stretchPositions(r, state, r.toTs);
        evs.push({
          id: `ev_sharedend_${l.id}_${n.id}`, date: isoDate(r.toTs), ts: r.toTs, kind: 'sharedEnd',
          title: `${lineIdentityAt(l, r.toTs).displayName} leaves ${lineIdentityAt(r.hostLine, r.toTs).displayName}`,
          detail: `${hostStations[0]?.name ?? ''} – ${hostStations[hostStations.length - 1]?.name ?? ''} | Shared tracks ended`,
          latlng: centroid(pts), focusPoints: pts, highlightPts: pts,
          lineId: l.id, otherLineId: r.hostLine.id, color: l.bg,
        });
      }
    });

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
    const time = transferEffectiveDate(tr, state);
    if (!a || !b || time === null) continue;
    const pa = stationPositionAt(a, time);
    const pb = stationPositionAt(b, time);
    evs.push({ id: `ev_transfer_${tr.id}`, date: isoDate(time), ts: time, kind: 'transfer', title: `${stationNameAt(a, time)} to ${stationNameAt(b, time)}`,
      detail: 'Transfer passage opens', latlng: centroid([pa, pb]), focusPoints: [pa, pb], highlightPts: [pa, pb], color: '#465764' });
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
