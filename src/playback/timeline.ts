import type { AppState, LatLng, MapEvent } from '../types';
import {
  allPoints,
  boundsCenter,
  boundsOfPoints,
  DAY,
  deriveEvents,
  fitZoom,
  lineIdentityAt,
  maxClosureVanishDate,
  nodePos,
  parseDate,
  projectLL,
  stopStartedAt,
  unprojectLL,
  wpPositionAt,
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
  /** Timeline playback window in animation milliseconds */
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
  /** Index of latest beat reached (-1 during intro before Beat 0 arrives) */
  activeBeatIdx: number;
  /** Beat currently focused (during its hold window) */
  focusBeat: TimelineBeat | null;
  /** Opacity of event card & pulse rings (0..1) */
  focusAlpha: number;
  /** 0..1 progress of new station pop / track extension / waypoint morph on arrival */
  actionProgress: number;
  /** Timestamp of beat currently executing its arrival action, if any */
  actionTs: number | null;
}

const Z_REF = 10;
const INTRO_HOLD_MS = 550;
const INTRO_FLY_MS = 1250;
const ACTION_MS = 750; // duration of track extension / waypoint morph at beat start
const HOLD_MS = 2350; // total hold on each beat (includes ACTION_MS)
const OUTRO_FLY_MS = 1400;
const OUTRO_HOLD_MS = 1100;

const easeInOutCubic = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

export function computeOverviewView(state: AppState, w: number, h: number): View {
  const pts = allPoints(state);
  const b = boundsOfPoints(pts);
  if (!b || w <= 0 || h <= 0) {
    return { lat: 30, lng: 10, zoom: 3 };
  }
  const c = boundsCenter(b);
  const spanLat = b.maxLat - b.minLat;
  const spanLng = b.maxLng - b.minLng;
  if (spanLat < 1e-5 && spanLng < 1e-5) {
    return { lat: c[0], lng: c[1], zoom: 14 };
  }
  const pad = Math.min(110, Math.min(w, h) * 0.16);
  const zoom = fitZoom(b, w, h, pad);
  return { lat: c[0], lng: c[1], zoom };
}

function flyBetween(
  a: View,
  b: View,
  t: number,
  overviewZoom: number,
  w: number,
  h: number,
): View {
  const clamped = Math.max(0, Math.min(1, t));
  const e = easeInOutCubic(clamped);
  const pA = projectLL([a.lat, a.lng], Z_REF);
  const pB = projectLL([b.lat, b.lng], Z_REF);
  const px = pA.x + (pB.x - pA.x) * e;
  const py = pA.y + (pB.y - pA.y) * e;
  const [lat, lng] = unprojectLL({ x: px, y: py }, Z_REF);

  const zAvg = (a.zoom + b.zoom) * 0.5;
  const distPxAtAvg = Math.hypot(pB.x - pA.x, pB.y - pA.y) * Math.pow(2, zAvg - Z_REF);
  const diag = Math.max(320, Math.hypot(w, h));
  let dip = 0;
  if (distPxAtAvg > diag * 0.65) {
    const neededZoom = zAvg - Math.log2(distPxAtAvg / (diag * 0.65));
    const dipTarget = Math.max(overviewZoom - 0.2, neededZoom);
    dip = Math.max(0, Math.min(2.4, zAvg - dipTarget));
  }
  const zoom = Math.max(
    1.5,
    Math.min(18, a.zoom + (b.zoom - a.zoom) * e - dip * Math.sin(Math.PI * e)),
  );
  return { lat, lng, zoom };
}

/** Collect context points for framing a beat (events + connecting neighbor stations/waypoints). */
function collectBeatFramingPoints(
  evs: MapEvent[],
  ts: number,
  state: AppState,
): { focusPts: LatLng[]; highlightPts: LatLng[] } {
  // Waypoints are never shown as points in the video — only station coordinates get pulse rings
  const highlightPts: LatLng[] = evs.flatMap(
    (e) => e.highlightPts ?? (e.kind === 'wpmove' ? [] : [e.latlng]),
  );
  const focusPts: LatLng[] = evs.flatMap((e) => [e.latlng, ...(e.focusPoints ?? [])]);

  for (const ev of evs) {
    if (ev.stationId) {
      const sid = ev.stationId;
      // Include adjacent already-open station(s) on each line containing sid
      Object.values(state.lines).forEach((line) => {
        const stIndices: number[] = [];
        line.nodes.forEach((n, idx) => {
          if (n.type === 'station' && stopStartedAt(line.id, n.id, state, ts)) stIndices.push(idx);
        });
        const myNodeIdx = line.nodes.findIndex((n) => n.type === 'station' && n.id === sid);
        if (myNodeIdx < 0) return;
        const posInOpen = stIndices.indexOf(myNodeIdx);
        if (posInOpen > 0) {
          const prevIdx = stIndices[posInOpen - 1];
          for (let k = prevIdx; k <= myNodeIdx; k++) {
            const p = nodePos(line.nodes[k], state, ts);
            if (p) focusPts.push(p);
          }
        }
        if (posInOpen >= 0 && posInOpen < stIndices.length - 1) {
          const nextIdx = stIndices[posInOpen + 1];
          for (let k = myNodeIdx; k <= nextIdx; k++) {
            const p = nodePos(line.nodes[k], state, ts);
            if (p) focusPts.push(p);
          }
        }
      });
    } else if (ev.kind === 'wpmove' && ev.lineId && ev.waypointId) {
      const line = state.lines[ev.lineId];
      if (!line) continue;
      const wpIdx = line.nodes.findIndex(
        (n) => n.type === 'waypoint' && n.id === ev.waypointId,
      );
      if (wpIdx < 0) continue;
      const wp = line.nodes[wpIdx];
      if (wp.type === 'waypoint' && ev.wpEventIndex && wp.events[ev.wpEventIndex - 1]) {
        focusPts.push(wp.events[ev.wpEventIndex - 1].latlng);
      }
      // Also include immediate neighbor nodes before & after this waypoint so the curve is framed
      for (const neighborIdx of [wpIdx - 1, wpIdx + 1]) {
        const nd = line.nodes[neighborIdx];
        if (!nd) continue;
        const p = nd.type === 'station' ? state.stations[nd.id]?.latlng : wpPositionAt(nd, ts);
        if (p) focusPts.push(p);
      }
    }
  }

  return { focusPts, highlightPts };
}

function summarizeBeat(
  evs: MapEvent[],
  state: AppState,
): { kind: TimelineBeat['kind']; title: string; detail: string; color: string } {
  if (evs.length === 1) {
    const e = evs[0];
    return { kind: e.kind, title: e.title, detail: e.detail, color: e.color };
  }
  const stEvs = evs.filter((e) => e.kind === 'station');
  const wpEvs = evs.filter((e) => e.kind === 'wpmove');
  const kind = evs[0].kind;
  const openings = evs.filter((ev) => ev.kind === 'line');
  const transfers = evs.filter((ev) => ev.kind === 'transfer');
  if (openings.length === 1 && openings.length + transfers.length === evs.length) {
    const [opening] = openings;
    return {
      kind: 'line',
      title: opening.title,
      detail: `${opening.detail} | ${transfers.length} new ${transfers.length === 1 ? 'transfer' : 'transfers'}`,
      color: opening.color,
    };
  }
  if (transfers.length === evs.length) {
    return { kind: 'transfer', title: `${evs.length} transfers open`, detail: transfers.map((ev) => ev.title).join(' / '), color: evs[0].color };
  }
  if (kind === 'rename' && evs.every((ev) => ev.kind === 'rename')) {
    const allStations = evs.every((ev) => Boolean(ev.stationId));
    const allLines = evs.every((ev) => !ev.stationId && Boolean(ev.lineId));
    const noun = allStations ? 'stations renamed' : allLines ? 'lines renamed' : 'renames';
    return {
      kind: 'rename',
      title: `${evs.length} ${noun}`,
      detail: evs.slice(0, 3).map((e) => e.title).join(', ') + (evs.length > 3 ? '…' : ''),
      color: evs[0].color,
    };
  }
  if (kind === 'relocate' && evs.every((ev) => ev.kind === 'relocate')) {
    return {
      kind: 'relocate',
      title: `${evs.length} stations relocated`,
      detail: evs.slice(0, 3).map((e) => e.title).join(', '),
      color: evs[0].color,
    };
  }
  if ((kind === 'close' || kind === 'reopen') && evs.every((ev) => ev.kind === kind)) {
    return {
      kind,
      title: `${evs.length} ${kind === 'close' ? 'closures' : 'reopenings'}`,
      detail: evs.slice(0, 3).map((e) => e.title).join(', '),
      color: evs[0].color,
    };
  }
  if (stEvs.length === evs.length) {
    const lineIds = Array.from(new Set(stEvs.map((e) => e.lineId).filter(Boolean)));
    if (lineIds.length === 1 && lineIds[0] && state.lines[lineIds[0]]) {
      const l = state.lines[lineIds[0]];
      const first = stEvs[0].title;
      const last = stEvs[stEvs.length - 1].title;
      return {
        kind: 'line',
        title: `${lineIdentityAt(l, evs[0].ts).displayName}: ${stEvs.length} stations opened`,
        detail: `${first} — ${last}`,
        color: l.bg,
      };
    }
    return {
      kind: 'multi',
      title: `${stEvs.length} stations opened`,
      detail: stEvs.slice(0, 3).map((e) => e.title).join(', ') + (stEvs.length > 3 ? '…' : ''),
      color: stEvs[0].color,
    };
  }
  if (wpEvs.length === evs.length) {
    return {
      kind: 'wpmove',
      title: `Alignment updated (${wpEvs.length} points)`,
      detail: wpEvs[0].detail,
      color: wpEvs[0].color,
    };
  }
  return {
    kind: 'multi',
    title: `${evs.length} network updates`,
    detail: evs.slice(0, 2).map((e) => e.title).join(' · ') + (evs.length > 2 ? '…' : ''),
    color: evs[0].color,
  };
}

export function buildTimeline(state: AppState, w: number, h: number): BuiltTimeline {
  const safeW = Math.max(320, w || 960);
  const safeH = Math.max(240, h || 600);
  const overview = computeOverviewView(state, safeW, safeH);
  const rawEvents = deriveEvents(state);

  if (!rawEvents.length) {
    return {
      beats: [],
      overview,
      endSimT: Date.now(),
      totalDurationMs: 0,
      introHoldMs: INTRO_HOLD_MS,
      introFlyMs: INTRO_FLY_MS,
      outroFlyMs: OUTRO_FLY_MS,
      outroHoldMs: OUTRO_HOLD_MS,
    };
  }

  // Group simultaneous events by exact timestamp
  const groups: MapEvent[][] = [];
  for (const ev of rawEvents) {
    const last = groups[groups.length - 1];
    if (last && last[0].ts === ev.ts) {
      last.push(ev);
    } else {
      groups.push([ev]);
    }
  }

  const beats: TimelineBeat[] = [];
  let cursorMs = INTRO_HOLD_MS + INTRO_FLY_MS;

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
      // Blend slightly toward the actual event center while keeping neighbors framed
      const center: LatLng = [
        boxCenter[0] * 0.65 + evCenter[0] * 0.35,
        boxCenter[1] * 0.65 + evCenter[1] * 0.35,
      ];
      const spanLat = b.maxLat - b.minLat;
      const spanLng = b.maxLng - b.minLng;
      let zoom: number;
      if (spanLat < 1e-5 && spanLng < 1e-5) {
        zoom = Math.min(16.2, overview.zoom + 1.9);
      } else {
        const pad = Math.min(safeW, safeH) * 0.27;
        const rawZ = fitZoom(b, safeW, safeH, pad);
        zoom = Math.max(overview.zoom, Math.min(rawZ, overview.zoom + 2.8, 16.5));
      }
      view = { lat: center[0], lng: center[1], zoom };
    }

    if (index > 0) {
      const prev = beats[index - 1].view;
      const pA = projectLL([prev.lat, prev.lng], Z_REF);
      const pB = projectLL([view.lat, view.lng], Z_REF);
      const zAvg = (prev.zoom + view.zoom) * 0.5;
      const distPx = Math.hypot(pB.x - pA.x, pB.y - pA.y) * Math.pow(2, zAvg - Z_REF);
      const travelMs = Math.round(Math.max(1050, Math.min(1750, 950 + distPx * 0.45)));
      cursorMs += travelMs;
    }

    const summary = summarizeBeat(evs, state);
    const holdStartMs = cursorMs;
    const holdEndMs = cursorMs + HOLD_MS;
    cursorMs = holdEndMs;

    beats.push({
      id: `beat_${ts}_${index}`,
      index,
      date: evs[0].date,
      ts,
      events: evs,
      kind: summary.kind,
      title: summary.title,
      detail: summary.detail,
      color: summary.color,
      highlightPts,
      view,
      holdStartMs,
      holdEndMs,
    });
  });

  const lastTs = beats[beats.length - 1].ts;
  const maxVanish = maxClosureVanishDate(state);
  const endSimT =
    maxVanish !== null && maxVanish > lastTs ? maxVanish + DAY : lastTs;
  const outroFlyMs = endSimT > lastTs ? Math.max(OUTRO_FLY_MS, 1800) : OUTRO_FLY_MS;
  const totalDurationMs = cursorMs + outroFlyMs + OUTRO_HOLD_MS;

  return {
    beats,
    overview,
    endSimT,
    totalDurationMs,
    introHoldMs: INTRO_HOLD_MS,
    introFlyMs: INTRO_FLY_MS,
    outroFlyMs,
    outroHoldMs: OUTRO_HOLD_MS,
  };
}

/** Deterministic evaluation of camera, simulated date, and animations at `uMs`. */
export function evaluateTimeline(
  tl: BuiltTimeline,
  uMs: number,
  w: number,
  h: number,
): TimelineSample {
  const { beats, overview } = tl;
  if (!beats.length) {
    const fallbackTs = parseDate(new Date().toISOString().slice(0, 10)) ?? Date.now();
    return {
      uMs: 0,
      simT: fallbackTs,
      view: { ...overview },
      activeBeatIdx: -1,
      focusBeat: null,
      focusAlpha: 0,
      actionProgress: 1,
      actionTs: null,
    };
  }

  const u = Math.max(0, Math.min(tl.totalDurationMs, uMs));
  const first = beats[0];
  const last = beats[beats.length - 1];

  // 1) Intro hold on overview (before Beat 0)
  if (u < tl.introHoldMs) {
    return {
      uMs: u,
      simT: first.ts - 1000,
      view: { ...overview },
      activeBeatIdx: -1,
      focusBeat: null,
      focusAlpha: 0,
      actionProgress: 1,
      actionTs: null,
    };
  }

  // 2) Intro fly from overview -> Beat 0
  if (u < first.holdStartMs) {
    const p = (u - tl.introHoldMs) / Math.max(1, first.holdStartMs - tl.introHoldMs);
    return {
      uMs: u,
      simT: first.ts - 1000,
      view: flyBetween(overview, first.view, p, overview.zoom, w, h),
      activeBeatIdx: -1,
      focusBeat: null,
      focusAlpha: 0,
      actionProgress: 1,
      actionTs: null,
    };
  }

  // 3) Beats and inter-beat flights
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i];
    if (u <= b.holdEndMs) {
      const elapsed = u - b.holdStartMs;
      const remain = b.holdEndMs - u;
      const actionProgress = Math.max(0, Math.min(1, elapsed / ACTION_MS));
      const focusAlpha = Math.max(0, Math.min(1, elapsed / 220, remain / 320));
      // Subtle living push-in (+0.12 zoom) while holding on the event
      const holdFrac = elapsed / Math.max(1, b.holdEndMs - b.holdStartMs);
      const view: View = {
        lat: b.view.lat,
        lng: b.view.lng,
        zoom: Math.min(17.5, b.view.zoom + 0.12 * holdFrac),
      };
      return {
        uMs: u,
        simT: b.ts,
        view,
        activeBeatIdx: i,
        focusBeat: b,
        focusAlpha,
        actionProgress,
        actionTs: b.ts,
      };
    }

    const next = beats[i + 1];
    if (next && u < next.holdStartMs) {
      const travelDur = Math.max(1, next.holdStartMs - b.holdEndMs);
      const p = (u - b.holdEndMs) / travelDur;
      const e = easeInOutCubic(p);
      // Roll simulated calendar smoothly from Beat i to just before Beat i+1
      const simT = Math.min(next.ts - 1, b.ts + (next.ts - b.ts) * e);
      const fromView: View = {
        lat: b.view.lat,
        lng: b.view.lng,
        zoom: Math.min(17.5, b.view.zoom + 0.12),
      };
      return {
        uMs: u,
        simT,
        view: flyBetween(fromView, next.view, p, overview.zoom, w, h),
        activeBeatIdx: i,
        focusBeat: null,
        focusAlpha: 0,
        actionProgress: 1,
        actionTs: null,
      };
    }
  }

  // 4) Outro: fly back from last beat -> overview, rolling past any pending vanish dates
  const outroElapsed = u - last.holdEndMs;
  const fromView: View = {
    lat: last.view.lat,
    lng: last.view.lng,
    zoom: Math.min(17.5, last.view.zoom + 0.12),
  };
  if (outroElapsed < tl.outroFlyMs) {
    const p = outroElapsed / Math.max(1, tl.outroFlyMs);
    const e = easeInOutCubic(p);
    return {
      uMs: u,
      simT: last.ts + (tl.endSimT - last.ts) * e,
      view: flyBetween(fromView, overview, p, overview.zoom, w, h),
      activeBeatIdx: beats.length - 1,
      focusBeat: null,
      focusAlpha: 0,
      actionProgress: 1,
      actionTs: null,
    };
  }

  return {
    uMs: u,
    simT: tl.endSimT,
    view: { ...overview },
    activeBeatIdx: beats.length - 1,
    focusBeat: null,
    focusAlpha: 0,
    actionProgress: 1,
    actionTs: null,
  };
}
