import type { AppState, LatLng, Line, LineNode } from '../types';
import {
  catmullRom, hangingRange, lineClosureState, lineEffectiveDate, lineNodesAt, stationPositionAt,
  stopStartedAt, wpPositionAt, STEPS,
} from '../geo';

/**
 * Geometry of a line's track at one moment of the animation.
 * Shared by the renderer (what to draw) and the camera (where the opening point runs),
 * so the follow camera always sits exactly on the tip of the growing stripe.
 */
export interface LineTrack {
  /** Line nodes as of `simT` (all known stations, live waypoints). */
  validNodes: LineNode[];
  /** Indices (in validNodes) of stations already in service. */
  visStIdx: number[];
  startIdx: number;
  endIdx: number;
  closedLoop: boolean;
  /** Node range that is drawn (stations in service plus already-appeared hanging waypoints). */
  sliceStart: number;
  sliceEnd: number;
  subNodes: LineNode[];
  /** Path vertices per node step (spline subdivisions for smooth lines). */
  stepMul: number;
  /** Indices of the stations that were in service right before the action beat. */
  prevVisible: number[];
  fullPath: LatLng[];
  maxVert: number;
  /** Node index that corresponds to path vertex 0. */
  origin: number;
  /**
   * Vertex range that was already drawn right before the action beat. The stripe grows from
   * `oldEnd` to `maxVert` and from `oldStart` back to 0. Outside an action: the whole path.
   */
  oldStart: number;
  oldEnd: number;
}

export function lineTrackAt(line: Line, state: AppState, simT: number, actionTs: number | null, actionProgress: number): LineTrack | null {
  const opening = lineEffectiveDate(line, state);
  if (opening !== null && simT < opening) return null;
  // Retired waypoints (an open end closed for good after the line was continued) are not part
  // of the line any more; not-yet-appeared hanging waypoints are not built yet.
  const validNodes = lineNodesAt(line, state, simT);
  const allStIdx: number[] = [];
  const visStIdx: number[] = []; // stations already in service (incl. closed later)
  validNodes.forEach((n, idx) => {
    if (n.type === 'station') {
      allStIdx.push(idx);
      if (stopStartedAt(line.id, n.id, state, simT)) visStIdx.push(idx);
    }
  });
  // One open station plus already-appeared waypoints is enough: the waypoint run is the line.
  if (visStIdx.length < 1) return null;

  const inAction = actionTs !== null && actionProgress < 1;
  const sidAt = (idx: number) => (validNodes[idx] as { id: string }).id;
  const startIdx = visStIdx[0];
  const endIdx = visStIdx[visStIdx.length - 1];
  const allEndsVisible = allStIdx.length >= 3 && startIdx === allStIdx[0] && endIdx === allStIdx[allStIdx.length - 1];
  const closedLoop = Boolean(line.circular && visStIdx.length >= 3 && allEndsVisible);
  // Waypoint runs hanging off the visible stations (open ends, or track toward a station that is
  // not open yet) are drawn only once each waypoint has appeared — on its own date.
  const [sliceStart, sliceEnd] = closedLoop ? [startIdx, endIdx] : hangingRange(validNodes, startIdx, endIdx, simT);
  if (visStIdx.length < 2 && sliceStart === sliceEnd) return null; // a lone station, no track yet
  const subNodes = closedLoop ? [...validNodes.slice(startIdx), ...validNodes.slice(0, startIdx)] : validNodes.slice(sliceStart, sliceEnd + 1);
  const stepMul = line.smooth ? STEPS : 1;
  const prevVisible = inAction && actionTs !== null
    ? allStIdx.filter((idx) => stopStartedAt(line.id, sidAt(idx), state, actionTs - 1))
    : visStIdx;

  const curPts = subNodes.map((d) =>
    d.type === 'station' ? stationPositionAt(state.stations[d.id], simT, actionTs, actionProgress) : wpPositionAt(d, simT, actionTs, actionProgress),
  );
  const fullPath = line.smooth ? catmullRom(curPts, closedLoop) : closedLoop ? [...curPts, curPts[0]] : curPts;
  const maxVert = fullPath.length - 1;
  const origin = closedLoop ? startIdx : sliceStart;

  let oldStart = 0;
  let oldEnd = maxVert;
  if (inAction && actionTs !== null) {
    // What was already drawn right before this beat (stations AND appeared waypoints);
    // the stripe grows only from there, so nothing shows up ahead of its date.
    oldStart = 0;
    oldEnd = 0;
    if (prevVisible.length) {
      const prevStart = prevVisible[0];
      const prevEnd = prevVisible[prevVisible.length - 1];
      if (closedLoop) {
        const looped = prevVisible.length >= 3 && prevStart === startIdx && prevEnd === endIdx;
        oldStart = (prevStart - origin) * stepMul;
        oldEnd = looped ? maxVert : (prevEnd - origin) * stepMul;
      } else {
        const [ps, pe] = hangingRange(validNodes, prevStart, prevEnd, actionTs - 1);
        oldStart = (Math.max(ps, sliceStart) - origin) * stepMul;
        oldEnd = (Math.min(pe, sliceEnd) - origin) * stepMul;
      }
    }
  }

  return {
    validNodes, visStIdx, startIdx, endIdx, closedLoop, sliceStart, sliceEnd, subNodes, stepMul,
    prevVisible, fullPath, maxVert, origin, oldStart, oldEnd,
  };
}

/** A stretch of track that is drawn progressively on a beat, ordered the way its tip runs. */
export interface GrowthRun {
  lineId: string;
  pts: LatLng[];
}

/**
 * Stretches of track that grow on the beat dated `ts` — the paths of the running "opening points".
 * The tip at eased progress `e` is the point at vertex index `e * (pts.length - 1)` (same
 * parametrisation as the renderer).
 */
export function growthRunsAt(state: AppState, ts: number): GrowthRun[] {
  const out: GrowthRun[] = [];
  Object.values(state.lines).forEach((line) => {
    const tr = lineTrackAt(line, state, ts, ts, 0);
    if (!tr || lineClosureState(line, state, ts).wholeLineVanished) return;
    if (tr.maxVert - tr.oldEnd >= 1) out.push({ lineId: line.id, pts: tr.fullPath.slice(tr.oldEnd, tr.maxVert + 1) });
    if (tr.oldStart >= 1) out.push({ lineId: line.id, pts: tr.fullPath.slice(0, tr.oldStart + 1).reverse() });
  });
  return out;
}

/** Point of a polyline at fractional progress `e` (0..1), measured in vertex index like the renderer does. */
export function pointAlong(pts: LatLng[], e: number): LatLng {
  if (!pts.length) return [0, 0];
  const max = pts.length - 1;
  const v = Math.max(0, Math.min(1, e)) * max;
  const i = Math.min(max, Math.floor(v));
  const f = v - i;
  if (f <= 0 || i >= max) return pts[i];
  return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f];
}
