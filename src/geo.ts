import type { AppState, LatLng, Line, LineNode, MapEvent, WPEvent, WaypointNode } from './types';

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
  const y = d.getFullYear();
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

export function linesOfStation(state: AppState, sid: string): string[] {
  return Object.values(state.lines)
    .filter((l) => l.nodes.some((n) => n.type === 'station' && n.id === sid))
    .map((l) => l.id);
}

/**
 * Effective opening timestamp for a station:
 * 1) station's own openDate if set,
 * 2) else earliest explicit line.openDate among lines containing the station,
 * 3) else null (undated / pre-existing).
 */
export function stationEffectiveDate(sid: string, state: AppState): number | null {
  const st = state.stations[sid];
  if (!st) return null;
  const own = parseDate(st.openDate);
  if (own !== null) return own;
  const lids = linesOfStation(state, sid);
  let minLine: number | null = null;
  for (const lid of lids) {
    const ld = parseDate(state.lines[lid]?.openDate);
    if (ld !== null && (minLine === null || ld < minLine)) minLine = ld;
  }
  return minLine;
}

/**
 * Whether a station is closed at simulated time `simT`.
 * Own closeDate (with optional reopenDate for temporary closures);
 * otherwise the station is closed while ALL lines containing it are closed.
 */
export function stationClosedAt(sid: string, state: AppState, simT: number): boolean {
  const st = state.stations[sid];
  if (!st) return false;
  const own = parseDate(st.closeDate);
  if (own !== null) {
    if (simT < own) return false;
    const reopen = parseDate(st.reopenDate);
    return reopen === null || simT < reopen;
  }
  const lids = linesOfStation(state, sid);
  if (!lids.length) return false;
  return lids.every((lid) => lineClosedAt(state.lines[lid], simT));
}

/**
 * Whether closing this station also closes the track to its neighbours.
 * Default: true. Stations closed because their lines are closed always
 * close their sections (the line closure handles that).
 */
export function stationClosesSections(sid: string, state: AppState): boolean {
  const st = state.stations[sid];
  if (!st) return true;
  return st.closeSections !== false;
}

export function lineClosedAt(line: Line, simT: number): boolean {
  const d = parseDate(line.closeDate);
  if (d === null || simT < d) return false;
  const reopen = parseDate(line.reopenDate);
  return reopen === null || simT < reopen;
}

/** Effective opening timestamp of a line: own date, else earliest station date. */
export function lineEffectiveDate(line: Line, state: AppState): number | null {
  const own = parseDate(line.openDate);
  if (own !== null) return own;
  let min: number | null = null;
  line.nodes.forEach((n) => {
    if (n.type !== 'station') return;
    const d = parseDate(state.stations[n.id]?.openDate);
    if (d !== null && (min === null || d < min)) min = d;
  });
  return min;
}

function centroid(pts: LatLng[]): LatLng {
  let la = 0, ln = 0;
  pts.forEach((p) => { la += p[0]; ln += p[1]; });
  return [la / pts.length, ln / pts.length];
}

/** All timeline events derived from station dates, line dates & waypoint moves. */
export function deriveEvents(state: AppState): MapEvent[] {
  const evs: MapEvent[] = [];

  Object.values(state.lines).forEach((l) => {
    const d = parseDate(l.openDate);
    if (d !== null) {
      // Only add a standalone line event if no station on this line already opens on the exact same date
      const hasSameDateStation = l.nodes.some(
        (n) => n.type === 'station' && parseDate(state.stations[n.id]?.openDate) === d,
      );
      const pts = l.nodes
        .map((n) => nodePos(n, state, d))
        .filter((p): p is LatLng => !!p);
      if (pts.length && !hasSameDateStation) {
        evs.push({
          id: 'ev_line_' + l.id,
          date: l.openDate as string,
          ts: d,
          kind: 'line',
          title: `Line ${l.label} opens`,
          detail: l.title || `Line ${l.label}`,
          latlng: centroid(pts),
          lineId: l.id,
          color: l.bg,
        });
      }
    }
    const closeD = parseDate(l.closeDate);
    if (closeD !== null) {
      const pts = l.nodes
        .map((n) => nodePos(n, state, closeD))
        .filter((p): p is LatLng => !!p);
      if (pts.length) {
        evs.push({
          id: 'ev_lineclose_' + l.id,
          date: l.closeDate as string,
          ts: closeD,
          kind: 'close',
          title: `${l.title || 'Line ' + l.label} closed`,
          detail: 'Line withdrawn from service',
          latlng: centroid(pts),
          lineId: l.id,
          color: '#8a8f98',
        });
      }
    }
    const lineReopenD = parseDate(l.reopenDate);
    if (closeD !== null && lineReopenD !== null && lineReopenD > closeD) {
      const pts = l.nodes
        .map((n) => nodePos(n, state, lineReopenD))
        .filter((p): p is LatLng => !!p);
      if (pts.length) {
        evs.push({
          id: 'ev_lineropen_' + l.id,
          date: l.reopenDate as string,
          ts: lineReopenD,
          kind: 'reopen',
          title: `${l.title || 'Line ' + l.label} reopened`,
          detail: 'Returned to service',
          latlng: centroid(pts),
          lineId: l.id,
          color: l.bg,
        });
      }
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
    const cd = parseDate(st.closeDate);
    if (cd !== null) {
      const closesSections = st.closeSections !== false;
      evs.push({
        id: 'ev_close_' + st.id,
        date: st.closeDate as string,
        ts: cd,
        kind: 'close',
        title: st.name,
        detail: closesSections ? 'Station closed · section withdrawn' : 'Station closed',
        latlng: st.latlng,
        stationId: st.id,
        color: '#8a8f98',
      });
    }
    const rcd = parseDate(st.reopenDate);
    if (cd !== null && rcd !== null && rcd > cd) {
      const lids = linesOfStation(state, st.id);
      evs.push({
        id: 'ev_reopen_' + st.id,
        date: st.reopenDate as string,
        ts: rcd,
        kind: 'reopen',
        title: st.name,
        detail: 'Returned to service',
        latlng: st.latlng,
        stationId: st.id,
        color: lids.length ? state.lines[lids[0]]?.bg ?? '#8a8f98' : '#8a8f98',
      });
    }
    const d = parseDate(st.openDate);
    if (d === null) return;
    const lids = linesOfStation(state, st.id);
    const firstLine = lids.length ? state.lines[lids[0]] : undefined;
    const color = firstLine?.bg ?? '#888';
    const lineDetail = lids
      .map((id) => state.lines[id])
      .filter(Boolean)
      .map((l) => l.title || `Line ${l.label}`)
      .join(' · ');
    evs.push({
      id: 'ev_st_' + st.id,
      date: st.openDate as string,
      ts: d,
      kind: 'station',
      title: st.name,
      detail: lineDetail ? `${lineDetail} · Station opened` : 'Station opened',
      latlng: st.latlng,
      lineId: firstLine?.id,
      stationId: st.id,
      color,
    });
  });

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
        pts.push(n.latlng);
        if (Array.isArray(n.events)) {
          n.events.forEach((ev) => pts.push(ev.latlng));
        }
      }
    }),
  );
  return pts;
}
