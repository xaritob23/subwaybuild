import type { AppState, LatLng, Line, StationStop, WaypointNode } from '../types';
import {
  catmullRom, closureActiveAt, fmtDate, interchangeStartedAt, lineClosureState, lineEffectiveDate,
  lineIdentityAt, linesOfStation, parseDate, projectLL, slicePolyline, stationClosedAt,
  stationClosureOpacity, stationEffectiveDate, stationNameAt, stationPositionAt,
  stationRelocatedAt, stationRenamedAt, stationVanishedAt, stationVisibleAt, stopStartedAt,
  transferStartedAt, wpPositionAt, STEPS, resolveSharedStretch, stretchActiveAt,
  type ResolvedStretch, coRunnersByLink, stationLinesAt, stretchPositions,
} from '../geo';
import { offsetPolylinePx, parallelSlots } from '../shared';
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
  sharedTracks: number;
}

/** A node of a line as drawn: own node, or a host node borrowed through a shared stretch. */
interface DrawNode {
  node: StationStop | WaypointNode;
  /** shared stretch this node was borrowed through (null for own nodes) */
  via: ResolvedStretch | null;
}

/**
 * Expand a line into drawable nodes. Shared stretches contribute the host's
 * stations and waypoints in travel order, tagged with the stretch they came from.
 * A host station where the line stops on its own right next to the stretch is kept once.
 */
function drawNodesOf(line: Line, state: AppState, time: number): DrawNode[] {
  const out: DrawNode[] = [];
  line.nodes.forEach((n) => {
    if (n.type === 'shared') {
      if (!stretchActiveAt(n, state, time)) return;
      const r = resolveSharedStretch(n, state);
      if (!r) return;
      const slice = r.hostLine.nodes
        .slice(r.members[0].hostIndex, r.members[r.members.length - 1].hostIndex + 1)
        .filter((x): x is StationStop | WaypointNode => x.type === 'station' || x.type === 'waypoint');
      (r.reversed ? slice.reverse() : slice).forEach((x) => {
        if (x.type === 'station' && !state.stations[x.id]) return;
        out.push({ node: x, via: r });
      });
      return;
    }
    if (n.type === 'station' && !state.stations[n.id]) return;
    out.push({ node: n, via: null });
  });
  // collapse duplicates (same station twice in a row, e.g. own stop + borrowed one)
  const dedup: DrawNode[] = [];
  out.forEach((d: DrawNode) => {
    const prev: DrawNode | undefined = dedup[dedup.length - 1];
    if (prev && prev.node.type === 'station' && d.node.type === 'station' && prev.node.id === d.node.id) {
      if (!prev.via) return; // keep the own-stop version
      dedup[dedup.length - 1] = { node: d.node, via: d.via };
      return;
    }
    dedup.push(d);
  });
  return dedup;
}

/** The shared stretch two consecutive draw nodes both belong to (null when the link is the line's own). */
function viaBetween(nodes: DrawNode[], i: number, j: number): ResolvedStretch | null {
  const a = nodes[i];
  const b = nodes[j];
  if (!a?.via || !b.via || a.via.node.id !== b.via.node.id) return null;
  return a.via;
}

/** Position of a draw node at `time` (stations glide during relocation beats). */
function drawNodePos(d: DrawNode, state: AppState, time: number, actionTs: number | null, progress: number): LatLng {
  if (d.node.type === 'station') {
    const st = state.stations[d.node.id];
    return st ? stationPositionAt(st, time, actionTs, progress) : d.via ? stretchPositions(d.via, state, time)[0] ?? [0, 0] : [0, 0];
  }
  return wpPositionAt(d.node, time, actionTs, progress);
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

  // ---- 2. Lines: plain stroke (no glow / highlight halo), shared stretches drawn side by side ----
  const midBadges: { line: Line; pt: Px; closed: boolean; traceOpacity: number }[] = [];
  const legendRows: LegendRow[] = [];
  let activeLineCount = 0;

  // Which guest lines run over each host link at simT → parallel slot per link
  const coRunnersCache = new Map<string, Map<string, { line: Line; stretch: ResolvedStretch }[]>>();
  const coRunnersFor = (host: Line) => {
    let m = coRunnersCache.get(host.id);
    if (!m) {
      m = coRunnersByLink(state, host, simT);
      coRunnersCache.set(host.id, m);
    }
    return m;
  };

  Object.values(state.lines).forEach((line) => {
    const opening = lineEffectiveDate(line, state);
    if (opening !== null && simT < opening) return;
    const nodes = drawNodesOf(line, state, simT);
    const allStIdx: number[] = [];
    const visStIdx: number[] = []; // stations already in service (incl. closed later)
    nodes.forEach((d, idx) => {
      if (d.node.type !== 'station') return;
      allStIdx.push(idx);
      const sid = d.node.id;
      const started = d.via ? true : stopStartedAt(line.id, sid, state, simT);
      if (started) visStIdx.push(idx);
    });
    if (visStIdx.length < 2) return;

    const closures = lineClosureState(line, state, simT);
    if (closures.wholeLineVanished) return;
    const previousClosures = inAction ? lineClosureState(line, state, actionTs - 1) : null;
    const lineClosed = closures.wholeLine;
    const sidAt = (idx: number) => (nodes[idx].node as StationStop).id;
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
    const subNodes = closedLoop ? [...nodes.slice(startIdx), ...nodes.slice(0, startIdx)] : nodes.slice(startIdx, endIdx + 1);
    const stepMul = line.smooth ? STEPS : 1;
    const prevVisible = inAction ? allStIdx.filter((idx) => (nodes[idx].via ? true : stopStartedAt(line.id, sidAt(idx), state, actionTs - 1))) : visStIdx;

    const posOf = (d: DrawNode, time: number) => drawNodePos(d, state, time, actionTs, actionProgress);

    // Fading dashed ghost of the previous alignment during a waypoint realignment
    if (inAction && actionTs !== null && prevVisible.length >= 2) {
      const moved = subNodes.some((d) => d.node.type === 'waypoint' && d.node.events.some((ev, i) => i > 0 && parseDate(ev.date) === actionTs));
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

    const curPts = subNodes.map((d) => posOf(d, simT));
    const fullPath = line.smooth ? catmullRom(curPts, closedLoop) : closedLoop ? [...curPts, curPts[0]] : curPts;
    const maxVert = fullPath.length - 1;
    let drawFrom = 0;
    let drawTo = maxVert;
    if (inAction) {
      const prevStart = prevVisible[0];
      const prevEnd = prevVisible[prevVisible.length - 1];
      const looped = closedLoop && prevVisible.length >= 3 && prevStart === startIdx && prevEnd === endIdx;
      const oldStart = prevVisible.length ? (prevStart - startIdx) * stepMul : 0;
      const oldEnd = looped ? maxVert : prevVisible.length ? (prevEnd - startIdx) * stepMul : 0;
      drawFrom = oldStart * (1 - easedAction);
      drawTo = oldEnd + (maxVert - oldEnd) * easedAction;
    }

    // Segments between consecutive stations, tagged with the stretch they belong to
    const segs: { v0: number; v1: number; a: string; b: string; via: ResolvedStretch | null }[] = [];
    for (let i = 0; i < visStIdx.length - 1; i++) {
      segs.push({ v0: (visStIdx[i] - startIdx) * stepMul, v1: (visStIdx[i + 1] - startIdx) * stepMul, a: sidAt(visStIdx[i]), b: sidAt(visStIdx[i + 1]), via: viaBetween(subNodes, visStIdx[i], visStIdx[i + 1]) });
    }
    if (closedLoop) segs.push({ v0: (endIdx - startIdx) * stepMul, v1: maxVert, a: sidAt(endIdx), b: sidAt(startIdx), via: subNodes[endIdx]?.via ?? null });

    const tracks = segs.map((seg) => {
      const closed = closures.trackClosed(seg.a, seg.b);
      return { ...seg, closed, traceOpacity: closed ? closures.trackClosureOpacity(seg.a, seg.b) : 1 };
    });
    const closedTracks = tracks.filter((seg) => seg.closed && seg.traceOpacity > 0).length;
    if (!tracks.some((seg) => !seg.closed || seg.traceOpacity > 0) && openCount === 0 && closedCount === 0) return;
    const hasOpenTrack = tracks.some((seg) => !seg.closed);
    const sharedLinks = tracks.filter((seg) => seg.via).length;
    legendRows.push({ line, openCount, closedCount, lineClosed: !hasOpenTrack, closedTracks, sharedTracks: sharedLinks });
    if (hasOpenTrack && openCount >= 2) activeLineCount++;
    if (!fullPxOnScreen(fullPath)) return;

    const openPaths: Px[][] = [];
    const closedPaths: Px[][] = [];
    const transitions: { px: Px[]; closeMix: number; traceOpacity: number }[] = [];

    tracks.forEach((seg) => {
      if (seg.closed && seg.traceOpacity <= 0) return;
      const sliced = slicePolyline(fullPath, Math.max(seg.v0, drawFrom), Math.min(seg.v1, drawTo));
      if (sliced.length < 2) return;
      let px = sliced.map((p) => sx(projectLL(p, view.zoom)));

      // Shared link: spread this line and its co-runners across parallel slots
      if (seg.via) {
        const host = seg.via.hostLine;
        const hostA = seg.via.reversed ? seg.b : seg.a;
        const hostB = seg.via.reversed ? seg.a : seg.b;
        const linkKey = `${hostA}>${hostB}`;
        const revKey = `${hostB}>${hostA}`;
        const runners = coRunnersFor(host).get(linkKey) ?? coRunnersFor(host).get(revKey) ?? [];
        const others = runners.filter((r) => r.line.id !== line.id);
        if (others.length) {
          const slots = parallelSlots(others.length, trackWidth);
          const isHost = line.id === host.id;
          const idx = isHost ? 0 : others.findIndex((o) => o.line.id === line.id) + 1;
          const dist = slots[Math.max(0, idx)] ?? 0;
          // A guest that travels the link against the host's order sits on the mirrored side.
          const dir = isHost ? 1 : seg.via.reversed ? -1 : 1;
          px = offsetPolylinePx(px, dist * dir, 26 * zoomScale);
        }
      }

      const wasClosed = previousClosures?.trackClosed(seg.a, seg.b) ?? seg.closed;
      const closeMix = wasClosed === seg.closed ? Number(seg.closed) : seg.closed ? easedAction : 1 - easedAction;
      if (closeMix <= 0) openPaths.push(px);
      else if (closeMix >= 1 && seg.traceOpacity >= 0.999) closedPaths.push(px);
      else transitions.push({ px, closeMix, traceOpacity: seg.traceOpacity });
    });

    strokePaths(closedPaths, CLOSED_GREY, 0.42, trackWidth);
    transitions.forEach(({ px, closeMix, traceOpacity }) => {
      if (closeMix < 1) strokePaths([px], line.bg, 1 - closeMix, trackWidth);
      strokePaths([px], CLOSED_GREY, 0.42 * closeMix * traceOpacity, trackWidth);
    });
    strokePaths(openPaths, line.bg, 1, trackWidth);

    if (drawTo - drawFrom >= maxVert * 0.45) {
      const paths = openPaths.length ? openPaths : closedPaths.length ? closedPaths : transitions.map(({ px }) => px);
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

  // ---- 3. Transfer passages ----
  const linkedStations = new Set<string>();
  Object.values(state.transfers ?? {}).forEach((tr) => {
    if (!transferStartedAt(tr, state, simT)) return;
    const s1 = state.stations[tr.a];
    const s2 = state.stations[tr.b];
    if (!s1 || !s2) return;
    if (stationVanishedAt(tr.a, state, simT) || stationVanishedAt(tr.b, state, simT)) return;
    const closed = stationClosedAt(tr.a, state, simT) || stationClosedAt(tr.b, state, simT);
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
    /** lines that pass through this station at simT, with their colours */
    members: { line: Line; color: string; shared: boolean }[];
    /** true when at least two DIFFERENT lines share the station via a shared stretch */
    isSharedStretchStation: boolean;
  }[] = [];
  let openStationCount = 0;
  Object.values(state.stations).forEach((st) => {
    if (!stationVisibleAt(st.id, state, simT)) return;
    const closed = stationClosedAt(st.id, state, simT);
    const traceOpacity = closed ? stationClosureOpacity(st.id, state, simT) : 1;
    if (closed && traceOpacity <= 0) return;
    if (!closed) openStationCount++;
    const pt = sx(projectLL(stationPositionAt(st, simT, actionTs, actionProgress), view.zoom));
    if (!onScreen(pt)) return;
    const eff = stationEffectiveDate(st.id, state);
    const isNew = actionTs !== null && (eff === actionTs || (!closed && stationClosedAt(st.id, state, actionTs - 1)));
    const isRenamed = stationRenamedAt(st, actionTs);
    const isRelocated = stationRelocatedAt(st, actionTs);
    const scale = isNew && actionProgress < 1 ? Math.max(0.05, easeOutBack(actionProgress)) : 1;
    const members = stationLinesAt(state, st.id, simT).map((m) => ({ line: m.line, color: m.line.bg, shared: m.shared }));
    // Lines meet here ONLY because one runs along the other's tracks → gradient, not an interchange.
    const isSharedStretchStation = members.length >= 2 && members.some((m) => m.shared);
    drawn.push({ st, pt, scale, isEvent: isNew || isRenamed || isRelocated, closed, traceOpacity, members, isSharedStretchStation });
  });

  const labelOffset = stationRadius * 2.05 + 6;
  drawn.forEach(({ st, pt, scale, isEvent, closed, traceOpacity, members, isSharedStretchStation }) => {
    const lids = linesOfStation(state, st.id, simT).filter((id) => !closureActiveAt(state.lines[id], simT));
    const hasTransfer = !isSharedStretchStation && ((lids.length > 1 && interchangeStartedAt(st.id, state, simT)) || linkedStations.has(st.id));
    const r = stationRadius * scale;

    if (isEvent && actionProgress < 1) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r + 28 * actionProgress * zoomScale, 0, Math.PI * 2);
      ctx.strokeStyle = lids.length ? state.lines[lids[0]]?.bg ?? '#0b5fd1' : '#0b5fd1';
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
    // Station shared by several lines through a shared stretch: gradient ring in the lines' colours,
    // drawn as a regular station (not an interchange).
    if (isSharedStretchStation) {
      const ring = 3.4 * zoomScale * stationScale * scale;
      const colors = members.map((m) => m.color);
      const grad = ctx.createConicGradient
        ? ctx.createConicGradient(-Math.PI / 2, pt.x, pt.y)
        : ctx.createLinearGradient(pt.x - r, pt.y - r, pt.x + r, pt.y + r);
      const n = colors.length;
      colors.forEach((c, i) => {
        if (grad instanceof CanvasGradient && 'createConicGradient' in ctx) {
          grad.addColorStop(i / n, c);
          grad.addColorStop((i + 1) / n, c);
        } else {
          grad.addColorStop(n === 1 ? 1 : i / (n - 1), c);
        }
      });
      ctx.lineWidth = ring;
      ctx.strokeStyle = grad;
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
      ctx.strokeStyle = lids.length ? state.lines[lids[0]]?.bg ?? '#888' : members[0]?.color ?? '#888';
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  });

  // ---- 6. Station names ----
  if (o.showNames) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const fontPx = Math.max(10, Math.round(12.5 * Math.min(1.22, zoomScale) * Math.max(0.9, Math.min(1.5, Math.sqrt(stationScale)))));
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
      : '✨';
    const title = icon ? `${icon}  ${fb.title}` : fb.title;
    const sub = `${fb.detail} · ${fmtDate(fb.ts)}`;
    ctx.font = '700 16px system-ui, sans-serif';
    const tw = ctx.measureText(title).width;
    ctx.font = '500 12.5px system-ui, sans-serif';
    const sw = ctx.measureText(sub).width;
    const cw = Math.min(w - 32, Math.max(tw, sw) + 56);
    const ch = 62;
    const cx = w / 2 - cw / 2;
    const cy = h - ch - 22;
    ctx.save();
    ctx.globalAlpha = o.focusAlpha;
    roundRect(ctx, cx, cy, cw, ch, 12);
    ctx.fillStyle = dark ? 'rgba(22, 25, 30, 0.93)' : 'rgba(255, 255, 255, 0.95)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = fb.color;
    ctx.stroke();
    ctx.fillStyle = fb.color;
    ctx.beginPath();
    ctx.arc(cx + 22, cy + ch / 2, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '700 16px system-ui, sans-serif';
    ctx.fillStyle = text;
    ctx.fillText(title, cx + 38, cy + 25, cw - 52);
    ctx.font = '500 12.5px system-ui, sans-serif';
    ctx.fillStyle = textSub;
    ctx.fillText(sub, cx + 38, cy + 45, cw - 52);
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

  // ---- 9. Line legend ----
  if (o.showLegend && legendRows.length) {
    const rows = legendRows.slice(0, 9);
    const pad = 12;
    const rowH = 40;
    const width = Math.max(200, Math.min(300, Math.round(w * 0.3)));
    const height = pad * 2 + 20 + rows.length * rowH;
    const x = w - width - 16;
    const y = 16;
    ctx.save();
    roundRect(ctx, x, y, width, height, 12);
    ctx.fillStyle = dark ? 'rgba(22, 25, 30, 0.9)' : 'rgba(255, 255, 255, 0.93)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.1)';
    ctx.stroke();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '700 10px system-ui, sans-serif';
    ctx.fillStyle = textSub;
    ctx.fillText('LINES IN THE NETWORK', x + pad, y + pad + 8);
    rows.forEach((row, i) => {
      const id = lineIdentityAt(row.line, simT);
      const ry = y + pad + 20 + i * rowH;
      const bx = x + pad + 12;
      const by = ry + 16;
      ctx.globalAlpha = row.lineClosed ? 0.55 : 1;
      ctx.beginPath();
      ctx.arc(bx, by, 11, 0, Math.PI * 2);
      ctx.fillStyle = row.lineClosed ? CLOSED_GREY : row.line.bg;
      ctx.fill();
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = row.lineClosed ? '#fff' : row.line.fg;
      ctx.fillText(id.label, bx, by + 0.5);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      const tx = x + pad + 32;
      const maxW = width - pad * 2 - 34;
      ctx.font = '700 12.5px system-ui, sans-serif';
      ctx.fillStyle = row.lineClosed ? CLOSED_GREY : text;
      ctx.fillText(truncate(ctx, id.displayName, maxW), tx, ry + 12);
      ctx.font = '500 10.5px system-ui, sans-serif';
      ctx.fillStyle = textSub;
      const closedTrackText = row.closedTracks ? ` | ${row.closedTracks} track ${row.closedTracks === 1 ? 'link' : 'links'} closed` : '';
      const stats = row.lineClosed
        ? `closed · ${row.openCount + row.closedCount} stations`
        : `${row.openCount} station${row.openCount === 1 ? '' : 's'}${row.closedCount ? ` · ${row.closedCount} closed` : ''}${closedTrackText}`;
      const desc = row.line.description?.trim();
      ctx.fillText(truncate(ctx, desc ? `${desc} · ${stats}` : stats, maxW), tx, ry + 26);
      ctx.globalAlpha = 1;
    });
    if (legendRows.length > rows.length) {
      ctx.font = '500 10px system-ui, sans-serif';
      ctx.fillStyle = textSub;
      ctx.fillText(`+${legendRows.length - rows.length} more`, x + pad, y + height - 4);
    }
    ctx.restore();
  }

  if (o.showMapBg) drawOsmAttribution(ctx, w, h, dark);
}
