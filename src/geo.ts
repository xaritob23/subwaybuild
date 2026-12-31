import type {
  AlongSection,
  AppState, ClosureDates, ClosureSegment, DisappearDelayMonths, LatLng, Line, LineDrawStyle, LineNode,
  LineRename, MapEvent, NetworkClosure, RetiredBranch, SectionClosure, Station,
  StationClosureScope, StationMove, StationRename, StationStop, Transfer, WaypointNode, WPEvent,
} from './types';
import { t } from './i18n';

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

/**
 * The moment a line first has open track, or Infinity when nothing on it opens at all.
 *
 * The earliest station on the line is the honest answer: a line opens when its first station does,
 * and the legend follows exactly the same rule (`legendLineIds`).
 */
export function lineOpenTs(line: Line, state: AppState): number {
  let best = Infinity;
  for (const node of allLineNodes(line)) {
    if (node.type !== 'station') continue;
    const ts = parseDate(state.stations[node.id]?.openDate);
    if (ts !== null && ts < best) best = ts;
  }
  if (Number.isFinite(best)) return best;
  const own = parseDate(line.openDate);
  return own === null ? Infinity : own;
}

/**
 * What a line's badge prints at `ts`.
 *
 * A vehicle may be assigned to a line that opens later than the card does. The badge then shows
 * the line as it will be on its opening day — its number and colour after the renames that happen
 * up to then — instead of an old name or an empty chip that only fills in once the line opens.
 */
export function lineBadgeAt(line: Line, state: AppState, ts: number): { label: string; displayName: string; bg: string; fg: string } {
  const open = lineOpenTs(line, state);
  const when = Number.isFinite(open) && ts < open ? open : ts;
  const ident = lineIdentityAt(line, when);
  const wear = lineStyleAt(line, when);
  return { label: ident.label, displayName: ident.displayName, bg: wear.bg, fg: wear.fg };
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

/** Zoom the alongside gap is measured at (same reference zoom the animation grows track in). */
export const ALONG_REF_ZOOM = 10;
/** How far (screen px) a parallel track sits from the one it mirrors — about one line width. */
export const ALONG_DEFAULT_GAP = 7;
/**
 * Screen px per projected px at `ALONG_REF_ZOOM` when the caller does not say: strokes are drawn
 * at a roughly constant screen width, so the shift has to be converted with the zoom it is drawn
 * at. This default is the map's usual city zoom.
 */
export const ALONG_DEFAULT_SCALE = Math.pow(2, 13.5 - ALONG_REF_ZOOM);
/** Most geometry points one alongside stretch turns into. */
const ALONG_MAX_POINTS = 26;

/**
 * Points of the stretch where `line` runs beside `section.refLineId`, in the direction from its
 * `fromStationId` to its `toStationId`, endpoints excluded (the two stations themselves are the
 * line's own stops). The reference track is copied and shifted sideways, and the shift fades to
 * zero at both stations so the two tracks meet there — no gap in between, no gap at the ends. */
export function alongSectionPoints(section: AlongSection, state: AppState, t: number, alongScale = ALONG_DEFAULT_SCALE): LatLng[] {
  const ref = state.lines[section.refLineId];
  if (!ref) return [];
  const refNodes = lineNodesAt(ref, state, t, alongScale);
  const at = (sid: string) => refNodes.findIndex((n) => n.type === 'station' && n.id === sid);
  const from = at(section.fromStationId);
  const to = at(section.toStationId);
  if (from < 0 || to < 0 || from === to) return [];
  const forward = from < to;
  const slice = forward ? refNodes.slice(from, to + 1) : refNodes.slice(to, from + 1).reverse();
  const anchors = slice.flatMap((n, i) => (n.type === 'station' ? [i] : []));
  const base: LatLng[] = [];
  slice.forEach((n) => {
    const p = nodePos(n, state, t);
    if (p) base.push(p);
  });
  if (base.length < 2) return [];
  // Copy the track as it is drawn: a smooth line bends between its nodes, and the copy has to
  // bend with it.
  const path = ref.smooth && base.length > 2 ? catmullRom(base, false) : base;
  const step = ref.smooth && base.length > 2 ? STEPS : 1;
  const px = path.map((p) => projectLL(p, ALONG_REF_ZOOM));

  // Keep the shape but bound the number of points: evenly spaced samples plus every station the
  // reference line serves in between, so the copy bends exactly where the original does.
  const n = px.length;
  const keep = new Set<number>();
  keep.add(0);
  keep.add(n - 1);
  anchors.forEach((i) => { keep.add(Math.min(n - 1, i * step)); });
  const stride = Math.max(1, Math.ceil(n / ALONG_MAX_POINTS));
  for (let i = 0; i < n; i += stride) keep.add(i);
  const kept = [...keep].sort((a, b) => a - b);

  // The gap is a screen distance: convert it to the projected px the geometry lives in.
  const gap = Math.max(1, section.gap ?? ALONG_DEFAULT_GAP) / Math.max(1e-6, alongScale) * (section.side === -1 ? -1 : 1);
  // The shift eases in and out over the ends of the stretch, so the copy slides out of the station
  // instead of kinking away from it.
  const ramp = Math.max(4, Math.round(n * 0.16));
  const out: LatLng[] = [];
  for (const i of kept) {
    if (i === 0 || i === n - 1) continue;
    const prev = px[Math.max(0, i - 1)];
    const next = px[Math.min(n - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;
    // Left normal of the direction of travel, eased to zero toward both stations.
    const t = Math.max(0, Math.min(1, Math.min(i / ramp, (n - 1 - i) / ramp)));
    const shift = gap * (t * t * (3 - 2 * t));
    out.push(unprojectLL({ x: px[i].x - (dy / len) * shift, y: px[i].y + (dx / len) * shift }, ALONG_REF_ZOOM));
  }
  return forward ? out : out.reverse();
}

/** Date the alongside stretch appears: the later of the two stops and their stations. */
function alongSectionDate(line: Line, section: AlongSection, state: AppState): string | null {
  const stops = line.nodes.filter((n): n is StationStop => n.type === 'station'
    && (n.id === section.fromStationId || n.id === section.toStationId));
  const dates = [
    line.openDate,
    ...stops.map((n) => n.openDate),
    state.stations[section.fromStationId]?.openDate,
    state.stations[section.toStationId]?.openDate,
  ]
    .map((d) => parseDate(d))
    .filter((d): d is number => d !== null);
  return dates.length ? isoDate(Math.max(...dates)) : null;
}

/** Lines currently being expanded, so two lines running along each other cannot loop forever. */
const expandingAlong = new Set<string>();

/**
 * Splice the geometry of every alongside stretch between the two stations it spans. The nodes are
 * generated, not stored: the copy always follows the line it mirrors, and the stations it passes
 * stay stations of the other line only — counted once, never a transfer.
 */
function applyAlongSections(line: Line, state: AppState, t: number, nodes: LineNode[], alongScale: number): LineNode[] {
  if (!line.along?.length || expandingAlong.has(line.id)) return nodes;
  let out = nodes;
  expandingAlong.add(line.id);
  try {
    for (const section of line.along) {
      const fi = out.findIndex((n) => n.type === 'station' && n.id === section.fromStationId);
      const ti = out.findIndex((n) => n.type === 'station' && n.id === section.toStationId);
      if (fi < 0 || ti < 0 || fi === ti) continue;
      const lo = Math.min(fi, ti);
      const hi = Math.max(fi, ti);
      const pts = alongSectionPoints(section, state, t, alongScale);
      if (pts.length < 2) continue;
      const ordered = fi < ti ? pts : [...pts].reverse();
      const date = alongSectionDate(line, section, state);
      const generated: WaypointNode[] = ordered.map((latlng, index) => ({
        type: 'waypoint',
        id: `along_${section.id}_${index}`,
        latlng,
        events: [{ date, latlng }],
        alongId: section.id,
      }));
      out = [...out.slice(0, lo + 1), ...generated, ...out.slice(hi)];
    }
  } finally {
    expandingAlong.delete(line.id);
  }
  return out;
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
    const members = allLineNodes(line).filter((n): n is StationStop => n.type === 'station' && stations.has(n.id));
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

export function readClosurePeriod(dates: ClosureDates): { start: number; end: number | null; vanish: number | null; immediate: boolean } | null {
  const start = parseDate(dates.closeDate);
  const end = parseDate(dates.reopenDate);
  if (start === null || (dates.reopenDate && (end === null || end <= start))) return null;
  const delay = normalizeDisappearDelay(dates.disappearAfterMonths);
  const exact = parseDate(dates.disappearDate);
  let vanish: number | null = null;
  let immediate = false;
  if (end === null && dates.closeDate) {
    if (exact !== null) vanish = Math.max(exact, start + DAY); // exact date chosen by the user
    else if (delay !== null) {
      if (delay === 0) {
        immediate = true;
        vanish = start + DAY;
      } else {
        vanish = parseDate(stepIsoDate(dates.closeDate, delay));
      }
    }
  }
  return { start, end, vanish, immediate };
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
  if (p.immediate) {
    // Stays visible during the closing event itself (simT === p.start) and vanishes right after it ends.
    return time > p.start ? 0 : 1;
  }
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

/** All nodes ever belonging to a line: its active `nodes` plus any retired historical branches. */
export function allLineNodes(line: Line): LineNode[] {
  if (!line.retiredBranches?.length) return line.nodes;
  return [...line.nodes, ...line.retiredBranches.flatMap((rb) => rb.nodes)];
}

/** Look up a retired branch on `line` by its branch id (or legacy closure id). */
export function findRetiredBranch(line: Line, refId: string): RetiredBranch | undefined {
  const branches = line.retiredBranches ?? [];
  return branches.find((b) => b.id === refId) ?? branches.find((b) => b.closureId === refId);
}

/** Timestamp when a retired branch retires (its closure's start date), or null if its closure is gone. */
export function retiredBranchRetireTs(rb: RetiredBranch, state: AppState): number | null {
  const cl = state.closures?.[rb.closureId];
  return cl ? parseDate(cl.closeDate) : null;
}

/** A line's own active nodes (stations with a known station record, and waypoints that are not retired). */
export function expandedNodes(line: Line, state: AppState): LineNode[] {
  return line.nodes.filter((n) => (n.type === 'station' ? Boolean(state.stations[n.id]) : waypointRetireTs(n, state) === null));
}

/** Split a node list into independent chains at every `breakFrom` cut that is active at `t`. */
export function splitLineChains(nodes: LineNode[], t: number): LineNode[][] {
  if (!nodes.length) return [];
  const chains: LineNode[][] = [];
  let cur: LineNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const b = parseDate(n.breakFrom);
    if (cur.length > 0 && b !== null && b <= t) {
      chains.push(cur);
      cur = [n];
    } else {
      cur.push(n);
    }
  }
  if (cur.length) chains.push(cur);
  return chains;
}

/**
 * Nodes of a line in their order as of date `t`: active nodes with `branchFrom <= t`,
 * plus any retired branches that have NOT retired yet at `t` seamlessly re-attached at their anchor.
 * Outside the span of in-service stations (per chain), only waypoints that have already appeared are kept.
 */
export function lineNodesAt(line: Line, state: AppState, t: number, alongScale = ALONG_DEFAULT_SCALE): LineNode[] {
  const branched = (n: LineNode) => {
    const b = parseDate(n.branchFrom);
    return b === null || b <= t;
  };
  let base: LineNode[] = line.nodes.filter((n) => (n.type === 'station'
    ? Boolean(state.stations[n.id]) && branched(n)
    : !waypointRetiredAt(n, state, t) && branched(n)));

  // Re-attach any retired branch that is still active before its closure's start date.
  const pending = (line.retiredBranches ?? []).filter((rb) => {
    const rTs = retiredBranchRetireTs(rb, state);
    return rTs === null || rTs > t;
  });
  if (pending.length) {
    const attached = new Set<string>();
    let progress = true;
    while (progress) {
      progress = false;
      for (const rb of pending) {
        if (attached.has(rb.id)) continue;
        const ai = base.findIndex((n) => n.type === 'station' && n.id === rb.anchorId);
        if (ai < 0) continue;
        const valid = rb.nodes.filter((n) => (n.type === 'station' ? Boolean(state.stations[n.id]) && branched(n) : branched(n)));
        if (rb.farId) {
          const fi = base.findIndex((n) => n.type === 'station' && n.id === rb.farId);
          if (fi < 0) continue;
          const insertAt = Math.min(ai, fi) + 1;
          const ordered = ai < fi ? valid : [...valid].reverse();
          base = [...base.slice(0, insertAt), ...ordered, ...base.slice(insertAt)];
        } else if (rb.side === 'tail') {
          base = [...base.slice(0, ai + 1), ...valid, ...base.slice(ai + 1)];
        } else {
          base = [...base.slice(0, ai), ...[...valid].reverse(), ...base.slice(ai)];
        }
        attached.add(rb.id);
        progress = true;
      }
    }
  }

  base = applyAlongSections(line, state, t, base, alongScale);

  if (line.circular && !base.some((n) => { const b = parseDate(n.breakFrom); return b !== null && b <= t; })) {
    return base;
  }
  const chains = splitLineChains(base, t);
  const filtered: LineNode[] = [];
  for (const chain of chains) {
    const open = chain.flatMap((n, i) => (n.type === 'station' && stopStartedAt(line.id, n.id, state, t) ? [i] : []));
    if (!open.length) {
      filtered.push(...chain.filter((n) => n.type === 'station' || waypointVisibleAt(n, t)));
    } else {
      const first = open[0];
      const last = open[open.length - 1];
      filtered.push(...chain.filter((n, i) => n.type === 'station' || (i > first && i < last) || waypointVisibleAt(n, t)));
    }
  }
  return filtered;
}

export interface RetiredTrace {
  closureId: string;
  branchId?: string;
  /** Polyline points ordered from the open anchor station outward to the far closed end. */
  pts: LatLng[];
  opacity: number;
  start: number;
  /** Stations along this retired trace and their vertex index in `pts` (excluding the anchor). */
  stationVerts: { id: string; vertex: number }[];
}

/**
 * Grey traces of retired branches (permanently closed tails/heads or cut links after the line
 * was continued from its last open station). Points are ordered from the anchor station outward.
 */
export function retiredTracesAt(line: Line, state: AppState, t: number): RetiredTrace[] {
  const out: RetiredTrace[] = [];
  const stepMul = line.smooth ? STEPS : 1;

  // 1. Modern RetiredBranch records (clean separation from line.nodes)
  for (const rb of line.retiredBranches ?? []) {
    const cl = state.closures?.[rb.closureId];
    const p = cl ? readClosurePeriod(cl) : null;
    if (!cl || !p || p.end !== null || !closureActiveAt(cl, t)) continue;
    const opacity = closureTraceOpacity(cl, t);
    if (opacity <= 0) continue;
    const anchor = state.stations[rb.anchorId];
    if (!anchor) continue;
    const anchorPt = stationPositionAt(anchor, t);

    if (rb.farId) {
      const far = state.stations[rb.farId];
      if (!far) continue;
      const wps = rb.nodes.filter((n): n is WaypointNode => n.type === 'waypoint');
      const raw: LatLng[] = [anchorPt, ...wps.map((w) => wpPositionAt(w, t)), stationPositionAt(far, t)];
      const pts = line.smooth && raw.length >= 3 ? catmullRom(raw, false) : raw;
      const stationVerts = [{ id: rb.farId, vertex: pts.length - 1 }];
      out.push({ closureId: cl.id, branchId: rb.id, pts, opacity, start: p.start, stationVerts });
      continue;
    }

    // Build outward node sequence starting with anchor, keeping only stations that had started
    // and waypoints up to the last started station plus appeared hanging waypoints.
    const rawNodes: LineNode[] = [{ type: 'station', id: rb.anchorId }, ...rb.nodes.filter((n) => (n.type === 'station' ? Boolean(state.stations[n.id]) : true))];
    const startedIdx: number[] = [];
    rawNodes.forEach((n, i) => {
      if (n.type === 'station' && (i === 0 || stopStartedAt(line.id, n.id, state, t))) startedIdx.push(i);
    });
    const lastOpen = startedIdx[startedIdx.length - 1] ?? 0;
    const [, endIdx] = hangingRange(rawNodes, 0, lastOpen, t);
    const present = rawNodes.slice(0, endIdx + 1).filter((n, i) => n.type === 'waypoint' || i === 0 || stopStartedAt(line.id, n.id, state, t));
    if (present.length < 2) continue;
    const rawPts: LatLng[] = present.map((n) => (n.type === 'station' ? stationPositionAt(state.stations[n.id], t) : wpPositionAt(n, t)));
    const pts = line.smooth && rawPts.length >= 3 ? catmullRom(rawPts, false) : rawPts;
    const vertStep = line.smooth && rawPts.length >= 3 ? stepMul : 1;
    const stationVerts: { id: string; vertex: number }[] = [];
    present.forEach((n, i) => {
      if (i > 0 && n.type === 'station') stationVerts.push({ id: n.id, vertex: Math.min(pts.length - 1, i * vertStep) });
    });
    if (pts.length >= 2) out.push({ closureId: cl.id, branchId: rb.id, pts, opacity, start: p.start, stationVerts });
  }

  // 2. Legacy retiredBy waypoints inside line.nodes (backward compatibility for older saved JSONs)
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
    if (!seg && cl.continuations?.some((c) => c.lineId === line.id)) continue;
    const anchorId = seg ? (isRetiredId(seg.toStationId) ? seg.fromStationId : seg.toStationId) : null;
    const anchorIdx = anchorId ? line.nodes.findIndex((n) => n.type === 'station' && n.id === anchorId) : -1;
    const wpPts = idxs.map((i) => wpPositionAt(line.nodes[i] as WaypointNode, t));
    const anchorPt = anchorId && state.stations[anchorId] ? stationPositionAt(state.stations[anchorId], t) : null;
    const tail = anchorIdx < 0 || idxs[0] > anchorIdx;
    let pts = anchorPt ? (tail ? [anchorPt, ...wpPts] : [...wpPts, anchorPt].reverse()) : wpPts;
    if (line.smooth && pts.length >= 3) pts = catmullRom(pts, false);
    if (pts.length >= 2) out.push({ closureId: clId, pts, opacity, start: p.start, stationVerts: [] });
  }

  // 3. Legacy station-to-station continuations (when no RetiredBranch already covers the same pair)
  for (const cl of Object.values(state.closures ?? {})) {
    for (const c of cl.continuations ?? []) {
      if (c.lineId !== line.id) continue;
      if ((line.retiredBranches ?? []).some((rb) => rb.closureId === cl.id && rb.anchorId === c.anchorId && rb.farId === c.farId)) continue;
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
      out.push({ closureId: cl.id, pts, opacity, start: p.start, stationVerts: [{ id: c.farId, vertex: pts.length - 1 }] });
    }
  }
  return out;
}

/**
 * Which way new waypoints inside a cut link hang: 'after' = from the station before the cut link,
 * 'before' = from the station that carries the cut. Null when the link was not cut by a continuation.
 */
export function cutHangDir(state: AppState, lineId: string, cutStationId: string): 'after' | 'before' | null {
  for (const cl of Object.values(state.closures ?? {})) {
    const c = (cl.continuations ?? []).find((x) => x.lineId === lineId && x.cutId === cutStationId);
    if (c) return c.dir;
  }
  return null;
}

/** Elementary station-to-station curves of `line` (matching `linePath`). */
export function lineElementarySegments(line: Line, state: AppState, atTime?: number): DrawableSegment[] {
  const validNodes = atTime !== undefined ? lineNodesAt(line, state, atTime) : expandedNodes(line, state);
  const chains = atTime !== undefined ? splitLineChains(validNodes, atTime) : splitLineChains(validNodes, Number.MAX_SAFE_INTEGER);
  const out: DrawableSegment[] = [];
  const stepMul = line.smooth ? STEPS : 1;
  chains.forEach((chain, chainIdx) => {
    const stIdx: number[] = [];
    chain.forEach((n, idx) => {
      if (n.type === 'station') stIdx.push(idx);
    });
    if (stIdx.length < 1 || (stIdx.length < 2 && line.circular && chains.length === 1)) return;
    const nodePts: LatLng[] = chain.map((n): LatLng => (n.type === 'station' ? state.stations[n.id].latlng : (n as WaypointNode).latlng));
    const closed = Boolean(line.circular && chains.length === 1 && stIdx.length >= 3);
    const fullPath = line.smooth && nodePts.length >= 2 ? catmullRom(nodePts, closed) : closed ? [...nodePts, nodePts[0]] : nodePts;
    const idAt = (i: number) => (chain[i] as StationStop).id;
    for (let i = 0; i < stIdx.length - 1; i++) {
      const pts = fullPath.slice(stIdx[i] * stepMul, stIdx[i + 1] * stepMul + 1);
      if (pts.length >= 2) out.push({ key: segmentKey(line.id, idAt(stIdx[i]), idAt(stIdx[i + 1])), lineId: line.id, fromStationId: idAt(stIdx[i]), toStationId: idAt(stIdx[i + 1]), pts });
    }
    if (!closed) {
      const last = stIdx[stIdx.length - 1];
      if (last < chain.length - 1 && chainIdx === chains.length - 1) {
        const pts = fullPath.slice(last * stepMul);
        if (pts.length >= 2) out.push({ key: segmentKey(line.id, idAt(last), TAIL_ID), lineId: line.id, fromStationId: idAt(last), toStationId: TAIL_ID, pts });
      }
      if (stIdx[0] > 0 && chainIdx === 0) {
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
  });
  return out;
}

/**
 * Nodes of a line that exist on date `t`: stations in service, waypoints between them, and
 * hanging waypoint runs that have already appeared (each waypoint has its own appearance date).
 */
export function linePresentNodes(line: Line, state: AppState, t: number): LineNode[] {
  const all = lineNodesAt(line, state, t);
  const started = (n: LineNode) => n.type === 'station' && stopStartedAt(line.id, n.id, state, t);
  const chains = splitLineChains(all, t);
  const out: LineNode[] = [];
  for (const chain of chains) {
    const openIdx = chain.flatMap((n, i) => (started(n) ? [i] : []));
    if (!openIdx.length) {
      if (chain.some((n) => n.type === 'station')) continue;
      out.push(...chain.filter((n) => n.type === 'waypoint' && waypointVisibleAt(n, t)));
      continue;
    }
    if (line.circular && chains.length === 1) {
      out.push(...chain.filter((n) => n.type === 'waypoint' || started(n)));
      continue;
    }
    const [s, e] = hangingRange(chain, openIdx[0], openIdx[openIdx.length - 1], t);
    out.push(...chain.slice(s, e + 1).filter((n) => n.type === 'waypoint' || started(n)));
  }
  return out;
}

/**
 * Track links of a line as they exist on date `t` (editor view): split cleanly per active
 * `breakFrom` chain so curves NEVER cross a cut, only stations already in service, positions at `t`.
 */
export function lineLinksAt(line: Line, state: AppState, t: number, alongScale = ALONG_DEFAULT_SCALE): { key: string; pts: LatLng[]; closed: boolean }[] {
  const all = lineNodesAt(line, state, t, alongScale);
  const chains = splitLineChains(all, t);
  const closures = lineClosureState(line, state, t);
  const stepMul = line.smooth ? STEPS : 1;
  const started = (n: LineNode) => n.type === 'station' && stopStartedAt(line.id, n.id, state, t);
  const out: { key: string; pts: LatLng[]; closed: boolean }[] = [];

  chains.forEach((chain, chainIdx) => {
    const openIdx = chain.flatMap((n, i) => (started(n) ? [i] : []));
    let nodes: LineNode[];
    if (!openIdx.length) {
      if (chain.some((n) => n.type === 'station')) return;
      nodes = chain.filter((n) => n.type === 'waypoint' && waypointVisibleAt(n, t));
    } else if (line.circular && chains.length === 1) {
      nodes = chain.filter((n) => n.type === 'waypoint' || started(n));
    } else {
      const [s, e] = hangingRange(chain, openIdx[0], openIdx[openIdx.length - 1], t);
      nodes = chain.slice(s, e + 1).filter((n) => n.type === 'waypoint' || started(n));
    }
    if (nodes.length < 2) return;
    const stIdx: number[] = [];
    nodes.forEach((n, i) => { if (n.type === 'station') stIdx.push(i); });
    const pos: LatLng[] = nodes.map((n) => (n.type === 'station' ? stationPositionAt(state.stations[n.id], t) : wpPositionAt(n, t)));
    const closedLoop = Boolean(line.circular && chains.length === 1 && stIdx.length >= 3);
    const fullPath = line.smooth && pos.length >= 2 ? catmullRom(pos, closedLoop) : closedLoop ? [...pos, pos[0]] : pos;
    const idAt = (i: number) => (nodes[i] as StationStop).id;
    const slice = (fromNode: number, toNode: number): LatLng[] => fullPath.slice(fromNode * stepMul, toNode * stepMul + 1);

    if (!stIdx.length) {
      if (fullPath.length >= 2) out.push({ key: segmentKey(line.id, HEAD_ID, TAIL_ID) + `:${chainIdx}`, pts: fullPath, closed: false });
      return;
    }
    if (!closedLoop && stIdx[0] > 0) {
      const sid = idAt(stIdx[0]);
      const pts = slice(0, stIdx[0]);
      const closed = chainIdx === 0 && closures.trackClosed(HEAD_ID, sid);
      const vanished = chainIdx === 0 && closures.trackVanished(HEAD_ID, sid);
      if (pts.length >= 2 && !vanished) {
        out.push({ key: segmentKey(line.id, HEAD_ID, sid) + (chainIdx ? `:${chainIdx}` : ''), pts, closed });
      }
    }
    const stopIds = stIdx.map(idAt);
    for (let i = 0; i < stIdx.length - 1; i++) {
      const a = stopIds[i];
      const b = stopIds[i + 1];
      if (closures.trackVanished(a, b)) continue;
      const pts = slice(stIdx[i], stIdx[i + 1]);
      if (pts.length >= 2) out.push({ key: segmentKey(line.id, a, b), pts, closed: closures.trackClosed(a, b) });
    }
    if (closedLoop) {
      const a = stopIds[stopIds.length - 1];
      const b = stopIds[0];
      if (!closures.trackVanished(a, b)) {
        const lastIdx = stIdx[stIdx.length - 1];
        const firstIdx = stIdx[0];
        const tail = fullPath.slice(lastIdx * stepMul, pos.length * stepMul + 1);
        const head = firstIdx > 0 ? fullPath.slice(1, firstIdx * stepMul + 1) : [];
        const pts = [...tail, ...head];
        if (pts.length >= 2) out.push({ key: segmentKey(line.id, a, b), pts, closed: closures.trackClosed(a, b) });
      }
    }
    const lastSt = stIdx[stIdx.length - 1];
    if (!closedLoop && lastSt < nodes.length - 1) {
      const sid = idAt(lastSt);
      const pts = slice(lastSt, nodes.length - 1);
      const isTrueTail = chainIdx === chains.length - 1;
      const closed = isTrueTail && closures.trackClosed(sid, TAIL_ID);
      const vanished = isTrueTail && closures.trackVanished(sid, TAIL_ID);
      if (pts.length >= 2 && !vanished) {
        out.push({ key: segmentKey(line.id, sid, TAIL_ID) + (isTrueTail ? '' : `:${chainIdx}`), pts, closed });
      }
    }
  });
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
  // Retired branch: anchor station + all nodes of the retired branch (or legacy retiredBy waypoints).
  if (isRetiredId(section.fromStationId) || isRetiredId(section.toStationId)) {
    const rid = isRetiredId(section.toStationId) ? section.toStationId : section.fromStationId;
    const refId = rid.slice(RETIRED_PREFIX.length);
    const sid = rid === section.toStationId ? section.fromStationId : section.toStationId;
    const rb = findRetiredBranch(line, refId);
    if (rb) {
      const out: LineNode[] = [];
      if (state.stations[rb.anchorId]) out.push({ type: 'station', id: rb.anchorId });
      rb.nodes.forEach((n) => {
        if (n.type === 'waypoint' || state.stations[n.id]) out.push(n);
      });
      if (rb.farId && state.stations[rb.farId]) out.push({ type: 'station', id: rb.farId });
      return out;
    }
    return line.nodes.filter((n) => (n.type === 'station' ? n.id === sid && Boolean(state.stations[sid]) : n.retiredBy === refId));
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

/** Active closure that retired `sid` on `line` (via a RetiredBranch), if any. */
function stationRetireClosureOnLine(line: Line, sid: string, state: AppState, simT: number): NetworkClosure | null {
  for (const rb of line.retiredBranches ?? []) {
    if (rb.farId) continue;
    if (!rb.nodes.some((n) => n.type === 'station' && n.id === sid)) continue;
    const cl = state.closures?.[rb.closureId];
    if (cl && closureActiveAt(cl, simT)) return cl;
  }
  return null;
}

export function stationClosedAt(sid: string, state: AppState, simT: number): boolean {
  const st = state.stations[sid];
  if (!st || !stationVisibleAt(sid, state, simT)) return false;
  if (closureActiveAt(st, simT)) return true;
  for (const cl of Object.values(state.closures ?? {})) {
    if (closureActiveAt(cl, simT) && cl.stationIds.includes(sid)) return true;
  }
  const lineIds = linesOfStation(state, sid, simT);
  return lineIds.length > 0 && lineIds.every((id) => {
    const l = state.lines[id];
    return l && (closureActiveAt(l, simT) || stationRetireClosureOnLine(l, sid, state, simT) !== null);
  });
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
  if (lineIds.length > 0 && lineIds.every((id) => {
    const l = state.lines[id];
    return l && (closureActiveAt(l, simT) || stationRetireClosureOnLine(l, sid, state, simT) !== null);
  })) {
    const lineOps = lineIds.map((id) => {
      const l = state.lines[id];
      if (closureActiveAt(l, simT)) return closureTraceOpacity(l, simT);
      const cl = stationRetireClosureOnLine(l, sid, state, simT);
      return cl ? closureTraceOpacity(cl, simT) : 1;
    });
    ops.push(Math.max(...lineOps));
  }
  return ops.length ? Math.max(...ops) : 1;
}

export function stationVanishedAt(sid: string, state: AppState, simT: number): boolean {
  return stationClosedAt(sid, state, simT) && stationClosureOpacity(sid, state, simT) <= 0;
}

/**
 * Link indices (link i joins stations i and i+1 in `nodes`) that are cut at `t`
 * by a `breakFrom` on any node between them (or on the later station itself).
 */
export function brokenLinksInNodes(nodes: LineNode[], t: number): Set<number> {
  const out = new Set<number>();
  let stIdx = -1;
  let sawBreak = false;
  for (const n of nodes) {
    const b = parseDate(n.breakFrom);
    if (b !== null && b <= t) sawBreak = true;
    if (n.type === 'station') {
      if (stIdx >= 0 && sawBreak) out.add(stIdx);
      stIdx++;
      sawBreak = false;
    }
  }
  return out;
}

export function brokenLinks(line: Line, state: AppState, t: number): Set<number> {
  return brokenLinksInNodes(expandedNodes(line, state), t);
}

export function lineClosureState(line: Line, state: AppState, time: number) {
  const wholeLine = closureActiveAt(line, time);
  const wholeLineOpacity = wholeLine ? closureTraceOpacity(line, time) : 1;
  const nodesAtT = lineNodesAt(line, state, time);
  const baseStIds = nodesAtT.filter((n): n is StationStop => n.type === 'station').map((n) => n.id);
  const hasTailWp = !line.circular && nodesAtT.length > 0 && baseStIds.length > 0 && nodesAtT[nodesAtT.length - 1].type === 'waypoint';
  const stIds = hasTailWp ? [...baseStIds, TAIL_ID] : baseStIds;
  const broken = brokenLinksInNodes(nodesAtT, time);
  const closedLoop = Boolean(line.circular && broken.size === 0 && stIds.length >= 3);
  /** A closed section is only drawn while it is still one piece of the line (no cut inside it). */
  const closureLinks = (from: string, to: string): number[] => {
    const base = linkIndicesBetween(stIds, closedLoop, from, to);
    return base.some((i) => broken.has(i)) ? [] : base;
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
  const nameOf = (id: string, lineId?: string) => {
    if (id === HEAD_ID) return 'start of line';
    if (id === TAIL_ID) return 'end of line';
    if (isRetiredId(id)) {
      const ref = id.slice(RETIRED_PREFIX.length);
      const line = lineId ? state.lines[lineId] : undefined;
      const rb = line ? findRetiredBranch(line, ref) : undefined;
      if (rb) {
        const lastSt = [...rb.nodes].reverse().find((n): n is StationStop => n.type === 'station' && Boolean(state.stations[n.id]));
        if (lastSt) return stationNameAt(state.stations[lastSt.id], time);
        return rb.side === 'head' ? 'start of line' : 'end of line';
      }
      return 'end of line';
    }
    return state.stations[id] ? stationNameAt(state.stations[id], time) : id;
  };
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
      detail = lineNames ? `${lineNames} · ${t('Station only')}` : t('Station only');
    } else if (stationIds.length > 1 && segments.length === 0) {
      title = stationIds.length === 2 ? `${nameOf(stationIds[0])}, ${nameOf(stationIds[1])}` : t('{name} + {n} stations', { name: nameOf(stationIds[0]), n: stationIds.length - 1 });
      {
        const stations = stationIds.length === 1 ? t('{n} station', { n: 1 }) : t('{n} stations', { n: stationIds.length });
        detail = lineNames ? `${lineNames} · ${stations}` : stations;
      }
    } else if (segments.length === 1 && stationIds.length === 0) {
      title = `${nameOf(segments[0].fromStationId, segments[0].lineId)} – ${nameOf(segments[0].toStationId, segments[0].lineId)}`;
      detail = lineNames ? `${lineNames} · ${t('Track section')}` : t('Track section');
    } else if (segments.length === 1 && stationIds.length === 1 && (stationIds[0] === segments[0].fromStationId || stationIds[0] === segments[0].toStationId)) {
      title = nameOf(stationIds[0]);
      detail = t('{lines}Station & track ({from} – {to})', { lines: lineNames ? lineNames + ' · ' : '', from: nameOf(segments[0].fromStationId, segments[0].lineId), to: nameOf(segments[0].toStationId, segments[0].lineId) });
    } else {
      const parts: string[] = [];
      if (stationIds.length) parts.push(stationIds.length === 1 ? t('{n} station', { n: 1 }) : t('{n} stations', { n: stationIds.length }));
      if (segments.length) parts.push(segments.length === 1 ? t('{n} track', { n: 1 }) : t('{n} tracks', { n: segments.length }));
      title = parts.join(' & ') || t('Closure');
      detail = lineNames || t('Network closure');
    }
  } else {
    const parts: string[] = [];
    if (stationIds.length) parts.push(stationIds.length === 1 ? t('{n} station', { n: 1 }) : t('{n} stations', { n: stationIds.length }));
    if (segments.length) parts.push(segments.length === 1 ? t('{n} track', { n: 1 }) : t('{n} tracks', { n: segments.length }));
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
      title: stillClosed ? t('{name}: closure ended', { name: target.title }) : kind === 'close' ? t('{name}: closed', { name: target.title }) : t('{name}: reopened', { name: target.title }),
      detail: stillClosed ? `${target.detail} | ${t('Another closure remains')}` : target.detail,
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
    const allNodes = allLineNodes(l);
    const d = lineEffectiveDate(l, state);
    if (d !== null) {
      const nodesAtOpen = lineNodesAt(l, state, d);
      const starts = nodesAtOpen.flatMap((n, i) => (n.type === 'station' && stopStartedAt(l.id, n.id, state, d) ? [i] : []));
      const stationsTellTheStory = starts.some((i) => parseDate(state.stations[nodesAtOpen[i].id]?.openDate) === d);
      if (starts.length && !stationsTellTheStory) {
        const route = nodesAtOpen.slice(starts[0], starts[starts.length - 1] + 1);
        const pts = pointsAt(route, d);
        const openId = lineIdentityAt(l, d);
        evs.push({ id: 'ev_line_' + l.id, date: isoDate(d), ts: d, kind: 'line', title: t('Line {label} opens', { label: openId.label }), detail: openId.displayName,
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
          const nodesAtRename = lineNodesAt(l, state, r.ts);
          const started = nodesAtRename.flatMap((n, i) => (n.type === 'station' && stopStartedAt(l.id, n.id, state, r.ts) ? [i] : []));
          const activeNodes = started.length >= 2 ? nodesAtRename.slice(started[0], started[started.length - 1] + 1) : nodesAtRename;
          const pts = pointsAt(activeNodes, r.ts);
          if (pts.length) {
            const prevDisplay = prevTitle || `Line ${prevLabel}`;
            const nextDisplay = nextTitle || `Line ${nextLabel}`;
            evs.push({
              id: `ev_linerename_${l.id}_${r.id}`, date: r.date, ts: r.ts, kind: 'rename',
              title: nextDisplay !== prevDisplay ? `${prevDisplay} → ${nextDisplay}` : `${nextDisplay} (${prevLabel} → ${nextLabel})`,
              detail: nextLabel !== prevLabel && nextDisplay !== prevDisplay ? t('Badge {from} → {to} | Line renamed', { from: prevLabel, to: nextLabel }) : t('Line renamed'),
              latlng: centroid(pts), focusPoints: pts.length > 1 ? pts : undefined, highlightPts: stationPtsOf(activeNodes), lineId: l.id, color: l.bg,
            });
          }
        }
        prevLabel = nextLabel;
        prevTitle = nextTitle;
      }
    }

    appendClosureEvents(evs, l, (time) => {
      const nodesAtClose = lineNodesAt(l, state, time);
      return {
        id: `line_${l.id}`, title: lineIdentityAt(l, time).displayName, detail: t('Entire line'), lineId: l.id, color: l.bg,
        points: pointsAt(nodesAtClose, time), highlightPts: stationPtsOf(nodesAtClose),
      };
    });
    for (const section of l.sectionClosures ?? []) {
      const from = state.stations[section.fromStationId];
      const to = state.stations[section.toStationId];
      if (!from || !to) continue;
      const nodes = nodesInSection(l, section, state);
      appendClosureEvents(evs, section, (time) => ({
        id: `section_${l.id}_${section.id}`, title: t('{from} to {to}', { from: stationNameAt(from, time), to: stationNameAt(to, time) }),
        detail: `${lineIdentityAt(l, time).displayName} | ${t('Track section')}`, lineId: l.id, color: l.bg,
        points: pointsAt(nodes, time), highlightPts: [nodePos({ type: 'station', id: from.id }, state, time) ?? from.latlng, nodePos({ type: 'station', id: to.id }, state, time) ?? to.latlng],
      }));
    }
    // Track extensions: waypoint runs that appear on their own date (after the neighbouring
    // station is already open) get a beat, so the stripe grows exactly then — not earlier.
    if (!l.circular) {
      const lineOpen = lineEffectiveDate(l, state);
      const stationStarts = new Set<number>();
      allNodes.forEach((n) => {
        if (n.type !== 'station') return;
        const s = stopEffectiveStart(l.id, n.id, state);
        if (s !== null) stationStarts.add(s);
      });
      const wpDates = new Set<number>();
      allNodes.forEach((n) => {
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
          title: t('Line {label}: track extended', { label: id.label }), detail: id.displayName,
          latlng: centroid(pts), focusPoints: pts, highlightPts: [], lineId: l.id, color: lineStyleAt(l, t0).bg,
        });
      }
    }

    allNodes.forEach((n) => {
      if (n.type !== 'waypoint' || !Array.isArray(n.events)) return;
      n.events.forEach((e, i) => {
        const ts = parseDate(e.date);
        if (ts !== null && i > 0) {
          evs.push({ id: `ev_${n.id}_${i}`, date: e.date as string, ts, kind: 'wpmove', title: t('Alignment update'),
            detail: t('{line} route adjusted', { line: lineIdentityAt(l, ts).displayName }), latlng: e.latlng, highlightPts: [], lineId: l.id, waypointId: n.id, wpEventIndex: i, color: l.bg });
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
      detail: stationClosureScope(st) === 'adjacent' ? t('Station and adjacent tracks') : t('Station only'),
      stationId: st.id, lineId: firstLine?.id, color, points: [posAt(time)], highlightPts: [posAt(time)],
    }), (time) => stationClosedAt(st.id, state, time));

    const d = parseDate(st.openDate);
    if (d !== null) {
      const ready = linesOfStation(state, st.id, d).map((id) => state.lines[id]).filter(Boolean);
      evs.push({ id: 'ev_st_' + st.id, date: isoDate(d), ts: d, kind: 'station', title: stationNameAt(st, d),
        detail: ready.length ? `${ready.map((l) => lineIdentityAt(l, d).displayName).join(' / ')} | ${t('Station opened')}` : t('Station opened'),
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
            detail: ready.length ? `${ready.map((l) => lineIdentityAt(l, r.ts).displayName).join(' / ')} | ${t('Station renamed')}` : t('Station renamed'),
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
        title: t('{name}: relocated', { name: stationNameAt(st, moveTs) }),
        detail: ready.length ? `${ready.map((l) => lineIdentityAt(l, moveTs).displayName).join(' / ')} | ${t('Station relocated')}` : t('Station relocated'),
        latlng: to, focusPoints: [from, to], highlightPts: [to], stationId: st.id, lineId: ready[0]?.id ?? firstLine?.id, color: ready[0]?.bg ?? color });
    }

    const entries = Array.from(scheduleFor(state).stops.get(st.id) ?? []);
    const interchange = scheduleFor(state).interchanges.get(st.id);
    if (interchange !== undefined && interchange !== null && interchange !== d) {
      const ready = linesOfStation(state, st.id, interchange).map((id) => state.lines[id]).filter(Boolean);
      const newLine = ready.find((line) => !stopStartedAt(line.id, st.id, state, interchange - 1));
      evs.push({ id: `ev_interchange_${st.id}`, date: isoDate(interchange), ts: interchange, kind: 'transfer',
        title: t('{name}: transfer opens', { name: stationNameAt(st, interchange) }),
        detail: ready.map((line) => lineIdentityAt(line, interchange).displayName).join(' / '),
        latlng: posAt(interchange), highlightPts: [posAt(interchange)], stationId: st.id, lineId: newLine?.id, color: newLine?.bg ?? color });
    }
    const dates = new Set(entries.map(([, date]) => date));
    for (const time of dates) {
      if (time === null || time === d || time === interchange) continue;
      const newLines = entries.filter(([, date]) => date === time).map(([id]) => state.lines[id]);
      if (!newLines.some((line) => lineEffectiveDate(line, state) !== time)) continue;
      evs.push({ id: `ev_stop_${st.id}_${time}`, date: isoDate(time), ts: time, kind: 'station', title: t('{name}: service begins', { name: stationNameAt(st, time) }),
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
      evs.push({ id: `ev_transfer_${tr.id}`, date: isoDate(time), ts: time, kind: 'transfer', title: t('{from} to {to}', { from: stationNameAt(a, time), to: stationNameAt(b, time) }),
        detail: t('Transfer passage opens'), latlng: centroid([pa, pb]), focusPoints: [pa, pb], highlightPts: [pa, pb], color: '#465764' });
    }
    // Passage closing/reopening is its own dated event, independent of station closures.
    appendClosureEvents(evs, tr, (when) => {
      const pa = stationPositionAt(a, when);
      const pb = stationPositionAt(b, when);
      return {
        id: `transfer_${tr.id}`, title: t('{from} to {to}', { from: stationNameAt(a, when), to: stationNameAt(b, when) }),
        detail: t('Transfer passage'), color: '#465764', points: [pa, pb], highlightPts: [pa, pb],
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
      detail: t('Note'), latlng: noteCenter, highlightPts: [], color: '#0b5fd1' });
  }

  // Vehicles of the working rolling stock: on their date the card takes the stage, and the camera
  // frames the lines the vehicle runs on (or the whole network, when it is not tied to a line).
  for (const vehicle of Object.values(state.vehicles ?? {})) {
    if (!vehicle) continue;
    const ts = parseDate(vehicle.date);
    if (ts === null) continue;
    const ridden = (Array.isArray(vehicle.lineIds) ? vehicle.lineIds : [])
      .map((id) => state.lines[id])
      .filter((l): l is Line => Boolean(l));
    const pts = ridden.flatMap((l) => pointsAt(allLineNodes(l), ts));
    const stops = ridden.flatMap((l) => stationPtsOf(allLineNodes(l)));
    const lineNames = ridden.map((l) => lineIdentityAt(l, ts).displayName);
    evs.push({
      id: `ev_vehicle_${vehicle.id}`,
      date: isoDate(ts),
      ts,
      kind: 'vehicle',
      title: vehicle.name.trim() || t('Rolling stock'),
      detail: lineNames.length ? lineNames.join(' · ') : t('Whole network'),
      latlng: pts.length ? centroid(pts) : noteCenter,
      focusPoints: pts.length ? pts : undefined,
      highlightPts: stops,
      vehicleId: vehicle.id,
      color: ridden[0] ? lineStyleAt(ridden[0], ts).bg : '#54606e',
    });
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
  Object.values(state.lines).forEach((l) => allLineNodes(l).forEach((nd) => {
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
  Object.values(state.lines).forEach((l) => allLineNodes(l).forEach((n) => {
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
    allLines.find((l) => allLineNodes(l).some((n) => n.type === 'station' && n.id === stId));
  if (!line) return 0;
  let nodes = lineNodesAt(line, state, time);
  let idx = nodes.findIndex((n) => n.type === 'station' && n.id === stId);
  if (idx < 0) {
    // Closed station inside a retired branch: orient along that retired branch!
    const rb = (line.retiredBranches ?? []).find((b) => b.nodes.some((n) => n.type === 'station' && n.id === stId));
    if (rb && state.stations[rb.anchorId]) {
      const chain: LineNode[] = [{ type: 'station', id: rb.anchorId }, ...rb.nodes];
      nodes = rb.side === 'head' ? [...chain].reverse() : chain;
      idx = nodes.findIndex((n) => n.type === 'station' && n.id === stId);
    }
  }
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
  const line = Object.values(state.lines).find((l) => allLineNodes(l).some((n) => n.type === 'station' && n.id === stId));
  if (!line) return { prevName: null, nextName: null };
  const stops = (time !== undefined ? lineNodesAt(line, state, time) : line.nodes)
    .filter((n): n is StationStop => n.type === 'station' && Boolean(state.stations[n.id]));
  const i = stops.findIndex((s) => s.id === stId);
  if (i < 0) return { prevName: null, nextName: null };
  const circular = Boolean(line.circular && stops.length >= 3);
  const prevStop = i > 0 ? stops[i - 1] : circular ? stops[stops.length - 1] : null;
  const nextStop = i < stops.length - 1 ? stops[i + 1] : circular ? stops[0] : null;
  const nameOf = (stop: StationStop | null) => (stop && state.stations[stop.id] ? stationNameAt(state.stations[stop.id], time) : null);
  return { prevName: nameOf(prevStop), nextName: nameOf(nextStop) };
}

// ---------- permanent-closure continuation & smart end detection ----------

export interface ClosedEndInfo {
  side: 'tail' | 'head';
  /** Index in `line.nodes` of the last open station before the permanently closed end. */
  anchorIdx: number;
  anchorId: string;
  closureId: string;
  closeDate: string;
  seg: ClosureSegment;
}

/**
 * Detect permanently closed tail and/or head ends of `line.nodes` active on date `t`
 * (closures that have not been retired into `line.retiredBranches` yet).
 * Used by MapView to avoid snapping new points onto dead/vanished ends and by App
 * to auto-retire them when the user extends from the last open station.
 */
export function findPermanentClosedEndsAt(line: Line, state: AppState, t: number): { tail?: ClosedEndInfo; head?: ClosedEndInfo } {
  if (line.circular) return {};
  const permClosures = Object.values(state.closures ?? {}).filter((cl) => {
    const p = readClosurePeriod(cl);
    return p !== null && p.end === null && p.start <= t && cl.segments.some((s) => s.lineId === line.id);
  });
  if (!permClosures.length) return {};

  const stEntries: { nodeIdx: number; id: string }[] = [];
  line.nodes.forEach((n, i) => {
    if (n.type === 'station' && state.stations[n.id] && stationVisibleAt(n.id, state, t)) {
      stEntries.push({ nodeIdx: i, id: n.id });
    }
  });
  if (!stEntries.length) return {};

  const closureForLink = (a: string, b: string): { cl: NetworkClosure; seg: ClosureSegment } | null => {
    for (const cl of permClosures) {
      for (const seg of cl.segments) {
        if (seg.lineId !== line.id) continue;
        if (sameClosureSegment(seg, { lineId: line.id, fromStationId: a, toStationId: b }, false)) {
          return { cl, seg };
        }
      }
    }
    return null;
  };

  const out: { tail?: ClosedEndInfo; head?: ClosedEndInfo } = {};

  // Check tail (walking inward from the far end of line.nodes)
  const lastSt = stEntries[stEntries.length - 1];
  const hasTrailingWps = line.nodes.slice(lastSt.nodeIdx + 1).some((n) => n.type === 'waypoint' && waypointRetireTs(n, state) === null && waypointVisibleAt(n, t));
  if (hasTrailingWps) {
    const hit = closureForLink(lastSt.id, TAIL_ID);
    if (hit) {
      out.tail = { side: 'tail', anchorIdx: lastSt.nodeIdx, anchorId: lastSt.id, closureId: hit.cl.id, closeDate: hit.cl.closeDate, seg: hit.seg };
    }
  }
  if (!out.tail && stEntries.length >= 2) {
    let idx = stEntries.length - 1;
    let lastHit: { cl: NetworkClosure; seg: ClosureSegment } | null = null;
    while (idx > 0) {
      const hit = closureForLink(stEntries[idx - 1].id, stEntries[idx].id);
      if (!hit) break;
      lastHit = hit;
      idx--;
    }
    if (lastHit && idx < stEntries.length - 1) {
      // Only treat as a closed tail if the anchor station itself is still open!
      const anchor = stEntries[idx];
      if (!stationClosedAt(anchor.id, state, t)) {
        out.tail = { side: 'tail', anchorIdx: anchor.nodeIdx, anchorId: anchor.id, closureId: lastHit.cl.id, closeDate: lastHit.cl.closeDate, seg: lastHit.seg };
      }
    }
  }

  // Check head (walking inward from index 0)
  const firstSt = stEntries[0];
  const hasLeadingWps = line.nodes.slice(0, firstSt.nodeIdx).some((n) => n.type === 'waypoint' && waypointRetireTs(n, state) === null && waypointVisibleAt(n, t));
  if (hasLeadingWps) {
    const hit = closureForLink(HEAD_ID, firstSt.id);
    if (hit) {
      out.head = { side: 'head', anchorIdx: firstSt.nodeIdx, anchorId: firstSt.id, closureId: hit.cl.id, closeDate: hit.cl.closeDate, seg: hit.seg };
    }
  }
  if (!out.head && stEntries.length >= 2) {
    let idx = 0;
    let lastHit: { cl: NetworkClosure; seg: ClosureSegment } | null = null;
    while (idx < stEntries.length - 1) {
      const hit = closureForLink(stEntries[idx].id, stEntries[idx + 1].id);
      if (!hit) break;
      lastHit = hit;
      idx++;
    }
    if (lastHit && idx > 0) {
      const anchor = stEntries[idx];
      if (!stationClosedAt(anchor.id, state, t)) {
        out.head = { side: 'head', anchorIdx: anchor.nodeIdx, anchorId: anchor.id, closureId: lastHit.cl.id, closeDate: lastHit.cl.closeDate, seg: lastHit.seg };
      }
    }
  }

  return out;
}

/** Permanent closures on `lineId` that can be continued from `stationId`. */
export function permanentClosuresForStation(state: AppState, lineId: string, stationId: string): { closure: NetworkClosure; seg: ClosureSegment }[] {
  const line = state.lines[lineId];
  if (!line) return [];
  const out: { closure: NetworkClosure; seg: ClosureSegment }[] = [];
  for (const cl of Object.values(state.closures ?? {})) {
    const p = readClosurePeriod(cl);
    if (!p || p.end !== null) continue;
    if (cl.stationIds.includes(stationId)) continue;
    for (const seg of cl.segments) {
      if (seg.lineId !== lineId) continue;
      if (seg.fromStationId === stationId || seg.toStationId === stationId) {
        out.push({ closure: cl, seg });
        break;
      }
    }
  }
  return out;
}

export interface RetireBranchResult {
  line: Line;
  closure: NetworkClosure;
  dir: 'after' | 'before';
  /** Node id (station or last added node) the next click should attach to. */
  anchorId: string;
  cutFrom: string;
}

/**
 * Retire a permanently closed section of `line` starting from open station `fromStationId`
 * so the line can be continued cleanly without dead nodes or broken splines.
 * - Tail / head closures (open ends OR 1+ closed stations to an end of the line) move cleanly
 *   into `line.retiredBranches`, leaving `line.nodes` ending right at `fromStationId`.
 * - True middle cuts (open stations remain beyond the closed link) move only the interior
 *   waypoints into `line.retiredBranches` and place `breakFrom` at the cut boundary.
 * - Already-retired branches simply resume from the current tip of that side without touching
 *   any newly placed waypoints or stations.
 */
export function retireClosedBranch(
  state: AppState,
  lineId: string,
  closureId: string,
  fromStationId: string,
  seg: ClosureSegment,
): RetireBranchResult | null {
  const line = state.lines[lineId];
  const cl = state.closures?.[closureId];
  if (!line || !cl) return null;
  const cutFrom = cl.closeDate;
  const fromIdx = line.nodes.findIndex((n) => n.type === 'station' && n.id === fromStationId);
  if (fromIdx < 0) return null;

  const otherId = seg.fromStationId === fromStationId ? seg.toStationId : seg.fromStationId;

  // Already retired into a RetiredBranch (or legacy __retired__): simply resume from the active tip!
  if (isRetiredId(otherId)) {
    const ref = otherId.slice(RETIRED_PREFIX.length);
    const rb = findRetiredBranch(line, ref);
    const side: 'tail' | 'head' = rb ? rb.side : fromIdx >= line.nodes.length / 2 ? 'tail' : 'head';
    const dir: 'after' | 'before' = side === 'tail' ? 'after' : 'before';
    // Resume from the current tip of the active line on that side (ignoring any legacy retiredBy waypoints).
    const live = line.nodes.filter((n) => n.type === 'station' || waypointRetireTs(n, state) === null);
    const anchorId = live.length
      ? (dir === 'after' ? live[live.length - 1].id : live[0].id)
      : fromStationId;
    return { line, closure: cl, dir, anchorId, cutFrom };
  }

  // Case 1: Open end (TAIL_ID or HEAD_ID) — move all trailing/leading waypoints into RetiredBranch.
  if (otherId === TAIL_ID || otherId === HEAD_ID) {
    const side: 'tail' | 'head' = otherId === TAIL_ID ? 'tail' : 'head';
    const dir: 'after' | 'before' = side === 'tail' ? 'after' : 'before';
    const past = side === 'tail' ? line.nodes.slice(fromIdx + 1) : line.nodes.slice(0, fromIdx).reverse();
    const moved = past.filter((n) => n.type === 'waypoint' && !n.retiredBy);
    const remaining = side === 'tail' ? line.nodes.slice(0, fromIdx + 1) : line.nodes.slice(fromIdx);
    const rb: RetiredBranch = { id: genId(), closureId: cl.id, anchorId: fromStationId, side, nodes: moved };
    const rid = RETIRED_PREFIX + rb.id;
    const nextClosure: NetworkClosure = {
      ...cl,
      segments: cl.segments.map((s) => (sameClosureSegment(s, seg, false)
        ? (side === 'tail' ? { lineId, fromStationId, toStationId: rid } : { lineId, fromStationId: rid, toStationId: fromStationId })
        : s)),
    };
    const nextLine: Line = {
      ...line,
      nodes: remaining,
      retiredBranches: [...(line.retiredBranches ?? []), rb],
    };
    return { line: nextLine, closure: nextClosure, dir, anchorId: fromStationId, cutFrom };
  }

  // Case 2: Station-to-station segment. Check whether we already cut/continued it before!
  const existingCont = (cl.continuations ?? []).find((c) => c.lineId === lineId && c.anchorId === fromStationId && c.farId === otherId);
  if (existingCont) {
    // Resume cleanly from the current tip of the branch on `existingCont.dir` without retiring anything new!
    const cutIdx = line.nodes.findIndex((n) => parseDate(n.breakFrom) !== null && n.id === existingCont.cutId);
    const anchorId = existingCont.dir === 'after'
      ? (cutIdx > 0 ? line.nodes[cutIdx - 1].id : fromStationId)
      : (cutIdx >= 0 ? line.nodes[cutIdx].id : fromStationId);
    return { line, closure: cl, dir: existingCont.dir, anchorId, cutFrom };
  }

  const otherIdx = line.nodes.findIndex((n) => n.type === 'station' && n.id === otherId);
  if (otherIdx < 0 || otherIdx === fromIdx) return null;

  const side: 'tail' | 'head' = otherIdx > fromIdx ? 'tail' : 'head';
  const dir: 'after' | 'before' = side === 'tail' ? 'after' : 'before';

  // Legacy repair: if an older saved project already placed `breakFrom` on `otherId` (or `fromStationId`)
  // and inserted new nodes between them, move ONLY the old closed tail/head (past the cut) into
  // `RetiredBranch` while keeping all already-built new nodes intact!
  const legacyCutNode = side === 'tail' ? line.nodes[otherIdx] : line.nodes[fromIdx];
  if (legacyCutNode?.breakFrom) {
    const lo = Math.min(fromIdx, otherIdx);
    const hi = Math.max(fromIdx, otherIdx);
    const between = line.nodes.slice(lo + 1, hi);
    const oldRetiredWps = between.filter((n) => n.type === 'waypoint' && n.retiredBy === cl.id);
    const newBranchNodes = between.filter((n) => !(n.type === 'waypoint' && n.retiredBy === cl.id));
    const oldEndNodes = side === 'tail'
      ? [...oldRetiredWps, ...line.nodes.slice(otherIdx).map((n, k) => (k === 0 ? { ...n, breakFrom: null } : n))]
      : [...oldRetiredWps.reverse(), ...line.nodes.slice(0, otherIdx + 1).reverse()];
    const kept = side === 'tail'
      ? [...line.nodes.slice(0, fromIdx + 1), ...newBranchNodes]
      : [...newBranchNodes, ...line.nodes.slice(fromIdx).map((n, k) => (k === 0 ? { ...n, breakFrom: null } : n))];
    const rb: RetiredBranch = { id: genId(), closureId: cl.id, anchorId: fromStationId, side, nodes: oldEndNodes };
    const rid = RETIRED_PREFIX + rb.id;
    const oldStSet = new Set(oldEndNodes.filter((n) => n.type === 'station').map((n) => n.id));
    oldStSet.add(fromStationId);
    let replaced = false;
    const nextSegments: ClosureSegment[] = [];
    for (const s of cl.segments) {
      if (s.lineId === lineId && oldStSet.has(s.fromStationId) && oldStSet.has(s.toStationId)) {
        if (!replaced) {
          nextSegments.push(side === 'tail' ? { lineId, fromStationId, toStationId: rid } : { lineId, fromStationId: rid, toStationId: fromStationId });
          replaced = true;
        }
      } else nextSegments.push(s);
    }
    if (!replaced) nextSegments.push(side === 'tail' ? { lineId, fromStationId, toStationId: rid } : { lineId, fromStationId: rid, toStationId: fromStationId });
    const anchorId = side === 'tail' ? kept[kept.length - 1]?.id ?? fromStationId : kept[0]?.id ?? fromStationId;
    return {
      line: { ...line, nodes: kept, retiredBranches: [...(line.retiredBranches ?? []), rb] },
      closure: { ...cl, segments: nextSegments },
      dir,
      anchorId,
      cutFrom,
    };
  }

  const pastNodes = side === 'tail' ? line.nodes.slice(fromIdx + 1) : line.nodes.slice(0, fromIdx).reverse();
  const pastStations = pastNodes.filter((n): n is StationStop => n.type === 'station' && Boolean(state.stations[n.id]));

  // Check if all station-to-station links past `fromStationId` toward this end are permanently closed
  // (or there is only that single terminal station past `fromStationId`).
  const isClosedInCl = (a: string, b: string) =>
    cl.segments.some((s) => s.lineId === lineId && sameClosureSegment(s, { lineId, fromStationId: a, toStationId: b }, Boolean(line.circular)));
  let allPastClosed = !line.circular;
  if (allPastClosed) {
    let prev = fromStationId;
    for (const st of pastStations) {
      if (!isClosedInCl(prev, st.id)) {
        // If `st` is strictly beyond `otherId` and NOT closed in `cl`, keep it on the active line (middle cut).
        if (prev !== fromStationId) { allPastClosed = false; break; }
      }
      prev = st.id;
    }
  }

  if (allPastClosed) {
    // Entire tail/head is permanently retired — move ALL pastNodes out of `line.nodes`!
    const remaining = side === 'tail' ? line.nodes.slice(0, fromIdx + 1) : line.nodes.slice(fromIdx);
    const rb: RetiredBranch = {
      id: genId(),
      closureId: cl.id,
      anchorId: fromStationId,
      side,
      nodes: pastNodes.filter((n) => n.type === 'station' || !n.retiredBy),
    };
    const rid = RETIRED_PREFIX + rb.id;
    const retiredSet = new Set<string>([fromStationId, ...pastStations.map((s) => s.id), side === 'tail' ? TAIL_ID : HEAD_ID]);
    let replaced = false;
    const nextSegments: ClosureSegment[] = [];
    for (const s of cl.segments) {
      const onThisRetiredTail = s.lineId === lineId && retiredSet.has(s.fromStationId) && retiredSet.has(s.toStationId)
        && !(s.fromStationId === fromStationId && s.toStationId === fromStationId);
      if (onThisRetiredTail) {
        if (!replaced) {
          nextSegments.push(side === 'tail'
            ? { lineId, fromStationId, toStationId: rid }
            : { lineId, fromStationId: rid, toStationId: fromStationId });
          replaced = true;
        }
      } else {
        nextSegments.push(s);
      }
    }
    if (!replaced) {
      nextSegments.push(side === 'tail'
        ? { lineId, fromStationId, toStationId: rid }
        : { lineId, fromStationId: rid, toStationId: fromStationId });
    }
    const nextLine: Line = {
      ...line,
      nodes: remaining,
      retiredBranches: [...(line.retiredBranches ?? []), rb],
    };
    return { line: nextLine, closure: { ...cl, segments: nextSegments }, dir, anchorId: fromStationId, cutFrom };
  }

  // Case 3: True middle cut — open stations remain past `otherId`.
  // Extract interior waypoints between `fromIdx` and `otherIdx` into a RetiredBranch with `farId`,
  // remove them from `line.nodes`, and put `breakFrom` on `cutId`.
  const lo = Math.min(fromIdx, otherIdx);
  const hi = Math.max(fromIdx, otherIdx);
  const rawInterior = line.nodes.slice(lo + 1, hi).filter((n): n is WaypointNode => n.type === 'waypoint' && !n.retiredBy);
  const interior = side === 'tail' ? rawInterior : [...rawInterior].reverse();
  const interiorSet = new Set(rawInterior.map((w) => w.id));
  const cutId = otherIdx > fromIdx ? otherId : fromStationId;
  const nextNodes = line.nodes
    .filter((n) => !(n.type === 'waypoint' && interiorSet.has(n.id)))
    .map((n) => (n.type === 'station' && n.id === cutId ? { ...n, breakFrom: cutFrom } : n));
  const rb: RetiredBranch = {
    id: genId(),
    closureId: cl.id,
    anchorId: fromStationId,
    farId: otherId,
    side,
    nodes: interior,
  };
  const nextLine: Line = {
    ...line,
    nodes: nextNodes,
    retiredBranches: [...(line.retiredBranches ?? []), rb],
  };
  const known = cl.continuations ?? [];
  const nextClosure: NetworkClosure = {
    ...cl,
    continuations: [...known, { lineId, anchorId: fromStationId, farId: otherId, cutId, dir }],
  };
  return { line: nextLine, closure: nextClosure, dir, anchorId: fromStationId, cutFrom };
}
