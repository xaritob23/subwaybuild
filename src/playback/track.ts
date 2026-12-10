import type { AppState, LatLng, Line, LineNode } from '../types';
import {
  cutHangDir, cutNodeIndices, hangingRange, HEAD_ID, lineClosureState, lineEffectiveDate, lineNodesAt, lineSpline,
  parseDate, retiredTracesAt, stationClosedAt, stationPositionAt, stopStartedAt, TAIL_ID, waypointVisibleAt, wpPositionAt, STEPS,
} from '../geo';
import { measurePath, projectPath, slicePath, type MeasuredPath, type PathPoint } from './path';

/**
 * Geometry of a line's track at one moment of the animation.
 * Shared by the renderer (what to draw) and the camera (where the opening point runs).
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

export function lineTrackAt(line: Line, state: AppState, simT: number, actionTs: number | null, actionProgress: number, eventProgress = actionProgress): LineTrack | null {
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

  const inAction = actionTs !== null && (actionProgress < 1 || eventProgress < 1);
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
    d.type === 'station' ? stationPositionAt(state.stations[d.id], simT, actionTs, eventProgress) : wpPositionAt(d, simT, actionTs, eventProgress),
  );
  const cuts = cutNodeIndices(line, state, subNodes, simT);
  const fullPath = line.smooth ? lineSpline(curPts, closedLoop, cuts) : closedLoop ? [...curPts, curPts[0]] : curPts;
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

interface GrowthTrack {
  lineId: string;
  path: MeasuredPath;
  oldStart: number;
  oldEnd: number;
}

/** Measure the settled geometry once, including on days with a simultaneous realignment. */
export function growthTracksAt(state: AppState, ts: number): GrowthTrack[] {
  const out: GrowthTrack[] = [];
  Object.values(state.lines).forEach((line) => {
    const track = lineTrackAt(line, state, ts, ts, 0, 1);
    if (!track || (track.oldStart === 0 && track.oldEnd === track.maxVert) ||
      lineClosureState(line, state, ts).wholeLineVanished) return;
    out.push({ lineId: line.id, path: measurePath(projectPath(track.fullPath)), oldStart: track.oldStart, oldEnd: track.oldEnd });
  });
  return out;
}

export interface BranchGrowth {
  lineId: string;
  anchorId: string;
  farId: string;
  /** Full route from the anchor outward, in the same geometry used by the renderer. */
  path: MeasuredPath;
  oldDistance: number;
  /** Station ids on this branch, including the anchor; used to suppress premature full links. */
  stationIds: Set<string>;
  arrivals: Map<string, number>;
}

/** Growth inside a cut link, which ordinary head/tail growth cannot represent. */
export function branchGrowthAt(state: AppState, ts: number): BranchGrowth[] {
  const result: BranchGrowth[] = [];
  for (const cl of Object.values(state.closures ?? {})) {
    if ((parseDate(cl.closeDate) ?? Infinity) > ts) continue;
    for (const c of cl.continuations ?? []) {
      const line = state.lines[c.lineId];
      if (!line) continue;
      const track = lineTrackAt(line, state, ts, ts, 0, 1);
      if (!track) continue;
      const nodes = track.subNodes;
      const anchor = nodes.findIndex((n) => n.type === 'station' && n.id === c.anchorId);
      const far = nodes.findIndex((n) => n.type === 'station' && n.id === c.farId);
      if (anchor < 0 || far < 0) continue;
      const step = c.dir === 'after' ? 1 : -1;
      if ((far - anchor) * step <= 1) continue;
      const branch = [anchor];
      for (let i = anchor + step; i !== far; i += step) {
        const n = nodes[i];
        if (n.type === 'station' ? stopStartedAt(line.id, n.id, state, ts) : waypointVisibleAt(n, ts)) branch.push(i);
        else break;
      }
      if (branch.length < 2) continue;
      const last = branch[branch.length - 1];
      const max = track.fullPath.length - 1;
      const startV = anchor * track.stepMul;
      const endV = last * track.stepMul;
      const pts = slicePath(projectPath(track.fullPath), Math.min(startV, endV), Math.max(startV, endV));
      if (step < 0) pts.reverse();
      if (pts.length < 2) continue;
      const measured = measurePath(pts);
      const pointWasPresent = (idx: number) => {
        const n = nodes[idx];
        const branched = parseDate(n.branchFrom);
        if (branched !== null && branched >= ts) return false;
        return n.type === 'station'
          ? stopStartedAt(line.id, n.id, state, ts - 1)
          : waypointVisibleAt(n, ts - 1);
      };
      let oldEnd = 0;
      for (let i = 1; i < branch.length && pointWasPresent(branch[i]); i++) oldEnd = i;
      if (oldEnd === branch.length - 1) continue;
      const oldDist = measured.distances[Math.min(max, oldEnd * track.stepMul)] ?? 0;
      if (measured.length - oldDist < 1e-5) continue;
      const arrivals = new Map<string, number>();
      branch.forEach((idx, i) => {
        const n = nodes[idx];
        if (n.type === 'station' && !stopStartedAt(line.id, n.id, state, ts - 1)) {
          arrivals.set(n.id, Math.max(0, (measured.distances[Math.min(i * track.stepMul, measured.distances.length - 1)] ?? 0) - oldDist));
        }
      });
      result.push({ lineId: line.id, anchorId: c.anchorId, farId: c.farId, path: measured,
        oldDistance: oldDist, arrivals,
        stationIds: new Set(branch.filter((idx) => nodes[idx].type === 'station').map((idx) => nodes[idx].id)) });
    }
  }
  return result;
}

// ---------- links of a track and closing / reopening chains ----------

export interface TrackSeg {
  v0: number;
  v1: number;
  a: string;
  b: string;
  /** Link cut by a continuation break: it is no longer part of the line. */
  cut: boolean;
  /** Part of a cut link that still carries the new route (waypoints hanging from the continuing station). */
  hang?: { v0: number; v1: number };
}

/** The links of a track (station to station, plus open ends) with the vertex range each one covers. */
export function trackSegments(line: Line, state: AppState, track: LineTrack, simT: number): TrackSeg[] {
  const { validNodes, visStIdx, startIdx, endIdx, closedLoop, sliceStart, sliceEnd, stepMul, maxVert, origin } = track;
  const sidAt = (idx: number) => (validNodes[idx] as { id: string }).id;
  const cuts = cutNodeIndices(line, state, validNodes, simT);
  const segs: TrackSeg[] = [];
  for (let i = 0; i < visStIdx.length - 1; i++) {
    const lo = visStIdx[i];
    const hi = visStIdx[i + 1];
    const seg: TrackSeg = { v0: (lo - origin) * stepMul, v1: (hi - origin) * stepMul, a: sidAt(lo), b: sidAt(hi),
      cut: [...cuts].some((edge) => edge >= lo && edge < hi) };
    if (seg.cut) {
      const dir = cutHangDir(state, line.id, seg.a, seg.b, simT);
      if (dir) {
        let from = lo;
        let to = hi;
        if (dir === 'after') {
          let k = lo + 1;
          while (k < hi && validNodes[k].type === 'waypoint' && !cuts.has(k - 1)) k++;
          to = k - 1;
        } else {
          let k = hi - 1;
          while (k > lo && validNodes[k].type === 'waypoint' && !cuts.has(k)) k--;
          from = k + 1;
        }
        if (to > from) seg.hang = { v0: (from - origin) * stepMul, v1: (to - origin) * stepMul };
      }
    }
    segs.push(seg);
  }
  if (closedLoop) segs.push({ v0: (endIdx - startIdx) * stepMul, v1: maxVert, a: sidAt(endIdx), b: sidAt(startIdx), cut: false });
  if (!closedLoop && sliceEnd > endIdx) segs.push({ v0: (endIdx - sliceStart) * stepMul, v1: maxVert, a: sidAt(endIdx), b: TAIL_ID, cut: false });
  if (!closedLoop && sliceStart < startIdx) segs.push({ v0: 0, v1: (startIdx - sliceStart) * stepMul, a: HEAD_ID, b: sidAt(startIdx), cut: false });
  return segs;
}

type ClosureState = ReturnType<typeof lineClosureState>;

export interface ClosureTrack extends TrackSeg {
  closed: boolean;
  wasClosed: boolean;
  /** The link goes from open to closed (or back) on the current beat. */
  changed: boolean;
  traceOpacity: number;
}

export function closureTracks(segs: TrackSeg[], closures: ClosureState, previous: ClosureState | null, animate: boolean): ClosureTrack[] {
  return segs.map((seg) => {
    if (seg.cut) return { ...seg, closed: false, wasClosed: false, changed: false, traceOpacity: 1 };
    const closed = closures.trackClosed(seg.a, seg.b);
    const wasClosed = previous?.trackClosed(seg.a, seg.b) ?? closed;
    return { ...seg, closed, wasClosed, changed: animate && wasClosed !== closed, traceOpacity: closed ? closures.trackClosureOpacity(seg.a, seg.b) : 1 };
  });
}

/** Which end of a changed chain stays in service: the stripe retreats toward it / grows away from it. */
export function chainAnchor(
  tracks: ClosureTrack[], i: number, j: number, state: AppState, ts: number, closures: ClosureState, previous: ClosureState | null,
): 'start' | 'end' {
  const closed = tracks[i].closed;
  const checkTime = closed ? ts : ts - 1;
  const checkClosures = closed ? closures : previous ?? closures;
  const startStOpen = !stationClosedAt(tracks[i].a, state, checkTime);
  const endStOpen = !stationClosedAt(tracks[j].b, state, checkTime);
  const startAdjOpen = i > 0 && !checkClosures.trackClosed(tracks[i - 1].a, tracks[i - 1].b);
  const endAdjOpen = j < tracks.length - 1 && !checkClosures.trackClosed(tracks[j + 1].a, tracks[j + 1].b);
  if (endAdjOpen && !startAdjOpen) return 'end';
  if (startAdjOpen && !endAdjOpen) return 'start';
  if (endStOpen && !startStOpen) return 'end';
  return 'start';
}

/** A stripe that travels along the track on one beat: new track growing, or closed track retreating. */
export interface MotionRun {
  lineId: string;
  /** Points in projected pixels at PATH_REF_ZOOM, in the direction the tip travels. */
  points: PathPoint[];
  length: number;
}

/**
 * Closing / reopening stripes of a date. Closing track retreats toward the section that stays open,
 * reopening track grows back away from it — the mirror image of an opening, at the same pace.
 */
export function closureRunsAt(state: AppState, ts: number): MotionRun[] {
  const runs: MotionRun[] = [];
  Object.values(state.lines).forEach((line) => {
    const track = lineTrackAt(line, state, ts, ts, 0, 1);
    if (track) {
      const closures = lineClosureState(line, state, ts);
      if (!closures.wholeLineVanished) {
        const previous = lineClosureState(line, state, ts - 1);
        const tracks = closureTracks(trackSegments(line, state, track, ts), closures, previous, true);
        const projected = projectPath(track.fullPath);
        for (let i = 0; i < tracks.length;) {
          if (!tracks[i].changed) { i++; continue; }
          let j = i;
          while (j + 1 < tracks.length && tracks[j + 1].changed && tracks[j + 1].closed === tracks[i].closed) j++;
          const anchor = chainAnchor(tracks, i, j, state, ts, closures, previous);
          const pts = slicePath(projected, tracks[i].v0, tracks[j].v1);
          if (pts.length >= 2) {
            // closing: toward the anchor; reopening: away from it
            const towardEnd = tracks[i].closed ? anchor === 'end' : anchor === 'start';
            const points = towardEnd ? pts : [...pts].reverse();
            runs.push({ lineId: line.id, points, length: measurePath(points).length });
          }
          i = j + 1;
        }
      }
    }
    // Open ends / cut links closing for good on this date retreat toward the station that stays.
    retiredTracesAt(line, state, ts).filter((tr) => tr.start === ts).forEach((tr) => {
      const points = projectPath(tr.pts).reverse();
      if (points.length >= 2) runs.push({ lineId: line.id, points, length: measurePath(points).length });
    });
  });
  return runs;
}
