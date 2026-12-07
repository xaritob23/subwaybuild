import type { AppState, LatLng, MapEvent } from '../types';
import {
  allPoints, boundsCenter, boundsOfPoints, DAY, deriveEvents, fitZoom, lineIdentityAt,
  maxClosureVanishDate, nodePos, projectLL, stopStartedAt, unprojectLL,
} from '../geo';
import { growthRunsAt, pointAlong } from './track';

export interface View {
  lat: number;
  lng: number;
  zoom: number;
}

/** Follow camera: rides the running opening point along `pts` (in run order) at a fixed zoom. */
export interface FollowTrack {
  pts: LatLng[];
  zoom: number;
  /** Camera sits this far ahead of the tip (fraction of the run) — near it, never exactly on it. */
  lead: number;
  /** Fraction of the run over which the camera eases into its final position at the end. */
  settle: number;
  /** The tip starts this far into the run (fraction) — the camera already sits ahead of it. */
  startLead: number;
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
  /** Multiplier for how long new track takes to draw (1 = default pace, 2 = twice as slow). */
  growthSpeed?: number;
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
  /** Eased progress of track growth: where the opening point is along its run (0..1). */
  actionEase: number;
  actionTs: number | null;
}

const Z_REF = 10;
const INTRO_HOLD_MS = 550;
const INTRO_FLY_MS = 1250;
const ACTION_MS = 750;
const HOLD_MS = 2350;
const OUTRO_FLY_MS = 1400;
const OUTRO_HOLD_MS = 1100;
/** Follow camera: average on-screen pace of the opening point, and the limits of one run. */
const FOLLOW_PX_PER_MS = 0.42;
const FOLLOW_MIN_MS = 1000;

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOutCubic = (t: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
/** Steady run with a short soft start and stop — the pace of the opening point the camera follows. */
function easeRun(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  const r = 0.18;
  const v = 1 / (1 - r);
  if (c < r) return (v * c * c) / (2 * r);
  if (c <= 1 - r) return v * (c - r / 2);
  return 1 - (v * (1 - c) * (1 - c)) / (2 * r);
}

export function computeOverviewView(state: AppState, w: number, h: number): View {
  const b = boundsOfPoints(allPoints(state));
  if (!b || w <= 0 || h <= 0) return { lat: 30, lng: 10, zoom: 3 };
  const c = boundsCenter(b);
  if (b.maxLat - b.minLat < 1e-5 && b.maxLng - b.minLng < 1e-5) return { lat: c[0], lng: c[1], zoom: 14 };
  const pad = Math.min(110, Math.min(w, h) * 0.16);
  return { lat: c[0], lng: c[1], zoom: fitZoom(b, w, h, pad) };
}

function flyBetween(a: View, b: View, t: number, overviewZoom: number, w: number, h: number): View {
  const e = easeInOutCubic(Math.max(0, Math.min(1, t)));
  const pA = projectLL([a.lat, a.lng], Z_REF);
  const pB = projectLL([b.lat, b.lng], Z_REF);
  const [lat, lng] = unprojectLL({ x: pA.x + (pB.x - pA.x) * e, y: pA.y + (pB.y - pA.y) * e }, Z_REF);
  const zAvg = (a.zoom + b.zoom) * 0.5;
  const distPx = Math.hypot(pB.x - pA.x, pB.y - pA.y) * Math.pow(2, zAvg - Z_REF);
  const diag = Math.max(320, Math.hypot(w, h));
  let dip = 0;
  if (distPx > diag * 0.65) {
    const needed = zAvg - Math.log2(distPx / (diag * 0.65));
    dip = Math.max(0, Math.min(2.4, zAvg - Math.max(overviewZoom - 0.2, needed)));
  }
  return { lat, lng, zoom: Math.max(1.5, Math.min(18, a.zoom + (b.zoom - a.zoom) * e - dip * Math.sin(Math.PI * e))) };
}

function collectBeatFramingPoints(evs: MapEvent[], ts: number, state: AppState): { focusPts: LatLng[]; highlightPts: LatLng[] } {
  // Waypoints are never shown as points — only station coordinates get pulse rings.
  const highlightPts = evs.flatMap((e) => e.highlightPts ?? (e.kind === 'wpmove' ? [] : [e.latlng]));
  const focusPts = evs.flatMap((e) => [e.latlng, ...(e.focusPoints ?? [])]);
  for (const ev of evs) {
    if (ev.stationId) {
      const sid = ev.stationId;
      Object.values(state.lines).forEach((line) => {
        const open: number[] = [];
        line.nodes.forEach((n, idx) => {
          if (n.type === 'station' && stopStartedAt(line.id, n.id, state, ts)) open.push(idx);
        });
        const my = line.nodes.findIndex((n) => n.type === 'station' && n.id === sid);
        const pos = open.indexOf(my);
        if (my < 0) return;
        if (pos > 0) {
          for (let k = open[pos - 1]; k <= my; k++) {
            const p = nodePos(line.nodes[k], state, ts);
            if (p) focusPts.push(p);
          }
        }
        if (pos >= 0 && pos < open.length - 1) {
          for (let k = my; k <= open[pos + 1]; k++) {
            const p = nodePos(line.nodes[k], state, ts);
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
    return { kind: 'line', title: openings[0].title, detail: `${openings[0].detail} | ${transfers.length} new ${transfers.length === 1 ? 'transfer' : 'transfers'}`, color: openings[0].color };
  }
  if (transfers.length === evs.length) {
    return { kind: 'transfer', title: `${evs.length} transfers open`, detail: transfers.map((e) => e.title).join(' / '), color: evs[0].color };
  }
  if (kind === 'rename' && evs.every((e) => e.kind === 'rename')) {
    const noun = evs.every((e) => Boolean(e.stationId)) ? 'stations renamed' : evs.every((e) => !e.stationId && Boolean(e.lineId)) ? 'lines renamed' : 'renames';
    return { kind: 'rename', title: `${evs.length} ${noun}`, detail: evs.slice(0, 3).map((e) => e.title).join(', '), color: evs[0].color };
  }
  if (kind === 'relocate' && evs.every((e) => e.kind === 'relocate')) {
    return { kind: 'relocate', title: `${evs.length} stations relocated`, detail: evs.slice(0, 3).map((e) => e.title).join(', '), color: evs[0].color };
  }
  if ((kind === 'close' || kind === 'reopen') && evs.every((e) => e.kind === kind)) {
    return { kind, title: `${evs.length} ${kind === 'close' ? 'closures' : 'reopenings'}`, detail: evs.slice(0, 3).map((e) => e.title).join(', '), color: evs[0].color };
  }
  if (stEvs.length === evs.length) {
    const lineIds = Array.from(new Set(stEvs.map((e) => e.lineId).filter(Boolean)));
    if (lineIds.length === 1 && lineIds[0] && state.lines[lineIds[0]]) {
      return { kind: 'line', title: `${lineIdentityAt(state.lines[lineIds[0]], evs[0].ts).displayName}: ${stEvs.length} stations opened`, detail: `${stEvs[0].title} — ${stEvs[stEvs.length - 1].title}`, color: state.lines[lineIds[0]].bg };
    }
    return { kind: 'multi', title: `${stEvs.length} stations opened`, detail: stEvs.slice(0, 3).map((e) => e.title).join(', '), color: stEvs[0].color };
  }
  if (wpEvs.length === evs.length) {
    return { kind: 'wpmove', title: `Alignment updated (${wpEvs.length} points)`, detail: wpEvs[0].detail, color: wpEvs[0].color };
  }
  return { kind: 'multi', title: `${evs.length} network updates`, detail: evs.slice(0, 2).map((e) => e.title).join(' · '), color: evs[0].color };
}

function flyDurationMs(from: View, to: View): number {
  const pA = projectLL([from.lat, from.lng], Z_REF);
  const pB = projectLL([to.lat, to.lng], Z_REF);
  const zAvg = (from.zoom + to.zoom) * 0.5;
  const distPx = Math.hypot(pB.x - pA.x, pB.y - pA.y) * Math.pow(2, zAvg - Z_REF);
  return Math.round(Math.max(1050, Math.min(1750, 950 + distPx * 0.45)));
}

/** Length of a path in pixels at the reference zoom. */
function pathLenRef(pts: LatLng[]): number {
  let len = 0;
  let prev = projectLL(pts[0], Z_REF);
  for (let i = 1; i < pts.length; i++) {
    const p = projectLL(pts[i], Z_REF);
    len += Math.hypot(p.x - prev.x, p.y - prev.y);
    prev = p;
  }
  return len;
}

/**
 * Follow camera for the beat dated `ts`: the longest stretch of track that grows on it.
 * The zoom is closer than the framed view so the run reads as a journey, and the run lasts
 * long enough for the camera to travel at a steady on-screen pace (scaled by `growthSpeed`).
 */
function followTrackFor(state: AppState, ts: number, view: View, overview: View, w: number, h: number, growthSpeed: number): { track: FollowTrack; actionMs: number } | null {
  let best: { pts: LatLng[]; len: number } | null = null;
  for (const run of growthRunsAt(state, ts)) {
    if (run.pts.length < 2) continue;
    const len = pathLenRef(run.pts);
    if (!best || len > best.len) best = { pts: run.pts, len };
  }
  if (!best || best.len <= 1e-9) return null;
  const wanted = Z_REF + Math.log2((Math.min(w, h) * 1.6) / best.len);
  const lo = Math.max(view.zoom + 0.5, overview.zoom + 1.2);
  const hi = Math.min(overview.zoom + 3.2, 16.5);
  const zoom = Math.max(1.5, Math.min(Math.max(wanted, lo), hi));
  const lenPx = best.len * Math.pow(2, zoom - Z_REF);
  const actionMs = Math.round(Math.max(FOLLOW_MIN_MS, (lenPx / FOLLOW_PX_PER_MS) * growthSpeed));
  return {
    track: {
      pts: best.pts, zoom,
      // the camera stays a little ahead of the tip and eases into the final spot instead of stopping abruptly
      lead: 0.06, settle: 0.22, startLead: 0.05,
    },
    actionMs,
  };
}

/** Camera at the start of a beat's hold (where the flight toward the beat lands). */
function camIn(b: TimelineBeat): View {
  if (!b.follow) return b.view;
  const p = pointAlong(b.follow.pts, b.follow.startLead);
  return { lat: p[0], lng: p[1], zoom: b.follow.zoom };
}

/** Camera at the end of a beat's hold (used to time the flight to the next beat). */
function camOut(b: TimelineBeat): View {
  if (!b.follow) return b.view;
  const p = pointAlong(b.follow.pts, 1);
  return { lat: p[0], lng: p[1], zoom: b.follow.zoom };
}

/** View the camera actually leaves a beat from (framed beats drift in slightly during the hold). */
function leaveView(b: TimelineBeat): View {
  if (b.follow) return camOut(b);
  return { lat: b.view.lat, lng: b.view.lng, zoom: Math.min(17.5, b.view.zoom + 0.12) };
}

export function buildTimeline(state: AppState, w: number, h: number, opts: TimelineOptions = {}): BuiltTimeline {
  const safeW = Math.max(320, w || 960);
  const safeH = Math.max(240, h || 600);
  const overview = computeOverviewView(state, safeW, safeH);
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
    const { focusPts, highlightPts } = collectBeatFramingPoints(evs, ts, state);
    const b = boundsOfPoints(focusPts);
    const evBounds = boundsOfPoints(highlightPts);
    let view: View;
    if (!b) {
      view = { ...overview };
    } else {
      const boxCenter = boundsCenter(b);
      const evCenter = evBounds ? boundsCenter(evBounds) : boxCenter;
      const center: LatLng = [boxCenter[0] * 0.65 + evCenter[0] * 0.35, boxCenter[1] * 0.65 + evCenter[1] * 0.35];
      let zoom: number;
      if (b.maxLat - b.minLat < 1e-5 && b.maxLng - b.minLng < 1e-5) {
        zoom = Math.min(16.2, overview.zoom + 1.9);
      } else {
        zoom = Math.max(overview.zoom, Math.min(fitZoom(b, safeW, safeH, Math.min(safeW, safeH) * 0.27), overview.zoom + 2.8, 16.5));
      }
      view = { lat: center[0], lng: center[1], zoom };
    }
    // "Note" beats (and any beat dated today) survey the whole system.
    const surveys = evs.some((e) => e.kind === 'note') || ts === todayTs;
    if (surveys) view = { ...overview };
    // Follow mode: the camera travels with the opening point; the run takes as long as its length needs.
    const followed = opts.follow && !surveys ? followTrackFor(state, ts, view, overview, safeW, safeH, opts.growthSpeed ?? 1) : null;
    const actionMs = followed ? followed.actionMs : ACTION_MS;
    const summary = summarizeBeat(evs, state);
    const beat: TimelineBeat = {
      id: `beat_${ts}_${index}`, index, date: evs[0].date, ts, events: evs, ...summary, highlightPts, view,
      actionMs, follow: followed ? followed.track : null, holdStartMs: 0, holdEndMs: 0,
    };
    if (index > 0) cursor += flyDurationMs(camOut(beats[index - 1]), camIn(beat));
    beat.holdStartMs = cursor;
    beat.holdEndMs = cursor + actionMs + (HOLD_MS - ACTION_MS);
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
      title: 'Today', detail: 'Current network', latlng: [overview.lat, overview.lng],
      highlightPts: [], color: '#0b5fd1',
    };
    const flyIn = prev ? flyDurationMs(camOut(prev), overview) : 0;
    const holdStartMs = (prev ? prev.holdEndMs : INTRO_HOLD_MS + INTRO_FLY_MS) + flyIn;
    const holdEndMs = holdStartMs + HOLD_MS;
    const todayBeat: TimelineBeat = {
      id: `beat_today_${todayTs}`, index: at, date: todayIso, ts: todayTs, events: [todayEvent],
      kind: 'note', title: 'Today', detail: 'Current network', color: '#0b5fd1',
      highlightPts: [], view: { ...overview }, actionMs: ACTION_MS, follow: null, holdStartMs, holdEndMs,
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

/** Deterministic evaluation of camera, simulated date and animation progress at `uMs`. */
export function evaluateTimeline(tl: BuiltTimeline, uMs: number, w: number, h: number): TimelineSample {
  const { beats, overview } = tl;
  const idle: TimelineSample = { uMs: 0, simT: Date.now(), view: { ...overview }, activeBeatIdx: -1, focusBeat: null, focusAlpha: 0, actionProgress: 1, actionEase: 1, actionTs: null };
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
      const actionProgress = Math.max(0, Math.min(1, elapsed / Math.max(1, b.actionMs)));
      // Follow mode: a steady run the camera can ride; framed mode: the usual quick ease-out.
      const actionEase = b.follow ? easeRun(actionProgress) : easeOutCubic(actionProgress);
      let view: View;
      if (b.follow) {
        // The camera rides a little ahead of the tip and eases into the final spot at the end,
        // instead of stopping abruptly on the last point.
        const f = b.follow;
        const camE = Math.min(1, actionEase * (1 + f.lead) / (1 - f.settle + f.lead));
        const [lat, lng] = pointAlong(f.pts, camE);
        view = { lat, lng, zoom: f.zoom };
      } else {
        view = { lat: b.view.lat, lng: b.view.lng, zoom: Math.min(17.5, b.view.zoom + 0.12 * (elapsed / Math.max(1, b.holdEndMs - b.holdStartMs))) };
      }
      return {
        uMs: u, simT: b.ts, activeBeatIdx: i, focusBeat: b,
        focusAlpha: Math.max(0, Math.min(1, elapsed / 220, remain / 320)),
        actionProgress, actionEase,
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
