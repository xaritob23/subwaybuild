import type { AppState, LatLng, Line } from '../types';
import {
  catmullRom, closureActiveAt, fmtDate, HEAD_ID, interchangeStartedAt, lineClosureState, lineEffectiveDate, TAIL_ID,
  lineIdentityAt, linesOfStation, parseDate, projectLL, slicePolyline, stationClosedAt, styledLineAt,
  stationClosureOpacity, stationEffectiveDate, stationNameAt, stationPositionAt,
  stationRelocatedAt, stationRenamedAt, stationVanishedAt, stationVisibleAt, stopStartedAt,
  hangingRange, lineNodesAt, lineStyleAt, retiredTracesAt, transferClosedAt, transferStartedAt, wpPositionAt, STEPS,
} from '../geo';
import { OSM_ATTRIBUTION, OSM_COPYRIGHT_URL, OSM_TILE_ORIGIN } from '../mapTiles';
import type { TimelineBeat, View } from './timeline';

export interface DrawOpts {
  w: number;
  h: number;
  dark: boolean;
  showMapBg: boolean;
  showLegend: boolean;
  simT: number;
  view: View;
  focusBeat: TimelineBeat | null;
  focusAlpha: number;
  actionProgress: number;
  actionTs: number | null;
  showNames: boolean;
  nowMs: number;
  /** Global multipliers shared by every line and station */
  stationScale: number;
  lineWidth: number;
  /** Multiplier for station name labels (1 = default size). */
  nameScale: number;
}

const CLOSED_GREY = '#8a8f98';
const BASE_TRACK_WIDTH = 5.5; // px at zoom 12, before lineWidth multiplier
const BASE_STATION_RADIUS = 7.8;

const easeOutCubic = (t: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
const easeOutBack = (t: number) => {
  const c = Math.max(0, Math.min(1, t));
  const c1 = 1.70158;
  return 1 + (c1 + 1) * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
};

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function truncate(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
  return t + '…';
}

function slicePxByArc(pts: { x: number; y: number }[], f0: number, f1: number): { x: number; y: number }[] {
  if (pts.length < 2) return [];
  const a = Math.max(0, Math.min(1, f0));
  const b = Math.max(0, Math.min(1, f1));
  if (b <= a + 1e-4) return [];
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  }
  const total = cum[cum.length - 1];
  if (total <= 1e-3) return [];
  const d0 = a * total;
  const d1 = b * total;
  const out: { x: number; y: number }[] = [];
  const interp = (i: number, d: number) => {
    const segLen = cum[i + 1] - cum[i];
    const t = segLen > 1e-6 ? (d - cum[i]) / segLen : 0;
    return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * t, y: pts[i].y + (pts[i + 1].y - pts[i].y) * t };
  };
  for (let i = 0; i < pts.length - 1; i++) {
    const s0 = cum[i], s1 = cum[i + 1];
    if (s1 <= d0) continue;
    if (s0 >= d1) break;
    if (!out.length) out.push(d0 > s0 ? interp(i, d0) : pts[i]);
    if (s1 <= d1) out.push(pts[i + 1]);
    else out.push(interp(i, d1));
  }
  return out;
}

// ---------- OSM tiles (browser HTTP cache handles expiry; this reuses decoded tiles between frames) ----------
type TileEntry = HTMLImageElement | 'loading' | number;
const tileCache = new Map<string, TileEntry>();
const TILE_CACHE_LIMIT = 450;
const MAX_TILE_LOADS = 8;
let loadingTiles = 0;
const tileKey = (z: number, x: number, y: number) => `${z}/${x}/${y}`;

function getTileImage(z: number, x: number, y: number): HTMLImageElement | null {
  const key = tileKey(z, x, y);
  const cached = tileCache.get(key);
  if (cached instanceof HTMLImageElement) {
    tileCache.delete(key);
    tileCache.set(key, cached);
    return cached;
  }
  if (cached === 'loading' || (typeof cached === 'number' && cached > performance.now())) return null;
  if (loadingTiles >= MAX_TILE_LOADS) return null;
  tileCache.set(key, 'loading');
  loadingTiles++;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.decoding = 'async';
  const finish = (entry: TileEntry) => {
    loadingTiles--;
    tileCache.delete(key);
    tileCache.set(key, entry);
    for (const [oldest, tile] of tileCache) {
      if (tileCache.size <= TILE_CACHE_LIMIT) break;
      if (tile !== 'loading') tileCache.delete(oldest);
    }
  };
  img.onload = () => finish(img);
  img.onerror = () => finish(performance.now() + 60_000);
  img.src = `${OSM_TILE_ORIGIN}/${key}.png`;
  return null;
}

function drawOsmTiles(ctx: CanvasRenderingContext2D, w: number, h: number, view: View, dark: boolean) {
  const tz = Math.max(1, Math.min(18, Math.round(view.zoom)));
  const scale = Math.pow(2, view.zoom - tz);
  const tilePx = 256 * scale;
  const n = Math.pow(2, tz);
  const center = projectLL([view.lat, view.lng], tz);
  const originX = center.x * scale - w / 2;
  const originY = center.y * scale - h / 2;
  const x0 = Math.floor(originX / tilePx);
  const x1 = Math.floor((originX + w) / tilePx);
  const y0 = Math.max(0, Math.floor(originY / tilePx));
  const y1 = Math.min(n - 1, Math.floor((originY + h) / tilePx));
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > 120) return;
  for (let tx = x0; tx <= x1; tx++) {
    const wx = ((tx % n) + n) % n;
    for (let ty = y0; ty <= y1; ty++) {
      const dx = tx * tilePx - originX;
      const dy = ty * tilePx - originY;
      const img = getTileImage(tz, wx, ty);
      if (img) {
        ctx.drawImage(img, dx, dy, tilePx + 0.5, tilePx + 0.5);
        continue;
      }
      for (let up = 1; up <= 3 && tz - up >= 1; up++) {
        const factor = 1 << up;
        const pImg = tileCache.get(tileKey(tz - up, Math.floor(wx / factor), Math.floor(ty / factor)));
        if (pImg instanceof HTMLImageElement) {
          const sub = 256 / factor;
          ctx.drawImage(pImg, (wx % factor) * sub, (ty % factor) * sub, sub, sub, dx, dy, tilePx + 0.5, tilePx + 0.5);
          break;
        }
      }
    }
  }
  ctx.fillStyle = dark ? 'rgba(18, 20, 24, 0.55)' : 'rgba(248, 248, 246, 0.28)';
  ctx.fillRect(0, 0, w, h);
}

const TILE_CREDIT = `${OSM_ATTRIBUTION} | ${OSM_COPYRIGHT_URL.replace('https://www.', '')}`;

function drawOsmAttribution(ctx: CanvasRenderingContext2D, w: number, h: number, dark: boolean) {
  ctx.save();
  ctx.font = '500 11px system-ui, sans-serif';
  const width = Math.min(ctx.measureText(TILE_CREDIT).width, Math.max(1, w - 14));
  ctx.fillStyle = dark ? 'rgba(20, 22, 25, 0.9)' : 'rgba(255, 255, 255, 0.92)';
  ctx.fillRect(w - width - 14, h - 18, width + 14, 18);
  ctx.fillStyle = dark ? '#f0f2f5' : '#16181c';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(TILE_CREDIT, w - 7, h - 9, width);
  ctx.restore();
}

interface LegendRow {
  line: Line;
  openCount: number;
  closedCount: number;
  lineClosed: boolean;
  closedTracks: number;
}

type Px = { x: number; y: number };

export function drawScene(ctx: CanvasRenderingContext2D, o: DrawOpts, state: AppState) {
  const { w, h, dark, simT, view, actionProgress, actionTs, stationScale, lineWidth } = o;
  const bg = dark ? '#141619' : '#f4f4f1';
  const text = dark ? '#f0f2f5' : '#16181c';
  const textSub = dark ? '#9aa0a6' : '#5f6670';

  // ---- 1. Background ----
  const c = projectLL([view.lat, view.lng], view.zoom);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = dark ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.05)';
  ctx.lineWidth = 1;
  const grid = 90;
  const offX = (((w / 2 - c.x) % grid) + grid) % grid;
  const offY = (((h / 2 - c.y) % grid) + grid) % grid;
  ctx.beginPath();
  for (let x = offX; x < w; x += grid) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
  for (let y = offY; y < h; y += grid) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
  ctx.stroke();
  if (o.showMapBg) drawOsmTiles(ctx, w, h, view, dark);

  const sx = (p: { x: number; y: number }): Px => ({ x: p.x - c.x + w / 2, y: p.y - c.y + h / 2 });
  const onScreen = (p: Px, m = 180) => p.x > -m && p.x < w + m && p.y > -m && p.y < h + m;

  // Zoom-following size, then the user's global multipliers.
  const zoomScale = Math.max(0.65, Math.min(1.55, Math.pow(2, view.zoom - 12.2) * 0.75 + 0.45));
  const trackWidth = BASE_TRACK_WIDTH * zoomScale * lineWidth;
  const stationRadius = BASE_STATION_RADIUS * zoomScale * stationScale;
  const easedAction = easeOutCubic(actionProgress);
  const inAction = actionTs !== null && actionProgress < 1;

  const strokePaths = (paths: Px[][], color: string, alpha: number, width: number) => {
    if (!paths.length || alpha <= 0.005) return;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    paths.forEach((px) => px.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))));
    ctx.strokeStyle = color;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = width;
    ctx.stroke();
    ctx.globalAlpha = 1;
  };

  // ---- 2. Lines: plain stroke (no glow / highlight halo) ----
  const midBadges: { line: Line; pt: Px; closed: boolean; traceOpacity: number }[] = [];
  const legendRows: LegendRow[] = [];
  let activeLineCount = 0;
  /**
   * Stations that open during the current beat pop in only once the growing stripe of their
   * line reaches them. Value = arrival point in eased-action space (0..1).
   */
  const stationReveal = new Map<string, number>();

  Object.values(state.lines).forEach((baseLine) => {
    // colours (and badge/title below) follow the rename history at this moment
    const line = styledLineAt(baseLine, simT);
    const opening = lineEffectiveDate(line, state);
    if (opening !== null && simT < opening) return;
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
    if (visStIdx.length < 1) return;

    const closures = lineClosureState(line, state, simT);
    if (closures.wholeLineVanished) return;
    const previousClosures = inAction ? lineClosureState(line, state, actionTs - 1) : null;
    const lineClosed = closures.wholeLine;
    const sidAt = (idx: number) => (validNodes[idx] as { id: string }).id;
    let openCount = 0;
    let closedCount = 0;
    visStIdx.forEach((idx) => {
      const sid = sidAt(idx);
      if (stationVanishedAt(sid, state, simT)) return;
      if (lineClosed || stationClosedAt(sid, state, simT)) closedCount++;
      else openCount++;
    });
    const startIdx = visStIdx[0];
    const endIdx = visStIdx[visStIdx.length - 1];
    const allEndsVisible = allStIdx.length >= 3 && startIdx === allStIdx[0] && endIdx === allStIdx[allStIdx.length - 1];
    const closedLoop = Boolean(line.circular && visStIdx.length >= 3 && allEndsVisible);
    // Waypoint runs hanging off the visible stations (open ends, or track toward a station that is
    // not open yet) are drawn only once each waypoint has appeared — on its own date.
    const [sliceStart, sliceEnd] = closedLoop ? [startIdx, endIdx] : hangingRange(validNodes, startIdx, endIdx, simT);
    if (visStIdx.length < 2 && sliceStart === sliceEnd) return; // a lone station, no track yet
    const subNodes = closedLoop ? [...validNodes.slice(startIdx), ...validNodes.slice(0, startIdx)] : validNodes.slice(sliceStart, sliceEnd + 1);
    const stepMul = line.smooth ? STEPS : 1;
    const prevVisible = inAction ? allStIdx.filter((idx) => stopStartedAt(line.id, sidAt(idx), state, actionTs - 1)) : visStIdx;

    const posOf = (n: (typeof subNodes)[number], time: number) =>
      n.type === 'station' ? stationPositionAt(state.stations[n.id], time) : wpPositionAt(n, time);

    // Fading dashed ghost of the previous alignment during a waypoint realignment
    if (inAction && actionTs !== null && prevVisible.length >= 2) {
      const moved = subNodes.some((d) => d.type === 'waypoint' && d.events.some((ev, i) => i > 0 && parseDate(ev.date) === actionTs));
      if (moved) {
        const oldPx = catmullRom(subNodes.map((d) => posOf(d, actionTs - 1)), closedLoop).map((p) => sx(projectLL(p, view.zoom)));
        if (oldPx.some((p) => onScreen(p))) {
          ctx.save();
          ctx.beginPath();
          oldPx.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
          ctx.setLineDash([8 * zoomScale, 6 * zoomScale]);
          ctx.strokeStyle = line.bg;
          ctx.globalAlpha = 0.5 * (1 - actionProgress * 0.75);
          ctx.lineWidth = 4 * zoomScale * lineWidth;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    const curPts = subNodes.map((d) =>
      d.type === 'station' ? stationPositionAt(state.stations[d.id], simT, actionTs, actionProgress) : wpPositionAt(d, simT, actionTs, actionProgress),
    );
    const fullPath = line.smooth ? catmullRom(curPts, closedLoop) : closedLoop ? [...curPts, curPts[0]] : curPts;
    const maxVert = fullPath.length - 1;
    let drawFrom = 0;
    let drawTo = maxVert;
    // Where the growing tip starts on this beat (vertex index); tipSpan = how far it still travels.
    const origin = closedLoop ? startIdx : sliceStart;
    let tipFrom = 0;
    let tipSpan = 0;
    let headFrom = 0;
    if (inAction && actionTs !== null) {
      // What was already drawn right before this beat (stations AND appeared waypoints);
      // the stripe grows only from there, so nothing shows up ahead of its date.
      let oldStart = 0;
      let oldEnd = 0;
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
      drawFrom = oldStart * (1 - easedAction);
      drawTo = oldEnd + (maxVert - oldEnd) * easedAction;
      tipFrom = oldEnd;
      tipSpan = Math.max(0, maxVert - oldEnd);
      headFrom = oldStart;
    }

    // Stations appearing on this beat are revealed by the moving stripe, not all at once.
    if (inAction && actionTs !== null) {
      const seen = new Set<string>();
      visStIdx.forEach((idx) => {
        const sid = sidAt(idx);
        if (seen.has(sid)) return;
        seen.add(sid);
        if (stationVisibleAt(sid, state, actionTs - 1)) return; // already on the map before this beat
        let rel = idx - origin;
        if (closedLoop) { const n = subNodes.length; rel = ((rel % n) + n) % n; }
        const v = rel * stepMul;
        let at = 0; // infill station inside already-drawn track: appears right away
        if (tipSpan > 1e-6 && v >= tipFrom) at = (v - tipFrom) / tipSpan; // reached by the growing end
        else if (headFrom > 1e-6 && v <= headFrom) at = 1 - v / headFrom; // reached by the growing start
        at = Math.max(0, Math.min(1, at));
        const prev = stationReveal.get(sid);
        if (prev === undefined || at < prev) stationReveal.set(sid, at);
      });
    }

    const segs: { v0: number; v1: number; a: string; b: string; cut: boolean }[] = [];
    // a link cut by a continuation break (after a permanent closure) is not part of the line
    const cutAt = (idx: number) => {
      const node = validNodes[idx];
      const b = node?.type === 'station' ? parseDate(node.breakFrom) : null;
      return b !== null && b <= simT;
    };
    for (let i = 0; i < visStIdx.length - 1; i++) {
      segs.push({ v0: (visStIdx[i] - origin) * stepMul, v1: (visStIdx[i + 1] - origin) * stepMul, a: sidAt(visStIdx[i]), b: sidAt(visStIdx[i + 1]), cut: cutAt(visStIdx[i + 1]) });
    }
    if (closedLoop) segs.push({ v0: (endIdx - startIdx) * stepMul, v1: maxVert, a: sidAt(endIdx), b: sidAt(startIdx), cut: false });
    if (!closedLoop && sliceEnd > endIdx) segs.push({ v0: (endIdx - sliceStart) * stepMul, v1: maxVert, a: sidAt(endIdx), b: TAIL_ID, cut: false });
    if (!closedLoop && sliceStart < startIdx) segs.push({ v0: 0, v1: (startIdx - sliceStart) * stepMul, a: HEAD_ID, b: sidAt(startIdx), cut: false });

    // On any beat where a segment closes or reopens, the coloured stripe TRAVELS along
    // the contiguous changed chain toward the open station (closure) or away from it
    // in the opposite direction (reopening) while the grey trace underneath stays put.
    const travelT = inAction && actionTs !== null ? easedAction : -1;

    const tracks = segs.map((seg) => {
      if (seg.cut) return { ...seg, closed: false, wasClosed: false, changed: false, traceOpacity: 1 };
      const closed = closures.trackClosed(seg.a, seg.b);
      const wasClosed = previousClosures?.trackClosed(seg.a, seg.b) ?? closed;
      const changed = travelT >= 0 && wasClosed !== closed;
      return { ...seg, closed, wasClosed, changed, traceOpacity: closed ? closures.trackClosureOpacity(seg.a, seg.b) : 1 };
    });
    const closedTracks = tracks.filter((seg) => seg.closed && seg.traceOpacity > 0).length;
    if (!tracks.some((seg) => !seg.closed || seg.traceOpacity > 0) && openCount === 0 && closedCount === 0) return;
    const hasOpenTrack = tracks.some((seg) => !seg.closed);
    legendRows.push({ line, openCount, closedCount, lineClosed: !hasOpenTrack, closedTracks });
    if (hasOpenTrack && openCount >= 2) activeLineCount++;
    if (!fullPxOnScreen(fullPath)) return;

    const openPaths: Px[][] = [];
    const closedPaths: Px[][] = [];
    const transitions: { px: Px[]; closeMix: number; traceOpacity: number }[] = [];
    // Travelling stripes: the grey trace is always drawn first, unchanged
    const travelGrey: Px[][] = [];
    const travelColor: Px[][] = [];

    for (let i = 0; i < tracks.length; ) {
      const seg = tracks[i];
      if (seg.changed) {
        // Group consecutive changed links with the same closed/open transition into one chain
        let j = i;
        while (j + 1 < tracks.length && tracks[j + 1].changed && tracks[j + 1].closed === seg.closed) j++;
        // Check which end was ALREADY in service during the closure
        const checkTime = seg.closed ? simT : (actionTs! - 1);
        const checkClosures = seg.closed ? closures : previousClosures!;
        const startStOpen = !stationClosedAt(tracks[i].a, state, checkTime);
        const endStOpen = !stationClosedAt(tracks[j].b, state, checkTime);
        const startAdjOpen = i > 0 && !checkClosures.trackClosed(tracks[i - 1].a, tracks[i - 1].b);
        const endAdjOpen = j < tracks.length - 1 && !checkClosures.trackClosed(tracks[j + 1].a, tracks[j + 1].b);
        let anchor: 'start' | 'end' = 'start';
        if (endAdjOpen && !startAdjOpen) anchor = 'end';
        else if (startAdjOpen && !endAdjOpen) anchor = 'start';
        else if (endStOpen && !startStOpen) anchor = 'end';
        else anchor = 'start';

        const chainLo = Math.max(tracks[i].v0, drawFrom);
        const chainHi = Math.min(tracks[j].v1, drawTo);
        const chainSliced = slicePolyline(fullPath, chainLo, chainHi);
        if (chainSliced.length >= 2) {
          const chainPx = chainSliced.map((p) => sx(projectLL(p, view.zoom)));
          let cFrom: number;
          let cTo: number;
          if (seg.closed) {
            if (anchor === 'start') { cFrom = 0; cTo = 1 - travelT; }
            else { cFrom = travelT; cTo = 1; }
          } else {
            if (anchor === 'start') { cFrom = 0; cTo = travelT; }
            else { cFrom = 1 - travelT; cTo = 1; }
          }
          travelGrey.push(chainPx);
          const band = slicePxByArc(chainPx, cFrom, cTo);
          if (band.length >= 2) travelColor.push(band);
        }
        i = j + 1;
        continue;
      }

      i++;
      if (seg.cut) continue;
      if (seg.closed && seg.traceOpacity <= 0) continue;
      const lo = Math.max(seg.v0, drawFrom);
      const hi = Math.min(seg.v1, drawTo);
      const sliced = slicePolyline(fullPath, lo, hi);
      if (sliced.length < 2) continue;
      const px = sliced.map((p) => sx(projectLL(p, view.zoom)));

      const closeMix = seg.wasClosed === seg.closed ? Number(seg.closed) : seg.closed ? easedAction : 1 - easedAction;
      if (closeMix <= 0) openPaths.push(px);
      else if (closeMix >= 1 && seg.traceOpacity >= 0.999) closedPaths.push(px);
      else transitions.push({ px, closeMix, traceOpacity: seg.traceOpacity });
    }

    strokePaths(closedPaths, CLOSED_GREY, 0.42, trackWidth);
    // grey under the travelling stripe, then the stripe itself
    strokePaths(travelGrey, CLOSED_GREY, 0.42, trackWidth);
    strokePaths(travelColor, line.bg, 1, trackWidth);
    transitions.forEach(({ px, closeMix, traceOpacity }) => {
      if (closeMix < 1) strokePaths([px], line.bg, 1 - closeMix, trackWidth);
      strokePaths([px], CLOSED_GREY, 0.42 * closeMix * traceOpacity, trackWidth);
    });
    strokePaths(openPaths, line.bg, 1, trackWidth);

    if (drawTo - drawFrom >= maxVert * 0.45) {
      const paths = openPaths.length ? openPaths : travelColor.length ? travelColor : closedPaths.length ? closedPaths : travelGrey.length ? travelGrey : transitions.map(({ px }) => px);
      const path = paths[Math.floor(paths.length / 2)];
      if (path && path.length) {
        const mid = (path.length - 1) / 2;
        const a = path[Math.floor(mid)];
        const b = path[Math.ceil(mid)];
        const pt = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const badgeTrace = hasOpenTrack ? 1 : Math.max(0, ...tracks.filter((t) => t.closed).map((t) => t.traceOpacity));
        if (badgeTrace > 0.01 && onScreen(pt, 60)) midBadges.push({ line, pt, closed: !hasOpenTrack, traceOpacity: badgeTrace });
      }
    }

    function fullPxOnScreen(path: LatLng[]): boolean {
      return path.some((p) => onScreen(sx(projectLL(p, view.zoom))));
    }
  });

  // ---- 2b. Grey traces of retired open ends (the line continues from its last open station) ----
  Object.values(state.lines).forEach((baseLine) => {
    const line = styledLineAt(baseLine, simT);
    retiredTracesAt(baseLine, state, simT).forEach((tr) => {
      const px = tr.pts.map((p) => sx(projectLL(p, view.zoom)));
      if (!px.some((p) => onScreen(p))) return;
      strokePaths([px], CLOSED_GREY, 0.42 * tr.opacity, trackWidth);
      // On the closing beat the coloured stripe retreats toward the open station.
      if (inAction && actionTs === tr.start) {
        const band = slicePxByArc(px, 0, 1 - easedAction);
        if (band.length >= 2) strokePaths([band], line.bg, 1, trackWidth);
      }
    });
  });

  // ---- 3. Transfer passages ----
  const linkedStations = new Set<string>();
  Object.values(state.transfers ?? {}).forEach((tr) => {
    if (!transferStartedAt(tr, state, simT)) return;
    const s1 = state.stations[tr.a];
    const s2 = state.stations[tr.b];
    if (!s1 || !s2) return;
    if (stationVanishedAt(tr.a, state, simT) || stationVanishedAt(tr.b, state, simT)) return;
    const closed = stationClosedAt(tr.a, state, simT) || stationClosedAt(tr.b, state, simT) || transferClosedAt(tr, state, simT);
    if (!closed) { linkedStations.add(tr.a); linkedStations.add(tr.b); }
    const p1 = sx(projectLL(stationPositionAt(s1, simT, actionTs, actionProgress), view.zoom));
    const p2 = sx(projectLL(stationPositionAt(s2, simT, actionTs, actionProgress), view.zoom));
    if (!onScreen(p1) && !onScreen(p2)) return;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.strokeStyle = closed ? CLOSED_GREY : dark ? '#ffffff' : '#111111';
    ctx.globalAlpha = closed ? 0.45 : 1;
    ctx.lineWidth = 4.2 * zoomScale * lineWidth;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.globalAlpha = 1;
  });

  // ---- 4. Line badges ----
  midBadges.forEach(({ line, pt, closed, traceOpacity }) => {
    const r = 13.5 * zoomScale * Math.max(0.85, Math.min(1.25, Math.sqrt(lineWidth)));
    ctx.globalAlpha = closed ? 0.55 * traceOpacity : 1;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fillStyle = closed ? CLOSED_GREY : line.bg;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = dark ? 'rgba(255,255,255,0.88)' : 'rgba(255,255,255,0.95)';
    ctx.stroke();
    ctx.font = `700 ${Math.max(9, Math.round(11.5 * zoomScale * Math.max(0.85, Math.min(1.25, Math.sqrt(lineWidth)))))}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = closed ? '#fff' : line.fg;
    ctx.fillText(lineIdentityAt(line, simT).label, pt.x, pt.y + 0.5);
    ctx.globalAlpha = 1;
  });

  // ---- 5. Stations ----
  const drawn: {
    st: AppState['stations'][string];
    pt: Px;
    scale: number;
    isEvent: boolean;
    closed: boolean;
    traceOpacity: number;
  }[] = [];
  let openStationCount = 0;
  Object.values(state.stations).forEach((st) => {
    if (!stationVisibleAt(st.id, state, simT)) return;
    const closed = stationClosedAt(st.id, state, simT);
    const traceOpacity = closed ? stationClosureOpacity(st.id, state, simT) : 1;
    if (closed && traceOpacity <= 0) return;
    // The station only appears once the growing stripe of its line has reached it.
    const reveal = stationReveal.get(st.id);
    let revealScale: number | null = null;
    if (reveal !== undefined && actionProgress < 1) {
      const win = Math.max(0.08, Math.min(0.3, 1 - reveal));
      const local = (easedAction - reveal) / win;
      if (local <= 0) return;
      revealScale = Math.max(0.05, easeOutBack(Math.min(1, local)));
    }
    if (!closed) openStationCount++;
    const pt = sx(projectLL(stationPositionAt(st, simT, actionTs, actionProgress), view.zoom));
    if (!onScreen(pt)) return;
    const eff = stationEffectiveDate(st.id, state);
    const isNew = actionTs !== null && (eff === actionTs || (!closed && stationClosedAt(st.id, state, actionTs - 1)));
    const isRenamed = stationRenamedAt(st, actionTs);
    const isRelocated = stationRelocatedAt(st, actionTs);
    const scale = revealScale !== null ? revealScale : isNew && actionProgress < 1 ? Math.max(0.05, easeOutBack(actionProgress)) : 1;
    drawn.push({ st, pt, scale, isEvent: isNew || isRenamed || isRelocated, closed, traceOpacity });
  });

  const labelOffset = stationRadius * 2.05 + 6;
  drawn.forEach(({ st, pt, scale, isEvent, closed, traceOpacity }) => {
    const lids = linesOfStation(state, st.id, simT).filter((id) => !closureActiveAt(state.lines[id], simT));
    const hasTransfer = (lids.length > 1 && interchangeStartedAt(st.id, state, simT)) || linkedStations.has(st.id);
    const r = stationRadius * scale;

    if (isEvent && actionProgress < 1) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r + 28 * actionProgress * zoomScale, 0, Math.PI * 2);
      ctx.strokeStyle = lids.length && state.lines[lids[0]] ? lineStyleAt(state.lines[lids[0]], simT).bg : '#0b5fd1';
      ctx.globalAlpha = (1 - actionProgress) * 0.75;
      ctx.lineWidth = 2.8;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    ctx.globalAlpha = closed ? 0.55 * traceOpacity : 1;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fillStyle = closed ? (dark ? '#2a2e34' : '#e6e7ea') : dark ? '#20242a' : '#ffffff';
    ctx.fill();
    if (closed) {
      ctx.lineWidth = 3 * zoomScale * stationScale * scale;
      ctx.strokeStyle = CLOSED_GREY;
      ctx.stroke();
      const k = r * 0.5;
      ctx.beginPath();
      ctx.moveTo(pt.x - k, pt.y - k); ctx.lineTo(pt.x + k, pt.y + k);
      ctx.moveTo(pt.x + k, pt.y - k); ctx.lineTo(pt.x - k, pt.y + k);
      ctx.lineWidth = 1.8 * zoomScale * stationScale;
      ctx.stroke();
      ctx.globalAlpha = 1;
      return;
    }
    if (hasTransfer) {
      const ring = 2.8 * zoomScale * stationScale * scale;
      ctx.lineWidth = ring;
      ctx.strokeStyle = dark ? '#eee' : '#fff';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r + ring, 0, Math.PI * 2);
      ctx.lineWidth = 2.2 * zoomScale * stationScale * scale;
      ctx.strokeStyle = dark ? '#eee' : '#111';
      ctx.stroke();
    } else {
      ctx.lineWidth = 3.4 * zoomScale * stationScale * scale;
      // station ring takes the line's colour at this date (renames can change it)
      ctx.strokeStyle = lids.length && state.lines[lids[0]] ? lineStyleAt(state.lines[lids[0]], simT).bg : '#888';
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  });

  // ---- 6. Station names ----
  if (o.showNames) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const fontPx = Math.max(6, Math.round(12.5 * Math.min(1.22, zoomScale) * Math.max(0.9, Math.min(1.5, Math.sqrt(stationScale))) * o.nameScale));
    ctx.font = `600 ${fontPx}px system-ui, sans-serif`;
    const sorted = [...drawn].sort((a, b) => Number(b.isEvent) - Number(a.isEvent) || Number(a.closed) - Number(b.closed));
    const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
    sorted.forEach(({ st, pt, scale, closed, traceOpacity }) => {
      if (scale < 0.55) return;
      const label = stationNameAt(st, simT);
      const lw = ctx.measureText(label).width + 10;
      const lh = fontPx + 4;
      const lx = pt.x;
      const ly = pt.y + labelOffset + fontPx / 2;
      const box = { x0: lx - lw / 2, y0: ly - lh / 2, x1: lx + lw / 2, y1: ly + lh / 2 };
      if (placed.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) return;
      placed.push(box);
      ctx.globalAlpha = closed ? 0.6 * traceOpacity : 1;
      ctx.strokeStyle = dark ? 'rgba(20,22,25,0.9)' : 'rgba(255,255,255,0.92)';
      ctx.lineWidth = 4;
      ctx.strokeText(label, lx, ly);
      ctx.fillStyle = closed ? CLOSED_GREY : text;
      ctx.fillText(label, lx, ly);
      ctx.globalAlpha = 1;
    });
  }

  // ---- 7. Focus pulse rings & event card ----
  const fb = o.focusBeat;
  if (fb && o.focusAlpha > 0.01) {
    const phase = (o.nowMs % 1300) / 1300;
    fb.highlightPts.slice(0, 8).forEach((ll) => {
      const fp = sx(projectLL(ll, view.zoom));
      if (!onScreen(fp)) return;
      ctx.beginPath();
      ctx.arc(fp.x, fp.y, stationRadius + (6 + 28 * phase) * zoomScale, 0, Math.PI * 2);
      ctx.strokeStyle = fb.color;
      ctx.globalAlpha = (1 - phase) * 0.85 * o.focusAlpha;
      ctx.lineWidth = 3;
      ctx.stroke();
    });
    ctx.globalAlpha = 1;

    const icon =
      fb.kind === 'station' ? '🚉'
      : fb.kind === 'line' ? '🚇'
      : fb.kind === 'rename' ? '🏷️'
      : fb.kind === 'relocate' ? '📍'
      : fb.kind === 'wpmove' ? '🛠️'
      : fb.kind === 'close' ? '🚧'
      : fb.kind === 'reopen' ? '🔓'
      : fb.kind === 'transfer' ? '⇄'
      : fb.kind === 'note' ? '📝'
      : '✨';
    const title = icon ? `${icon} ${fb.title}` : fb.title;
    // Closure plaques show no date/time (and no "vanishes after" text — see geo.ts).
    const sub = fb.kind === 'close' ? fb.detail : `${fb.detail} · ${fmtDate(fb.ts)}`;
    ctx.font = '700 11px system-ui, sans-serif';
    const tw = ctx.measureText(title).width;
    ctx.font = '500 9px system-ui, sans-serif';
    const sw = ctx.measureText(sub).width;
    const cw = Math.min(w - 24, Math.max(tw, sw) + 32);
    const ch = 36;
    const cx = w / 2 - cw / 2;
    const cy = h - ch - 12;
    ctx.save();
    ctx.globalAlpha = o.focusAlpha;
    roundRect(ctx, cx, cy, cw, ch, 8);
    ctx.fillStyle = dark ? 'rgba(22, 25, 30, 0.9)' : 'rgba(255, 255, 255, 0.92)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = fb.color;
    ctx.stroke();
    ctx.fillStyle = fb.color;
    ctx.beginPath();
    ctx.arc(cx + 12, cy + ch / 2, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '700 11px system-ui, sans-serif';
    ctx.fillStyle = text;
    ctx.fillText(title, cx + 22, cy + 14.5, cw - 30);
    ctx.font = '500 9px system-ui, sans-serif';
    ctx.fillStyle = textSub;
    ctx.fillText(sub, cx + 22, cy + 27, cw - 30);
    ctx.restore();
  }

  // ---- 8. HUD: date & counters ----
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '800 28px system-ui, sans-serif';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = dark ? 'rgba(0,0,0,0.72)' : 'rgba(255,255,255,0.88)';
  ctx.lineWidth = 6;
  const dateStr = fmtDate(simT);
  ctx.strokeText(dateStr, 24, 44);
  ctx.fillStyle = text;
  ctx.fillText(dateStr, 24, 44);
  ctx.font = '600 12px system-ui, sans-serif';
  ctx.lineWidth = 4;
  const counters = `${openStationCount} station${openStationCount === 1 ? '' : 's'} · ${activeLineCount} line${activeLineCount === 1 ? '' : 's'} in service`;
  ctx.strokeText(counters, 25, 64);
  ctx.fillStyle = textSub;
  ctx.fillText(counters, 25, 64);
  ctx.restore();

  // ---- 9. Line legend (compact) ----
  if (o.showLegend && legendRows.length) {
    const rows = legendRows.slice(0, 8);
    const pad = 8;
    const rowH = 22;
    const width = Math.max(150, Math.min(196, Math.round(w * 0.2)));
    const height = pad * 2 + 12 + rows.length * rowH;
    const x = w - width - 12;
    const y = 10;
    ctx.save();
    roundRect(ctx, x, y, width, height, 8);
    ctx.fillStyle = dark ? 'rgba(22, 25, 30, 0.86)' : 'rgba(255, 255, 255, 0.9)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.1)';
    ctx.stroke();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '700 8px system-ui, sans-serif';
    ctx.fillStyle = textSub;
    ctx.fillText('LINES', x + pad, y + pad + 6);
    rows.forEach((row, i) => {
      const id = lineIdentityAt(row.line, simT);
      const ry = y + pad + 12 + i * rowH;
      const bx = x + pad + 6;
      const by = ry + 9;
      ctx.globalAlpha = row.lineClosed ? 0.55 : 1;
      ctx.beginPath();
      ctx.arc(bx, by, 6.5, 0, Math.PI * 2);
      ctx.fillStyle = row.lineClosed ? CLOSED_GREY : row.line.bg;
      ctx.fill();
      ctx.font = '700 7px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = row.lineClosed ? '#fff' : row.line.fg;
      ctx.fillText(id.label, bx, by + 0.5);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      const tx = x + pad + 18;
      const maxW = width - pad * 2 - 20;
      ctx.font = '700 9.5px system-ui, sans-serif';
      ctx.fillStyle = row.lineClosed ? CLOSED_GREY : text;
      ctx.fillText(truncate(ctx, id.displayName, maxW), tx, ry + 7);
      ctx.font = '500 8px system-ui, sans-serif';
      ctx.fillStyle = textSub;
      const closedTrackText = row.closedTracks ? ` | ${row.closedTracks} closed` : '';
      const stats = row.lineClosed
        ? `closed · ${row.openCount + row.closedCount} st.`
        : `${row.openCount} st.${row.closedCount ? ` · ${row.closedCount} closed` : ''}${closedTrackText}`;
      ctx.fillText(truncate(ctx, stats, maxW), tx, ry + 17);
      ctx.globalAlpha = 1;
    });
    if (legendRows.length > rows.length) {
      ctx.font = '500 8px system-ui, sans-serif';
      ctx.fillStyle = textSub;
      ctx.fillText(`+${legendRows.length - rows.length} more`, x + pad, y + height - 3);
    }
    ctx.restore();
  }

  if (o.showMapBg) drawOsmAttribution(ctx, w, h, dark);
}
