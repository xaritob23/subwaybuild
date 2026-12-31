import type { AppState, LatLng, MapEvent } from '../types';
import {
  allPoints, boundsCenter, boundsOfPoints, DAY, deriveEvents, fitZoom, lineIdentityAt,
  lineNodesAt, maxClosureVanishDate, nodePos, projectLL, stopStartedAt, unprojectLL,
} from '../geo';
import { normalizeTrackGrowthSpeed } from '../playerSettings';
import { integratePath, measurePath, PATH_REF_ZOOM, trailingPoint, type IntegratedPath, type PathPoint } from './path';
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


interface TrackGrowth {
  /** Distances in projected pixels at PATH_REF_ZOOM — the whole run of the stage, end to end. */
  length: number;
  distancePerMs: number;
  distancesByLine: ReadonlyMap<string, readonly number[]>;
  /**
   * Per-line slices of the run. A date draws all of its lines at once, so this is empty — a line
   * without a window simply travels the whole stage distance, like every line used to.
   */
  windows: ReadonlyMap<string, LineWindows>;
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
  /**
   * The flight between two dates, when the film is moving (null while a date holds). The cards of
   * the rolling stock fade out over the flight that carries the film past their withdrawal day.
   */
  flight: { fromTs: number; toTs: number; p: number } | null;
}

const Z_REF = PATH_REF_ZOOM;
// The clip opens on a short beat of the whole network and then goes straight to the first date:
// there is no dead second before the animation starts.
const INTRO_HOLD_MS = 300;
const INTRO_FLY_MS = 1000;
/** When the first date is a note (which surveys the whole network anyway), the opening flight is
 *  just a breath — the note itself covers the frame instead. */
const INTRO_NOTE_FLY_MS = 340;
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





function planGrowth(
  state: AppState, ts: number, view: View, overview: View, w: number, h: number, speed: number, follow: boolean,
  durationMs: number | null | undefined,
) {
  const distancesByLine = new Map<string, readonly number[]>();
  // The longest run of the date is the one the camera rides, and it sets the pace: every line of
  // the date is drawn at once, at that same speed, so the longest run ends exactly with the stage.
  let longestPoints: PathPoint[] = [];
  let length = 0;
  for (const { lineId, path, oldStart, oldEnd } of growthTracksAt(state, ts)) {
    distancesByLine.set(lineId, path.distances);
    const tailLength = path.length - path.distances[oldEnd];
    const headLength = path.distances[oldStart];
    if (tailLength > length) {
      length = tailLength;
      longestPoints = path.points.slice(oldEnd);
    }
    if (headLength > length) {
      length = headLength;
      longestPoints = path.points.slice(0, oldStart + 1).reverse();
    }
  }
  // Closing track runs back toward the open section, reopening track grows away from it — the
  // same constant pace as an opening, so the two read as mirror images.
  for (const run of closureRunsAt(state, ts)) {
    if (run.length > length) {
      length = run.length;
      longestPoints = run.points;
    }
  }
  if (length <= 1e-9) return null;
  const lo = Math.max(view.zoom + 0.5, overview.zoom + 1.2);
  const hi = Math.min(overview.zoom + 3.2, 16.5);
  // One screen-space pace; longer runs take proportionally more time instead of speeding up.
  const speedPx = GROWTH_PX_PER_MS * speed;
  let zoom: number;
  let actionMs: number;
  if (durationMs && durationMs > 0) {
    // The stage has a time of its own: the pace follows it, and the camera distance follows the
    // pace, so a stage that takes longer is watched from closer instead of racing its stripe.
    actionMs = Math.max(250, durationMs);
    const timeLo = Math.max(1.5, Math.min(lo, overview.zoom - 0.8));
    zoom = Math.max(1.5, Math.min(Math.max(Z_REF + Math.log2((speedPx * actionMs) / length), timeLo), hi));
  } else {
    const wanted = Z_REF + Math.log2((Math.min(w, h) * 1.6) / length);
    zoom = Math.max(1.5, Math.min(Math.max(wanted, lo), hi));
    actionMs = length / (speedPx / Math.pow(2, zoom - Z_REF));
  }
  const distancePerMs = length / actionMs;
  // Nothing of a date waits for anything else: all of its lines are drawn in the same breath, so
  // there is no per-line window to slice the run into and no per-event frame to cut to.
  const growth: TrackGrowth = { length, distancePerMs, distancesByLine, windows: new Map() };
  // A trailing average lags by at most half its travel window: the camera follows the moving tip
  // from behind and settles onto it only when the run is over, which is what keeps the shot smooth.
  const smoothingMs = Math.min(FOLLOW_SMOOTH_MS, actionMs * 0.55, Math.min(w, h) * 0.32 / speedPx);
  const track: FollowTrack | null = follow ? {
    path: integratePath(measurePath(longestPoints)),
    zoom,
    smoothingMs,
    window: smoothingMs * distancePerMs,
  } : null;
  return { growth, track, actionMs };
}
function viewAtPoint(point: PathPoint, zoom: number): View {
  const [lat, lng] = unprojectLL(point, Z_REF);
  return { lat, lng, zoom };
}



/** Camera at the start of a beat's hold (where the flight toward the beat lands). */
function camIn(b: TimelineBeat): View {
  if (!b.follow) return b.view;
  return viewAtPoint(b.follow.path.points[0], b.follow.zoom);
}

/** Camera at the end of a beat's hold (used to time the flight to the next beat). */
function camOut(b: TimelineBeat): View {
  if (!b.follow) return b.view;
  const points = b.follow.path.points;
  return viewAtPoint(points[points.length - 1], b.follow.zoom);
}

/** View the camera leaves a beat from. Zoom stays put for the whole event — no pull-back, no slow zoom-in. */
function leaveView(b: TimelineBeat): View {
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
  // A note (or "today") on the very first date keeps the camera where the intro already is, so the
  // flight is short: the card is what the viewer should be looking at, not a slow zoom.
  const firstDateSurveys = groups[0].some((e) => e.kind === 'note') || groups[0][0].ts === todayTs;
  const introFlyMs = firstDateSurveys ? INTRO_NOTE_FLY_MS : INTRO_FLY_MS;
  let cursor = INTRO_HOLD_MS + introFlyMs;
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
      ? planGrowth(state, ts, view, overview, safeW, safeH, growthSpeed, Boolean(opts.follow) && !surveys, customMs)
      : null;
    const actionMs = plan?.actionMs ?? customMs ?? ACTION_MS;
    const summary = summarizeBeat(evs, state);
    const growth = plan?.growth ?? null;
    // A date that surveys the whole system (a note, or "today") keeps a single frame for all of it.
    const beat: TimelineBeat = {
      id: `beat_${ts}_${index}`, index, date: evs[0].date, ts, events: evs, ...summary, highlightPts, view,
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
    const holdStartMs = (prev ? prev.holdEndMs : INTRO_HOLD_MS + introFlyMs) + flyIn;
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
  return { beats, overview, endSimT, totalDurationMs: cursor + outroFlyMs + OUTRO_HOLD_MS, introHoldMs: INTRO_HOLD_MS, introFlyMs, outroFlyMs, outroHoldMs: OUTRO_HOLD_MS };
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
  const idle: TimelineSample = { uMs: 0, simT: Date.now(), view: { ...overview }, activeBeatIdx: -1, focusBeat: null, focusAlpha: 0, actionProgress: 1, growthDistance: null, eventProgress: 1, actionTs: null, flight: null };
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
      if (b.follow && b.growth && distance !== null) {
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
        flight: null,
        view,
      };
    }
    const next = beats[i + 1];
    if (next && u < next.holdStartMs) {
      const p = (u - b.holdEndMs) / Math.max(1, next.holdStartMs - b.holdEndMs);
      return { ...idle, uMs: u, activeBeatIdx: i, simT: Math.min(next.ts - 1, b.ts + (next.ts - b.ts) * easeInOutCubic(p)),
        flight: { fromTs: b.ts, toTs: next.ts, p },
        view: flyBetween(leaveView(b), camIn(next), p, overview.zoom, w, h) };
    }
  }
  const outroElapsed = u - last.holdEndMs;
  const from = leaveView(last);
  if (outroElapsed < tl.outroFlyMs) {
    const p = outroElapsed / Math.max(1, tl.outroFlyMs);
    return { ...idle, uMs: u, activeBeatIdx: beats.length - 1, simT: last.ts + (tl.endSimT - last.ts) * easeInOutCubic(p),
      flight: { fromTs: last.ts, toTs: tl.endSimT, p },
      view: flyBetween(from, overview, p, overview.zoom, w, h) };
  }
  return { ...idle, uMs: u, activeBeatIdx: beats.length - 1, simT: tl.endSimT, view: { ...overview } };
}
