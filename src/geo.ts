import type {
  AppState, ClosureDates, LatLng, Line, LineNode, MapEvent, SectionClosure, Station,
  StationClosureScope, StationStop, Transfer, WaypointNode, WPEvent,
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
  if (n.type === 'station') return state.stations[n.id]?.latlng ?? null;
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

const schedules = new WeakMap<AppState, ServiceSchedule>();

function scheduleFor(state: AppState): ServiceSchedule {
  const cached = schedules.get(state);
  if (cached) return cached;
  const lines = new Map<string, Opening>();
  const stops = new Map<string, Map<string, Opening>>();
  const stations = new Map(Object.values(state.stations).map((st) => [st.id, parseDate(st.openDate)] as const));

  for (const line of Object.values(state.lines)) {
    const members = line.nodes.filter((n): n is StationStop => n.type === 'station' && stations.has(n.id));
    const localDates = members.map((n) => latestOpening(stations.get(n.id) ?? null, parseDate(n.openDate)));
    const dated = localDates.filter((date): date is number => date !== null);
    const opening = parseDate(line.openDate) ?? (dated.length ? Math.min(...dated) : null);
    lines.set(line.id, opening);
    members.forEach((node, i) => {
      const service = latestOpening(opening, localDates[i]);
      const entries = stops.get(node.id) ?? new Map<string, Opening>();
      const existing = entries.get(line.id);
      entries.set(line.id, existing === undefined ? service : existing === null || service === null ? null : Math.min(existing, service));
      stops.set(node.id, entries);
    });
  }

  for (const [id, opening] of stations) {
    if (opening === null) stations.set(id, firstService(stops.get(id)));
  }
  const interchanges = new Map<string, Opening>();
  for (const [id, memberships] of stops) {
    if (memberships.size < 2) continue;
    const dates = [...memberships.values()].sort((a, b) => a === b ? 0 : a === null ? -1 : b === null ? 1 : a - b);
    interchanges.set(id, latestOpening(dates[1], parseDate(state.stations[id].transferDate)));
  }
  const schedule = { lines, stations, stops, interchanges };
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

export function readClosurePeriod(dates: ClosureDates): { start: number; end: number | null } | null {
  const start = parseDate(dates.closeDate);
  const end = parseDate(dates.reopenDate);
  if (start === null || (dates.reopenDate && (end === null || end <= start))) return null;
  return { start, end };
}

export function closureActiveAt(dates: ClosureDates, time: number): boolean {
  const period = readClosurePeriod(dates);
  return period !== null && time >= period.start && (period.end === null || time < period.end);
}

export function stationClosureScope(station: Station): StationClosureScope {
  // The historical method is kept as the fallback for projects saved without an explicit scope:
  // an undated station is "station only"; a dated station closes its adjacent tracks too.
  return station.closeScope ?? (station.closeDate ? 'adjacent' : 'station');
}

export function stationClosedAt(sid: string, state: AppState, simT: number): boolean {
  const st = state.stations[sid];
  if (!st || !stationVisibleAt(sid, state, simT)) return false;
  if (closureActiveAt(st, simT)) return true;
  const lineIds = linesOfStation(state, sid, simT);
  return lineIds.length > 0 && lineIds.every((id) => closureActiveAt(state.lines[id], simT));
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

export function lineClosureState(line: Line, state: AppState, time: number) {
  const wholeLine = closureActiveAt(line, time);
  const adjacent = new Set<string>();
  for (const node of line.nodes) {
    const st = node.type === 'station' ? state.stations[node.id] : undefined;
    if (st && stationClosureScope(st) === 'adjacent' && closureActiveAt(st, time)) adjacent.add(st.id);
  }
  const spans = (line.sectionClosures ?? [])
    .filter((section) => closureActiveAt(section, time))
    .map((section) => new Map(nodesInSection(line, section)
      .filter((node) => node.type === 'station')
      .map((node, index) => [node.id, index])));

  return {
    wholeLine,
    trackClosed: (from: string, to: string) => wholeLine || adjacent.has(from) || adjacent.has(to) ||
      spans.some((span) => {
        const start = span.get(from);
        const end = span.get(to);
        return start !== undefined && end !== undefined && start < end;
      }),
  };
}

function centroid(pts: LatLng[]): LatLng {
  let la = 0, ln = 0;
  pts.forEach((p) => { la += p[0]; ln += p[1]; });
  return [la / pts.length, ln / pts.length];
}

function appendClosureEvents(
  events: MapEvent[],
  dates: ClosureDates,
  target: Pick<MapEvent, 'id' | 'title' | 'detail' | 'color' | 'lineId' | 'stationId'>,
  pointsAt: (time: number) => LatLng[],
  stillClosedAt?: (time: number) => boolean,
) {
  const period = readClosurePeriod(dates);
  if (!period || !dates.closeDate) return;
  const append = (kind: 'close' | 'reopen', date: string, ts: number) => {
    const points = pointsAt(ts);
    if (!points.length) return;
    const stillClosed = kind === 'reopen' && stillClosedAt?.(ts);
    events.push({
      ...target,
      id: `ev_${kind}_${target.id}`,
      title: stillClosed ? `${target.title}: closure ended` : `${target.title} ${kind === 'close' ? 'closed' : 'reopened'}`,
      detail: stillClosed ? `${target.detail} | Another closure remains` : target.detail,
      kind, date, ts,
      latlng: centroid(points),
      focusPoints: points.length > 1 ? points : undefined,
      color: kind === 'close' || stillClosed ? '#8a8f98' : target.color,
    });
  };
  append('close', dates.closeDate, period.start);
  if (dates.reopenDate && period.end !== null) append('reopen', dates.reopenDate, period.end);
}

/** Derive service changes, closures, reopenings and waypoint moves from the project. */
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
        evs.push({
          id: 'ev_line_' + l.id,
          date: isoDate(d),
          ts: d,
          kind: 'line',
          title: `Line ${l.label} opens`,
          detail: l.title || `Line ${l.label}`,
          latlng: centroid(pts),
          focusPoints: pts,
          lineId: l.id,
          color: l.bg,
        });
      }
    }
    const lineName = l.title || `Line ${l.label}`;
    const pointsAt = (nodes: LineNode[], time: number) =>
      nodes.map((n) => nodePos(n, state, time)).filter((p): p is LatLng => p !== null);
    appendClosureEvents(evs, l, {
      id: `line_${l.id}`, title: lineName, detail: 'Entire line', lineId: l.id, color: l.bg,
    }, (time) => pointsAt(l.nodes, time));
    for (const section of l.sectionClosures ?? []) {
      const from = state.stations[section.fromStationId];
      const to = state.stations[section.toStationId];
      if (!from || !to) continue;
      const nodes = nodesInSection(l, section);
      const stops = nodes.filter((node) => node.type === 'station');
      appendClosureEvents(evs, section, {
        id: `section_${l.id}_${section.id}`,
        title: `${from.name} to ${to.name}`,
        detail: `${lineName} | Track section`,
        lineId: l.id,
        color: l.bg,
      }, (time) => pointsAt(nodes, time), (time) => {
        const status = lineClosureState(l, state, time);
        return stops.some((stop, i) => i > 0 && status.trackClosed(stops[i - 1].id, stop.id));
      });
    }
    l.nodes.forEach((n) => {
      if (n.type !== 'waypoint' || !Array.isArray(n.events)) return;
      n.events.forEach((e, i) => {
        const d = parseDate(e.date);
        if (d !== null && i > 0) {
          evs.push({
            id: `ev_${n.id}_${i}`,
            date: e.date as string,
            ts: d,
            kind: 'wpmove',
            title: 'Alignment update',
            detail: `${l.title || 'Line ' + l.label} route adjusted`,
            latlng: e.latlng,
            lineId: l.id,
            waypointId: n.id,
            wpEventIndex: i,
            color: l.bg,
          });
        }
      });
    });
  });

  Object.values(state.stations).forEach((st) => {
    const lids = linesOfStation(state, st.id);
    const firstLine = lids.length ? state.lines[lids[0]] : undefined;
    const color = firstLine?.bg ?? '#888';
    appendClosureEvents(evs, st, {
      id: `station_${st.id}`,
      title: st.name,
      detail: stationClosureScope(st) === 'adjacent' ? 'Station and adjacent tracks' : 'Station only',
      stationId: st.id,
      lineId: firstLine?.id,
      color,
    }, () => [st.latlng], (time) => stationClosedAt(st.id, state, time));

    const d = parseDate(st.openDate);
    if (d !== null) {
      const ready = linesOfStation(state, st.id, d).map((id) => state.lines[id]);
      const lineDetail = ready.map((l) => l.title || `Line ${l.label}`).join(' / ');
      evs.push({
        id: 'ev_st_' + st.id,
        date: isoDate(d),
        ts: d,
        kind: 'station',
        title: st.name,
        detail: lineDetail ? `${lineDetail} | Station opened` : 'Station opened',
        latlng: st.latlng,
        lineId: ready[0]?.id,
        stationId: st.id,
        color: ready[0]?.bg ?? '#888',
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
        title: `${st.name}: transfer opens`,
        detail: ready.map((line) => line.title || `Line ${line.label}`).join(' / '),
        latlng: st.latlng,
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
        title: `${st.name}: service begins`,
        detail: newLines.map((line) => line.title || `Line ${line.label}`).join(' / '),
        latlng: st.latlng,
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
      title: `${a.name} to ${b.name}`,
      detail: 'Transfer passage opens',
      latlng: centroid([a.latlng, b.latlng]),
      focusPoints: [a.latlng, b.latlng],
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
