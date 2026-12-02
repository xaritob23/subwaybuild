import type { AppState, LatLng, Line } from '../types';
import {
  catmullRom,
  closureActiveAt,
  fmtDate,
  interchangeStartedAt,
  lineClosureState,
  lineEffectiveDate,
  lineIdentityAt,
  linesOfStation,
  parseDate,
  projectLL,
  slicePolyline,
  stationClosedAt,
  stationClosureOpacity,
  stationEffectiveDate,
  stationNameAt,
  stationPositionAt,
  stationRelocatedAt,
  stationRenamedAt,
  stationVanishedAt,
  stationVisibleAt,
  stopStartedAt,
  transferStartedAt,
  wpPositionAt,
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
  focusAlpha: number; // 0..1
  actionProgress: number; // 0..1
  actionTs: number | null;
  showNames: boolean;
  nowMs: number;
}

const STEPS = 16;
const CLOSED_GREY = '#8a8f98';

const easeOutCubic = (t: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);

const easeOutBack = (t: number) => {
  const c = Math.max(0, Math.min(1, t));
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
};

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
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

// Browser HTTP caching handles expiry; this cache reuses decoded tiles between frames.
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

function drawOsmTiles(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  view: View,
  dark: boolean,
) {
  const tz = Math.max(1, Math.min(18, Math.round(view.zoom)));
  const scale = Math.pow(2, view.zoom - tz);
  const tilePx = 256 * scale;
  const n = Math.pow(2, tz);
  const centerAtTz = projectLL([view.lat, view.lng], tz);
  const originX = centerAtTz.x * scale - w / 2;
  const originY = centerAtTz.y * scale - h / 2;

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
        const pz = tz - up;
        const factor = 1 << up;
        const px = Math.floor(wx / factor);
        const py = Math.floor(ty / factor);
        const pImg = tileCache.get(tileKey(pz, px, py));
        if (pImg instanceof HTMLImageElement) {
          const subSize = 256 / factor;
          const sx = (wx % factor) * subSize;
          const sy = (ty % factor) * subSize;
          ctx.drawImage(pImg, sx, sy, subSize, subSize, dx, dy, tilePx + 0.5, tilePx + 0.5);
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

export function drawScene(ctx: CanvasRenderingContext2D, o: DrawOpts, state: AppState) {
  const { w, h, dark, simT, view, actionProgress, actionTs } = o;
  const bg = dark ? '#141619' : '#f4f4f1';
  const text = dark ? '#f0f2f5' : '#16181c';
  const textSub = dark ? '#9aa0a6' : '#5f6670';

  // The grid remains visible wherever a tile is still loading or unavailable.
  const c = projectLL([view.lat, view.lng], view.zoom);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = dark ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.05)';
  ctx.lineWidth = 1;
  const grid = 90;
  const offX = (((w / 2 - c.x) % grid) + grid) % grid;
  const offY = (((h / 2 - c.y) % grid) + grid) % grid;
  ctx.beginPath();
  for (let x = offX; x < w; x += grid) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
  }
  for (let y = offY; y < h; y += grid) {
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();
  if (o.showMapBg) drawOsmTiles(ctx, w, h, view, dark);

  const sx = (p: { x: number; y: number }) => ({
    x: p.x - c.x + w / 2,
    y: p.y - c.y + h / 2,
  });
  const onScreen = (p: { x: number; y: number }, m = 180) =>
    p.x > -m && p.x < w + m && p.y > -m && p.y < h + m;

  const vs = Math.max(0.65, Math.min(1.55, Math.pow(2, view.zoom - 12.2) * 0.75 + 0.45));
  const easedAction = easeOutCubic(actionProgress);
  const inAction = actionTs !== null && actionProgress < 1;

  const strokePath = (
    paths: { x: number; y: number }[][],
    color: string,
    alpha: number,
    width: number,
    glow: boolean,
  ) => {
    if (!paths.length || alpha <= 0.005) return;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    paths.forEach((px) => px.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))));
    ctx.strokeStyle = color;
    if (glow) {
      ctx.globalAlpha = 0.22 * alpha;
      ctx.lineWidth = width * 2.35;
      ctx.stroke();
    }
    ctx.globalAlpha = alpha;
    ctx.lineWidth = width;
    ctx.stroke();
    ctx.globalAlpha = 1;
  };

  // ---- 2. Lines (segment-based: open colored / closed grey / vanished / growing / morphing) ----
  const midBadges: {
    line: Line;
    pt: { x: number; y: number };
    closed: boolean;
    traceOpacity: number;
  }[] = [];
  const legendRows: LegendRow[] = [];
  let activeLineCount = 0;

  Object.values(state.lines).forEach((line) => {
    const opening = lineEffectiveDate(line, state);
    if (opening !== null && simT < opening) return;
    const validNodes = line.nodes.filter(
      (n) => n.type === 'waypoint' || Boolean(state.stations[n.id]),
    );
    const allStIdx: number[] = [];
    const visStIdx: number[] = []; // stations already opened (incl. closed later)
    validNodes.forEach((n, idx) => {
      if (n.type === 'station') {
        allStIdx.push(idx);
        if (stopStartedAt(line.id, n.id, state, simT)) visStIdx.push(idx);
      }
    });
    if (visStIdx.length < 2) return;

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
    const allEndsVisible =
      allStIdx.length >= 3 &&
      startIdx === allStIdx[0] &&
      endIdx === allStIdx[allStIdx.length - 1];
    const closedLoop = Boolean(line.circular && visStIdx.length >= 3 && allEndsVisible);
    const subNodes = closedLoop
      ? [...validNodes.slice(startIdx), ...validNodes.slice(0, startIdx)]
      : validNodes.slice(startIdx, endIdx + 1);
    const stepMul = line.smooth ? STEPS : 1;
    const prevVisible = inAction
      ? allStIdx.filter((idx) => stopStartedAt(line.id, sidAt(idx), state, actionTs - 1))
      : visStIdx;

    const hasActiveWpMove =
      inAction && prevVisible.length >= 2 &&
      subNodes.some(
        (n) =>
          n.type === 'waypoint' &&
          Array.isArray(n.events) &&
          n.events.some((ev, idx) => idx > 0 && parseDate(ev.date) === actionTs),
      );

    // Ghost of the previous alignment during a route realignment
    if (hasActiveWpMove && actionTs !== null) {
      const oldPts: LatLng[] = subNodes.map((n) =>
        n.type === 'station'
          ? stationPositionAt(state.stations[n.id], actionTs - 1)
          : wpPositionAt(n, actionTs - 1),
      );
      const oldPath = line.smooth
        ? catmullRom(oldPts, closedLoop, STEPS)
        : closedLoop
          ? [...oldPts, oldPts[0]]
          : oldPts;
      const oldPx = oldPath.map((p) => sx(projectLL(p, view.zoom)));
      if (oldPx.some((p) => onScreen(p))) {
        ctx.save();
        ctx.beginPath();
        oldPx.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.setLineDash([8 * vs, 6 * vs]);
        ctx.strokeStyle = line.bg;
        ctx.globalAlpha = 0.5 * (1 - actionProgress * 0.75);
        ctx.lineWidth = 4 * vs;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.restore();
      }
    }

    const curPts: LatLng[] = subNodes.map((n) =>
      n.type === 'station'
        ? stationPositionAt(state.stations[n.id], simT, actionTs, actionProgress)
        : wpPositionAt(n, simT, actionTs, actionProgress),
    );
    const fullPath = line.smooth
      ? catmullRom(curPts, closedLoop, STEPS)
      : closedLoop
        ? [...curPts, curPts[0]]
        : curPts;
    const fullPx = fullPath.map((p) => sx(projectLL(p, view.zoom)));
    const maxVert = fullPath.length - 1;
    let drawFrom = 0;
    let drawTo = maxVert;
    if (inAction) {
      // Grow from the portion already in service; a brand-new line grows from one end.
      const previousStart = prevVisible[0];
      const previousEnd = prevVisible[prevVisible.length - 1];
      const previouslyLooped = closedLoop && prevVisible.length >= 3 && previousStart === startIdx && previousEnd === endIdx;
      const oldStart = prevVisible.length ? (previousStart - startIdx) * stepMul : 0;
      const oldEnd = previouslyLooped ? maxVert : prevVisible.length ? (previousEnd - startIdx) * stepMul : 0;
      drawFrom = oldStart * (1 - easedAction);
      drawTo = oldEnd + (maxVert - oldEnd) * easedAction;
    }

    // Build segments between consecutive visible stations
    const segs: { v0: number; v1: number; a: string; b: string }[] = [];
    for (let i = 0; i < visStIdx.length - 1; i++) {
      segs.push({
        v0: (visStIdx[i] - startIdx) * stepMul,
        v1: (visStIdx[i + 1] - startIdx) * stepMul,
        a: sidAt(visStIdx[i]),
        b: sidAt(visStIdx[i + 1]),
      });
    }
    if (closedLoop) {
      segs.push({
        v0: (endIdx - startIdx) * stepMul,
        v1: maxVert,
        a: sidAt(endIdx),
        b: sidAt(startIdx),
      });
    }

    const tracks = segs.map((seg) => {
      const closed = closures.trackClosed(seg.a, seg.b);
      const traceOpacity = closed ? closures.trackClosureOpacity(seg.a, seg.b) : 1;
      return { ...seg, closed, traceOpacity };
    });
    const closedTracks = tracks.filter((seg) => seg.closed && seg.traceOpacity > 0).length;
    const visibleTracks = tracks.filter((seg) => !seg.closed || seg.traceOpacity > 0).length;
    if (visibleTracks === 0 && openCount === 0 && closedCount === 0) return;

    const hasOpenTrack = tracks.some((seg) => !seg.closed);
    legendRows.push({
      line,
      openCount,
      closedCount,
      lineClosed: !hasOpenTrack,
      closedTracks,
    });
    if (hasOpenTrack && openCount >= 2) activeLineCount++;
    if (!fullPx.some((p) => onScreen(p))) return;

    const openPaths: { x: number; y: number }[][] = [];
    const closedPaths: { x: number; y: number }[][] = [];
    const transitions: {
      px: { x: number; y: number }[];
      closeMix: number;
      traceOpacity: number;
    }[] = [];

    tracks.forEach((seg) => {
      if (seg.closed && seg.traceOpacity <= 0) return;
      const sliced = slicePolyline(fullPath, Math.max(seg.v0, drawFrom), Math.min(seg.v1, drawTo));
      if (sliced.length < 2) return;
      const px = sliced.map((p) => sx(projectLL(p, view.zoom)));

      const wasClosed = previousClosures?.trackClosed(seg.a, seg.b) ?? seg.closed;
      const closeMix =
        wasClosed === seg.closed ? Number(seg.closed) : seg.closed ? easedAction : 1 - easedAction;
      if (closeMix <= 0) openPaths.push(px);
      else if (closeMix >= 1 && seg.traceOpacity >= 0.999) closedPaths.push(px);
      else transitions.push({ px, closeMix, traceOpacity: seg.traceOpacity });
    });

    const mainW = 5.5 * vs;
    strokePath(closedPaths, CLOSED_GREY, 0.42, mainW, false);
    transitions.forEach(({ px, closeMix, traceOpacity }) => {
      if (closeMix < 1) strokePath([px], line.bg, 1 - closeMix, mainW, true);
      strokePath([px], CLOSED_GREY, 0.42 * closeMix * traceOpacity, mainW, false);
    });
    strokePath(openPaths, line.bg, 1, mainW, true);

    if (drawTo - drawFrom >= maxVert * 0.45) {
      const paths = openPaths.length
        ? openPaths
        : closedPaths.length
          ? closedPaths
          : transitions.map(({ px }) => px);
      const path = paths[Math.floor(paths.length / 2)];
      if (path) {
        const mid = (path.length - 1) / 2;
        const a = path[Math.floor(mid)];
        const b = path[Math.ceil(mid)];
        const pt = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const badgeTrace = hasOpenTrack
          ? 1
          : Math.max(0, ...tracks.filter((t) => t.closed).map((t) => t.traceOpacity));
        if (badgeTrace > 0.01 && onScreen(pt, 60)) {
          midBadges.push({ line, pt, closed: !hasOpenTrack, traceOpacity: badgeTrace });
        }
      }
    }
  });

  // ---- 3. Transfers ----
  const linkedStations = new Set<string>();
  if (state.transfers) {
    Object.values(state.transfers).forEach((tr) => {
      if (!transferStartedAt(tr, state, simT)) return;
      if (stationVanishedAt(tr.a, state, simT) || stationVanishedAt(tr.b, state, simT)) return;
      const s1 = state.stations[tr.a];
      const s2 = state.stations[tr.b];
      if (!s1 || !s2) return;
      const closed = stationClosedAt(tr.a, state, simT) || stationClosedAt(tr.b, state, simT);
      if (!closed) {
        linkedStations.add(tr.a);
        linkedStations.add(tr.b);
      }
      const p1 = sx(projectLL(stationPositionAt(s1, simT, actionTs, actionProgress), view.zoom));
      const p2 = sx(projectLL(stationPositionAt(s2, simT, actionTs, actionProgress), view.zoom));
      if (!onScreen(p1) && !onScreen(p2)) return;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.strokeStyle = closed ? CLOSED_GREY : dark ? '#ffffff' : '#111111';
      ctx.globalAlpha = closed ? 0.45 : 1;
      ctx.lineWidth = 4.2 * vs;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.globalAlpha = 1;
    });
  }

  // ---- 4. Line badges ----
  midBadges.forEach(({ line, pt, closed, traceOpacity }) => {
    const idAtT = lineIdentityAt(line, simT);
    const r = 13.5 * vs;
    ctx.globalAlpha = closed ? 0.55 * traceOpacity : 1;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fillStyle = closed ? CLOSED_GREY : line.bg;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = dark ? 'rgba(255,255,255,0.88)' : 'rgba(255,255,255,0.95)';
    ctx.stroke();
    ctx.font = `700 ${Math.max(9, Math.round(11.5 * vs))}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = closed ? '#fff' : line.fg;
    ctx.fillText(idAtT.label, pt.x, pt.y + 0.5);
    ctx.globalAlpha = 1;
  });

  // ---- 5. Stations ----
  const drawnStations: {
    st: AppState['stations'][string];
    pt: { x: number; y: number };
    scale: number;
    isNew: boolean;
    isRenamed: boolean;
    isRelocated: boolean;
    closed: boolean;
    traceOpacity: number;
  }[] = [];
  let openStationCount = 0;

  Object.values(state.stations).forEach((st) => {
    if (!stationVisibleAt(st.id, state, simT)) return;
    const closed = stationClosedAt(st.id, state, simT);
    const traceOpacity = closed ? stationClosureOpacity(st.id, state, simT) : 1;
    if (closed && traceOpacity <= 0) return;
    if (!closed) openStationCount++;
    const pos = stationPositionAt(st, simT, actionTs, actionProgress);
    const pt = sx(projectLL(pos, view.zoom));
    if (!onScreen(pt)) return;
    const eff = stationEffectiveDate(st.id, state);
    const isNew = actionTs !== null && (eff === actionTs || (!closed && stationClosedAt(st.id, state, actionTs - 1)));
    const isRenamed = stationRenamedAt(st, state, actionTs);
    const isRelocated = stationRelocatedAt(st, actionTs);
    const scale = isNew && actionProgress < 1 ? Math.max(0.05, easeOutBack(actionProgress)) : 1;
    drawnStations.push({ st, pt, scale, isNew, isRenamed, isRelocated, closed, traceOpacity });
  });

  drawnStations.forEach(({ st, pt, scale, isNew, isRenamed, isRelocated, closed, traceOpacity }) => {
    const lids = linesOfStation(state, st.id, simT).filter((id) => !closureActiveAt(state.lines[id], simT));
    const hasTransfer = (lids.length > 1 && interchangeStartedAt(st.id, state, simT)) || linkedStations.has(st.id);
    const r = 7.8 * vs * scale;

    if ((isNew || isRenamed || isRelocated) && actionProgress < 1) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r + 28 * actionProgress * vs, 0, Math.PI * 2);
      ctx.strokeStyle = lids.length ? state.lines[lids[0]]?.bg ?? '#0b5fd1' : '#0b5fd1';
      ctx.globalAlpha = (1 - actionProgress) * 0.75;
      ctx.lineWidth = 2.8;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    if (closed) {
      ctx.globalAlpha = 0.55 * traceOpacity;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fillStyle = dark ? '#2a2e34' : '#e6e7ea';
      ctx.fill();
      ctx.lineWidth = 3 * vs * scale;
      ctx.strokeStyle = CLOSED_GREY;
      ctx.stroke();
      // small cross
      const k = r * 0.5;
      ctx.beginPath();
      ctx.moveTo(pt.x - k, pt.y - k);
      ctx.lineTo(pt.x + k, pt.y + k);
      ctx.moveTo(pt.x + k, pt.y - k);
      ctx.lineTo(pt.x - k, pt.y + k);
      ctx.lineWidth = 1.8 * vs;
      ctx.stroke();
      ctx.globalAlpha = 1;
      return;
    }

    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fillStyle = dark ? '#20242a' : '#ffffff';
    ctx.fill();
    if (hasTransfer) {
      ctx.lineWidth = 2.8 * vs * scale;
      ctx.strokeStyle = dark ? '#eee' : '#fff';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r + 2.8 * vs * scale, 0, Math.PI * 2);
      ctx.lineWidth = 2.2 * vs * scale;
      ctx.strokeStyle = dark ? '#eee' : '#111';
      ctx.stroke();
    } else {
      const col = lids.length ? state.lines[lids[0]]?.bg ?? '#888' : '#888';
      ctx.lineWidth = 3.4 * vs * scale;
      ctx.strokeStyle = col;
      ctx.stroke();
    }
  });

  // ---- 6. Station names ----
  if (o.showNames) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const fontPx = Math.max(10, Math.round(12.5 * Math.min(1.22, vs)));
    ctx.font = `600 ${fontPx}px system-ui, sans-serif`;
    const sortedForLabels = [...drawnStations].sort(
      (a, b) =>
        Number(b.isNew || b.isRenamed || b.isRelocated) -
          Number(a.isNew || a.isRenamed || a.isRelocated) ||
        Number(a.closed) - Number(b.closed),
    );
    const placedBoxes: { x0: number; y0: number; x1: number; y1: number }[] = [];

    sortedForLabels.forEach(({ st, pt, scale, closed, traceOpacity }) => {
      if (scale < 0.55) return;
      const labelText = stationNameAt(st, simT);
      const labelW = ctx.measureText(labelText).width + 10;
      const labelH = fontPx + 4;
      const lx = pt.x;
      const ly = pt.y + 15 * vs + 8;
      const box = { x0: lx - labelW / 2, y0: ly - labelH / 2, x1: lx + labelW / 2, y1: ly + labelH / 2 };
      if (placedBoxes.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) return;
      placedBoxes.push(box);
      ctx.globalAlpha = closed ? 0.6 * traceOpacity : 1;
      ctx.strokeStyle = dark ? 'rgba(20,22,25,0.9)' : 'rgba(255,255,255,0.92)';
      ctx.lineWidth = 4;
      ctx.strokeText(labelText, lx, ly);
      ctx.fillStyle = closed ? CLOSED_GREY : text;
      ctx.fillText(labelText, lx, ly);
      ctx.globalAlpha = 1;
    });
  }

  // ---- 7. Focus pulse rings & event banner ----
  const fb = o.focusBeat;
  if (fb && o.focusAlpha > 0.01) {
    const pulsePhase = (o.nowMs % 1300) / 1300;
    fb.highlightPts.slice(0, 8).forEach((ll) => {
      const fp = sx(projectLL(ll, view.zoom));
      if (!onScreen(fp)) return;
      ctx.beginPath();
      ctx.arc(fp.x, fp.y, (13 + 28 * pulsePhase) * vs, 0, Math.PI * 2);
      ctx.strokeStyle = fb.color;
      ctx.globalAlpha = (1 - pulsePhase) * 0.85 * o.focusAlpha;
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
  const counterStr = `${openStationCount} station${openStationCount === 1 ? '' : 's'} · ${activeLineCount} line${activeLineCount === 1 ? '' : 's'} in service`;
  ctx.font = '600 12px system-ui, sans-serif';
  ctx.lineWidth = 4;
  ctx.strokeText(counterStr, 25, 64);
  ctx.fillStyle = textSub;
  ctx.fillText(counterStr, 25, 64);

  ctx.restore();

  // ---- 9. Line legend (name + description + stats) ----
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
      const idAtT = lineIdentityAt(row.line, simT);
      const ry = y + pad + 20 + i * rowH;
      const cxB = x + pad + 12;
      const cyB = ry + 16;
      ctx.globalAlpha = row.lineClosed ? 0.55 : 1;
      ctx.beginPath();
      ctx.arc(cxB, cyB, 11, 0, Math.PI * 2);
      ctx.fillStyle = row.lineClosed ? CLOSED_GREY : row.line.bg;
      ctx.fill();
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = row.lineClosed ? '#fff' : row.line.fg;
      ctx.fillText(idAtT.label, cxB, cyB + 0.5);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      const tx = x + pad + 32;
      const maxW = width - pad * 2 - 34;
      ctx.font = '700 12.5px system-ui, sans-serif';
      ctx.fillStyle = row.lineClosed ? CLOSED_GREY : text;
      const name = truncate(ctx, idAtT.displayName, maxW);
      ctx.fillText(name, tx, ry + 12);

      ctx.font = '500 10.5px system-ui, sans-serif';
      ctx.fillStyle = textSub;
      const closedTrackText = row.closedTracks ? ` | ${row.closedTracks} track ${row.closedTracks === 1 ? 'link' : 'links'} closed` : '';
      const stats = row.lineClosed
        ? `closed · ${row.openCount + row.closedCount} stations`
        : `${row.openCount} station${row.openCount === 1 ? '' : 's'}${row.closedCount ? ` · ${row.closedCount} closed` : ''}${closedTrackText}`;
      const desc = row.line.description?.trim();
      const second = desc ? `${desc} · ${stats}` : stats;
      ctx.fillText(truncate(ctx, second, maxW), tx, ry + 26);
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
