import type { AppState, LatLng, MapEvent } from '../types';
import {
  allPoints, boundsCenter, boundsOfPoints, DAY, deriveEvents, fitZoom, lineIdentityAt,
  maxClosureVanishDate, nodePos, projectLL, stopStartedAt, unprojectLL,
} from '../geo';

export interface View {
  lat: number;
  lng: number;
  zoom: number;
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

export interface TimelineSample {
  uMs: number;
  simT: number;
  view: View;
  activeBeatIdx: number;
  focusBeat: TimelineBeat | null;
  focusAlpha: number;
  /** 0..1 progress of the beat's arrival action (station pop, track growth, morph, glide) */
  actionProgress: number;
  actionTs: number | null;
}

const Z_REF = 10;
const INTRO_HOLD_MS = 550;
const INTRO_FLY_MS = 1250;
const ACTION_MS = 750;
const HOLD_MS = 2350;
const OUTRO_FLY_MS = 1400;
const OUTRO_HOLD_MS = 1100;

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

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

export function buildTimeline(state: AppState, w: number, h: number): BuiltTimeline {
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
    if (evs.some((e) => e.kind === 'note') || ts === todayTs) view = { ...overview };
    if (index > 0) {
      cursor += flyDurationMs(beats[index - 1].view, view);
    }
    const summary = summarizeBeat(evs, state);
    const holdStartMs = cursor;
    const holdEndMs = cursor + HOLD_MS;
    cursor = holdEndMs;
    beats.push({ id: `beat_${ts}_${index}`, index, date: evs[0].date, ts, events: evs, ...summary, highlightPts, view, holdStartMs, holdEndMs });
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
    const flyIn = prev ? flyDurationMs(prev.view, overview) : 0;
    const holdStartMs = (prev ? prev.holdEndMs : INTRO_HOLD_MS + INTRO_FLY_MS) + flyIn;
    const holdEndMs = holdStartMs + HOLD_MS;
    const todayBeat: TimelineBeat = {
      id: `beat_today_${todayTs}`, index: at, date: todayIso, ts: todayTs, events: [todayEvent],
      kind: 'note', title: 'Today', detail: 'Current network', color: '#0b5fd1',
      highlightPts: [], view: { ...overview }, holdStartMs, holdEndMs,
    };
    if (next) {
      const flyOut = flyDurationMs(overview, next.view);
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
  const idle: TimelineSample = { uMs: 0, simT: Date.now(), view: { ...overview }, activeBeatIdx: -1, focusBeat: null, focusAlpha: 0, actionProgress: 1, actionTs: null };
  if (!beats.length) return idle;
  const u = Math.max(0, Math.min(tl.totalDurationMs, uMs));
  const first = beats[0];
  const last = beats[beats.length - 1];

  if (u < tl.introHoldMs) return { ...idle, uMs: u, simT: first.ts - 1000 };
  if (u < first.holdStartMs) {
    return { ...idle, uMs: u, simT: first.ts - 1000, view: flyBetween(overview, first.view, (u - tl.introHoldMs) / Math.max(1, first.holdStartMs - tl.introHoldMs), overview.zoom, w, h) };
  }
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i];
    if (u <= b.holdEndMs) {
      const elapsed = u - b.holdStartMs;
      const remain = b.holdEndMs - u;
      return {
        uMs: u, simT: b.ts, activeBeatIdx: i, focusBeat: b,
        focusAlpha: Math.max(0, Math.min(1, elapsed / 220, remain / 320)),
        actionProgress: Math.max(0, Math.min(1, elapsed / ACTION_MS)),
        actionTs: b.ts,
        view: { lat: b.view.lat, lng: b.view.lng, zoom: Math.min(17.5, b.view.zoom + 0.12 * (elapsed / Math.max(1, b.holdEndMs - b.holdStartMs))) },
      };
    }
    const next = beats[i + 1];
    if (next && u < next.holdStartMs) {
      const p = (u - b.holdEndMs) / Math.max(1, next.holdStartMs - b.holdEndMs);
      const from = { lat: b.view.lat, lng: b.view.lng, zoom: Math.min(17.5, b.view.zoom + 0.12) };
      return { ...idle, uMs: u, activeBeatIdx: i, simT: Math.min(next.ts - 1, b.ts + (next.ts - b.ts) * easeInOutCubic(p)), view: flyBetween(from, next.view, p, overview.zoom, w, h) };
    }
  }
  const outroElapsed = u - last.holdEndMs;
  const from = { lat: last.view.lat, lng: last.view.lng, zoom: Math.min(17.5, last.view.zoom + 0.12) };
  if (outroElapsed < tl.outroFlyMs) {
    const p = outroElapsed / Math.max(1, tl.outroFlyMs);
    return { ...idle, uMs: u, activeBeatIdx: beats.length - 1, simT: last.ts + (tl.endSimT - last.ts) * easeInOutCubic(p), view: flyBetween(from, overview, p, overview.zoom, w, h) };
  }
  return { ...idle, uMs: u, activeBeatIdx: beats.length - 1, simT: tl.endSimT, view: { ...overview } };
}
