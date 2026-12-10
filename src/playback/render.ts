import type { AppState, Line, LineDrawStyle } from '../types';
import {
  catmullRom, closureActiveAt, interchangeStartedAt, lineClosureState,
  lineIdentityAt, linesOfStation, parseDate, projectLL, stationClosedAt, styledLineAt,
  stationClosureOpacity, stationEffectiveDate, stationNameAt, stationPositionAt,
  stationRelocatedAt, stationRenamedAt, stationTrackAngle, stationVanishedAt, stationVisibleAt,
  stopStartedAt, lineStyleAt, retiredTracesAt, transferClosedAt, transferEffectiveDate,
  transferStartedAt, wpPositionAt,
} from '../geo';
import { OSM_ATTRIBUTION, OSM_COPYRIGHT_URL, OSM_TILE_ORIGIN } from '../mapTiles';
import { measurePath, PATH_REF_ZOOM, projectPath, slicePath, vertexAtDistance } from './path';
import type { TimelineBeat, View } from './timeline';
import { branchGrowthAt, chainAnchor, closureTracks, lineTrackAt, trackSegments } from './track';

export interface DrawOpts {
  w: number;
  h: number;
  dark: boolean;
  showMapBg: boolean;
  showLegend: boolean;
  /** Draw the translucent box behind the line legend (default true; false = text directly on the map). */
  showLegendBg?: boolean;
  /** Constant overview zoom of the network, used to anchor world-space track dash sizes cleanly. */
  overviewZoom?: number;
  simT: number;
  view: View;
  focusBeat: TimelineBeat | null;
  focusAlpha: number;
  actionProgress: number;
  /** Progress of non-growth actions when they share the same date as an opening. */
  eventProgress?: number;
  actionTs: number | null;
  showNames: boolean;
  nowMs: number;
  /** Global multipliers shared by every line and station */
  stationScale: number;
  lineWidth: number;
  /** Multiplier for station name labels (1 = default size). */
  nameScale: number;
  /** Draw the line number as plain digits above the track. */
  showLineNumbers: boolean;
  /** Expanding rings around stations that open, rename or relocate. */
  showStationRipple: boolean;
  /** Shared distance travelled by each opening tip, in projected pixels at PATH_REF_ZOOM. */
  growthDistance: number | null;
  /** Duration of the current beat's action in ms (keeps station pop-ins brisk on long runs). */
  actionMs?: number;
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

function wrapTextLines(ctx: CanvasRenderingContext2D, raw: string, maxW: number, maxLines = 3): string[] {
  const words = raw.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines: string[] = [];
  let cur = words[0];
  for (let i = 1; i < words.length; i++) {
    const cand = `${cur} ${words[i]}`;
    if (ctx.measureText(cand).width <= maxW) {
      cur = cand;
    } else {
      lines.push(cur);
      cur = words[i];
      if (lines.length === maxLines - 1) {
        cur = words.slice(i).join(' ');
        break;
      }
    }
  }
  lines.push(truncate(ctx, cur, maxW));
  return lines;
}

/** Directional teardrop-arrow outline (centred at 0,0, pointing toward +x) for one-way stations. */
function traceOneWayShape(ctx: CanvasRenderingContext2D, r: number) {
  ctx.beginPath();
  ctx.arc(0, 0, r, Math.PI / 2, -Math.PI / 2, false);
  ctx.quadraticCurveTo(r * 0.78, -r, r * 1.55, 0);
  ctx.quadraticCurveTo(r * 0.78, r, 0, r);
  ctx.closePath();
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
  const pathScale = Math.pow(2, view.zoom - PATH_REF_ZOOM);
  const eventProgress = o.eventProgress ?? actionProgress;
  const easedEvent = easeOutCubic(eventProgress);
  const inAction = actionTs !== null && eventProgress < 1;
  const inGrowth = actionTs !== null && actionProgress < 1;
  /** Closing / reopening track travels at the same constant pace as an opening (distance-based). */
  const closureActive = actionTs !== null && (eventProgress < 1 || actionProgress < 1);
  /** How far the beat's tips have travelled, in screen px at the current zoom (null = no distance clock). */
  const travelledPx = o.growthDistance !== null ? o.growthDistance * pathScale : null;
  /** Stations on a closing/reopening chain change state when the travelling stripe reaches them. */
  const stationFlip = new Map<string, { at: number; closing: boolean }>();
  // Station pop-ins last the same real time whether the run takes 0.75 s or several seconds.
  const popScale = Math.min(1, 750 / Math.max(750, o.actionMs ?? 750));

  const innerBg = dark ? '#181b20' : '#ffffff';
  const tracePaths = (paths: Px[][]) => {
    ctx.beginPath();
    paths.forEach((px) => px.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))));
  };
  const strokePaths = (paths: Px[][], color: string, alpha: number, width: number) => {
    if (!paths.length || alpha <= 0.005) return;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    tracePaths(paths);
    ctx.strokeStyle = color;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = width;
    ctx.stroke();
    ctx.restore();
  };
  /**
   * Dash pattern in screen pixels, scaled exactly like the track geometry (`pathScale`)
   * and independent of line thickness — so changing width or zoom never slides the pattern.
   * `offset` is the distance along the full line to this run's start, which keeps the phase glued
   * to the track even while a section is still being drawn.
   */
  type StyledRun = { pts: Px[]; offset: number };
  // Anchor dash units to city-beat zoom (constant for the whole animation so patterns never crawl
  // during zoom, while staying compact — ~9 px rail ties at street zoom instead of 170+ px).
  const dashRefZoom = o.overviewZoom !== undefined
    ? Math.max(10.0, Math.min(14.3, o.overviewZoom + 1.8))
    : 14.0;
  const dashScale = Math.pow(2, view.zoom - dashRefZoom);
  const styleDash = (style: LineDrawStyle): number[] | null => {
    const u = (n: number) => Math.max(0.4, n * dashScale);
    if (style === 'dashed') return [u(11), u(7.5)];
    if (style === 'dotted') return [u(4), u(5)];
    if (style === 'dashdot') return [u(12), u(5.5), u(3.5), u(5.5)];
    if (style === 'rail') return [u(9), u(9)];
    if (style === 'double-dashed') return [u(11), u(7)];
    return null;
  };
  const strokeRun = (pts: Px[]) => {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  };
  const strokeStyledPaths = (runs: StyledRun[], color: string, alpha: number, width: number, style: LineDrawStyle = 'solid') => {
    const live = runs.filter((r) => r.pts.length >= 2);
    if (!live.length || alpha <= 0.005) return;
    if (style === 'solid') { strokePaths(live.map((r) => r.pts), color, alpha, width); return; }
    const dash = styleDash(style);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineJoin = 'round';
    live.forEach((run) => {
      ctx.lineDashOffset = run.offset;
      ctx.setLineDash(dash ?? []);
      if (style === 'hollow') {
        ctx.lineCap = 'round';
        ctx.strokeStyle = color;
        ctx.lineWidth = width * 1.28;
        strokeRun(run.pts);
        ctx.stroke();
        ctx.strokeStyle = innerBg;
        ctx.lineWidth = width * 0.56;
        strokeRun(run.pts);
        ctx.stroke();
      } else if (style === 'rail') {
        ctx.lineCap = 'round';
        ctx.setLineDash([]);
        ctx.strokeStyle = color;
        ctx.lineWidth = width * 1.28;
        strokeRun(run.pts);
        ctx.stroke();
        ctx.lineCap = 'butt';
        ctx.setLineDash(dash ?? []);
        ctx.lineDashOffset = run.offset;
        ctx.strokeStyle = innerBg;
        ctx.lineWidth = width * 0.6;
        strokeRun(run.pts);
        ctx.stroke();
      } else if (style === 'double-dashed') {
        ctx.lineCap = 'butt';
        ctx.strokeStyle = color;
        ctx.lineWidth = width * 1.28;
        strokeRun(run.pts);
        ctx.stroke();
        ctx.strokeStyle = innerBg;
        ctx.lineWidth = width * 0.56;
        strokeRun(run.pts);
        ctx.stroke();
      } else {
        ctx.lineCap = 'butt';
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        strokeRun(run.pts);
        ctx.stroke();
      }
    });
    ctx.restore();
  };

  // ---- 2. Lines ----
  /** Line numbers: anchor point on the track plus the unit normal pointing to its upper side. */
  const midBadges: { line: Line; pt: Px; nx: number; ny: number; angle: number; closed: boolean; alpha: number }[] = [];
  const legendRows: LegendRow[] = [];
  let activeLineCount = 0;
  /**
   * Stations that open during the current beat pop in only once the growing stripe of their
   * line reaches them. Value = arrival time as a fraction of the opening beat.
   */
  const stationReveal = new Map<string, number>();
  /**
   * Arrival fraction for lines that NEWLY begin serving a station on `actionTs` (never overwritten
   * by already-existing lines at `0`). Delays transfers & interchange rings until the line arrives.
   */
  const newServiceReach = new Map<string, number>();
  /** Tracks whether a growing line's drawn span has reached a station's vertex on this frame. */
  const onGrowingLine = new Set<string>();
  const reachedByLine = new Set<string>();
  /** Exact screen-space forward track angle at each station (for one-way directional markers). */
  const stationAngle = new Map<string, number>();
  const growth = o.focusBeat?.growth;
  const branchRuns = actionTs !== null && actionProgress < 1 ? branchGrowthAt(state, actionTs) : [];
  const branchesByLine = new Map<string, typeof branchRuns>();
  branchRuns.forEach((branch) => {
    branchesByLine.set(branch.lineId, [...(branchesByLine.get(branch.lineId) ?? []), branch]);
    branch.arrivals.forEach((distance, sid) => {
      const at = Math.min(1, distance / Math.max(growth?.length ?? branch.path.length, 1e-6));
      if (!stationVisibleAt(sid, state, actionTs! - 1)) {
        stationReveal.set(sid, at);
        onGrowingLine.add(sid);
        if ((o.growthDistance ?? 0) >= distance) reachedByLine.add(sid);
      }
      const prev = newServiceReach.get(sid);
      if (prev === undefined || prev < at) newServiceReach.set(sid, at);
    });
  });

  Object.values(state.lines).forEach((baseLine) => {
    // colours (and badge/title below) follow the rename history at this moment
    const line = styledLineAt(baseLine, simT);
    // Track geometry is shared with the follow camera.
    const track = lineTrackAt(line, state, simT, actionTs, actionProgress, eventProgress);
    if (!track) return;
    const { validNodes, visStIdx, closedLoop, subNodes, stepMul, prevVisible, fullPath, maxVert, origin } = track;

    const closures = lineClosureState(line, state, simT);
    if (closures.wholeLineVanished) return;
    const projected = projectPath(fullPath);
    const previousClosures = closureActive && actionTs !== null ? lineClosureState(line, state, actionTs - 1) : null;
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
          ctx.globalAlpha = 0.5 * (1 - eventProgress * 0.75);
          ctx.lineWidth = 4 * zoomScale * lineWidth;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    let drawFrom = 0;
    let drawTo = maxVert;
    if (inGrowth && actionTs !== null) {
      const { oldStart, oldEnd } = track;
      const distances = oldStart > 0 || oldEnd < maxVert ?
        growth?.distancesByLine.get(line.id) ?? measurePath(projected).distances : null;
      const startDistance = distances?.[oldStart] ?? 0;
      const endDistance = distances?.[oldEnd] ?? 0;
      const longest = growth?.length ?? Math.max(startDistance, (distances?.[maxVert] ?? 0) - endDistance);
      if (distances) {
        const travelled = o.growthDistance ?? actionProgress * longest;
        // Both ends advance by the same distance; a shorter run simply finishes sooner.
        drawFrom = travelled > 0 ? vertexAtDistance(distances, startDistance - travelled) : oldStart;
        drawTo = travelled > 0 ? vertexAtDistance(distances, endDistance + travelled) : oldEnd;
      }

      const seen = new Set<string>();
      visStIdx.forEach((idx) => {
        const sid = sidAt(idx);
        if (seen.has(sid)) return;
        seen.add(sid);
        // Interior branch growth has its own clock; the ordinary head/tail clock must not
        // overwrite its arrival fraction with zero or reveal the station via the old line.
        if (branchesByLine.get(line.id)?.some((branch) => branch.arrivals.has(sid))) return;
        const wasVisible = stationVisibleAt(sid, state, actionTs - 1);
        const wasServed = stopStartedAt(line.id, sid, state, actionTs - 1);
        let rel = idx - origin;
        if (closedLoop) { const n = subNodes.length; rel = ((rel % n) + n) % n; }
        const v = rel * stepMul;
        const at = distances && longest > 0 ? Math.min(1,
          Math.max(0, startDistance - (distances[v] ?? 0), (distances[v] ?? 0) - endDistance) / longest) : 0;
        if (!wasServed) {
          const prevNew = newServiceReach.get(sid);
          if (prevNew === undefined || at > prevNew) newServiceReach.set(sid, at);
        }
        if (wasVisible) return; // already on the map before this beat (no pop-in)
        if (distances) {
          onGrowingLine.add(sid);
          if (v >= drawFrom - 1e-4 && v <= drawTo + 1e-4) reachedByLine.add(sid);
        }
        const prev = stationReveal.get(sid);
        if (prev === undefined || at < prev) stationReveal.set(sid, at);
      });
    }

    // Links of the track; on beats where a link closes or reopens, the coloured stripe TRAVELS along
    // the contiguous changed chain toward the open station (closure) or away from it (reopening)
    // while the grey trace underneath stays put.
    const tracks = closureTracks(trackSegments(line, state, track, simT), closures, previousClosures, closureActive);
    const closedTracks = tracks.filter((seg) => seg.closed && seg.traceOpacity > 0).length;
    if (!tracks.some((seg) => !seg.closed || seg.traceOpacity > 0) && openCount === 0 && closedCount === 0) return;
    const hasOpenTrack = tracks.some((seg) => !seg.closed);
    legendRows.push({ line, openCount, closedCount, lineClosed: !hasOpenTrack, closedTracks });
    if (hasOpenTrack && openCount >= 2) activeLineCount++;
    const fullPx = projected.map(({ x, y }) => sx({ x: x * pathScale, y: y * pathScale }));
    // Record forward tangent angles at each station vertex for one-way station markers.
    const tangentDelta = line.smooth ? Math.min(3, stepMul) : 1;
    visStIdx.forEach((idx) => {
      const sid = sidAt(idx);
      if (stationAngle.has(sid)) return;
      let rel = idx - origin;
      if (closedLoop) { const n = subNodes.length; rel = ((rel % n) + n) % n; }
      const v = rel * stepMul;
      const cur = fullPx[Math.min(maxVert, v)];
      if (!cur) return;
      const prevIdx = v >= tangentDelta ? v - tangentDelta : closedLoop ? maxVert - tangentDelta : -1;
      const nextIdx = v + tangentDelta <= maxVert ? v + tangentDelta : closedLoop ? tangentDelta : -1;
      let tx = 0;
      let ty = 0;
      if (prevIdx >= 0 && prevIdx <= maxVert) {
        const dx = cur.x - fullPx[prevIdx].x;
        const dy = cur.y - fullPx[prevIdx].y;
        const len = Math.hypot(dx, dy);
        if (len > 1e-5) { tx += dx / len; ty += dy / len; }
      }
      if (nextIdx >= 0 && nextIdx <= maxVert) {
        const dx = fullPx[nextIdx].x - cur.x;
        const dy = fullPx[nextIdx].y - cur.y;
        const len = Math.hypot(dx, dy);
        if (len > 1e-5) { tx += dx / len; ty += dy / len; }
      }
      if (Math.hypot(tx, ty) < 1e-5 && nextIdx >= 0 && nextIdx <= maxVert) {
        tx = fullPx[nextIdx].x - cur.x;
        ty = fullPx[nextIdx].y - cur.y;
      }
      if (Math.hypot(tx, ty) > 1e-5) stationAngle.set(sid, Math.atan2(ty, tx));
    });
    // A sparse straight segment can cross the viewport with both endpoints offscreen.
    if (!fullPx.some((point, i) => {
      const prev = fullPx[i - 1];
      return prev && Math.max(prev.x, point.x) > -180 && Math.min(prev.x, point.x) < w + 180 &&
        Math.max(prev.y, point.y) > -180 && Math.min(prev.y, point.y) < h + 180;
    })) return;

    const openPaths: StyledRun[] = [];
    const closedPaths: Px[][] = [];
    const transitions: { px: Px[]; offset: number; closeMix: number; traceOpacity: number }[] = [];
    // Travelling stripes: the grey trace is always drawn first, unchanged
    const travelGrey: Px[][] = [];
    const travelColor: StyledRun[] = [];
    const fullDist = measurePath(fullPx).distances;
    const distAt = (vertex: number) => {
      const i = Math.max(0, Math.min(fullDist.length - 1, Math.floor(vertex)));
      const next = Math.min(fullDist.length - 1, i + 1);
      return fullDist[i] + (fullDist[next] - fullDist[i]) * (vertex - Math.floor(vertex));
    };

    for (let i = 0; i < tracks.length; ) {
      const seg = tracks[i];
      if (seg.changed) {
        // Group consecutive changed links with the same closed/open transition into one chain
        let j = i;
        while (j + 1 < tracks.length && tracks[j + 1].changed && tracks[j + 1].closed === seg.closed) j++;
        const anchor = chainAnchor(tracks, i, j, state, actionTs!, closures, previousClosures);

        const chainLo = Math.max(tracks[i].v0, drawFrom);
        const chainHi = Math.min(tracks[j].v1, drawTo);
        const chainPx = slicePath(fullPx, chainLo, chainHi);
        if (chainPx.length >= 2) {
          let chainLen = 0;
          for (let k = 1; k < chainPx.length; k++) chainLen += Math.hypot(chainPx[k].x - chainPx[k - 1].x, chainPx[k].y - chainPx[k - 1].y);
          // Fraction of the chain the stripe has covered: constant pace, like an opening.
          const travelT = travelledPx !== null && chainLen > 0 ? Math.max(0, Math.min(1, travelledPx / chainLen)) : easedEvent;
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
          if (band.length >= 2) travelColor.push({ pts: band, offset: distAt(chainLo) + cFrom * chainLen });
          // Stations on the chain change state exactly when the stripe passes them.
          const base = distAt(tracks[i].v0);
          const total = distAt(tracks[j].v1) - base;
          const flipAt = (vertex: number) => {
            const d = distAt(vertex) - base;
            const fromStart = anchor === 'start' ? d : total - d; // distance away from the anchor
            return seg.closed ? total - fromStart : fromStart;
          };
          for (let k = i; k <= j; k++) {
            [[tracks[k].a, tracks[k].v0], [tracks[k].b, tracks[k].v1]].forEach(([sid, vertex]) => {
              if (typeof sid !== 'string' || !state.stations[sid]) return;
              const at = flipAt(vertex as number);
              const prev = stationFlip.get(sid);
              if (!prev || at < prev.at) stationFlip.set(sid, { at, closing: seg.closed });
            });
          }
        }
        i = j + 1;
        continue;
      }

      i++;
      if (seg.cut) {
        if (seg.hang && !branchesByLine.get(line.id)?.some((branch) => branch.farId === seg.a || branch.farId === seg.b)) {
          const hLo = Math.max(seg.hang.v0, drawFrom);
          const hHi = Math.min(seg.hang.v1, drawTo);
          const hPx = slicePath(fullPx, hLo, hHi);
          if (hPx.length >= 2) openPaths.push({ pts: hPx, offset: distAt(hLo) });
        }
        continue;
      }
      if (seg.closed && seg.traceOpacity <= 0) continue;
      if (branchesByLine.get(line.id)?.some((branch) => branch.stationIds.has(seg.a) && branch.stationIds.has(seg.b))) continue;
      const lo = Math.max(seg.v0, drawFrom);
      const hi = Math.min(seg.v1, drawTo);
      const px = slicePath(fullPx, lo, hi);
      if (px.length < 2) continue;

      const closeMix = seg.wasClosed === seg.closed ? Number(seg.closed) : seg.closed ? easedEvent : 1 - easedEvent;
      const offset = distAt(lo);
      if (closeMix <= 0) openPaths.push({ pts: px, offset });
      else if (closeMix >= 1 && seg.traceOpacity >= 0.999) closedPaths.push(px);
      else transitions.push({ px, offset, closeMix, traceOpacity: seg.traceOpacity });
    }

    const drawStyle = line.lineStyle ?? 'solid';
    strokePaths(closedPaths, CLOSED_GREY, 0.42, trackWidth);
    // grey under the travelling stripe, then the stripe itself
    strokePaths(travelGrey, CLOSED_GREY, 0.42, trackWidth);
    strokeStyledPaths(travelColor, line.bg, 1, trackWidth, drawStyle);
    transitions.forEach(({ px, offset, closeMix, traceOpacity }) => {
      if (closeMix < 1) strokeStyledPaths([{ pts: px, offset }], line.bg, 1 - closeMix, trackWidth, drawStyle);
      strokePaths([px], CLOSED_GREY, 0.42 * closeMix * traceOpacity, trackWidth);
    });
    strokeStyledPaths(openPaths, line.bg, 1, trackWidth, drawStyle);
    for (const branch of branchesByLine.get(line.id) ?? []) {
      const distance = Math.min(branch.path.length, branch.oldDistance + (o.growthDistance ?? 0));
      const pixels = branch.path.points.map((p) => sx({ x: p.x * pathScale, y: p.y * pathScale }));
      const end = vertexAtDistance(branch.path.distances, distance);
      const shown = slicePath(pixels, 0, end);
      if (shown.length >= 2) strokeStyledPaths([{ pts: shown, offset: 0 }], line.bg, 1, trackWidth, drawStyle);
    }

    {
      const drawnPx = slicePath(fullPx, drawFrom, drawTo);
      if (drawnPx.length >= 2) {
        const m = measurePath(drawnPx);
        if (m.length > 28 * zoomScale) {
          // Midpoint by arc length for smooth, stable placement (no jumps between segments).
          const half = m.length / 2;
          let lo = 0;
          while (lo < m.distances.length - 1 && m.distances[lo + 1] < half) lo++;
          const d0 = m.distances[lo];
          const d1 = m.distances[lo + 1] ?? d0;
          const tt = d1 > d0 ? (half - d0) / (d1 - d0) : 0;
          const p0 = drawnPx[lo];
          const p1 = drawnPx[Math.min(lo + 1, drawnPx.length - 1)];
          const pt = { x: p0.x + (p1.x - p0.x) * tt, y: p0.y + (p1.y - p0.y) * tt };
          // Tangent along the track, then a normal pointing "upward" on screen.
          const ti = Math.max(0, Math.min(drawnPx.length - 2, lo));
          const ta = drawnPx[Math.max(0, ti - 1)];
          const tb = drawnPx[Math.min(drawnPx.length - 1, ti + 2)];
          const dx = tb.x - ta.x;
          const dy = tb.y - ta.y;
          const tLen = Math.hypot(dx, dy) || 1;
          let angle = Math.atan2(dy / tLen, dx / tLen);
          if (angle > Math.PI / 2) angle -= Math.PI;
          if (angle < -Math.PI / 2) angle += Math.PI;
          // "Above the text" normal, consistent with the readable angle.
          const nx = Math.sin(angle);
          const ny = -Math.cos(angle);
          const badgeTrace = hasOpenTrack ? 1 : Math.max(0, ...tracks.filter((t) => t.closed).map((t) => t.traceOpacity));
          // Fade in smoothly as the drawn segment grows (avoids popping).
          const appear = Math.max(0, Math.min(1, (m.length - 28 * zoomScale) / (36 * zoomScale)));
          if (badgeTrace > 0.01 && appear > 0.01 && onScreen(pt, 60)) {
            midBadges.push({ line, pt, nx, ny, angle, closed: !hasOpenTrack, alpha: badgeTrace * appear });
          }
        }
      }
    }
  });

  // ---- 2b. Grey traces of retired open ends (the line continues from its last open station) ----
  Object.values(state.lines).forEach((baseLine) => {
    const line = styledLineAt(baseLine, simT);
    retiredTracesAt(baseLine, state, simT).forEach((tr) => {
      const px = tr.pts.map((p) => sx(projectLL(p, view.zoom)));
      if (!px.some((p) => onScreen(p))) return;
      strokePaths([px], CLOSED_GREY, 0.42 * tr.opacity, trackWidth);
      // On the closing beat the coloured stripe retreats toward the open station at the same
      // constant pace as an opening (distance-based, not a short fixed-time wipe).
      if (closureActive && actionTs === tr.start) {
        let trLen = 0;
        for (let k = 1; k < px.length; k++) trLen += Math.hypot(px[k].x - px[k - 1].x, px[k].y - px[k - 1].y);
        const frac = travelledPx !== null && trLen > 0 ? Math.max(0, Math.min(1, travelledPx / trLen)) : easedEvent;
        const band = slicePxByArc(px, 0, 1 - frac);
        if (band.length >= 2) strokeStyledPaths([{ pts: band, offset: 0 }], line.bg, 1, trackWidth, line.lineStyle ?? 'solid');
      }
    });
  });

  // ---- 3a. Compute revealed stations FIRST so transfer passages can NEVER appear before their stations ----
  interface DrawnStation {
    st: AppState['stations'][string];
    pt: Px;
    scale: number;
    popProgress: number;
    isEvent: boolean;
    closed: boolean;
    traceOpacity: number;
  }
  const revealedStations = new Map<string, DrawnStation>();
  const drawn: DrawnStation[] = [];
  let openStationCount = 0;
  Object.values(state.stations).forEach((st) => {
    if (!stationVisibleAt(st.id, state, simT)) return;
    const closedNow = stationClosedAt(st.id, state, simT);
    let closed = closedNow;
    let traceOpacity = closedNow ? stationClosureOpacity(st.id, state, simT) : 1;
    // While the travelling stripe has not reached a station of a closing / reopening chain yet,
    // it still looks the way it did before the beat — it flips when the stripe passes it.
    const flip = closureActive && actionTs !== null ? stationFlip.get(st.id) : undefined;
    if (flip && travelledPx !== null && travelledPx < flip.at && stationClosedAt(st.id, state, actionTs! - 1) !== closedNow) {
      closed = !closedNow;
      traceOpacity = 1;
    }
    if (closed && traceOpacity <= 0) return;
    // The station only appears once the growing stripe of its line has physically reached it.
    if (inGrowth && onGrowingLine.has(st.id) && !reachedByLine.has(st.id)) return;
    const reveal = stationReveal.get(st.id);
    let revealScale: number | null = null;
    let popProgress = 1;
    if (reveal !== undefined && actionProgress < 1) {
      const win = Math.max(0.012, Math.max(0.08, Math.min(0.3, 1 - reveal)) * popScale);
      const local = (actionProgress - reveal) / win;
      if (local <= 0) return;
      popProgress = Math.min(1, local);
      revealScale = Math.max(0.05, easeOutBack(popProgress));
    }
    if (!closed) openStationCount++;
    const pt = sx(projectLL(stationPositionAt(st, simT, actionTs, eventProgress), view.zoom));
    const eff = stationEffectiveDate(st.id, state);
    const isNew = actionTs !== null && (eff === actionTs || (!closed && stationClosedAt(st.id, state, actionTs - 1)));
    const isRenamed = stationRenamedAt(st, actionTs);
    const isRelocated = stationRelocatedAt(st, actionTs);
    let scale = 1;
    if (revealScale !== null) {
      scale = revealScale;
    } else if (isNew && eventProgress < 1) {
      popProgress = eventProgress;
      scale = Math.max(0.05, easeOutBack(eventProgress));
    }
    const entry: DrawnStation = { st, pt, scale, popProgress, isEvent: isNew || isRenamed || isRelocated, closed, traceOpacity };
    revealedStations.set(st.id, entry);
    if (onScreen(pt)) drawn.push(entry);
  });

  // ---- 3b. Transfer passages (guaranteed never to render before both endpoint stations are revealed & reached) ----
  const linkedStations = new Set<string>();
  const reachPop = (sid: string): number => {
    const at = newServiceReach.get(sid);
    if (at === undefined || actionProgress >= 1) return 1;
    if (actionProgress <= at) return 0;
    const win = Math.max(0.012, Math.max(0.08, Math.min(0.3, 1 - at)) * popScale);
    return Math.max(0, Math.min(1, (actionProgress - at) / win));
  };
  Object.values(state.transfers ?? {}).forEach((tr) => {
    if (!transferStartedAt(tr, state, simT)) return;
    if (stationVanishedAt(tr.a, state, simT) || stationVanishedAt(tr.b, state, simT)) return;
    const ra = revealedStations.get(tr.a);
    const rb = revealedStations.get(tr.b);
    if (!ra || !rb) return;
    const trOpenPop = actionTs !== null && transferEffectiveDate(tr, state) === actionTs && eventProgress < 1 ? easedEvent : 1;
    const trRaw = Math.min(ra.popProgress, rb.popProgress, reachPop(tr.a), reachPop(tr.b), trOpenPop);
    // Start fading in the passage only once the station circle is already visibly blooming.
    const transferAlphaMul = trRaw >= 1 ? 1 : Math.max(0, Math.min(1, (trRaw - 0.15) / 0.85));
    if (transferAlphaMul <= 0.01) return;
    const closed = ra.closed || rb.closed || transferClosedAt(tr, state, simT);
    if (!closed && transferAlphaMul > 0.25) { linkedStations.add(tr.a); linkedStations.add(tr.b); }
    if (!onScreen(ra.pt) && !onScreen(rb.pt)) return;
    ctx.beginPath();
    ctx.moveTo(ra.pt.x, ra.pt.y);
    ctx.lineTo(rb.pt.x, rb.pt.y);
    ctx.strokeStyle = closed ? CLOSED_GREY : dark ? '#ffffff' : '#111111';
    ctx.globalAlpha = (closed ? 0.45 : 1) * transferAlphaMul;
    ctx.lineWidth = 4.2 * zoomScale * lineWidth;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.globalAlpha = 1;
  });

  // ---- 4. Line numbers: plain digits in the line's colour, parallel to the track ----
  if (o.showLineNumbers && midBadges.length) {
    const numPx = Math.max(10, Math.round(14.5 * zoomScale * Math.max(0.85, Math.min(1.25, Math.sqrt(lineWidth)))));
    ctx.save();
    ctx.font = `800 ${numPx}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    midBadges.forEach(({ line, pt, nx, ny, angle, closed, alpha }) => {
      const label = lineIdentityAt(line, simT).label;
      // Offset along the upward normal: clear the track + small gap + half the text height.
      const off = trackWidth / 2 + 4 + numPx * 0.55;
      const x = pt.x + nx * off;
      const y = pt.y + ny * off;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.globalAlpha = (closed ? 0.6 : 1) * alpha;
      ctx.strokeStyle = dark ? 'rgba(20,22,25,0.92)' : 'rgba(255,255,255,0.95)';
      ctx.lineWidth = 4;
      ctx.strokeText(label, 0, 0);
      ctx.fillStyle = closed ? CLOSED_GREY : line.bg;
      ctx.fillText(label, 0, 0);
      ctx.restore();
    });
    ctx.restore();
  }

  // ---- 5. Stations ----
  const labelOffset = stationRadius * 2.05 + 6;
  drawn.forEach(({ st, pt, scale, isEvent, closed, traceOpacity }) => {
    const lids = linesOfStation(state, st.id, simT).filter((id) => !closureActiveAt(state.lines[id], simT));
    const interchangeActive = lids.length > 1 && interchangeStartedAt(st.id, state, simT);
    const interchangeJustActivated = interchangeActive && actionTs !== null && !interchangeStartedAt(st.id, state, actionTs - 1);
    const newReach = newServiceReach.get(st.id);
    const interchangeReachPending = interchangeJustActivated && newReach !== undefined && actionProgress < 1 && actionProgress <= newReach;
    const hasTransfer = (interchangeActive && !interchangeReachPending) || linkedStations.has(st.id);
    const r = stationRadius * scale;
    const lineColor = lids.length && state.lines[lids[0]] ? lineStyleAt(state.lines[lids[0]], simT).bg : '#888';

    if (o.showStationRipple && isEvent && eventProgress < 1) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r + 28 * eventProgress * zoomScale, 0, Math.PI * 2);
      ctx.strokeStyle = lids.length && state.lines[lids[0]] ? lineColor : '#0b5fd1';
      ctx.globalAlpha = (1 - eventProgress) * 0.75;
      ctx.lineWidth = 2.8;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    const fillCol = closed ? (dark ? '#2a2e34' : '#e6e7ea') : dark ? '#20242a' : '#ffffff';
    ctx.globalAlpha = closed ? 0.55 * traceOpacity : 1;

    if (st.oneWay === 'forward' || st.oneWay === 'backward') {
      const baseAngle = stationAngle.get(st.id) ?? stationTrackAngle(state, st.id, simT);
      const dirAngle = st.oneWay === 'backward' ? baseAngle + Math.PI : baseAngle;
      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(dirAngle);
      traceOneWayShape(ctx, r);
      ctx.fillStyle = fillCol;
      ctx.fill();
      if (closed) {
        ctx.lineWidth = 3 * zoomScale * stationScale * scale;
        ctx.strokeStyle = CLOSED_GREY;
        ctx.stroke();
        const k = r * 0.45;
        ctx.beginPath();
        ctx.moveTo(-k, -k); ctx.lineTo(k, k);
        ctx.moveTo(k, -k); ctx.lineTo(-k, k);
        ctx.lineWidth = 1.8 * zoomScale * stationScale;
        ctx.stroke();
        ctx.restore();
        ctx.globalAlpha = 1;
        return;
      }
      if (hasTransfer) {
        const ring = 2.8 * zoomScale * stationScale * scale;
        ctx.lineWidth = ring;
        ctx.strokeStyle = dark ? '#eee' : '#fff';
        ctx.stroke();
        traceOneWayShape(ctx, r + ring);
        ctx.lineWidth = 2.2 * zoomScale * stationScale * scale;
        ctx.strokeStyle = dark ? '#eee' : '#111';
        ctx.stroke();
      } else {
        ctx.lineWidth = 3.4 * zoomScale * stationScale * scale;
        ctx.strokeStyle = lineColor;
        ctx.stroke();
      }
      // Crisp inner directional chevron pointing along the stop direction
      ctx.beginPath();
      ctx.moveTo(-r * 0.28, -r * 0.44);
      ctx.lineTo(r * 0.65, 0);
      ctx.lineTo(-r * 0.28, r * 0.44);
      ctx.lineTo(-r * 0.06, 0);
      ctx.closePath();
      ctx.fillStyle = hasTransfer ? (dark ? '#eee' : '#111') : lineColor;
      ctx.fill();
      ctx.restore();
      ctx.globalAlpha = 1;
      return;
    }

    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fillStyle = fillCol;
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
      ctx.strokeStyle = lineColor;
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
      // Candidate positions in priority order: below, above, right, left.
      // The first one that does not overlap an already placed label wins.
      const candidates = [
        { x: lx, y: pt.y + labelOffset + fontPx / 2 },
        { x: lx, y: pt.y - labelOffset - fontPx / 2 },
        { x: lx + lw / 2 + labelOffset, y: pt.y },
        { x: lx - lw / 2 - labelOffset, y: pt.y },
      ];
      let chosen: { x: number; y: number } | null = null;
      for (const cand of candidates) {
        const box = { x0: cand.x - lw / 2, y0: cand.y - lh / 2, x1: cand.x + lw / 2, y1: cand.y + lh / 2 };
        if (!placed.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) {
          chosen = cand;
          break;
        }
      }
      if (!chosen) return;
      placed.push({ x0: chosen.x - lw / 2, y0: chosen.y - lh / 2, x1: chosen.x + lw / 2, y1: chosen.y + lh / 2 });
      ctx.globalAlpha = closed ? 0.6 * traceOpacity : 1;
      ctx.strokeStyle = dark ? 'rgba(20,22,25,0.9)' : 'rgba(255,255,255,0.92)';
      ctx.lineWidth = 4;
      ctx.strokeText(label, chosen.x, chosen.y);
      ctx.fillStyle = closed ? CLOSED_GREY : text;
      ctx.fillText(label, chosen.x, chosen.y);
      ctx.globalAlpha = 1;
    });
  }

  // ---- 7. Focus pulse rings & optional custom event caption (no automatic framed box) ----
  const fb = o.focusBeat;
  if (fb && o.focusAlpha > 0.01) {
    if (o.showStationRipple) {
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
    }

    const customCaption = state.captions?.[fb.date]?.trim() ?? '';
    const noteFallback = fb.events
      .filter((e) => e.kind === 'note' && e.id !== 'ev_today_overview')
      .map((e) => e.title.trim())
      .filter(Boolean)
      .join(' · ');
    const caption = customCaption || noteFallback;
    if (caption) {
      const capPx = Math.max(13, Math.min(19, Math.round(w * 0.0165)));
      const lineH = Math.round(capPx * 1.32);
      ctx.save();
      ctx.globalAlpha = o.focusAlpha;
      ctx.font = `700 ${capPx}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.lineJoin = 'round';
      const lines = wrapTextLines(ctx, caption, Math.max(180, w - 80), 3);
      const baseY = h - 22 - (lines.length - 1) * lineH;
      ctx.strokeStyle = dark ? 'rgba(14, 16, 20, 0.92)' : 'rgba(255, 255, 255, 0.95)';
      ctx.lineWidth = 5;
      ctx.fillStyle = text;
      lines.forEach((ln, idx) => {
        const ly = baseY + idx * lineH;
        ctx.strokeText(ln, w / 2, ly);
        ctx.fillText(ln, w / 2, ly);
      });
      ctx.restore();
    }
  }

  // ---- 8. HUD: date (big year, smaller month & day) & counters ----
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.lineJoin = 'round';
  const simDate = new Date(simT);
  const yearStr = String(simDate.getFullYear());
  const restDateStr = simDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  ctx.strokeStyle = dark ? 'rgba(0,0,0,0.74)' : 'rgba(255,255,255,0.9)';
  ctx.font = '800 36px system-ui, sans-serif';
  ctx.lineWidth = 6.5;
  ctx.strokeText(yearStr, 24, 46);
  ctx.fillStyle = text;
  ctx.fillText(yearStr, 24, 46);
  const yearW = ctx.measureText(yearStr).width;
  ctx.font = '700 15px system-ui, sans-serif';
  ctx.lineWidth = 4.5;
  ctx.strokeText(restDateStr, 24 + yearW + 9, 45);
  ctx.fillStyle = dark ? '#cfd4dc' : '#374151';
  ctx.fillText(restDateStr, 24 + yearW + 9, 45);
  ctx.font = '600 12px system-ui, sans-serif';
  ctx.lineWidth = 4;
  const counters = `${openStationCount} station${openStationCount === 1 ? '' : 's'} · ${activeLineCount} line${activeLineCount === 1 ? '' : 's'} in service`;
  ctx.strokeText(counters, 25, 65);
  ctx.fillStyle = textSub;
  ctx.fillText(counters, 25, 65);
  ctx.restore();

  // ---- 9. Line legend (all lines, never truncated; optional background box) ----
  if (o.showLegend && legendRows.length) {
    const hasBg = o.showLegendBg !== false;
    const pad = 8;
    const headerH = 12;
    const baseRowH = 22;
    const colGap = 8;
    const maxHeight = Math.max(90, h - 20);
    // Every line must be visible. If the list is too tall for one column, add columns
    // and only then compact the rows; "+N more" is never used.
    let cols = 1;
    let perCol = legendRows.length;
    let rowH = baseRowH;
    for (let c = 1; c <= 4; c++) {
      const candidatePerCol = Math.ceil(legendRows.length / c);
      const needed = pad * 2 + headerH + candidatePerCol * baseRowH;
      perCol = candidatePerCol;
      if (needed <= maxHeight) { cols = c; rowH = baseRowH; break; }
      if (c === 4) {
        cols = 4;
        rowH = Math.max(12, Math.min(baseRowH, Math.floor((maxHeight - pad * 2 - headerH) / perCol)));
      }
    }
    // Keep the panel inside the canvas on narrow renders.
    const maxColsByWidth = Math.max(1, Math.floor((w - 24 + colGap) / (130 + colGap)));
    if (cols > maxColsByWidth) {
      cols = maxColsByWidth;
      perCol = Math.ceil(legendRows.length / cols);
      rowH = Math.max(11, Math.min(baseRowH, Math.floor((maxHeight - pad * 2 - headerH) / perCol)));
    }
    const colWidth = Math.max(104, Math.min(196, Math.floor((w - 24 - (cols - 1) * colGap) / cols)));
    const width = cols * colWidth + (cols - 1) * colGap;
    const height = pad * 2 + headerH + Math.min(perCol, legendRows.length) * rowH;
    const x = Math.max(8, w - width - 12);
    const y = 10;
    const haloCol = dark ? 'rgba(20, 22, 25, 0.92)' : 'rgba(255, 255, 255, 0.95)';
    ctx.save();
    ctx.lineJoin = 'round';
    if (hasBg) {
      roundRect(ctx, x, y, width, height, 8);
      ctx.fillStyle = dark ? 'rgba(22, 25, 30, 0.86)' : 'rgba(255, 255, 255, 0.9)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.1)';
      ctx.stroke();
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '700 8px system-ui, sans-serif';
    if (!hasBg) {
      ctx.strokeStyle = haloCol;
      ctx.lineWidth = 3.2;
      ctx.strokeText('LINES', x + pad, y + pad + 6);
    }
    ctx.fillStyle = textSub;
    ctx.fillText('LINES', x + pad, y + pad + 6);
    const compact = rowH < 17;
    legendRows.forEach((row, i) => {
      const col = Math.floor(i / perCol);
      const rowInCol = i - col * perCol;
      const cx = x + col * (colWidth + colGap);
      const ry = y + pad + headerH + rowInCol * rowH;
      const id = lineIdentityAt(row.line, simT);
      const bx = cx + pad + 6;
      const by = ry + rowH / 2;
      const br = Math.min(6.5, Math.max(4, rowH / 2 - 1));
      ctx.globalAlpha = row.lineClosed ? 0.55 : 1;
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      if (!hasBg) {
        ctx.strokeStyle = haloCol;
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }
      ctx.fillStyle = row.lineClosed ? CLOSED_GREY : row.line.bg;
      ctx.fill();
      ctx.font = `700 ${rowH < 15 ? 6 : 7}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = row.lineClosed ? '#fff' : row.line.fg;
      ctx.fillText(truncate(ctx, id.label, 12), bx, by + 0.5);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      const tx = cx + pad + 18;
      const maxW = colWidth - pad * 2 - 20;
      ctx.font = '700 9.5px system-ui, sans-serif';
      const nameStr = truncate(ctx, id.displayName, maxW);
      const nameY = compact ? ry + rowH / 2 + 3.5 : ry + rowH / 2 - 1.5;
      if (!hasBg) {
        ctx.strokeStyle = haloCol;
        ctx.lineWidth = 3.5;
        ctx.strokeText(nameStr, tx, nameY);
      }
      ctx.fillStyle = row.lineClosed ? CLOSED_GREY : text;
      ctx.fillText(nameStr, tx, nameY);
      if (!compact) {
        ctx.font = '500 8px system-ui, sans-serif';
        const closedTrackText = row.closedTracks ? ` | ${row.closedTracks} closed` : '';
        const stats = truncate(
          ctx,
          row.lineClosed
            ? `closed · ${row.openCount + row.closedCount} st.`
            : `${row.openCount} st.${row.closedCount ? ` · ${row.closedCount} closed` : ''}${closedTrackText}`,
          maxW,
        );
        if (!hasBg) {
          ctx.strokeStyle = haloCol;
          ctx.lineWidth = 3;
          ctx.strokeText(stats, tx, ry + rowH / 2 + 7.5);
        }
        ctx.fillStyle = textSub;
        ctx.fillText(stats, tx, ry + rowH / 2 + 7.5);
      }
      ctx.globalAlpha = 1;
    });
    ctx.restore();
  }

  if (o.showMapBg) drawOsmAttribution(ctx, w, h, dark);
}
