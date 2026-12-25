import type { AppState, LatLng, StatsMode } from '../types';
import {
  lineClosureState, lineIdentityAt, lineLinksAt, lineNodesAt, stationClosedAt, stationVanishedAt,
  stopStartedAt, styledLineAt,
} from '../geo';

/** One row of the statistics panel (a network, or a single line). */
export interface StatsRow {
  label: string;
  color: string;
  stations: number;
  km: number;
  lines: number;
}

export interface NetworkStats {
  rows: StatsRow[];
  totalStations: number;
  totalKm: number;
  lineCount: number;
}

const EARTH_RADIUS_KM = 6371.0088;

/** Great-circle distance between two points, km. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const toRad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * toRad;
  const dLng = (b[1] - a[1]) * toRad;
  const la1 = a[0] * toRad;
  const la2 = b[0] * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function pathKm(pts: LatLng[]): number {
  let sum = 0;
  for (let i = 1; i < pts.length; i++) sum += haversineKm(pts[i - 1], pts[i]);
  return sum;
}

interface LineMeasure {
  id: string;
  network: string;
  label: string;
  color: string;
  km: number;
  stations: Set<string>;
}

function measureLine(
  state: AppState, lineId: string, t: number, appeared?: ReadonlySet<string>,
): LineMeasure | null {
  const base = state.lines[lineId];
  if (!base) return null;
  const line = styledLineAt(base, t);
  const closures = lineClosureState(line, state, t);
  if (closures.wholeLineVanished) return null;
  const links = lineLinksAt(line, state, t);
  if (!links.length) return null;
  let km = 0;
  links.forEach((link) => {
    // Closed track stays in the statistics only while its grey trace is still visible.
    if (link.closed) {
      const [, from, to] = link.key.split(':');
      if (from && to && closures.trackVanished(from, to)) return;
    }
    // While a line is being drawn, the track only counts once one of its stations has
    // appeared — so the length column grows with the animation instead of jumping to the
    // final value. A link next to an existing station always counts, which keeps the length
    // exact when a new station is inserted into a line that is already running.
    if (appeared) {
      const parts = link.key.split(':');
      const from = parts[1];
      const to = parts[2];
      if (!(from && appeared.has(from)) && !(to && appeared.has(to))) return;
    }
    km += pathKm(link.pts);
  });
  const stations = new Set<string>();
  lineNodesAt(line, state, t).forEach((node) => {
    if (node.type !== 'station') return;
    const sid = node.id;
    if (appeared && !appeared.has(sid)) return;
    if (!stopStartedAt(line.id, sid, state, t)) return;
    if (stationVanishedAt(sid, state, t)) return;
    if (stationClosedAt(sid, state, t)) return;
    stations.add(sid);
  });
  // A line whose stations have not appeared yet is not part of the panel at all.
  if (appeared && stations.size === 0) return null;
  const identity = lineIdentityAt(base, t);
  const network = (base.network ?? '').trim();
  return { id: lineId, network, label: identity.displayName, color: line.bg, km, stations };
}

const cache = new WeakMap<AppState, Map<string, NetworkStats>>();

/**
 * Station count and track length of the network as it exists at `t`.
 * `mode`: one total row, one row per network (`Line.network`), or one row per line.
 *
 * `appeared` (optional) restricts the station count to the stations that are already drawn:
 * the animation panel uses it so the number ticks up while the stations open, instead of
 * jumping once the event is over. Track length stays the length in service at `t`. Such a
 * call is not cached, because the set changes every frame.
 */
export function computeNetworkStats(
  state: AppState, t: number, mode: StatsMode, appeared?: ReadonlySet<string>,
): NetworkStats {
  const key = `${mode}:${Math.round(t / 60_000)}`;
  let perState = cache.get(state);
  if (!perState) {
    perState = new Map();
    cache.set(state, perState);
  }
  if (!appeared) {
    const hit = perState.get(key);
    if (hit) return hit;
  }

  const measures: LineMeasure[] = [];
  Object.keys(state.lines).sort().forEach((id) => {
    const m = measureLine(state, id, t, appeared);
    if (m) measures.push(m);
  });

  const rows: StatsRow[] = [];
  const totalStations = new Set<string>();
  let totalKm = 0;
  measures.forEach((m) => {
    m.stations.forEach((sid) => totalStations.add(sid));
    totalKm += m.km;
  });

  if (mode === 'total') {
    rows.push({ label: 'Network', color: '#111318', stations: totalStations.size, km: totalKm, lines: measures.length });
  } else if (mode === 'byLine') {
    measures
      .slice()
      .sort((a, b) => b.km - a.km || a.label.localeCompare(b.label))
      .forEach((m) => rows.push({ label: m.label, color: m.color, stations: m.stations.size, km: m.km, lines: 1 }));
  } else {
    const groups = new Map<string, { stations: Set<string>; km: number; lines: number; color: string }>();
    measures.forEach((m) => {
      const name = m.network || 'Network';
      const g = groups.get(name) ?? { stations: new Set<string>(), km: 0, lines: 0, color: m.color };
      m.stations.forEach((sid) => g.stations.add(sid));
      g.km += m.km;
      g.lines += 1;
      groups.set(name, g);
    });
    const list = [...groups.entries()].sort((a, b) => b[1].km - a[1].km);
    // A single unnamed group is pointless without its label — collapse it to "Network".
    const unnamed = list.length === 1 && list[0][0] === 'Network';
    list.forEach(([name, g]) => {
      rows.push({
        label: unnamed ? 'Network' : name,
        color: g.color,
        stations: g.stations.size,
        km: g.km,
        lines: g.lines,
      });
    });
  }

  const stats: NetworkStats = { rows, totalStations: totalStations.size, totalKm, lineCount: measures.length };
  if (appeared) return stats;
  perState.set(key, stats);
  if (perState.size > 240) {
    const oldest = perState.keys().next().value;
    if (oldest !== undefined) perState.delete(oldest);
  }
  return stats;
}

export function formatKm(km: number): string {
  if (km >= 100) return km.toFixed(1);
  return km.toFixed(1);
}
