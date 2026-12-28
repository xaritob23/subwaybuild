import type { AppState, LatLng, MapEvent } from '../types';
import {
  allPoints, boundsCenter, boundsOfPoints, DAY, deriveEvents, fitZoom, lineIdentityAt,
  lineNodesAt, maxClosureVanishDate, nodePos, projectLL, stopStartedAt, unprojectLL,
} from '../geo';
import { normalizeTrackGrowthSpeed } from '../playerSettings';
import { integratePath, measurePath, PATH_REF_ZOOM, slicePath, trailingPoint, vertexAtDistance, type IntegratedPath, type MeasuredPath, type PathPoint } from './path';
import { closureRunsAt, growthTracksAt } from './track';
import { t } from '../i18n';

export interface View {
  lat: number;
  lng: number;
  zoom: number;
}

/** Follow camera: gently trails the running opening point at a fixed zoom. */
export interface FollowTrack {
  path: IntegratedPath;
  zoom: number;
  smoothingMs: number;
  /** The same smoothing as a distance along the path, which is what the trailing point uses. */
  window: number;
}

/** One piece of a chain's growth: what an event of the date draws, and when. */
export interface GrowthWindow {
  /** Stage distance at which this piece starts being drawn. */
  offset: number;
  /** How much track the piece covers, in projected px at PATH_REF_ZOOM. */
  run: number;
  /** Distance from the start of its own side's growth at which the piece begins. */
  from: number;
}

/** Both tips of one chain: it can grow away from the old end and back from the old start. */
export interface LineWindows {
  tail: GrowthWindow[];
  head: GrowthWindow[];
}

function sumDrawn(list: readonly GrowthWindow[], stageTravelled: number): number {
  let out = 0;
  for (const w of list) out += Math.max(0, Math.min(w.run, stageTravelled - w.offset));
  return out;
}

/** How far each tip of a chain has drawn at stage distance `stageTravelled`. */
export function windowsTravelled(windows: LineWindows | null | undefined, stageTravelled: number): { head: number; tail: number } {
  if (!windows) return { head: stageTravelled, tail: stageTravelled };
  return { head: sumDrawn(windows.head, stageTravelled), tail: sumDrawn(windows.tail, stageTravelled) };
}

/**
 * Stage distance at which the tip of one side reaches a point `local` px into its own growth.
 * A station pops exactly when the travelling stripe gets there, even if the date plays several
 * events and some of them wait for their turn.
 */
export function windowsArrival(windows: LineWindows | null | undefined, side: 'head' | 'tail', local: number): number {
  const list = windows ? windows[side] : [];
  if (!list.length) return local;
  let last = list[list.length - 1];
  for (const w of list) {
    // A point exactly at the end of a piece belongs to that piece: it is reached as the piece ends.
    if (local <= w.from + w.run + 1e-9) { last = w; break; }
  }
  return last.offset + Math.max(0, local - last.from);
}

/** 0..1 travel of one chain's own stripe on the stage clock (used by the legend rows). */
export function windowsTravel(windows: LineWindows | null | undefined, stageTravelled: number): number {
  if (!windows) return 0;
  const all = [...windows.head, ...windows.tail];
  if (!all.length) return 1;
  const start = Math.min(...all.map((w) => w.offset));
  const end = Math.max(...all.map((w) => w.offset + w.run));
  return Math.max(0, Math.min(1, (stageTravelled - start) / Math.max(1e-6, end - start)));
}

/**
 * Stage time (ms into the action) at which the travelling stripe reaches a given stage distance.
 * Turns pause between events, so distance and time are not proportional any more.
 */
export function stageTimeAt(growth: { turns: readonly GrowthTurn[]; distancePerMs: number }, distance: number): number {
  const turns = growth.turns;
  if (!turns.length) return distance / growth.distancePerMs;
  let turn = turns[0];
  // A distance that lands exactly on a boundary belongs to the turn that just finished — that is
  // when the stripe reaches the last station of that turn.
  for (const candidate of turns) if (candidate.offset <= distance - 1e-9) turn = candidate;
  const local = Math.max(0, Math.min(turn.run, distance - turn.offset));
  return turn.timeStart + local / growth.distancePerMs;
}

interface TrackGrowth {
  /** Distances in projected pixels at PATH_REF_ZOOM — the whole run of the stage, end to end. */
  length: number;
  distancePerMs: number;
  distancesByLine: ReadonlyMap<string, readonly number[]>;
  /**
   * When a date carries several events, their track grows one after another instead of all at
   * once: every event owns the piece of track it opens, and the pieces queue up behind each other.
   */
  windows: ReadonlyMap<string, LineWindows>;
  /**
   * One entry per event of the date, in playing order. Events that keep drawing the same line
   * share one camera and ride it tip first; an event on another line gets its own, and the camera
   * flies across to it instead of cutting.
   */
  turns: GrowthTurn[];
}

/** One event's turn on a stage that plays several of them back to back. */
export interface GrowthTurn {
  offset: number;
  run: number;
  /** When the turn starts, in ms from the beginning of the stage's action. */
  timeStart: number;
  /** How long this event's track takes to draw — its camera rides the tip for exactly that long. */
  growthMs: number;
  /** A beat with no drawing (an event that opens no track) or a breath before a flight. */
  restMs: number;
  /** Frame for an event that draws no track (a passage, a rename) or when the camera is fixed. */
  view: View;
  /**
   * Camera for this event. Consecutive events that draw one uninterrupted run of one line share a
   * single path and zoom, so the tip is followed without a single reset between them.
   */
  follow: FollowTrack | null;
  /** Distance along that shared path where this event's drawing starts. */
  from: number;
  /** Distance along it where the shot stands when this event's pause is over. */
  out: number;
}
export interface TimelineBeat {
  id: string;
  index: number;
  date: string;
  ts: number;
  events: MapEvent[];
  kind: MapEvent['kind'] | 'multi';
  title: string;
  detail: string;
  color: string;
  /** Event coordinates to highlight with pulse rings */
  highlightPts: LatLng[];
  /** Camera target framing this beat */
  view: View;
  /** Duration of the arrival action (track growth, station pops, morphs), ms. */
  actionMs: number;
  growth: TrackGrowth | null;
  /** Set when the camera travels with the opening point on this beat (null = framed `view`). */
  follow: FollowTrack | null;
  holdStartMs: number;
  holdEndMs: number;
}

export interface BuiltTimeline {
  beats: TimelineBeat[];
  overview: View;
  endSimT: number;
  totalDurationMs: number;
  introHoldMs: number;
  introFlyMs: number;
  outroFlyMs: number;
  outroHoldMs: number;
}

export interface TimelineOptions {
  /** Camera travels with the running opening point instead of framing the whole new section. */
  follow?: boolean;
  /** Multiplier applied only to the drawing of newly opened track. */
  trackGrowthSpeed?: number;
  /**
   * Per-event travel time in seconds, keyed by the stage timestamp. When a stage has an
   * entry, its action lasts exactly that long and the camera is placed accordingly
   * (a short stage is shown from further away, a long one from closer).
   */
  eventDurations?: Record<string, number>;
}

export interface TimelineSample {
  uMs: number;
  simT: number;
  view: View;
  activeBeatIdx: number;
  focusBeat: TimelineBeat | null;
  focusAlpha: number;
  /** 0..1 progress of the beat's arrival action (station pop, track growth, morph, glide) */
  actionProgress: number;
  /** Distance travelled by each opening tip in projected pixels at PATH_REF_ZOOM. */
  growthDistance: number | null;
  /** Progress of other events on this date, independent of the track drawing speed. */
  eventProgress: number;
  actionTs: number | null;
}

const Z_REF = PATH_REF_ZOOM;
const INTRO_HOLD_MS = 550;
const INTRO_FLY_MS = 1250;
const ACTION_MS = 750;
const HOLD_MS = 2350;
const OUTRO_FLY_MS = 1400;
const OUTRO_HOLD_MS = 1100;
const GROWTH_PX_PER_MS = 0.42;
const FOLLOW_SMOOTH_MS = 1250;

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function computeOverviewView(state: AppState, w: number, h: number): View {
  const b = boundsOfPoints(allPoints(state));
  if (!b || w <= 0 || h <= 0) return { lat: 30, lng: 10, zoom: 3 };
  const c = boundsCenter(b);
  if (b.maxLat - b.minLat < 1e-5 && b.maxLng - b.minLng < 1e-5) return { lat: c[0], lng: c[1], zoom: 14 };
  const pad = Math.min(110, Math.min(w, h) * 0.16);
  return { lat: c[0], lng: c[1], zoom: fitZoom(b, w, h, pad) };
}

function flyBetween(a: View, b: View, t: number, _overviewZoom: number, _w: number, _h: number): View {
  const e = easeInOutCubic(Math.max(0, Math.min(1, t)));
  const pA = projectLL([a.lat, a.lng], Z_REF);
  const pB = projectLL([b.lat, b.lng], Z_REF);
  const [lat, lng] = unprojectLL({ x: pA.x + (pB.x - pA.x) * e, y: pA.y + (pB.y - pA.y) * e }, Z_REF);
  return { lat, lng, zoom: Math.max(1.5, Math.min(18, a.zoom + (b.zoom - a.zoom) * e)) };
}

function collectBeatFramingPoints(evs: MapEvent[], ts: number, state: AppState): { focusPts: LatLng[]; highlightPts: LatLng[] } {
  // Waypoints are never shown as points — only station coordinates get pulse rings.
  const highlightPts = evs.flatMap((e) => e.highlightPts ?? (e.kind === 'wpmove' ? [] : [e.latlng]));
  const focusPts = evs.flatMap((e) => [e.latlng, ...(e.focusPoints ?? [])]);
  for (const ev of evs) {
    if (ev.stationId) {
      const sid = ev.stationId;
      Object.values(state.lines).forEach((line) => {
        const nodes = lineNodesAt(line, state, ts);
        const open: number[] = [];
        nodes.forEach((n, idx) => {
          if (n.type === 'station' && stopStartedAt(line.id, n.id, state, ts)) open.push(idx);
        });
        const my = nodes.findIndex((n) => n.type === 'station' && n.id === sid);
        const pos = open.indexOf(my);
        if (my < 0) return;
        if (pos > 0) {
          for (let k = open[pos - 1]; k <= my; k++) {
            const p = nodePos(nodes[k], state, ts);
            if (p) focusPts.push(p);
          }
        }
        if (pos >= 0 && pos < open.length - 1) {
          for (let k = my; k <= open[pos + 1]; k++) {
            const p = nodePos(nodes[k], state, ts);
            if (p) focusPts.push(p);
          }
        }
      });
    }
  }
  return { focusPts, highlightPts };
}

function summarizeBeat(evs: MapEvent[], state: AppState): { kind: TimelineBeat['kind']; title: string; detail: string; color: string } {
  if (evs.length === 1) {
    const e = evs[0];
    return { kind: e.kind, title: e.title, detail: e.detail, color: e.color };
  }
  const kind = evs[0].kind;
  const stEvs = evs.filter((e) => e.kind === 'station');
  const wpEvs = evs.filter((e) => e.kind === 'wpmove');
  const openings = evs.filter((e) => e.kind === 'line');
  const transfers = evs.filter((e) => e.kind === 'transfer');
  if (openings.length === 1 && openings.length + transfers.length === evs.length) {
    return { kind: 'line', title: openings[0].title, detail: `${openings[0].detail} | ${transfers.length === 1 ? t('{n} new transfer', { n: 1 }) : t('{n} new transfers', { n: transfers.length })}`, color: openings[0].color };
  }
  if (transfers.length === evs.length) {
    return { kind: 'transfer', title: t('{n} transfers open', { n: evs.length }), detail: transfers.map((e) => e.title).join(' / '), color: evs[0].color };
  }
  if (kind === 'rename' && evs.every((e) => e.kind === 'rename')) {
    const noun = evs.every((e) => Boolean(e.stationId)) ? t('stations renamed') : evs.every((e) => !e.stationId && Boolean(e.lineId)) ? t('lines renamed') : t('renames');
    return { kind: 'rename', title: `${evs.length} ${noun}`, detail: evs.slice(0, 3).map((e) => e.title).join(', '), color: evs[0].color };
  }
  if (kind === 'relocate' && evs.every((e) => e.kind === 'relocate')) {
    return { kind: 'relocate', title: t('{n} stations relocated', { n: evs.length }), detail: evs.slice(0, 3).map((e) => e.title).join(', '), color: evs[0].color };
  }
  if ((kind === 'close' || kind === 'reopen') && evs.every((e) => e.kind === kind)) {
    return { kind, title: t('{n} {what}', { n: evs.length, what: kind === 'close' ? t('closures') : t('reopenings') }), detail: evs.slice(0, 3).map((e) => e.title).join(', '), color: evs[0].color };
  }
  if (stEvs.length === evs.length) {
    const lineIds = Array.from(new Set(stEvs.map((e) => e.lineId).filter(Boolean)));
    if (lineIds.length === 1 && lineIds[0] && state.lines[lineIds[0]]) {
      return { kind: 'line', title: t('{line}: {n} stations opened', { line: lineIdentityAt(state.lines[lineIds[0]], evs[0].ts).displayName, n: stEvs.length }), detail: `${stEvs[0].title} — ${stEvs[stEvs.length - 1].title}`, color: state.lines[lineIds[0]].bg };
    }
    return { kind: 'multi', title: t('{n} stations opened', { n: stEvs.length }), detail: stEvs.slice(0, 3).map((e) => e.title).join(', '), color: stEvs[0].color };
  }
  if (wpEvs.length === evs.length) {
    return { kind: 'wpmove', title: t('Alignment updated ({n} points)', { n: wpEvs.length }), detail: wpEvs[0].detail, color: wpEvs[0].color };
  }
  return { kind: 'multi', title: t('{n} network updates', { n: evs.length }), detail: evs.slice(0, 2).map((e) => e.title).join(' · '), color: evs[0].color };
}

function flyDurationMs(from: View, to: View): number {
  const pA = projectLL([from.lat, from.lng], Z_REF);
  const pB = projectLL([to.lat, to.lng], Z_REF);
  const zAvg = (from.zoom + to.zoom) * 0.5;
  const distPx = Math.hypot(pB.x - pA.x, pB.y - pA.y) * Math.pow(2, zAvg - Z_REF);
  return Math.round(Math.max(1050, Math.min(1750, 950 + distPx * 0.45)));
}

/**
 * The camera framing one stage gets: the whole event area with the usual padding, blended a
 * little toward the highlighted stations. Sharing it between the stage and its turns keeps a
 * turn framed exactly like a stage of its own would be.
 */
function frameForEvents(evs: MapEvent[], ts: number, state: AppState, overview: View, w: number, h: number): View {
  const { focusPts, highlightPts } = collectBeatFramingPoints(evs, ts, state);
  const b = boundsOfPoints(focusPts);
  if (!b) return { ...overview };
  const evBounds = boundsOfPoints(highlightPts);
  const boxCenter = boundsCenter(b);
  const evCenter = evBounds ? boundsCenter(evBounds) : boxCenter;
  const center: LatLng = [boxCenter[0] * 0.65 + evCenter[0] * 0.35, boxCenter[1] * 0.65 + evCenter[1] * 0.35];
  let zoom: number;
  if (b.maxLat - b.minLat < 1e-5 && b.maxLng - b.minLng < 1e-5) {
    zoom = Math.min(16.2, overview.zoom + 1.9);
  } else {
    zoom = Math.max(overview.zoom, Math.min(fitZoom(b, w, h, Math.min(w, h) * 0.27), overview.zoom + 2.8, 16.5));
  }
  return { lat: center[0], lng: center[1], zoom };
}

interface TrackPlan {
  lineId: string;
  path: MeasuredPath;
  oldStart: number;
  oldEnd: number;
  /** Distance from the old end to the far end of the path. */
  tailTotal: number;
  /** Distance from the old start back to the beginning of the path. */
  headTotal: number;
  tail: GrowthWindow[];
  head: GrowthWindow[];
  tailCursor: number;
  headCursor: number;
  /** Where each station of the chain sits on the measured path. */
  stationVertices: ReadonlyMap<string, number>;
}

interface TurnPlan {
  offset: number;
  run: number;
  events: MapEvent[];
  pieces: TrackPiece[];
}

interface TrackPiece {
  plan: TrackPlan;
  side: 'head' | 'tail';
  from: number;
  run: number;
}

/** The vertices one piece of growth covers, in the order they are drawn. */
function piecePoints(piece: TrackPiece): PathPoint[] {
  const { plan, side, from, run } = piece;
  const distances = plan.path.distances;
  const end = distances[plan.oldEnd] ?? 0;
  const start = distances[plan.oldStart] ?? 0;
  // Distances along the piece: the tail grows away from the old end, the head grows back to the start.
  const d0 = side === 'tail' ? end + from : start - from;
  const d1 = side === 'tail' ? end + from + run : start - from - run;
  const v0 = vertexAtDistance(distances, Math.min(d0, d1));
  const v1 = vertexAtDistance(distances, Math.max(d0, d1));
  const points = slicePath(plan.path.points, v0, v1);
  return d0 <= d1 ? points : points.reverse();
}

function planGrowth(
  state: AppState, ts: number, view: View, overview: View, w: number, h: number, speed: number, follow: boolean,
  durationMs: number | null | undefined, events: MapEvent[],
) {
  const plans: TrackPlan[] = growthTracksAt(state, ts).map((track) => {
    const distances = track.path.distances;
    const maxVert = track.path.points.length - 1;
    const end = distances[track.oldEnd] ?? 0;
    const head = distances[track.oldStart] ?? 0;
    return {
      lineId: track.lineId,
      path: track.path,
      oldStart: track.oldStart,
      oldEnd: track.oldEnd,
      tailTotal: Math.max(0, (distances[maxVert] ?? 0) - end),
      headTotal: Math.max(0, head),
      tail: [],
      head: [],
      tailCursor: 0,
      headCursor: 0,
      stationVertices: track.stationVertices,
    };
  });

  // Closing track runs back toward the open section, reopening track grows away from it — the
  // same constant pace as an opening, so the two read as mirror images. Closures travel first.
  let closureRun = 0;
  for (const run of closureRunsAt(state, ts)) if (run.length > closureRun) closureRun = run.length;
  const closureEvents = events.filter((e) => e.kind === 'close' || e.kind === 'reopen');
  const turns: TurnPlan[] = [];
  if (closureRun > 0) turns.push({ offset: 0, run: closureRun, events: closureEvents, pieces: [] });

  /**
   * The order the date plays in: track first, following the geography of each line (a stripe can
   * only grow outward, so its stations have to be reached in order), then everything that draws
   * no track — a passage needs both of its stations to be there already.
   */
  const planIndexOf = (ev: MapEvent) => (ev.lineId
    ? plans.findIndex((plan) => plan.lineId === ev.lineId || plan.lineId.startsWith(`${ev.lineId}#`))
    : -1);
  const growthDistanceOf = (ev: MapEvent, planIndex: number): number => {
    if (ev.kind === 'line') return -1;
    if (ev.kind !== 'station' || !ev.stationId || planIndex < 0) return Number.POSITIVE_INFINITY;
    const vertex = plans[planIndex].stationVertices.get(ev.stationId);
    return vertex === undefined ? Number.POSITIVE_INFINITY : plans[planIndex].path.distances[Math.round(vertex)] ?? 0;
  };
  const playback = events
    .map((ev, index) => {
      const planIndex = planIndexOf(ev);
      const grows = planIndex >= 0 && (ev.kind === 'station' || ev.kind === 'line');
      return { ev, index, planIndex, grows, distance: growthDistanceOf(ev, planIndex) };
    })
    .sort((a, b) => {
      if (a.grows !== b.grows) return a.grows ? -1 : 1;
      if (!a.grows) return a.index - b.index;
      return a.planIndex - b.planIndex || a.distance - b.distance || a.index - b.index;
    })
    .map((item) => item.ev);

  // One turn per event, in that order. An event owns exactly the piece of track it opens, so two
  // stations of one line are drawn one after the other, not at once.
  for (const ev of playback) {
    if (closureRun > 0 && (ev.kind === 'close' || ev.kind === 'reopen')) continue;
    const pieces: TrackPiece[] = [];
    if (ev.lineId && (ev.kind === 'station' || ev.kind === 'line')) {
      for (const plan of plans) {
        if (plan.lineId !== ev.lineId && !plan.lineId.startsWith(`${ev.lineId}#`)) continue;
        const vertices = plan.stationVertices;
        if (ev.kind === 'line') {
          if (plan.tailCursor < plan.tailTotal - 1e-9) pieces.push({ plan, side: 'tail', from: plan.tailCursor, run: plan.tailTotal - plan.tailCursor });
          if (plan.headCursor < plan.headTotal - 1e-9) pieces.push({ plan, side: 'head', from: plan.headCursor, run: plan.headTotal - plan.headCursor });
          plan.tailCursor = plan.tailTotal;
          plan.headCursor = plan.headTotal;
          continue;
        }
        if (!ev.stationId) continue;
        const vertex = vertices.get(ev.stationId);
        if (vertex === undefined) continue;
        const dist = plan.path.distances[Math.round(vertex)] ?? 0;
        const fromEnd = dist - (plan.path.distances[plan.oldEnd] ?? 0);
        const fromStart = (plan.path.distances[plan.oldStart] ?? 0) - dist;
        if (fromEnd > plan.tailCursor + 1e-9 && fromEnd <= plan.tailTotal + 1e-6) {
          pieces.push({ plan, side: 'tail', from: plan.tailCursor, run: fromEnd - plan.tailCursor });
          plan.tailCursor = fromEnd;
        } else if (fromStart > plan.headCursor + 1e-9 && fromStart <= plan.headTotal + 1e-6) {
          pieces.push({ plan, side: 'head', from: plan.headCursor, run: fromStart - plan.headCursor });
          plan.headCursor = fromStart;
        }
      }
    }
    turns.push({ offset: 0, run: pieces.reduce((max, piece) => Math.max(max, piece.run), 0), events: [ev], pieces });
  }

  // Whatever no event claimed (alignment points, a chain without its own event) lands with the
  // last event of the date, so the stage is always drawn to the end.
  plans.forEach((plan) => {
    const tailRest = Math.max(0, plan.tailTotal - plan.tailCursor);
    const headRest = Math.max(0, plan.headTotal - plan.headCursor);
    if (tailRest <= 1e-9 && headRest <= 1e-9) return;
    const target = turns[turns.length - 1];
    if (!target) return;
    if (tailRest > 1e-9) target.pieces.push({ plan, side: 'tail', from: plan.tailCursor, run: tailRest });
    if (headRest > 1e-9) target.pieces.push({ plan, side: 'head', from: plan.headCursor, run: headRest });
    plan.tailCursor = plan.tailTotal;
    plan.headCursor = plan.headTotal;
    target.run = Math.max(target.run, tailRest, headRest);
  });

  // An event that draws no track (a passage between two old stations, a rename) gets no track of
  // its own — only time, so its ring and its frame are actually seen between the others.
  const length = turns.reduce((sum, turn) => sum + turn.run, 0);
  if (length <= 1e-9) return null;
  let cursor = 0;
  for (const turn of turns) {
    turn.offset = cursor;
    cursor += turn.run;
  }

  const distancesByLine = new Map<string, readonly number[]>();
  const windows = new Map<string, LineWindows>();
  plans.forEach((plan) => {
    windows.set(plan.lineId, { tail: plan.tail, head: plan.head });
    distancesByLine.set(plan.lineId, plan.path.distances);
  });
  for (const turn of turns) {
    for (const piece of turn.pieces) {
      const side = piece.side === 'tail' ? piece.plan.tail : piece.plan.head;
      side.push({ offset: turn.offset, run: piece.run, from: piece.from });
    }
  }
  const lo = Math.max(view.zoom + 0.5, overview.zoom + 1.2);
  const hi = Math.min(overview.zoom + 3.2, 16.5);
  // One screen-space pace; longer runs take proportionally more time instead of speeding up.
  const speedPx = GROWTH_PX_PER_MS * speed;
  let zoom: number;
  let actionMs: number;
  if (durationMs && durationMs > 0) {
    // The stage has a time of its own: the camera distance follows it. The same on-screen
    // pace is kept, so a stage that takes longer is watched from closer and a quick one
    // from further away — without the track ever racing or crawling.
    actionMs = Math.max(250, durationMs);
    // A stage with a time of its own may legitimately be shown wider than the framing of the
    // section (a very quick opening), so the lower bound is relaxed for it.
    const timeLo = Math.max(1.5, Math.min(lo, overview.zoom - 0.8));
    zoom = Math.max(1.5, Math.min(Math.max(Z_REF + Math.log2((speedPx * actionMs) / length), timeLo), hi));
  } else {
    const wanted = Z_REF + Math.log2((Math.min(w, h) * 1.6) / length);
    zoom = Math.max(1.5, Math.min(Math.max(wanted, lo), hi));
    actionMs = length / (speedPx / Math.pow(2, zoom - Z_REF));
  }
  const distancePerMs = length / actionMs;
  /**
   * The events of a date settle one after another, but nothing stops in between: a stripe is drawn
   * at one pace from the first station of the date to the last, and its stations appear under the
   * tip as it reaches them. Events that keep drawing the same line are one unbroken run, so they
   * share a single camera path, a single zoom and a single trailing window — the camera rides the
   * whole run without ever being reset, which is what keeps the shot smooth. Only when the date
   * hops to another line does the camera fly, and it flies from where it actually stands.
   */
  const ride = follow && closureRun <= 0;
  interface Leg { track: FollowTrack; length: number }
  interface Part {
    turn: TurnPlan;
    turnView: View;
    draws: boolean;
    tip: TrackPiece | null;
    growthMs: number;
    leg: Leg | null;
    restMs: number;
  }
  const parts: Part[] = turns.map((turn) => {
    const turnView = turn.events.length ? frameForEvents(turn.events, ts, state, overview, w, h) : view;
    const draws = turn.pieces.length > 0 || turn.run > 1e-9;
    // One tip per event: the longest piece owns the camera (an event that opens both ends at once).
    let tip: TrackPiece | null = null;
    for (const piece of turn.pieces) if (!tip || piece.run > tip.run) tip = piece;
    if (tip && tip.run <= 1e-9) tip = null;
    return {
      turn, turnView, draws, tip,
      growthMs: draws ? turn.run / distancePerMs : 0,
      leg: null,
      restMs: 0,
    };
  });

  const stageLength = length;
  // A leg is a run of events that draw one uninterrupted strip of one line, in drawing order.
  const legOf = (pieces: TrackPiece[]): Leg | null => {
    const points: PathPoint[] = [];
    for (const piece of pieces) {
      for (const point of piecePoints(piece)) {
        const last = points[points.length - 1];
        if (last && Math.hypot(last.x - point.x, last.y - point.y) < 1e-6) continue;
        points.push(point);
      }
    }
    if (points.length < 2) return null;
    const run = pieces.reduce((sum, piece) => sum + piece.run, 0);
    if (run <= 1e-9) return null;
    // The framing of a stage of its own, including a stage that was given a time of its own.
    const legHi = Math.min(overview.zoom + 3.2, 16.5);
    const legMs = durationMs && durationMs > 0
      ? Math.max(250, durationMs * (run / Math.max(stageLength, 1e-9)))
      : null;
    const legLo = legMs !== null
      ? Math.max(1.5, Math.min(view.zoom + 0.5, overview.zoom - 0.8))
      : Math.max(view.zoom + 0.5, overview.zoom + 1.2);
    const wanted = legMs !== null
      ? Z_REF + Math.log2((speedPx * legMs) / run)
      : Z_REF + Math.log2((Math.min(w, h) * 1.6) / run);
    const legZoom = Math.max(1.5, Math.min(Math.max(wanted, legLo), legHi));
    // A trailing average lags by at most half its travel window, so it never runs ahead.
    const smoothingMs = Math.min(FOLLOW_SMOOTH_MS, (run / distancePerMs) * 0.55, Math.min(w, h) * 0.32 / speedPx);
    return {
      length: run,
      track: { path: integratePath(measurePath(points)), zoom: legZoom, smoothingMs, window: smoothingMs * distancePerMs },
    };
  };

  if (ride) {
    parts.forEach((part, index) => {
      const tip = part.tip;
      const prev = index > 0 ? parts[index - 1] : null;
      if (!tip) {
        // An event that draws nothing (a passage, a rename) keeps the camera of the run it lands
        // in, so the strip it belongs to is not interrupted by a flight out and back.
        const next = parts[index + 1];
        if (prev?.leg && (!next || next.tip && next.tip.plan === prev.tip?.plan && next.tip.side === prev.tip?.side)) {
          part.leg = prev.leg;
        }
        return;
      }
      const prevTip = prev?.tip;
      const continues = Boolean(
        prev?.leg && prevTip && prevTip.plan === tip.plan && prevTip.side === tip.side
        && Math.abs(prevTip.from + prevTip.run - tip.from) < 1e-6,
      );
      part.leg = continues && prev?.leg ? prev.leg : legOf([tip]);
    });
    // A leg may be built from a single piece first and then extended by the next events.
    const merged = new Map<Leg, TrackPiece[]>();
    parts.forEach((part) => {
      if (!part.leg || !part.tip) return;
      const list = merged.get(part.leg) ?? [];
      if (!list.includes(part.tip)) list.push(part.tip);
      merged.set(part.leg, list);
    });
    merged.forEach((pieces, leg) => {
      if (pieces.length < 2) return;
      const joined = legOf(pieces);
      if (!joined) return;
      // Every event sharing the leg now rides the joined path.
      leg.track = joined.track;
      leg.length = joined.length;
    });
  }

  // A drawing event runs straight on into the next one: no pause between two stations of a date.
  // Only an event with no track of its own (a passage, a rename) needs a beat to be seen at all.
  parts.forEach((part, index) => {
    const next = index + 1 < parts.length ? parts[index + 1] : null;
    const sameRun = Boolean(part.leg && next?.leg === part.leg);
    part.restMs = part.draws ? 0 : sameRun ? 240 : 300;
  });

  const turnViews: GrowthTurn[] = parts.map((part) => {
    const follow = part.leg?.track ?? null;
    return {
      offset: part.turn.offset,
      run: part.turn.run,
      timeStart: 0,
      growthMs: part.growthMs,
      restMs: part.restMs,
      view: part.turnView,
      follow,
      from: 0,
      out: 0,
    };
  });

  // Where the camera stands at the start of each event, measured along the shared path: the run
  // it has already ridden, so the handover between two events is a no-op for the camera.
  parts.forEach((part, index) => {
    const view = turnViews[index];
    if (!view.follow) return;
    view.from = index > 0 && turnViews[index - 1].follow === view.follow
      ? turnViews[index - 1].from + parts[index - 1].turn.run
      : 0;
    // The last event of the stage settles onto the finished tip, the way a lone stage does before
    // the flight to the next date — it is what the next flight has to start from.
    view.out = index === turnViews.length - 1
      ? view.follow.path.length + view.follow.window
      : view.from + part.turn.run;
  });

  let at = 0;
  parts.forEach((part, index) => {
    const view = turnViews[index];
    view.timeStart = at;
    at += part.growthMs + part.restMs;
    const next = turnViews[index + 1];
    if (!next) return;
    // Same run continues: the camera simply keeps riding, nothing to travel.
    if (next.follow && next.follow === view.follow) return;
    at += flyDurationMs(turnOut(view), turnIn(next));
  });
  if (turns.length > 1) actionMs = at;

  const growth: TrackGrowth = { length, distancePerMs, distancesByLine, windows, turns: turnViews };
  // A single event keeps the plain stage camera; a date with several of them uses the turns.
  const track: FollowTrack | null = turnViews.length === 1 ? turnViews[0].follow : null;
  return { growth, track, actionMs };
}

function viewAtPoint(point: PathPoint, zoom: number): View {
  const [lat, lng] = unprojectLL(point, Z_REF);
  return { lat, lng, zoom };
}

/** Where a turn's camera sits when the turn starts — the same trailing point, not a reset. */
function turnIn(t: GrowthTurn): View {
  if (!t.follow) return t.view;
  return viewAtPoint(trailingPoint(t.follow.path, t.from, t.follow.window), t.follow.zoom);
}

/** Where a turn's camera sits when the turn is over (a flight leaves from exactly here). */
function turnOut(t: GrowthTurn): View {
  if (!t.follow) return t.view;
  return viewAtPoint(trailingPoint(t.follow.path, t.out, t.follow.window), t.follow.zoom);
}

/** Camera at the start of a beat's hold (where the flight toward the beat lands). */
function camIn(b: TimelineBeat): View {
  const turns = b.growth?.turns ?? [];
  if (turns.length > 1) return turnIn(turns[0]);
  if (!b.follow) return b.view;
  return viewAtPoint(b.follow.path.points[0], b.follow.zoom);
}

/** Camera at the end of a beat's hold (used to time the flight to the next beat). */
function camOut(b: TimelineBeat): View {
  const turns = b.growth?.turns ?? [];
  if (turns.length > 1) return turnOut(turns[turns.length - 1]);
  if (!b.follow) return b.view;
  const points = b.follow.path.points;
  return viewAtPoint(points[points.length - 1], b.follow.zoom);
}

/** View the camera leaves a beat from. Zoom stays put for the whole event — no pull-back, no slow zoom-in. */
function leaveView(b: TimelineBeat): View {
  const turns = b.growth?.turns ?? [];
  if (turns.length > 1) return turnOut(turns[turns.length - 1]);
  if (b.follow) return camOut(b);
  return b.view;
}

export function buildTimeline(state: AppState, w: number, h: number, opts: TimelineOptions = {}): BuiltTimeline {
  const safeW = Math.max(320, w || 960);
  const safeH = Math.max(240, h || 600);
  const overview = computeOverviewView(state, safeW, safeH);
  const growthSpeed = normalizeTrackGrowthSpeed(opts.trackGrowthSpeed);
  const raw = deriveEvents(state);
  if (!raw.length) {
    return { beats: [], overview, endSimT: Date.now(), totalDurationMs: 0, introHoldMs: INTRO_HOLD_MS, introFlyMs: INTRO_FLY_MS, outroFlyMs: OUTRO_FLY_MS, outroHoldMs: OUTRO_HOLD_MS };
  }
  // "Today" (local midnight): when the simulated date reaches today, the camera
  // surveys the whole system before continuing into the future.
  const now = new Date();
  const todayTs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const todayIso = `${String(now.getFullYear()).padStart(4, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const groups: MapEvent[][] = [];
  for (const ev of raw) {
    const last = groups[groups.length - 1];
    if (last && last[0].ts === ev.ts) last.push(ev);
    else groups.push([ev]);
  }
  const beats: TimelineBeat[] = [];
  let cursor = INTRO_HOLD_MS + INTRO_FLY_MS;
  groups.forEach((evs, index) => {
    const ts = evs[0].ts;
    const { highlightPts } = collectBeatFramingPoints(evs, ts, state);
    let view = frameForEvents(evs, ts, state, overview, safeW, safeH);
    // "Note" beats (and any beat dated today) survey the whole system.
    const surveys = evs.some((e) => e.kind === 'note') || ts === todayTs;
    if (surveys) view = { ...overview };
    // Calculate growth independently of camera mode, including on overview/note days.
    const opensTrack = evs.some((e) => e.kind === 'station' || e.kind === 'line' || e.kind === 'transfer' || e.kind === 'close' || e.kind === 'reopen');
    const customSec = opts.eventDurations?.[String(ts)];
    const customMs = customSec && customSec > 0 ? customSec * 1000 : null;
    const plan = opensTrack
      ? planGrowth(state, ts, view, overview, safeW, safeH, growthSpeed, Boolean(opts.follow) && !surveys, customMs, evs)
      : null;
    const actionMs = plan?.actionMs ?? customMs ?? ACTION_MS;
    const summary = summarizeBeat(evs, state);
    const growth = plan?.growth ?? null;
    // A date that surveys the whole system (a note, or "today") keeps a single frame for all of it.
    if (growth && surveys) growth.turns = [];
    const turns = growth?.turns ?? [];
    // The flight toward this stage lands where its first event starts riding, and the next flight
    // leaves from where the last one left the camera.
    const stageView = turns.length > 1 ? turnIn(turns[0]) : view;
    const beat: TimelineBeat = {
      id: `beat_${ts}_${index}`, index, date: evs[0].date, ts, events: evs, ...summary, highlightPts, view: stageView,
      actionMs, growth, follow: plan?.track ?? null, holdStartMs: 0, holdEndMs: 0,
    };
    if (index > 0) cursor += flyDurationMs(camOut(beats[index - 1]), camIn(beat));
    beat.holdStartMs = cursor;
    beat.holdEndMs = cursor + Math.max(actionMs, ACTION_MS) + (HOLD_MS - ACTION_MS);
    cursor = beat.holdEndMs;
    beats.push(beat);
  });

  // Insert a dedicated "Today" overview beat when today falls after the first
  // event and no beat already covers today (an existing today beat already
  // surveys the whole system via the rule above).
  if (todayTs > beats[0].ts && !beats.some((b) => b.ts === todayTs)) {
    const insertAt = beats.findIndex((b) => b.ts > todayTs);
    const at = insertAt === -1 ? beats.length : insertAt;
    const prev = at > 0 ? beats[at - 1] : null;
    const next = at < beats.length ? beats[at] : null;
    const todayEvent: MapEvent = {
      id: 'ev_today_overview', date: todayIso, ts: todayTs, kind: 'note',
      title: t('Today'), detail: t('Current network'), latlng: [overview.lat, overview.lng],
      highlightPts: [], color: '#0b5fd1',
    };
    const flyIn = prev ? flyDurationMs(camOut(prev), overview) : 0;
    const holdStartMs = (prev ? prev.holdEndMs : INTRO_HOLD_MS + INTRO_FLY_MS) + flyIn;
    const holdEndMs = holdStartMs + HOLD_MS;
    const todayBeat: TimelineBeat = {
      id: `beat_today_${todayTs}`, index: at, date: todayIso, ts: todayTs, events: [todayEvent],
      kind: 'note', title: t('Today'), detail: t('Current network'), color: '#0b5fd1',
      highlightPts: [], view: { ...overview }, actionMs: ACTION_MS, growth: null, follow: null, holdStartMs, holdEndMs,
    };
    if (next) {
      const flyOut = flyDurationMs(overview, camIn(next));
      const shift = holdEndMs + flyOut - next.holdStartMs;
      for (let i = at; i < beats.length; i++) {
        beats[i].holdStartMs += shift;
        beats[i].holdEndMs += shift;
      }
      cursor += shift;
    } else {
      cursor = holdEndMs;
    }
    beats.splice(at, 0, todayBeat);
    beats.forEach((b, i) => { b.index = i; });
  }

  const lastTs = beats[beats.length - 1].ts;
  const maxVanish = maxClosureVanishDate(state);
  const endSimT = maxVanish !== null && maxVanish > lastTs ? maxVanish + DAY : lastTs;
  const outroFlyMs = endSimT > lastTs ? Math.max(OUTRO_FLY_MS, 1800) : OUTRO_FLY_MS;
  return { beats, overview, endSimT, totalDurationMs: cursor + outroFlyMs + OUTRO_HOLD_MS, introHoldMs: INTRO_HOLD_MS, introFlyMs: INTRO_FLY_MS, outroFlyMs, outroHoldMs: OUTRO_HOLD_MS };
}

/**
 * Camera views sampled across the whole clip — used to choose one base-map zoom for the
 * animation, so the tiles never change scale while the camera flies.
 */
export function sampleViews(tl: BuiltTimeline, w: number, h: number, steps = 96): View[] {
  const out: View[] = [];
  for (let i = 0; i <= steps; i++) out.push(evaluateTimeline(tl, (tl.totalDurationMs * i) / steps, w, h).view);
  return out;
}

/** Preserve the current beat and its progress when timing settings rebuild the timeline. */
export function remapTimelineTime(previous: BuiltTimeline, next: BuiltTimeline, time: number): number {
  if (!previous.beats.length || !next.beats.length) return Math.max(0, Math.min(next.totalDurationMs, time));
  const u = Math.max(0, Math.min(previous.totalDurationMs, time));
  const scale = (value: number, fromStart: number, fromEnd: number, toStart: number, toEnd: number) =>
    toStart + Math.max(0, Math.min(1, (value - fromStart) / Math.max(Number.EPSILON, fromEnd - fromStart))) * (toEnd - toStart);
  const match = (beat: TimelineBeat) => next.beats.find((b) => b.id === beat.id) ?? next.beats.find((b) => b.ts === beat.ts);
  const first = previous.beats[0];
  if (u < first.holdStartMs) {
    return scale(u, 0, first.holdStartMs, 0, next.beats[0].holdStartMs);
  }
  for (let i = 0; i < previous.beats.length; i++) {
    const beat = previous.beats[i];
    const newBeat = match(beat);
    if (!newBeat) continue;
    if (u <= beat.holdEndMs) {
      const oldActionEnd = beat.holdStartMs + beat.actionMs;
      const newActionEnd = newBeat.holdStartMs + newBeat.actionMs;
      if (u <= oldActionEnd) return scale(u, beat.holdStartMs, oldActionEnd, newBeat.holdStartMs, newActionEnd);
      return scale(u, oldActionEnd, beat.holdEndMs, newActionEnd, newBeat.holdEndMs);
    }
    const oldNext = previous.beats[i + 1];
    const newNext = oldNext && match(oldNext);
    if (oldNext && newNext && u < oldNext.holdStartMs) {
      return scale(u, beat.holdEndMs, oldNext.holdStartMs, newBeat.holdEndMs, newNext.holdStartMs);
    }
  }
  const last = previous.beats[previous.beats.length - 1];
  const newLast = match(last) ?? next.beats[next.beats.length - 1];
  return scale(u, last.holdEndMs, previous.totalDurationMs, newLast.holdEndMs, next.totalDurationMs);
}

/** Deterministic evaluation of camera, simulated date and animation progress at `uMs`. */
export function evaluateTimeline(tl: BuiltTimeline, uMs: number, w: number, h: number): TimelineSample {
  const { beats, overview } = tl;
  const idle: TimelineSample = { uMs: 0, simT: Date.now(), view: { ...overview }, activeBeatIdx: -1, focusBeat: null, focusAlpha: 0, actionProgress: 1, growthDistance: null, eventProgress: 1, actionTs: null };
  if (!beats.length) return idle;
  const u = Math.max(0, Math.min(tl.totalDurationMs, uMs));
  const first = beats[0];
  const last = beats[beats.length - 1];

  if (u < tl.introHoldMs) return { ...idle, uMs: u, simT: first.ts - 1000 };
  if (u < first.holdStartMs) {
    return { ...idle, uMs: u, simT: first.ts - 1000, view: flyBetween(overview, camIn(first), (u - tl.introHoldMs) / Math.max(1, first.holdStartMs - tl.introHoldMs), overview.zoom, w, h) };
  }
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i];
    if (u <= b.holdEndMs) {
      const elapsed = u - b.holdStartMs;
      const remain = b.holdEndMs - u;
      const actionProgress = Math.max(0, Math.min(1, elapsed / b.actionMs));
      const eventProgress = Math.max(0, Math.min(1, elapsed / ACTION_MS));
      let distance = b.growth ? elapsed * b.growth.distancePerMs : null;
      let view: View;
      const turns = b.growth?.turns ?? [];
      if (turns.length > 1 && distance !== null && b.growth) {
        // Several events on one date: each plays exactly like a stage of its own — its own camera
        // riding its own piece of track — and the camera glides from the end of one event to the
        // start of the next while the drawing rests, instead of jumping there.
        let turnIndex = 0;
        for (let i = 0; i < turns.length; i++) if (turns[i].timeStart <= elapsed) turnIndex = i;
        const turn = turns[turnIndex];
        const pace = b.growth.distancePerMs;
        // The drawn distance is what the stripe shows; the camera rides the same shared path, so
        // two events of one run hand over while the camera keeps riding — nothing is reset.
        const drawn = Math.max(0, Math.min(turn.run, (elapsed - turn.timeStart) * pace));
        distance = turn.offset + drawn;
        const next = turns[turnIndex + 1];
        const restStart = turn.timeStart + turn.growthMs;
        const restEnd = restStart + turn.restMs;
        let own = turn.from + drawn;
        if (!next && elapsed > restEnd) own += (elapsed - restEnd) * pace;
        const gapMs = next ? Math.max(0, next.timeStart - restStart) : 0;
        if (next && gapMs > turn.restMs + 1 && elapsed > restEnd) {
          const p = Math.min(1, (elapsed - restEnd) / Math.max(1, gapMs - turn.restMs));
          view = flyBetween(turnOut(turn), turnIn(next), p, overview.zoom, w, h);
        } else if (turn.follow) {
          const point = trailingPoint(turn.follow.path, own, turn.follow.window);
          view = viewAtPoint(point, turn.follow.zoom);
        } else {
          view = turn.view;
        }
      } else if (b.follow && b.growth && distance !== null) {
        const point = trailingPoint(b.follow.path, distance, b.follow.window);
        view = viewAtPoint(point, b.follow.zoom);
      } else {
        view = b.view;
      }
      return {
        uMs: u, simT: b.ts, activeBeatIdx: i, focusBeat: b,
        focusAlpha: Math.max(0, Math.min(1, elapsed / 220, remain / 320)),
        actionProgress, growthDistance: distance, eventProgress,
        actionTs: b.ts,
        view,
      };
    }
    const next = beats[i + 1];
    if (next && u < next.holdStartMs) {
      const p = (u - b.holdEndMs) / Math.max(1, next.holdStartMs - b.holdEndMs);
      return { ...idle, uMs: u, activeBeatIdx: i, simT: Math.min(next.ts - 1, b.ts + (next.ts - b.ts) * easeInOutCubic(p)), view: flyBetween(leaveView(b), camIn(next), p, overview.zoom, w, h) };
    }
  }
  const outroElapsed = u - last.holdEndMs;
  const from = leaveView(last);
  if (outroElapsed < tl.outroFlyMs) {
    const p = outroElapsed / Math.max(1, tl.outroFlyMs);
    return { ...idle, uMs: u, activeBeatIdx: beats.length - 1, simT: last.ts + (tl.endSimT - last.ts) * easeInOutCubic(p), view: flyBetween(from, overview, p, overview.zoom, w, h) };
  }
  return { ...idle, uMs: u, activeBeatIdx: beats.length - 1, simT: tl.endSimT, view: { ...overview } };
}
