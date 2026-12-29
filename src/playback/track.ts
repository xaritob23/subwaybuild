import type { AppState, LatLng, Line, LineNode } from '../types';
import {
  catmullRom, hangingRange, HEAD_ID, isOpenEndId, lineClosureState, lineEffectiveDate, lineNodesAt, parseDate,
  retiredTracesAt, splitLineChains, stationClosedAt, stationPositionAt, stopStartedAt, TAIL_ID, wpPositionAt, STEPS,
} from '../geo';
import { measurePath, projectPath, slicePath, type MeasuredPath, type PathPoint } from './path';

/**
 * Geometry of one contiguous chain of a line's track at one moment of the animation.
 * Shared by the renderer (what to draw) and the camera (where the opening point runs).
 */
export interface LineTrack {
  /** Unique key per (line, chain) for distance lookup in `focusBeat.growth.distancesByLine`. */
  key: string;
  /** Whether this chain is the first / last chain of the line (governs HEAD_ID / TAIL_ID closure matching). */
  isHeadChain: boolean;
  isTailChain: boolean;
  /** Chain nodes as of `simT` (all known stations in this chain, live waypoints). */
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

/**
 * Build one `LineTrack` per active chain of `line` at `simT` (a line normally has 1 chain;
 * a middle `breakFrom` cut splits it into independent chains whose curves and growth never tangle).
 */
export function lineTracksAt(line: Line, state: AppState, simT: number, actionTs: number | null, actionProgress: number, eventProgress = actionProgress, alongScale?: number): LineTrack[] {
  const opening = lineEffectiveDate(line, state);
  if (opening !== null && simT < opening) return [];
  const allNodes = lineNodesAt(line, state, simT, alongScale);
  const chains = splitLineChains(allNodes, simT);
  const inAction = actionTs !== null && (actionProgress < 1 || eventProgress < 1);
  const stepMul = line.smooth ? STEPS : 1;
  const out: LineTrack[] = [];

  chains.forEach((validNodes, chainIdx) => {
    const allStIdx: number[] = [];
    const visStIdx: number[] = [];
    validNodes.forEach((n, idx) => {
      if (n.type === 'station') {
        allStIdx.push(idx);
        if (stopStartedAt(line.id, n.id, state, simT)) visStIdx.push(idx);
      }
    });
    if (visStIdx.length < 1) return;

    const sidAt = (idx: number) => (validNodes[idx] as { id: string }).id;
    const startIdx = visStIdx[0];
    const endIdx = visStIdx[visStIdx.length - 1];
    const allEndsVisible = allStIdx.length >= 3 && startIdx === allStIdx[0] && endIdx === allStIdx[allStIdx.length - 1];
    const closedLoop = Boolean(line.circular && chains.length === 1 && visStIdx.length >= 3 && allEndsVisible);
    const [sliceStart, sliceEnd] = closedLoop ? [startIdx, endIdx] : hangingRange(validNodes, startIdx, endIdx, simT);
    if (visStIdx.length < 2 && sliceStart === sliceEnd) return;
    const subNodes = closedLoop ? [...validNodes.slice(startIdx), ...validNodes.slice(0, startIdx)] : validNodes.slice(sliceStart, sliceEnd + 1);
    const existedBefore = (n: LineNode, tBefore: number) => {
      const b = parseDate(n.branchFrom);
      return b === null || b <= tBefore;
    };
    const prevVisible = inAction && actionTs !== null
      ? allStIdx.filter((idx) => existedBefore(validNodes[idx], actionTs - 1) && stopStartedAt(line.id, sidAt(idx), state, actionTs - 1))
      : visStIdx;

    const curPts = subNodes.map((d) =>
      d.type === 'station' ? stationPositionAt(state.stations[d.id], simT, actionTs, eventProgress) : wpPositionAt(d, simT, actionTs, eventProgress),
    );
    const fullPath = line.smooth ? catmullRom(curPts, closedLoop) : closedLoop ? [...curPts, curPts[0]] : curPts;
    const maxVert = fullPath.length - 1;
    const origin = closedLoop ? startIdx : sliceStart;

    let oldStart = 0;
    let oldEnd = maxVert;
    if (inAction && actionTs !== null) {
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
          // Only waypoints that already existed (and were not branched later) before actionTs count as old track.
          let ps = prevStart;
          while (ps > sliceStart && validNodes[ps - 1].type === 'waypoint' && existedBefore(validNodes[ps - 1], actionTs - 1) && (parseDate((validNodes[ps - 1] as Extract<LineNode, { type: 'waypoint' }>).events?.[0]?.date) ?? -Infinity) <= actionTs - 1) ps--;
          let pe = prevEnd;
          while (pe < sliceEnd && validNodes[pe + 1].type === 'waypoint' && existedBefore(validNodes[pe + 1], actionTs - 1) && (parseDate((validNodes[pe + 1] as Extract<LineNode, { type: 'waypoint' }>).events?.[0]?.date) ?? -Infinity) <= actionTs - 1) pe++;
          oldStart = (Math.max(ps, sliceStart) - origin) * stepMul;
          oldEnd = (Math.min(pe, sliceEnd) - origin) * stepMul;
        }
      }
    }

    out.push({
      key: chainIdx === 0 ? line.id : `${line.id}#${chainIdx}`,
      isHeadChain: chainIdx === 0,
      isTailChain: chainIdx === chains.length - 1,
      validNodes, visStIdx, startIdx, endIdx, closedLoop, sliceStart, sliceEnd, subNodes, stepMul,
      prevVisible, fullPath, maxVert, origin, oldStart, oldEnd,
    });
  });

  return out;
}

export function lineTrackAt(line: Line, state: AppState, simT: number, actionTs: number | null, actionProgress: number, eventProgress = actionProgress): LineTrack | null {
  return lineTracksAt(line, state, simT, actionTs, actionProgress, eventProgress)[0] ?? null;
}

interface GrowthTrack {
  lineId: string;
  path: MeasuredPath;
  oldStart: number;
  oldEnd: number;
  /** Path vertex of each station of this chain — lets one event own its own piece of the growth. */
  stationVertices: ReadonlyMap<string, number>;
}

/** Measure the settled geometry once, including on days with a simultaneous realignment. */
export function growthTracksAt(state: AppState, ts: number): GrowthTrack[] {
  const out: GrowthTrack[] = [];
  Object.values(state.lines).forEach((line) => {
    if (lineClosureState(line, state, ts).wholeLineVanished) return;
    lineTracksAt(line, state, ts, ts, 0, 1).forEach((track) => {
      if (track.oldStart === 0 && track.oldEnd === track.maxVert) return;
      const stationVertices = new Map<string, number>();
      track.validNodes.forEach((n, idx) => {
        if (n.type === 'station') stationVertices.set(n.id, (idx - track.origin) * track.stepMul);
      });
      out.push({
        lineId: track.key, path: measurePath(projectPath(track.fullPath)),
        oldStart: track.oldStart, oldEnd: track.oldEnd, stationVertices,
      });
    });
  });
  return out;
}

// ---------- links of a track and closing / reopening chains ----------

export interface TrackSeg {
  v0: number;
  v1: number;
  a: string;
  b: string;
  /** Whether a HEAD_ID/TAIL_ID segment belongs to the true head/tail of the line (for closure lookup). */
  matchClosure?: boolean;
}

/** The links of one track chain (station to station, plus hanging waypoint runs) with vertex ranges. */
export function trackSegments(track: LineTrack): TrackSeg[] {
  const { validNodes, visStIdx, startIdx, endIdx, closedLoop, sliceStart, sliceEnd, stepMul, maxVert, origin, isHeadChain, isTailChain } = track;
  const sidAt = (idx: number) => (validNodes[idx] as { id: string }).id;
  const segs: TrackSeg[] = [];
  if (!closedLoop && sliceStart < startIdx) {
    segs.push({ v0: 0, v1: (startIdx - sliceStart) * stepMul, a: HEAD_ID, b: sidAt(startIdx), matchClosure: isHeadChain });
  }
  for (let i = 0; i < visStIdx.length - 1; i++) {
    const lo = visStIdx[i];
    const hi = visStIdx[i + 1];
    segs.push({ v0: (lo - origin) * stepMul, v1: (hi - origin) * stepMul, a: sidAt(lo), b: sidAt(hi), matchClosure: true });
  }
  if (closedLoop) {
    segs.push({ v0: (endIdx - startIdx) * stepMul, v1: maxVert, a: sidAt(endIdx), b: sidAt(startIdx), matchClosure: true });
  }
  if (!closedLoop && sliceEnd > endIdx) {
    segs.push({ v0: (endIdx - sliceStart) * stepMul, v1: maxVert, a: sidAt(endIdx), b: TAIL_ID, matchClosure: isTailChain });
  }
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
    if (seg.matchClosure === false) return { ...seg, closed: false, wasClosed: false, changed: false, traceOpacity: 1 };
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
  // Open-end sentinels (HEAD_ID / TAIL_ID) are never open stations.
  const startStOpen = !isOpenEndId(tracks[i].a) && !stationClosedAt(tracks[i].a, state, checkTime);
  const endStOpen = !isOpenEndId(tracks[j].b) && !stationClosedAt(tracks[j].b, state, checkTime);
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
    const closures = lineClosureState(line, state, ts);
    if (!closures.wholeLineVanished) {
      const previous = lineClosureState(line, state, ts - 1);
      lineTracksAt(line, state, ts, ts, 0, 1).forEach((track) => {
        const tracks = closureTracks(trackSegments(track), closures, previous, true);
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
            runs.push({ lineId: track.key, points, length: measurePath(points).length });
          }
          i = j + 1;
        }
      });
    }
    // Retired branches closing for good on this date retreat smoothly from their far end back to the open anchor station.
    retiredTracesAt(line, state, ts).filter((tr) => tr.start === ts).forEach((tr) => {
      const points = projectPath(tr.pts).reverse();
      if (points.length >= 2) runs.push({ lineId: line.id, points, length: measurePath(points).length });
    });
  });
  return runs;
}
