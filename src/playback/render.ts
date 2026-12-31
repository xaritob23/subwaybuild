import type { AppState, Corner, DesignFont, DesignSettings, LatLng, Line, LineDrawStyle } from '../types';
import {
  CARD_ASPECT, CARD_GAP, CARD_RADIUS, CARD_WIDTH,
  DEFAULT_DESIGN_SETTINGS, DEFAULT_VEHICLE_STYLE, type Vehicle, type VehicleStyle,
} from '../types';
import { resolveVehicleStyle } from '../playerSettings';
import { lineBadgeAlpha, servicePeriodText, vehicleArrived, vehicleRetireFade } from '../vehiclePeriod';
import {
  allPoints, boundsCenter, boundsOfPoints, catmullRom, closureActiveAt, fitZoom, interchangeStartedAt,
  lineBadgeAt, lineClosureState, lineIdentityAt, lineLinksAt, linesOfStation, parseDate, projectLL, stationClosedAt, styledLineAt,
  stationClosureOpacity, stationEffectiveDate, stationNameAt, stationPositionAt,
  stationRelocatedAt, stationRenamedAt, stationTrackAngle, stationVanishedAt, stationVisibleAt,
  stopStartedAt, lineStyleAt, retiredTracesAt, transferClosedAt, transferEffectiveDate,
  transferStartedAt, wpPositionAt,
} from '../geo';
import { basemapOf, type BasemapProvider } from '../mapTiles';
import { cachedTile, requestTile, TILE_BUDGET, tileFrame, tilePlan, tileWaiting } from './tiles';
import { measurePath, PATH_REF_ZOOM, projectPath, slicePath, vertexAtDistance } from './path';
import { windowsArrival, windowsTravel, windowsTravelled, type LineWindows, type TimelineBeat, type View } from './timeline';
import { computeNetworkStats, formatKm, type NetworkStats } from './stats';
import { chainAnchor, closureTracks, lineTracksAt, trackSegments } from './track';

export interface DrawOpts {
  w: number;
  h: number;
  /**
   * @deprecated The palette of the animation comes from `design.palette`; the app's theme is
   * not allowed to change a single pixel of the render. Kept optional so old callers compile.
   */
  dark?: boolean;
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
  /** Per-element design (HUD, basemap, legend, stats…). Missing = defaults. */
  design?: DesignSettings;
  /** Shared distance travelled by each opening tip, in projected pixels at PATH_REF_ZOOM. */
  growthDistance: number | null;
  /**
   * The flight between two dates when the film is moving (null while a date holds) — the rolling
   * stock fades out over the flight that carries the film past its withdrawal day.
   */
  flight?: { fromTs: number; toTs: number; p: number } | null;
  /** Duration of the current beat's action in ms (keeps station pop-ins brisk on long runs). */
  actionMs?: number;
  /**
   * Base-map tile zoom of the current stage (see `stageTileZooms`). Missing = the per-frame
   * detail rule, where the zoom may change as the camera does.
   */
  tileZoom?: number | null;
  /** Internal: this draw is the map area inside a video frame (no nested frame). */
  innerFrame?: boolean;
  /** Internal: skip the optional map credit (used for the minimap inset). */
  noCredit?: boolean;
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

/** True when a label box of the given size sits completely inside the frame. */
function labelFits(c: { x: number; y: number }, lw: number, lh: number, w: number, h: number): boolean {
  return c.x - lw / 2 > 3 && c.x + lw / 2 < w - 3 && c.y - lh / 2 > 3 && c.y + lh / 2 < h - 3;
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

// ---------- Basemap tiles (decoded tiles are cached and reused between frames) ----------

/**
 * The basemap is painted wider than the frame, so small camera moves just re-blit it.
 * The padding follows the frame size (≈5% of its short side) — big enough for a second or
 * two of panning, small enough that the extra canvas stays cheap.
 */
const basePad = (w: number, h: number) => Math.max(24, Math.min(96, Math.round(Math.min(w, h) * 0.08)));

interface BaseCache {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  pad: number;
  /** View the area was painted around. */
  view: View;
  /** Look of the tiles (provider + tint) the paint is valid for. */
  sig: string;
  dark: boolean;
  /** The map veil is baked into the canvas (no separate pass needed). */
  veiled: boolean;
  /** Some tiles of this paint were still loading: paint again soon. */
  pending: boolean;
  /** Earliest time (ms) the next retry is allowed, so a straggler cannot stall the frame. */
  retryAt: number;
}

const baseCaches = new Map<string, BaseCache>();

/** Diagnostics: how often the basemap was repainted vs re-blitted from the cache. */
export const basemapStats = { paints: 0, blits: 0 };

/** Shared scratch canvas for the single tint pass (never larger than the widest frame). */
let tintCanvas: HTMLCanvasElement | null = null;

/**
 * Applies "map colour" + "map brightness" to the finished tile layer in ONE filtered draw.
 * (Filtering every tile as it is drawn is much slower — the tint is a property of the layer,
 * not of each tile.)
 */
function applyMapTint(c: CanvasRenderingContext2D, canvas: HTMLCanvasElement, design: DesignSettings) {
  const saturation = Math.max(0, Math.min(2, design.mapSaturation));
  const brightness = Math.max(0.4, Math.min(1.6, design.mapBrightness));
  if (Math.abs(saturation - 1) <= 0.02 && Math.abs(brightness - 1) <= 0.02) return;
  const { width, height } = canvas;
  if (!tintCanvas) tintCanvas = document.createElement('canvas');
  if (tintCanvas.width !== width || tintCanvas.height !== height) {
    tintCanvas.width = width;
    tintCanvas.height = height;
  }
  const sctx = tintCanvas.getContext('2d');
  if (!sctx) return;
  sctx.setTransform(1, 0, 0, 1, 0, 0);
  sctx.clearRect(0, 0, width, height);
  sctx.drawImage(canvas, 0, 0);
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, width, height);
  c.save();
  try {
    c.filter = `saturate(${saturation.toFixed(2)}) brightness(${brightness.toFixed(2)})`;
    c.drawImage(tintCanvas, 0, 0);
  } catch {
    // No filter support: draw the untouched layer rather than nothing.
    c.drawImage(tintCanvas, 0, 0);
  }
  c.restore();
}

/** Draws the tiles of one padded area at a fixed zoom into its own canvas. */
function paintBasemap(
  cache: BaseCache, provider: BasemapProvider, view: View, z: number, design: DesignSettings, dark: boolean,
) {
  const { ctx: c, canvas } = cache;
  const cw = canvas.width;
  const ch = canvas.height;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, cw, ch);
  const retina = provider.retina;
  let missing = 0;
  const frame = tileFrame(view, cw, ch, z);
  const n = Math.pow(2, z);
  const tz = frame.z;
  const tilePx = frame.tilePx;
  const { originX, originY, x0, x1, y0, y1 } = frame;
  c.save();
  for (let tx = x0; tx <= x1; tx++) {
    const wx = ((tx % n) + n) % n;
    for (let ty = y0; ty <= y1; ty++) {
      const dx = tx * tilePx - originX;
      const dy = ty * tilePx - originY;
      const img = requestTile(provider, 'base', retina, tz, wx, ty);
      if (img) {
        c.drawImage(img, dx, dy, tilePx + 0.5, tilePx + 0.5);
        continue;
      }
      if (tileWaiting(provider, 'base', retina, tz, wx, ty)) missing++;
      // Not there yet: upscale the closest cached parent tile so the map is never blank.
      for (let up = 1; up <= 3 && tz - up >= 1; up++) {
        const factor = 1 << up;
        const pImg = cachedTile(provider, 'base', retina, tz - up, Math.floor(wx / factor), Math.floor(ty / factor));
        if (pImg) {
          const sub = 256 / factor;
          c.drawImage(pImg, (wx % factor) * sub, (ty % factor) * sub, sub, sub, dx, dy, tilePx + 0.5, tilePx + 0.5);
          break;
        }
      }
    }
  }
  c.restore();
  if (provider.labelUrl) {
    // Labels sit on top of the base layer, tinted the same way.
    const labelFrame = tileFrame(view, cw, ch, z);
    c.save();
    for (let tx = labelFrame.x0; tx <= labelFrame.x1; tx++) {
      const wx = ((tx % n) + n) % n;
      for (let ty = labelFrame.y0; ty <= labelFrame.y1; ty++) {
        const dx = tx * tilePx - originX;
        const dy = ty * tilePx - originY;
        const img = requestTile(provider, 'labels', retina, tz, wx, ty);
        if (img) c.drawImage(img, dx, dy, tilePx + 0.5, tilePx + 0.5);
        else if (tileWaiting(provider, 'labels', retina, tz, wx, ty)) missing++;
      }
    }
    c.restore();
  }
  applyMapTint(c, canvas, design);
  // The veil is a full-frame wash, so bake it into the cached area: the frame then needs no
  // extra full-frame fill at all. Only done when the tiles are fully opaque (the common case);
  // with a translucent map the veil has to stay a separate pass to keep the blend identical.
  const veil = Math.max(0, Math.min(0.75, design.mapVeil));
  if (veil > 0.002 && design.mapOpacity > 0.995) {
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = dark ? `rgba(18, 20, 24, ${veil})` : `rgba(250, 250, 248, ${veil})`;
    c.fillRect(0, 0, cw, ch);
  }
  cache.view = { ...view };
  cache.sig = baseSignature(provider, design, dark, z);
  cache.dark = dark;
  // Freshly arrived tiles must show up even when the camera has not moved since the paint.
  cache.pending = missing > 0;
  cache.retryAt = performance.now() + 220;
  cache.veiled = veil > 0.002 && design.mapOpacity > 0.995;
}

// The tile zoom belongs to the signature: the animation keeps one zoom per stage, so a stage
// change must repaint the cached layer instead of reusing the previous stage's picture.
const baseSignature = (provider: BasemapProvider, design: DesignSettings, dark: boolean, z: number) =>
  `${provider.id}|${provider.retina}|${design.mapSaturation.toFixed(2)}|${design.mapBrightness.toFixed(2)}`
  + `|${design.mapOpacity.toFixed(2)}|${design.mapVeil.toFixed(2)}|${dark ? 'd' : 'l'}|z${z}`;

/**
 * Draws the basemap for one frame.
 *
 * The zoom comes from `tilePlan()`: the most detailed zoom the per-frame tile budget allows,
 * so the video shows sharp street tiles instead of an upscaled blur. Only the tiles that
 * fall inside this frame are ever requested — a frame costs a few dozen tiles, no matter
 * how large the city is.
 *
 * The painted tiles are cached in a slightly larger offscreen canvas routed around the frame
 * centre: while the camera moves less than that padding, a frame is a single `drawImage`
 * instead of hundreds of tile draws (and the colour tint is baked in, not re-applied).
 */
function drawBasemap(
  ctx: CanvasRenderingContext2D, w: number, h: number, view: View, design: DesignSettings, dark: boolean,
  tileZoom?: number | null,
) {
  const provider = basemapOf(design.basemap);
  if (!provider.url) return;
  const plan = tilePlan(provider, view, w, h, design.mapDetail, tileZoom);
  if (plan.count > TILE_BUDGET * (tileZoom == null ? 2 : 4)) return; // absurdly wide frame: keep the schematic grid
  const pad = basePad(w, h);
  const key = `${w}x${h}`;
  const sig = baseSignature(provider, design, dark, plan.z);
  let cache = baseCaches.get(key);

  let dx = 0;
  let dy = 0;
  let reusable = false;
  // A paint with tiles still in flight is retried soon (never every frame: that would put the
  // map back to "hundreds of tile draws per frame").
  const retryDue = !cache || !cache.pending || performance.now() >= cache.retryAt;
  if (cache && retryDue && cache.pad === pad && cache.sig === sig
    && Math.abs(cache.view.zoom - view.zoom) < 1e-9) {
    const was = projectLL([cache.view.lat, cache.view.lng], cache.view.zoom);
    const now = projectLL([view.lat, view.lng], view.zoom);
    dx = now.x - was.x;
    dy = now.y - was.y;
    reusable = Math.abs(dx) <= pad * 0.9 && Math.abs(dy) <= pad * 0.9;
  }
  if (!reusable) {
    const cw = Math.round(w + pad * 2);
    const ch = Math.round(h + pad * 2);
    if (!cache || cache.pad !== pad || cache.canvas.width !== cw || cache.canvas.height !== ch) {
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const cctx = canvas.getContext('2d');
      if (!cctx) return;
      cache = {
        canvas, ctx: cctx, w, h, pad, view: { ...view }, sig: '', dark, veiled: false, pending: false, retryAt: 0,
      };
      if (baseCaches.size >= 6) baseCaches.delete(baseCaches.keys().next().value as string);
      baseCaches.set(key, cache);
    }
    paintBasemap(cache, provider, view, plan.z, design, dark);
    basemapStats.paints++;
    dx = 0;
    dy = 0;
  }

  const opacity = Math.max(0, Math.min(1, design.mapOpacity));
  // Keep the most recently used frame sizes cached (preview, export, framed variant…).
  if (baseCaches.get(key) === cache) {
    baseCaches.delete(key);
    baseCaches.set(key, cache!);
  }
  const src = cache!.canvas;
  /**
   * Offsets snap to whole pixels: a plain copy stays a straight copy for the compositor,
   * while fractional offsets force a bilinear resample of the whole padded layer every frame.
   * A stale half-pixel on a pale background is invisible; a resample is not free.
   */
  const step = 1;
  const ox = Math.round((-dx - pad) / step) * step;
  const oy = Math.round((-dy - pad) / step) * step;
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.drawImage(src, ox, oy);
  ctx.restore();
  basemapStats.blits++;

  const veil = Math.max(0, Math.min(0.75, design.mapVeil));
  if (veil > 0.002 && !cache!.veiled) {
    ctx.fillStyle = dark ? `rgba(18, 20, 24, ${veil})` : `rgba(250, 250, 248, ${veil})`;
    ctx.fillRect(0, 0, w, h);
  }
}

function drawBasemapCredit(ctx: CanvasRenderingContext2D, w: number, h: number, design: DesignSettings, dark: boolean) {
  const provider = basemapOf(design.basemap);
  if (!provider.attribution) return;
  const text = provider.attribution;
  ctx.save();
  ctx.font = `500 ${Math.max(8, Math.round(h * 0.0105))}px system-ui, sans-serif`;
  const width = Math.min(ctx.measureText(text).width, Math.max(1, w - 14));
  ctx.globalAlpha = 0.72;
  ctx.fillStyle = dark ? 'rgba(20, 22, 25, 0.82)' : 'rgba(255, 255, 255, 0.86)';
  const boxW = width + 12;
  const boxH = Math.max(12, Math.round(h * 0.018));
  ctx.fillRect(w / 2 - boxW / 2, h - boxH - 3, boxW, boxH);
  ctx.fillStyle = dark ? '#e8ebf0' : '#3c424b';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h - boxH / 2 - 3, width);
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

const FONT_STACKS: Record<DesignFont, string> = {
  sans: '"Inter", "Helvetica Neue", Helvetica, Arial, system-ui, sans-serif',
  condensed: '"Arial Narrow", "Helvetica Neue Condensed", "Roboto Condensed", "Helvetica Neue", Arial, sans-serif',
  serif: 'Georgia, "Iowan Old Style", "Times New Roman", serif',
  mono: 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace',
};

const fontOf = (design: DesignSettings, weight: number, px: number) =>
  `${weight} ${Math.max(5, px).toFixed(1)}px ${FONT_STACKS[design.font] ?? FONT_STACKS.sans}`;

/** Reusable offscreen canvas for the paused / framed rendering paths. */
let frameCanvas: HTMLCanvasElement | null = null;
function scratchCanvas(w: number, h: number): HTMLCanvasElement {
  if (!frameCanvas) frameCanvas = document.createElement('canvas');
  if (frameCanvas.width !== w || frameCanvas.height !== h) {
    frameCanvas.width = w;
    frameCanvas.height = h;
  }
  return frameCanvas;
}

/**
 * Photos of the rolling stock, decoded once and kept for every following frame. A card whose photo
 * is still loading simply draws its plate — the next frame picks the picture up.
 */
interface LoadedImage { image: HTMLImageElement; ready: boolean }
const imageCache = new Map<string, LoadedImage>();
const MAX_IMAGE_CACHE = 24;

function cachedImage(src: string): HTMLImageElement | null {
  if (!src) return null;
  const hit = imageCache.get(src);
  if (hit) return hit.ready ? hit.image : null;
  const ImageCtor = (globalThis as { Image?: typeof Image }).Image;
  if (!ImageCtor) return null;
  const image = new ImageCtor();
  const entry: LoadedImage = { image, ready: false };
  image.onload = () => { entry.ready = true; };
  image.onerror = () => { entry.ready = false; };
  image.src = src;
  if (imageCache.size >= MAX_IMAGE_CACHE) {
    const oldest = imageCache.keys().next().value;
    if (oldest !== undefined) imageCache.delete(oldest);
  }
  imageCache.set(src, entry);
  // Most browsers have the data URL decoded by the time `src` returns; a network image has not.
  return entry.ready ? entry.image : null;
}

/** Decode every photo of the project before a recording starts, so no frame misses its card. */
export async function preloadVehicleImages(state: AppState): Promise<void> {
  const ImageCtor = (globalThis as { Image?: typeof Image }).Image;
  if (!ImageCtor) return;
  const sources = Object.values(state.vehicles ?? {})
    .map((v) => v.photo)
    .filter((p): p is string => Boolean(p));
  await Promise.all(sources.map((src) => new Promise<void>((resolve) => {
    const hit = imageCache.get(src);
    if (hit?.ready) { resolve(); return; }
    const image = hit?.image ?? new ImageCtor();
    const entry: LoadedImage = hit ?? { image, ready: false };
    const done = () => { entry.ready = true; resolve(); };
    image.onload = done;
    image.onerror = () => resolve();
    if (!imageCache.has(src)) imageCache.set(src, entry);
    image.src = src;
  })));
}

/** Text with a soft contrasting halo — the way station names sit on the map in the reference videos. */
function haloText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  o: { font: string; fill: string; halo: string; haloWidth: number; align?: CanvasTextAlign; baseline?: CanvasTextBaseline; alpha?: number },
) {
  ctx.save();
  ctx.font = o.font;
  ctx.textAlign = o.align ?? 'left';
  ctx.textBaseline = o.baseline ?? 'alphabetic';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = o.alpha ?? 1;
  if (o.haloWidth > 0.15) {
    ctx.strokeStyle = o.halo;
    ctx.lineWidth = o.haloWidth;
    ctx.strokeText(text, x, y);
  }
  ctx.fillStyle = o.fill;
  ctx.fillText(text, x, y);
  ctx.restore();
}

/** A box on the frame, in the frame's own pixels. */
export interface Rect { x: number; y: number; w: number; h: number }

const overlapArea = (a: Rect, b: Rect): number => {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return ox > 0 && oy > 0 ? ox * oy : 0;
};

export interface CardStackInput {
  frameW: number;
  frameH: number;
  pad: number;
  /** Card width before any shrink, and its height as a fraction of that width. */
  width: number;
  aspect: number;
  gap: number;
  count: number;
  /** The corner the design asks for; the stack moves away only when it has to. */
  anchor: Corner;
  /** Everything already drawn on the frame — the stack must not cover any of it. */
  blocked: readonly Rect[];
}

export interface CardStackPlacement {
  /** Box of the whole stack. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Card size actually used (narrower than asked when that is what makes it fit). */
  cardW: number;
  cardH: number;
  /** The corner it ended up in. */
  anchor: Corner;
}

const CORNER_ORDER: Corner[] = ['bottom-left', 'bottom-right', 'top-right', 'top-left'];

/**
 * Opacity of one card.
 *
 * Only the card of the date that is playing fades in (`appears` + the beat's action progress).
 * A card that is already up keeps its full opacity on every other frame — that is what stops it
 * from dimming at the end of its date and blinking back on the next one. `noteFade` brings the
 * cards away with a full-screen note.
 */
export function cardAlpha(appears: boolean, actionProgress: number, noteFade = 1): number {
  const enter = appears ? Math.min(1, Math.max(0, actionProgress) * 2.6) : 1;
  return Math.max(0, Math.min(enter, noteFade));
}

/** Width of one card: the standard width scaled by the design's size knob, kept on the frame. */
export function cardWidthFor(frameW: number, size: number): number {
  const k = Math.max(0.5, Math.min(1.6, Number.isFinite(size) ? size : 1));
  return Math.max(frameW * 0.06, Math.min(frameW * 0.7, frameW * CARD_WIDTH * k));
}

/**
 * Where the stack of rolling-stock cards goes.
 *
 * The cards are a picture of their own, so they must not sit on top of the year counter, the
 * caption, the legend, the statistics table, the minimap, the scale bar or a note: the stack keeps
 * the corner the design asks for while that corner is free, and otherwise moves to the first free
 * one. Only when every corner is taken does it shrink, and only as much as it takes to fit.
 */
export function placeCardStack(i: CardStackInput): CardStackPlacement {
  const count = Math.max(1, Math.round(i.count));
  const tried: Corner[] = [i.anchor, ...CORNER_ORDER.filter((c) => c !== i.anchor)];
  /** A little air between the cards and whatever they step over. */
  const clear = Math.max(6, Math.round(i.gap * 0.6));
  /**
   * Every place the stack could take in one corner at one width: sitting right in the corner,
   * then stepped past each box that is in the way (above the year, under the legend…) — the stack
   * moves along its corner instead of giving the corner up, so the position the user picked holds.
   */
  const variants = (anchor: Corner, width: number): CardStackPlacement[] => {
    const cardW = Math.max(24, Math.min(width, i.frameW - i.pad * 2));
    const cardH = cardW * i.aspect;
    const h = cardH * count + i.gap * (count - 1);
    const left = anchor.endsWith('left');
    const top = anchor.startsWith('top');
    const x = left ? i.pad : Math.round(i.frameW - i.pad - cardW);
    const baseY = top ? i.pad : Math.round(i.frameH - i.pad - h);
    const lo = i.pad;
    const hi = Math.max(lo, Math.round(i.frameH - i.pad - h));
    const shifts = new Set<number>([0]);
    for (const r of i.blocked) {
      if (Math.min(x + cardW, r.x + r.w) - Math.max(x, r.x) <= 0) continue;
      const shift = top ? r.y + r.h + clear - baseY : baseY + h - (r.y - clear);
      if (shift > 0) shifts.add(Math.round(shift));
    }
    return [...shifts]
      .sort((a, b) => a - b)
      .map((shift) => {
        const y = Math.min(hi, Math.max(lo, top ? baseY + shift : baseY - shift));
        return { x, y, w: cardW, h, cardW, cardH, anchor };
      });
  };
  const score = (p: CardStackPlacement) => i.blocked.reduce((sum, r) => sum + overlapArea(p, r), 0);
  const room = (anchor: Corner, width: number): CardStackPlacement | undefined =>
    variants(anchor, width).find((p) => score(p) <= 0);

  // 1. The corner the design asks for, at the size every card always has.
  for (const anchor of tried) {
    const p = room(anchor, i.width);
    if (p) return p;
  }
  // 2. Only when no corner has room edge to edge do the cards get smaller — the chosen corner first.
  for (const k of [0.88, 0.76, 0.64]) {
    for (const anchor of tried) {
      const p = room(anchor, i.width * k);
      if (p) return p;
    }
  }
  // 3. A frame packed with everything: the smallest stack in the chosen corner, least covered.
  let best = variants(i.anchor, i.width * 0.64)[0];
  let bestScore = score(best);
  for (const anchor of tried) {
    for (const p of variants(anchor, i.width * 0.64)) {
      const s = score(p);
      if (s < bestScore - 0.5) { best = p; bestScore = s; }
    }
  }
  return best;
}

/** Lightweight network geometry for the minimap inset (open track only). */
export interface MiniLine { color: string; pts: LatLng[] }
/**
 * One open run of a line in mini-map terms. The inset grows its trail from the very same
 * geometry and distances the big map uses (`lineTracksAt` + `focusBeat.growth`), so the mini
 * can never grow from another end, jump, or show track the main map has not reached yet.
 */
interface MiniPiece {
  color: string;
  /** Whole chain path, with `dist` being the cumulative distance of every vertex. */
  pts: LatLng[];
  dist: readonly number[];
  /** Distance range of this open run inside the chain. */
  lo: number;
  hi: number;
  /** Range that was already on the map before the beat (null = the run is fully grown). */
  old: { from: number; to: number; span: number } | null;
  /** This chain's slice of the stage's travel, when a date plays several events in turn. */
  win: LineWindows | null;
}
/** What the inset should reveal: the network as of the running beat, plus the living trail. */
export interface MiniReveal {
  /** Date of the running beat — its already-there / still-growing spans come from `lineTracksAt`. */
  actionTs: number;
  /** Distance travelled by the tips, in projected px at PATH_REF_ZOOM (null = fall back to progress). */
  travelled: number | null;
  progress: number;
  /** The stage's whole run and the per-chain pieces of it (see `TimelineBeat.growth`). */
  total: number;
  windows: ReadonlyMap<string, LineWindows>;
}
const miniCache = new WeakMap<AppState, Map<string, MiniPiece[]>>();

/** Slice a lat/lng polyline by the arc-length range `[from, to]` measured in `dist`. */
function sliceLatLngByDistance(pts: LatLng[], dist: readonly number[], from: number, to: number): LatLng[] {
  if (pts.length < 2 || dist.length < 2) return [];
  const total = dist[dist.length - 1];
  const hi = Math.max(0, Math.min(total, to));
  const lo = Math.max(0, Math.min(hi, from));
  if (hi - lo < 1e-9) return [];
  const at = (d: number): LatLng => {
    const vertex = vertexAtDistance(dist, d);
    const i = Math.floor(vertex);
    const a = pts[i];
    const b = pts[Math.min(pts.length - 1, i + 1)] ?? a;
    const t = vertex - i;
    return b && t ? [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] : a;
  };
  const v0 = vertexAtDistance(dist, lo);
  const v1 = vertexAtDistance(dist, hi);
  const out: LatLng[] = [at(lo)];
  for (let i = Math.floor(v0) + 1; i <= Math.floor(v1); i++) out.push(pts[i]);
  if (v1 % 1 > 1e-6) out.push(at(hi));
  return out;
}

function buildMiniPieces(state: AppState, t: number, reveal: MiniReveal | null): MiniPiece[] {
  const out: MiniPiece[] = [];
  const actionTs = reveal?.actionTs ?? null;
  Object.values(state.lines).forEach((base) => {
    const line = styledLineAt(base, t);
    const closures = lineClosureState(line, state, t);
    if (closures.wholeLineVanished) return;
    lineTracksAt(line, state, t, actionTs, actionTs === null ? 1 : 0, 1).forEach((track) => {
      if (track.fullPath.length < 2) return;
      const dist = measurePath(projectPath(track.fullPath)).distances;
      const total = dist[dist.length - 1] ?? 0;
      const from = dist[Math.max(0, Math.min(dist.length - 1, Math.round(track.oldStart)))] ?? 0;
      const to = dist[Math.max(0, Math.min(dist.length - 1, Math.round(track.oldEnd)))] ?? total;
      const growing = actionTs !== null && (track.oldStart > 0 || track.oldEnd < track.maxVert);
      const old = growing ? { from, to, span: Math.max(from, total - to) } : null;
      trackSegments(track).forEach((seg) => {
        if (seg.matchClosure !== false && closures.trackClosed(seg.a, seg.b)) return;
        const lastIdx = dist.length - 1;
        const v0 = Math.max(0, Math.min(lastIdx, Math.round(seg.v0)));
        const v1 = Math.max(0, Math.min(lastIdx, Math.round(seg.v1)));
        const lo = dist[Math.min(v0, v1)];
        const hi = dist[Math.max(v0, v1)];
        if (hi - lo < 1e-6) return;
        out.push({ color: line.bg, pts: track.fullPath, dist, lo, hi, old, win: reveal?.windows.get(track.key) ?? null });
      });
    });
  });
  return out;
}

/** Cut the cached pieces down to what the big map has drawn at this moment. */
function miniLinesAt(pieces: MiniPiece[], reveal: MiniReveal | null): MiniLine[] {
  const out: MiniLine[] = [];
  const progress = reveal ? Math.max(0, Math.min(1, reveal.progress)) : 1;
  const stageTravelled = reveal ? reveal.travelled ?? reveal.total * progress : 0;
  pieces.forEach((piece) => {
    let from = piece.lo;
    let to = piece.hi;
    if (reveal && piece.old) {
      // Both tips of the opening run travel the same distance, exactly like the stripe — and a
      // chain that is queued behind another event of the same date only starts when its turn comes.
      const travelled = windowsTravelled(piece.win, stageTravelled);
      from = Math.max(from, piece.old.from - travelled.head);
      to = Math.min(to, piece.old.to + travelled.tail);
    }
    if (to - from < 1e-6) return;
    const pts = sliceLatLngByDistance(piece.pts, piece.dist, from, to);
    if (pts.length >= 2) out.push({ color: piece.color, pts });
  });
  return out;
}

/** Lines that belong in the legend at `t`: they still have track in service. */
const legendPresenceCache = new WeakMap<AppState, Map<string, Set<string>>>();
export function legendLineIds(state: AppState, t: number): Set<string> {
  let perState = legendPresenceCache.get(state);
  if (!perState) {
    perState = new Map();
    legendPresenceCache.set(state, perState);
  }
  const key = String(t);
  const hit = perState.get(key);
  if (hit) return hit;
  const out = new Set<string>();
  Object.values(state.lines).forEach((base) => {
    const line = styledLineAt(base, t);
    if (lineClosureState(line, state, t).wholeLineVanished) return;
    // "Closed as a whole" is what the legend calls a row without open track: its grey trace
    // may still be on the map, but the line itself is gone from the list.
    if (lineLinksAt(line, state, t).some((link) => !link.closed)) out.add(base.id);
  });
  perState.set(key, out);
  if (perState.size > 16) {
    const oldest = perState.keys().next().value;
    if (oldest !== undefined) perState.delete(oldest);
  }
  return out;
}

/** Vertical travel of one legend row while lines appear or disappear on the current beat. */
export interface LegendRowMotion {
  /** Offset from the settled position, in rows (negative = drawn higher). */
  offsetRows: number;
  /** Rows above this one hide it — the row slides out from underneath its upper neighbour. */
  covered: boolean;
}

/**
 * The geometry the minimap inset draws. Exported so the trail can be checked against the big
 * map's growth distance (see `tests/minimap-trail.test.ts`) instead of by eye.
 */
export function minimapLines(state: AppState, t: number, reveal: MiniReveal | null = null): MiniLine[] {
  let perState = miniCache.get(state);
  if (!perState) {
    perState = new Map();
    miniCache.set(state, perState);
  }
  // Geometry depends on the exact date and on which beat is running, never on the progress:
  // a coarse time bucket would hand the network of the day before an opening to the day itself.
  const key = `${t}|${reveal ? reveal.actionTs : '-'}`;
  let pieces = perState.get(key);
  if (!pieces) {
    pieces = buildMiniPieces(state, t, reveal);
    perState.set(key, pieces);
    if (perState.size > 32) {
      const oldest = perState.keys().next().value;
      if (oldest !== undefined) perState.delete(oldest);
    }
  }
  return miniLinesAt(pieces, reveal);
}

export function drawScene(ctx: CanvasRenderingContext2D, o: DrawOpts, state: AppState) {
  const design = o.design ?? DEFAULT_DESIGN_SETTINGS;
  // The animation palette is its own: the app's dark theme must never leak into the render.
  const dark = design.palette === 'dark';
  // ---- 0. Optional video frame: render the map into an inset card, then blit it back ----
  const padPct = design.frameStyle === 'solid' && !o.innerFrame ? Math.max(0, Math.min(14, design.framePadding)) : 0;
  if (padPct > 0.01) {
    const pad = Math.round((o.h * padPct) / 100);
    const innerW = Math.max(80, o.w - pad * 2);
    const innerH = Math.max(60, o.h - pad * 2);
    const inner = scratchCanvas(innerW, innerH);
    const ictx = inner.getContext('2d', { alpha: false });
    if (ictx) {
      drawScene(ictx, {
        ...o, w: innerW, h: innerH, dark,
        design: { ...design, frameStyle: 'none' },
        innerFrame: true,
      }, state);
      ctx.save();
      ctx.fillStyle = design.frameColor || (dark ? '#0d0f12' : '#17191d');
      ctx.fillRect(0, 0, o.w, o.h);
      const radius = Math.max(0, Math.min(design.frameRadius * (o.h / 1080), Math.min(innerW, innerH) / 2));
      if (radius > 0.5) {
        roundRect(ctx, pad, pad, innerW, innerH, radius);
        ctx.clip();
      }
      ctx.drawImage(inner, pad, pad);
      ctx.restore();
      return;
    }
  }
  drawSceneBody(ctx, { ...o, dark, design }, state);
}

function drawSceneBody(ctx: CanvasRenderingContext2D, o: DrawOpts, state: AppState) {
  const { w, h, simT, view, actionProgress, actionTs, stationScale, lineWidth } = o;
  const design = o.design ?? DEFAULT_DESIGN_SETTINGS;
  // The palette of the animation, never the app's theme (see `DrawOpts.dark`).
  const dark = design.palette === 'dark';
  const bg = dark ? '#141619' : '#f4f4f1';
  const text = dark ? '#f0f2f5' : design.inkColor || '#16181c';
  const textSub = dark ? '#9aa0a6' : '#5f6670';
  const paper = dark ? '#1b1e23' : '#ffffff';
  const haloCol = dark ? 'rgba(18, 20, 24, 0.92)' : 'rgba(255, 255, 255, 0.95)';

  // ---- 1. Background ----
  const c = projectLL([view.lat, view.lng], view.zoom);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  if (!o.showMapBg || !basemapOf(design.basemap).url) {
    ctx.strokeStyle = dark ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.05)';
    ctx.lineWidth = 1;
    const grid = 90;
    const offX = (((w / 2 - c.x) % grid) + grid) % grid;
    const offY = (((h / 2 - c.y) % grid) + grid) % grid;
    ctx.beginPath();
    for (let x = offX; x < w; x += grid) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    for (let y = offY; y < h; y += grid) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
    ctx.stroke();
  }
  if (o.showMapBg) drawBasemap(ctx, w, h, view, design, dark, o.tileZoom);

  const sx = (p: { x: number; y: number }): Px => ({ x: p.x - c.x + w / 2, y: p.y - c.y + h / 2 });
  const onScreen = (p: Px, m = 180) => p.x > -m && p.x < w + m && p.y > -m && p.y < h + m;

  // Zoom-following size, then the user's global multipliers.
  const zoomScale = Math.max(0.65, Math.min(1.55, Math.pow(2, view.zoom - 12.2) * 0.75 + 0.45));
  /**
   * Typography/wireframe unit: derived from the shorter side so a 4K export is a clean 2×
   * of the 1080p layout (and a 9:16 frame never looks like a blown-up landscape one).
   */
  const HU = Math.min(h, w * 0.7594);
  const visualScale = Math.max(0.62, Math.min(3, HU / 1080));
  const trackWidth = BASE_TRACK_WIDTH * zoomScale * lineWidth * visualScale;
  const stationRadius = BASE_STATION_RADIUS * zoomScale * stationScale * visualScale;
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

  Object.values(state.lines).forEach((baseLine) => {
    // colours (and badge/title below) follow the rename history at this moment
    const line = styledLineAt(baseLine, simT);
    const closures = lineClosureState(line, state, simT);
    if (closures.wholeLineVanished) return;
    // The parallel track of an "along" stretch is a screen distance, so it is converted with the
    // scale this frame is drawn at: the gap stays one line width at every zoom.
    const chainTracks = lineTracksAt(line, state, simT, actionTs, actionProgress, eventProgress, pathScale);
    if (!chainTracks.length) return;
    const previousClosures = closureActive && actionTs !== null ? lineClosureState(line, state, actionTs - 1) : null;
    const lineClosed = closures.wholeLine;
    const drawStyle = line.lineStyle ?? 'solid';

    let openCount = 0;
    let closedCount = 0;
    let closedTracks = 0;
    let hasOpenTrack = false;
    let hasVisibleTrack = false;
    let bestBadge: { line: Line; pt: Px; nx: number; ny: number; angle: number; closed: boolean; alpha: number; len: number } | null = null;
    const countedStations = new Set<string>();

    chainTracks.forEach((track) => {
      const { validNodes, visStIdx, closedLoop, subNodes, stepMul, prevVisible, fullPath, maxVert, origin } = track;
      const projected = projectPath(fullPath);
      const sidAt = (idx: number) => (validNodes[idx] as { id: string }).id;
      visStIdx.forEach((idx) => {
        const sid = sidAt(idx);
        if (countedStations.has(sid)) return;
        countedStations.add(sid);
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
          growth?.distancesByLine.get(track.key) ?? measurePath(projected).distances : null;
        const startDistance = distances?.[oldStart] ?? 0;
        const endDistance = distances?.[oldEnd] ?? 0;
        // The stage's whole run, end to end — and this chain's own slice of it. A date with
        // several events queues their chains up, so they grow one after another.
        const win = growth?.windows.get(track.key);
        const ownRun = Math.max(startDistance, (distances?.[maxVert] ?? 0) - endDistance);
        const longest = growth?.length ?? ownRun;
        if (distances) {
          const stageTravelled = o.growthDistance ?? actionProgress * longest;
          const travelled = windowsTravelled(win, stageTravelled);
          // Both ends advance by the same distance; a shorter run simply finishes sooner.
          drawFrom = travelled.head > 0 ? vertexAtDistance(distances, startDistance - travelled.head) : oldStart;
          drawTo = travelled.tail > 0 ? vertexAtDistance(distances, endDistance + travelled.tail) : oldEnd;
        }

        const seen = new Set<string>();
        visStIdx.forEach((idx) => {
          const sid = sidAt(idx);
          if (seen.has(sid)) return;
          seen.add(sid);
          const wasVisible = stationVisibleAt(sid, state, actionTs - 1);
          const wasServed = stopStartedAt(line.id, sid, state, actionTs - 1);
          let rel = idx - origin;
          if (closedLoop) { const n = subNodes.length; rel = ((rel % n) + n) % n; }
          const v = rel * stepMul;
          // Arrival is measured on the stage's clock: distance still to cover before this chain's
          // stripe reaches the platform, plus everything the earlier events of the date took.
          const vDist = distances?.[v] ?? 0;
          const arrival = Math.max(
            windowsArrival(win, 'head', Math.max(0, startDistance - vDist)),
            windowsArrival(win, 'tail', Math.max(0, vDist - endDistance)),
          );
          // Fraction of the stage's action after which the stripe reaches this platform.
          const at = distances && longest > 0 ? Math.min(1, Math.max(0, arrival / longest)) : 0;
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

      const tracks = closureTracks(trackSegments(track), closures, previousClosures, closureActive);
      closedTracks += tracks.filter((seg) => seg.closed && seg.traceOpacity > 0).length;
      const chainHasOpen = tracks.some((seg) => !seg.closed);
      if (chainHasOpen) hasOpenTrack = true;
      if (tracks.some((seg) => !seg.closed || seg.traceOpacity > 0)) hasVisibleTrack = true;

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

      const fullDist = measurePath(fullPx).distances;
      const distAt = (vertex: number) => {
        const i = Math.max(0, Math.min(fullDist.length - 1, Math.floor(vertex)));
        const next = Math.min(fullDist.length - 1, i + 1);
        return fullDist[i] + (fullDist[next] - fullDist[i]) * (vertex - Math.floor(vertex));
      };

      const openPaths: StyledRun[] = [];
      const closedPaths: Px[][] = [];
      const transitions: { px: Px[]; offset: number; closeMix: number; traceOpacity: number }[] = [];
      const travelGrey: Px[][] = [];
      const travelColor: StyledRun[] = [];

      for (let i = 0; i < tracks.length; ) {
        const seg = tracks[i];
        if (seg.changed) {
          let j = i;
          while (j + 1 < tracks.length && tracks[j + 1].changed && tracks[j + 1].closed === seg.closed) j++;
          const anchor = chainAnchor(tracks, i, j, state, actionTs!, closures, previousClosures);

          const chainLo = Math.max(tracks[i].v0, drawFrom);
          const chainHi = Math.min(tracks[j].v1, drawTo);
          const chainPx = slicePath(fullPx, chainLo, chainHi);
          if (chainPx.length >= 2) {
            let chainLen = 0;
            for (let k = 1; k < chainPx.length; k++) chainLen += Math.hypot(chainPx[k].x - chainPx[k - 1].x, chainPx[k].y - chainPx[k - 1].y);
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
            // Stations on the chain change state exactly when the travelling stripe passes them.
            const base = distAt(tracks[i].v0);
            const total = distAt(tracks[j].v1) - base;
            const flipAt = (vertex: number) => {
              const d = distAt(vertex) - base;
              const fromStart = anchor === 'start' ? d : total - d;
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
        if (seg.closed && seg.traceOpacity <= 0) continue;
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

      if (!fullPx.some((point, i) => {
        const prev = fullPx[i - 1];
        return prev && Math.max(prev.x, point.x) > -180 && Math.min(prev.x, point.x) < w + 180 &&
          Math.max(prev.y, point.y) > -180 && Math.min(prev.y, point.y) < h + 180;
      })) return;

      strokePaths(closedPaths, CLOSED_GREY, 0.42, trackWidth);
      strokePaths(travelGrey, CLOSED_GREY, 0.42, trackWidth);
      strokeStyledPaths(travelColor, line.bg, 1, trackWidth, drawStyle);
      transitions.forEach(({ px, offset, closeMix, traceOpacity }) => {
        if (closeMix < 1) strokeStyledPaths([{ pts: px, offset }], line.bg, 1 - closeMix, trackWidth, drawStyle);
        strokePaths([px], CLOSED_GREY, 0.42 * closeMix * traceOpacity, trackWidth);
      });
      strokeStyledPaths(openPaths, line.bg, 1, trackWidth, drawStyle);

      // Line number badge on the longest visible chain
      const drawnPx = slicePath(fullPx, drawFrom, drawTo);
      if (drawnPx.length >= 2) {
        const m = measurePath(drawnPx);
        if (m.length > 28 * zoomScale && (!bestBadge || m.length > bestBadge.len)) {
          const half = m.length / 2;
          let lo = 0;
          while (lo < m.distances.length - 1 && m.distances[lo + 1] < half) lo++;
          const d0 = m.distances[lo];
          const d1 = m.distances[lo + 1] ?? d0;
          const tt = d1 > d0 ? (half - d0) / (d1 - d0) : 0;
          const p0 = drawnPx[lo];
          const p1 = drawnPx[Math.min(lo + 1, drawnPx.length - 1)];
          const pt = { x: p0.x + (p1.x - p0.x) * tt, y: p0.y + (p1.y - p0.y) * tt };
          const ti = Math.max(0, Math.min(drawnPx.length - 2, lo));
          const ta = drawnPx[Math.max(0, ti - 1)];
          const tb = drawnPx[Math.min(drawnPx.length - 1, ti + 2)];
          const dx = tb.x - ta.x;
          const dy = tb.y - ta.y;
          const tLen = Math.hypot(dx, dy) || 1;
          let angle = Math.atan2(dy / tLen, dx / tLen);
          if (angle > Math.PI / 2) angle -= Math.PI;
          if (angle < -Math.PI / 2) angle += Math.PI;
          const nx = Math.sin(angle);
          const ny = -Math.cos(angle);
          const badgeTrace = chainHasOpen ? 1 : Math.max(0, ...tracks.filter((t) => t.closed).map((t) => t.traceOpacity));
          const appear = Math.max(0, Math.min(1, (m.length - 28 * zoomScale) / (36 * zoomScale)));
          if (badgeTrace > 0.01 && appear > 0.01 && onScreen(pt, 60)) {
            bestBadge = { line, pt, nx, ny, angle, closed: !chainHasOpen, alpha: badgeTrace * appear, len: m.length };
          }
        }
      }
    });

    if (!hasVisibleTrack && openCount === 0 && closedCount === 0) return;
    legendRows.push({ line, openCount, closedCount, lineClosed: !hasOpenTrack, closedTracks });
    if (hasOpenTrack && openCount >= 2) activeLineCount++;
    if (bestBadge) midBadges.push(bestBadge);
  });

  // ---- 2b. Grey traces of retired branches (permanently closed ends / cut links) ----
  Object.values(state.lines).forEach((baseLine) => {
    const line = styledLineAt(baseLine, simT);
    retiredTracesAt(baseLine, state, simT).forEach((tr) => {
      const px = tr.pts.map((p) => sx(projectLL(p, view.zoom)));
      const trDist = measurePath(px).distances;
      const trLen = trDist[trDist.length - 1] ?? 0;
      // Record station flip distances even if offscreen so stations along the retiring branch
      // flip to closed in exact physical sequence as the retreating coloured stripe passes them.
      if (closureActive && actionTs === tr.start && trLen > 0) {
        tr.stationVerts.forEach(({ id, vertex }) => {
          const dFromAnchor = trDist[Math.max(0, Math.min(trDist.length - 1, vertex))] ?? 0;
          const at = Math.max(0, trLen - dFromAnchor);
          const prev = stationFlip.get(id);
          if (!prev || at < prev.at) stationFlip.set(id, { at, closing: true });
        });
      }
      if (!px.some((p) => onScreen(p))) return;
      strokePaths([px], CLOSED_GREY, 0.42 * tr.opacity, trackWidth);
      // On the closing beat the coloured stripe retreats toward the open anchor station at the
      // exact same constant screen-space pace as an opening.
      if (closureActive && actionTs === tr.start) {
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
  /**
   * Stations that have already appeared on screen at this moment. The statistics panel counts
   * these instead of the whole date, so its numbers grow while the stations open rather than
   * jumping once the event is over.
   */
  const appearedStations = new Set<string>();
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
    appearedStations.add(st.id);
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
    const numPx = Math.max(10, Math.round(14.5 * zoomScale * visualScale * Math.max(0.85, Math.min(1.25, Math.sqrt(lineWidth)))));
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
  const ringMul = Math.max(0.3, Math.min(3, design.stationRingWidth));
  const ink = dark ? '#f2f4f8' : '#111318';
  const ringColorOf = (lineColor: string) =>
    design.stationRing === 'ink' ? ink : design.stationRing === 'white' ? paper : lineColor;
  drawn.forEach(({ st, pt, scale, isEvent, closed, traceOpacity }) => {
    const lids = linesOfStation(state, st.id, simT).filter((id) => !closureActiveAt(state.lines[id], simT));
    const interchangeActive = lids.length > 1 && interchangeStartedAt(st.id, state, simT);
    const interchangeJustActivated = interchangeActive && actionTs !== null && !interchangeStartedAt(st.id, state, actionTs - 1);
    const newReach = newServiceReach.get(st.id);
    const interchangeReachPending = interchangeJustActivated && newReach !== undefined && actionProgress < 1 && actionProgress <= newReach;
    const hasTransfer = (interchangeActive && !interchangeReachPending) || linkedStations.has(st.id);
    const r = stationRadius * scale;
    const lineColor = lids.length && state.lines[lids[0]] ? lineStyleAt(state.lines[lids[0]], simT).bg : '#888';

    // The ripple belongs to the moment the animation *reaches* this station, not to the start
    // of the event: on a long opening the first stations bloom right away while the last ones
    // wait for the travelling stripe, so the ring follows the same arrival fraction.
    const rippleT = !o.showStationRipple || !isEvent ? 1
      : newReach === undefined ? eventProgress
        : Math.max(0, Math.min(1, (eventProgress - newReach) / Math.max(0.15, 1 - newReach)));
    if (o.showStationRipple && isEvent && rippleT > 0 && rippleT < 1) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r + 28 * rippleT * zoomScale, 0, Math.PI * 2);
      ctx.strokeStyle = lids.length && state.lines[lids[0]] ? lineColor : '#0b5fd1';
      ctx.globalAlpha = (1 - rippleT) * 0.75;
      ctx.lineWidth = 2.8;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    const fillCol = closed
      ? (dark ? '#2a2e34' : '#e6e7ea')
      : design.stationRing === 'white' ? lineColor : paper;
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
        const ring = 2.8 * zoomScale * stationScale * scale * ringMul;
        ctx.lineWidth = ring;
        ctx.strokeStyle = paper;
        ctx.stroke();
        traceOneWayShape(ctx, r + ring);
        ctx.lineWidth = 2.2 * zoomScale * stationScale * scale;
        ctx.strokeStyle = ink;
        ctx.stroke();
      } else {
        ctx.lineWidth = 3.4 * zoomScale * stationScale * scale * ringMul;
        ctx.strokeStyle = ringColorOf(lineColor);
        ctx.stroke();
      }
      // Crisp inner directional chevron pointing along the stop direction
      ctx.beginPath();
      ctx.moveTo(-r * 0.28, -r * 0.44);
      ctx.lineTo(r * 0.65, 0);
      ctx.lineTo(-r * 0.28, r * 0.44);
      ctx.lineTo(-r * 0.06, 0);
      ctx.closePath();
      ctx.fillStyle = hasTransfer ? ink : design.stationRing === 'white' ? paper : lineColor;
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
      if (design.interchange === 'disc') {
        // Big paper disc with a thin ink outline, like the reference NY/London maps.
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r * 1.3, 0, Math.PI * 2);
        ctx.fillStyle = paper;
        ctx.fill();
        ctx.lineWidth = 2.4 * zoomScale * stationScale * scale;
        ctx.strokeStyle = ink;
        ctx.stroke();
      } else if (design.interchange === 'single') {
        const ring = 3.2 * zoomScale * stationScale * scale * ringMul;
        ctx.lineWidth = ring;
        ctx.strokeStyle = paper;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r + ring / 2, 0, Math.PI * 2);
        ctx.lineWidth = 1.8 * zoomScale * stationScale * scale;
        ctx.strokeStyle = ink;
        ctx.stroke();
      } else {
        const ring = 2.8 * zoomScale * stationScale * scale * ringMul;
        ctx.lineWidth = ring;
        ctx.strokeStyle = paper;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r + ring, 0, Math.PI * 2);
        ctx.lineWidth = 2.2 * zoomScale * stationScale * scale;
        ctx.strokeStyle = ink;
        ctx.stroke();
      }
    } else {
      ctx.lineWidth = 3.4 * zoomScale * stationScale * scale * ringMul;
      // station ring takes the line's colour at this date (renames can change it)
      ctx.strokeStyle = ringColorOf(lineColor);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  });

  // ---- 6. Station names ----
  if (o.showNames) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const fontPx = Math.max(
      6,
      Math.round(14 * Math.min(1.22, zoomScale) * visualScale
        * Math.max(0.9, Math.min(1.5, Math.sqrt(stationScale))) * o.nameScale),
    );
    const nameFont = fontOf(design, 700, fontPx);
    ctx.font = nameFont;
    const haloW = Math.max(0, design.nameHalo) * Math.max(2.4, fontPx * 0.34);
    const sorted = [...drawn].sort((a, b) => Number(b.isEvent) - Number(a.isEvent) || Number(a.closed) - Number(b.closed));
    const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
    sorted.forEach(({ st, pt, scale, isEvent, closed, traceOpacity }) => {
      if (scale < 0.55) return;
      if (design.labelDensity === 'major' && !isEvent) {
        const many = linesOfStation(state, st.id, simT).length > 1;
        if (!many && !linkedStations.has(st.id)) return;
      }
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
      ].sort((a, b) => Number(labelFits(b, lw, lh, w, h)) - Number(labelFits(a, lw, lh, w, h)));
      let chosen: { x: number; y: number } | null = null;
      if (design.labelDensity === 'all') {
        chosen = candidates[0];
        placed.push({ x0: chosen.x - lw / 2, y0: chosen.y - lh / 2, x1: chosen.x + lw / 2, y1: chosen.y + lh / 2 });
      } else {
        for (const cand of candidates) {
          const box = { x0: cand.x - lw / 2, y0: cand.y - lh / 2, x1: cand.x + lw / 2, y1: cand.y + lh / 2 };
          if (!placed.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) {
            chosen = cand;
            break;
          }
        }
        if (!chosen) return;
        placed.push({ x0: chosen.x - lw / 2, y0: chosen.y - lh / 2, x1: chosen.x + lw / 2, y1: chosen.y + lh / 2 });
      }
      haloText(ctx, label, chosen.x, chosen.y, {
        font: nameFont,
        fill: closed ? CLOSED_GREY : text,
        halo: haloCol,
        haloWidth: haloW,
        align: 'center',
        baseline: 'middle',
        alpha: closed ? 0.6 * traceOpacity : 1,
      });
    });
  }

  // ---- 7. Focus pulse rings on the events of the current beat ----
  const fb = o.focusBeat;
  if (fb && o.focusAlpha > 0.01 && o.showStationRipple) {
    const phase = (o.nowMs % 1300) / 1300;
    /**
     * How much of the station under a highlighted point is already on the map (1 = fully
     * there, null = that station has not appeared yet). A pulse is the station's own arrival
     * ripple — it must never ripple a station that the growing stripe has not reached.
     */
    const arrivalAt = (fp: Px): number | null => {
      const reach = Math.max(8, stationRadius * 2.4);
      let found: number | null = null;
      revealedStations.forEach(({ pt, popProgress }) => {
        if (Math.hypot(pt.x - fp.x, pt.y - fp.y) > reach) return;
        found = found === null ? popProgress : Math.min(found, popProgress);
      });
      return found;
    };
    fb.highlightPts.slice(0, 8).forEach((ll) => {
      const fp = sx(projectLL(ll, view.zoom));
      if (!onScreen(fp)) return;
      const arrived = arrivalAt(fp);
      if (arrived === null) {
        // Nothing there yet: stay silent until the stripe arrives (or the beat is over).
        if (inGrowth) return;
      } else if (arrived < 0.3) {
        return;
      }
      const fadeIn = arrived === null ? 1 : Math.min(1, Math.max(0, (arrived - 0.3) / 0.45));
      ctx.beginPath();
      ctx.arc(fp.x, fp.y, stationRadius + (6 + 28 * phase) * zoomScale, 0, Math.PI * 2);
      ctx.strokeStyle = fb.color;
      ctx.globalAlpha = (1 - phase) * 0.85 * o.focusAlpha * fadeIn;
      ctx.lineWidth = 3;
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
  }

  // ---- 7b. A note dims the map itself, not the interface on top of it: the year, the legend and
  // the counters stay crisp, the map behind them recedes.
  const noteAlpha = Math.max(0, Math.min(1, o.focusAlpha));
  const noteTexts = fb
    ? fb.events.filter((e) => e.kind === 'note' && e.id !== 'ev_today_overview').map((e) => e.title.trim()).filter(Boolean)
    : [];
  const noteOnStage = Boolean(design.noteStyle === 'card' && noteAlpha > 0.01 && noteTexts.length);
  if (noteOnStage) {
    ctx.save();
    ctx.globalAlpha = noteAlpha * Math.max(0, Math.min(0.9, design.noteDim ?? 0.55));
    ctx.fillStyle = dark ? '#05070a' : '#0b0d11';
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }
  /** Where the note's text sits — set once the overlay layout exists, so cards can avoid it. */
  let noteLayout: { lines: string[]; textPx: number; lineH: number; baseY: number } | null = null;

  // ---- 8. Overlay layout: every element is anchored to a corner and stacked ----
  const u = h / 1080; // line-width unit for hairline details
  const padOuter = Math.round(HU * 0.018);
  const gapOuter = Math.round(HU * 0.012);
  const stacks: Record<Corner, number> = {
    'top-left': padOuter, 'top-right': padOuter,
    'bottom-left': h - padOuter, 'bottom-right': h - padOuter,
  };
  const clampNum = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  /** Every box the interface already occupies — the rolling-stock cards keep clear of all of them. */
  const occupied: Rect[] = [];
  const reserve = (corner: Corner, width: number, height: number, gap = gapOuter) => {
    const left = corner.endsWith('left');
    const x = left ? padOuter : Math.round(w - padOuter - width);
    if (corner.startsWith('top')) {
      const y = stacks[corner];
      stacks[corner] = y + height + gap;
      const rect = { x, y, w: width, h: height };
      occupied.push(rect);
      return rect;
    }
    const y = stacks[corner] - height;
    stacks[corner] = y - gap;
    const rect = { x, y, w: width, h: height };
    occupied.push(rect);
    return rect;
  };

  // A note's text block owns the middle of the frame. The cards do not step around it: they fade
  // away with the note (see 8g), and fading in place reads better than a jump to another corner.
  if (noteOnStage) {
    const notePx = Math.max(12, HU * 0.062 * clampNum(design.noteScale ?? 1, 0.4, 2));
    ctx.save();
    ctx.font = fontOf(design, 800, notePx);
    const lines = wrapTextLines(ctx, noteTexts.join(' · '), w * 0.74, 6);
    ctx.restore();
    const lineH = notePx * 1.24;
    const baseY = h / 2 - ((lines.length - 1) * lineH) / 2;
    noteLayout = { lines, textPx: notePx, lineH, baseY };
  }

  const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const simDate = new Date(simT);
  const dayNum = simDate.getDate();
  const monthShort = MONTHS_SHORT[simDate.getMonth()] ?? '';
  const monthLong = MONTHS_LONG[simDate.getMonth()] ?? '';
  const dateLabel = design.dateStyle === 'numeric'
    ? `${String(dayNum).padStart(2, '0')}.${String(simDate.getMonth() + 1).padStart(2, '0')}.${simDate.getFullYear()}`
    : design.dateStyle === 'long' ? `${dayNum} ${monthLong}` : `${dayNum} ${monthShort}.`;

  // ---- 8a. Year + date + counters (reserved first: the caption must never push them) ----
  if (design.showYear) {
    const yearScale = clampNum(design.yearScale, 0.3, 2);
    const yearPx = Math.max(20, Math.round(HU * 0.115 * yearScale));
    const datePx = Math.max(9, Math.round(HU * 0.036 * yearScale));
    const counterPx = Math.max(7, Math.round(HU * 0.0165 * yearScale));
    const yearFont = fontOf(design, 800, yearPx);
    const dateFont = fontOf(design, 800, datePx);
    const counterFont = fontOf(design, 600, counterPx);
    const yearStr = String(simDate.getFullYear());
    ctx.font = yearFont;
    const yearW = ctx.measureText(yearStr).width;
    ctx.font = dateFont;
    const dateW = ctx.measureText(dateLabel).width;
    const counterStr = `${openStationCount} station${openStationCount === 1 ? '' : 's'} · ${activeLineCount} line${activeLineCount === 1 ? '' : 's'} in service`;
    ctx.font = counterFont;
    const counterW = design.showCounters ? ctx.measureText(counterStr).width : 0;
    const inline = design.dateLayout === 'inline';
    const showDate = design.showDate;
    const blockW = inline && showDate
      ? yearW + Math.round(yearPx * 0.12) + dateW
      : Math.max(yearW, showDate ? dateW : 0, counterW);
    const blockH = yearPx * (inline ? 1 : 1.02)
      + (showDate && !inline ? Math.round(datePx * 1.55) : 0)
      + (design.showCounters ? Math.round(counterPx * 1.7) : 0);
    const rect = reserve(design.yearAnchor, blockW, blockH);
    const left = design.yearAnchor.endsWith('left');
    const align: CanvasTextAlign = left ? 'left' : 'right';
    const x = left ? rect.x : rect.x + rect.w;
    const yearBase = rect.y + yearPx * 0.79;
    haloText(ctx, yearStr, x, yearBase, {
      font: yearFont, fill: text, halo: haloCol,
      haloWidth: design.nameHalo > 0 ? Math.max(2, yearPx * 0.035) : 0, align,
    });
    if (showDate) {
      const dx = inline
        ? (left ? x + yearW + yearPx * 0.12 : x - yearW - yearPx * 0.12)
        : x;
      haloText(ctx, dateLabel, dx, inline ? yearBase : yearBase + datePx * 1.45, {
        font: dateFont, fill: text, halo: haloCol,
        haloWidth: design.nameHalo > 0 ? Math.max(1.5, datePx * 0.22) : 0, align,
      });
    }
    if (design.showCounters) {
      const cy = yearBase + (showDate && !inline ? datePx * 1.45 : 0) + counterPx * 1.5;
      haloText(ctx, counterStr, x, cy, {
        font: counterFont, fill: textSub, halo: haloCol,
        haloWidth: design.nameHalo > 0 ? 2 : 0, align,
      });
    }
  }

  // ---- 8b. Caption (bottom-left by default, big bold text with a soft halo) ----
  const customCaption = fb ? (state.captions?.[fb.date]?.trim() ?? '') : '';
  const noteFallback = fb && design.noteStyle !== 'card'
    ? fb.events.filter((e) => e.kind === 'note' && e.id !== 'ev_today_overview').map((e) => e.title.trim()).filter(Boolean).join(' · ')
    : '';
  const captionText = customCaption || noteFallback;
  const focusAlpha = Math.max(0, Math.min(1, o.focusAlpha));
  if (design.showCaption && captionText && focusAlpha > 0.01) {
    const capPx = Math.max(9, Math.round(HU * 0.043 * clampNum(design.captionScale, 0.3, 2.5)));
    const lineH = Math.round(capPx * 1.24);
    const capFont = fontOf(design, 800, capPx);
    ctx.font = capFont;
    const rawCaption = design.captionUppercase ? captionText.toUpperCase() : captionText;
    const maxTextW = Math.max(140, w * clampNum(design.captionWidth, 0.2, 1));
    const lines = wrapTextLines(ctx, rawCaption, maxTextW, 3);
    const blockW = Math.max(...lines.map((ln) => ctx.measureText(ln).width), 10);
    const rect = reserve(design.captionAnchor, blockW, lines.length * lineH);
    const left = design.captionAnchor.endsWith('left');
    lines.forEach((ln, i) => {
      haloText(ctx, ln, left ? rect.x : rect.x + rect.w, rect.y + i * lineH + lineH * 0.78, {
        font: capFont,
        fill: text,
        halo: haloCol,
        haloWidth: design.nameHalo > 0 ? Math.max(2, capPx * 0.15) : 0,
        align: left ? 'left' : 'right',
        alpha: focusAlpha,
      });
    });
  }

  /**
   * Travel of one line's own stripe on this beat, 0..1 (1 = not being built right now). The legend
   * row of a line that opens on this beat slides in with this travel, and so does the badge that
   * names the line on a rolling-stock card — a badge never lands before its line is on the map.
   */
  const stageTravelled = growth ? (o.growthDistance ?? actionProgress * growth.length) : 0;
  const legendTravelOf = (lineId: string): number => {
    if (actionTs === null) return 1;
    const win = growth?.windows.get(lineId);
    const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
    if (win) return clamp01(windowsTravel(win, stageTravelled));
    if (growth && growth.length > 0) return clamp01(stageTravelled / growth.length);
    return clamp01(o.eventProgress ?? o.actionProgress);
  };
  /** Lines the legend lists right now, and the lines it listed before this beat. */
  const legendLiveIds = legendRows.filter((row) => !row.lineClosed).map((row) => row.line.id);
  const legendBeforeIds = actionTs !== null
    ? Object.values(state.lines).map((line) => line.id).filter((id) => legendLineIds(state, actionTs - 1).has(id))
    : legendLiveIds.slice();

  // ---- 8c. Line legend (plain / card / discs) ----
  // A line that is closed as a whole leaves the legend on its closing beat (its grey trace stays
  // on the map) and comes back when it reopens; both moves are animated below.
  const liveRows = legendRows.filter((row) => !row.lineClosed);
  if (o.showLegend && liveRows.length) {
    const scale = clampNum(design.legendScale, 0.4, 2.5);
    const titlePx = Math.max(8, Math.round(HU * 0.0175 * scale));
    const namePx = Math.max(8, Math.round(HU * 0.0185 * scale));
    const rowH = Math.max(11, Math.round(namePx * 1.62));
    const style = design.legendStyle;
    const discR = style === 'discs'
      ? Math.max(3, Math.min(rowH * 0.46, HU * 0.0118 * scale))
      : Math.max(3, Math.min(rowH * 0.44, HU * 0.0082 * scale));
    const entries = liveRows.map((row) => {
      const id = lineIdentityAt(row.line, simT);
      return {
        label: row.lineClosed ? CLOSED_GREY : row.line.bg,
        fg: row.line.fg,
        name: id.displayName,
        badge: id.label,
        closed: row.lineClosed,
        counts: row.lineClosed ? 'closed' : `${row.openCount} st.`,
      };
    });
    // ---- Rows that appear or close travel exactly one row, out of / into the row above ----
    // A line that opens on this beat drives its row out from under its upper neighbour, and a
    // line that closes backs it up under that neighbour again; rows further down move with it.
    const nowIds = liveRows.map((row) => row.line.id);
    const nowSet = new Set(nowIds);
    const beforeIds = legendBeforeIds;
    const beforeSet = new Set(beforeIds);
    const appearIds = actionTs !== null ? nowIds.filter((id) => !beforeSet.has(id)) : [];
    const vanishIds = actionTs !== null ? beforeIds.filter((id) => !nowSet.has(id)) : [];
    type LegendEntry = (typeof entries)[number];
    const drawRows: { entry: LegendEntry; slot: number; motion: LegendRowMotion }[] = [];
    const motionOf = (lineId: string, slot: number, vanishing: boolean): LegendRowMotion => {
      const travel = easeOutCubic(legendTravelOf(lineId));
      if (vanishing) return { offsetRows: -travel, covered: true };
      if (appearIds.includes(lineId)) return { offsetRows: -(1 - travel), covered: true };
      let rows = 0;
      appearIds.forEach((id) => { if (nowIds.indexOf(id) < slot) rows -= 1 - easeOutCubic(legendTravelOf(id)); });
      // A row that leaves gives its slot to the next line, so everything from that slot down
      // starts one row lower and rises into place.
      vanishIds.forEach((id) => { if (beforeIds.indexOf(id) <= slot) rows += 1 - easeOutCubic(legendTravelOf(id)); });
      return { offsetRows: rows, covered: false };
    };
    entries.forEach((entry, i) => {
      drawRows.push({ entry, slot: i, motion: motionOf(nowIds[i], i, false) });
    });
    vanishIds.forEach((id) => {
      const base = state.lines[id];
      if (!base) return;
      const ident = lineIdentityAt(base, simT);
      drawRows.push({
        slot: beforeIds.indexOf(id),
        motion: motionOf(id, beforeIds.indexOf(id), true),
        entry: {
          label: CLOSED_GREY, fg: base.fg, name: ident.displayName, badge: ident.label,
          closed: true, counts: 'closed',
        },
      });
    });
    // Bottom-up, so an upper row always paints over the one sliding out from under it.
    drawRows.sort((a, b) => b.slot - a.slot);
    const titleText = design.legendTitle.trim();
    const pad = Math.round(namePx * 0.75);
    const itemGap = Math.round(namePx * 0.55);
    const discCol = Math.round(discR * 2 + itemGap);
    ctx.font = fontOf(design, 700, namePx);
    // 6% slack absorbs differences between measureText and fillText across font fallbacks.
    const nameW = Math.max(...entries.map((e) => ctx.measureText(e.name).width), 20) * 1.06 + 2;
    ctx.font = fontOf(design, 600, Math.max(7, Math.round(namePx * 0.78)));
    const countW = design.legendCounts && style !== 'discs'
      ? Math.max(...entries.map((e) => ctx.measureText(e.counts).width)) + itemGap
      : 0;
    const titleH = titleText && style !== 'discs' ? Math.round(titlePx * 1.9) : 0;
    const cardPad = style === 'card' ? pad : 0;
    const availH = Math.max(60, h - padOuter * 2);
    let cols = 1;
    let perCol = entries.length;
    for (let c = 1; c <= 4; c++) {
      perCol = Math.ceil(entries.length / c);
      if (perCol * rowH + titleH + cardPad * 2 <= availH) { cols = c; break; }
      if (c === 4) cols = 4;
    }
    perCol = Math.ceil(entries.length / cols);
    let itemW = style === 'discs' ? Math.round(discR * 2.2) : discCol + nameW + countW;
    let nameColW = nameW;
    // Long network names must not push the legend off the frame.
    const maxLegendW = Math.max(80, w - padOuter * 2);
    let width = cols * itemW + (cols - 1) * itemGap + cardPad * 2;
    if (width > maxLegendW && style !== 'discs') {
      const allowedItemW = Math.max(36, (maxLegendW - cardPad * 2 - (cols - 1) * itemGap) / cols);
      nameColW = Math.max(20, allowedItemW - discCol - countW);
      itemW = discCol + nameColW + countW;
      width = cols * itemW + (cols - 1) * itemGap + cardPad * 2;
    }
    // The card changes height in step with the row sliding in or out, so the box never jumps a
    // whole row at the moment the list changes.
    const rowsBefore = beforeIds.length ? Math.ceil(beforeIds.length / cols) : perCol;
    const transitionTravel = !appearIds.length && !vanishIds.length ? 1
      : Math.max(1e-6, ...[...appearIds, ...vanishIds].map((id) => easeOutCubic(legendTravelOf(id))));
    const height = titleH + (rowsBefore + (perCol - rowsBefore) * transitionTravel) * rowH + cardPad * 2;
    const rect = reserve(design.legendAnchor, width, height);
    const drawCard = style === 'card';
    const haloW = design.nameHalo > 0 ? Math.max(1.5, namePx * 0.26) : 0;
    if (drawCard) {
      roundRect(ctx, rect.x, rect.y, rect.w, rect.h, Math.round(HU * 0.007));
      ctx.fillStyle = dark ? 'rgba(22, 25, 30, 0.86)' : 'rgba(255, 255, 255, 0.9)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.08)';
      ctx.stroke();
    }
    if (titleH) {
      haloText(ctx, titleText, rect.x + cardPad, rect.y + cardPad + titlePx, {
        font: fontOf(design, 600, titlePx),
        fill: dark ? '#cfd4dc' : '#4b5563',
        halo: haloCol,
        haloWidth: drawCard ? 0 : haloW,
      });
    }
    drawRows.forEach(({ entry, slot, motion }) => {
      const col = Math.floor(slot / perCol);
      const row = slot - col * perCol;
      const cx = rect.x + cardPad + col * (itemW + itemGap);
      const rowTop = rect.y + cardPad + titleH + row * rowH;
      const cy = rowTop + rowH / 2 + motion.offsetRows * rowH;
      ctx.save();
      if (motion.covered) {
        // Hidden behind the row above until it clears that row's bottom edge.
        ctx.beginPath();
        ctx.rect(rect.x - 6, rowTop, rect.w + 12, rect.y + rect.h + 6 - rowTop);
        ctx.clip();
      }
      ctx.globalAlpha = entry.closed ? 0.6 : 1;
      ctx.beginPath();
      ctx.arc(cx + discR, cy, discR, 0, Math.PI * 2);
      if (!drawCard) {
        ctx.strokeStyle = haloCol;
        ctx.lineWidth = Math.max(1.5, discR * 0.3);
        ctx.stroke();
      }
      ctx.fillStyle = entry.label;
      ctx.fill();
      if (style === 'discs' || discR >= 6) {
        ctx.font = fontOf(design, 800, Math.round(discR * 1.05));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = entry.fg;
        ctx.fillText(entry.badge, cx + discR, cy + 0.5);
      }
      if (style !== 'discs') {
        ctx.font = fontOf(design, 700, namePx);
        haloText(ctx, truncate(ctx, entry.name, nameColW), cx + discCol, cy, {
          font: fontOf(design, 700, namePx),
          fill: entry.closed ? CLOSED_GREY : text,
          halo: haloCol,
          haloWidth: drawCard ? 0 : haloW,
          baseline: 'middle',
        });
        if (countW) {
          haloText(ctx, entry.counts, cx + discCol + nameColW + itemGap, cy, {
            font: fontOf(design, 600, Math.max(7, Math.round(namePx * 0.78))),
            fill: textSub,
            halo: haloCol,
            haloWidth: drawCard ? 0 : Math.max(1, haloW * 0.7),
            baseline: 'middle',
          });
        }
      }
      ctx.restore();
    });
  }

  // ---- 8d. Statistics panel (stations & track length per network / line) ----
  if (design.showStats) {
    const stats: NetworkStats = computeNetworkStats(state, simT, design.statsMode, appearedStations);
    if (stats.rows.length) {
      const scale = clampNum(design.statsScale, 0.4, 2.5);
      const labelPx = Math.max(8, Math.round(HU * 0.0165 * scale));
      const headPx = Math.max(8, Math.round(HU * 0.0142 * scale));
      const rowH = Math.round(labelPx * 1.85);
      const headerH = design.statsShowHeader ? Math.round(headPx * 2.1) : 0;
      const cardPad = Math.round(HU * 0.0105 * scale);
      const colGap = Math.round(HU * 0.012 * scale);
      const imperial = design.statsUnits === 'imperial';
      const lengthLabel = imperial ? 'Length (mi)' : 'Length (km)';
      const toLength = (km: number) => (imperial ? km * 0.621371 : km);
      const numberFont = fontOf(design, 700, labelPx);
      const labelFont = fontOf(design, 600, labelPx);
      ctx.font = labelFont;
      const labelW = Math.min(
        Math.max(...stats.rows.map((r) => ctx.measureText(r.label).width), 24),
        Math.max(48, w * 0.3),
      );
      ctx.font = numberFont;
      const stationW = Math.max(...stats.rows.map((r) => ctx.measureText(String(r.stations)).width), 18);
      const lengthW = Math.max(...stats.rows.map((r) => ctx.measureText(formatKm(toLength(r.km))).width), 26);
      ctx.font = fontOf(design, 600, headPx);
      const headStationsW = ctx.measureText('Stations').width;
      const headLengthW = ctx.measureText(lengthLabel).width;
      const width = cardPad * 2 + labelW + colGap + Math.max(stationW, headStationsW) + colGap + Math.max(lengthW, headLengthW);
      const height = cardPad * 2 + headerH + stats.rows.length * rowH;
      const rect = reserve(design.statsAnchor, width, height);
      roundRect(ctx, rect.x, rect.y, rect.w, rect.h, Math.round(HU * 0.009));
      ctx.fillStyle = dark ? 'rgba(22, 25, 30, 0.9)' : 'rgba(255, 255, 255, 0.94)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.07)';
      ctx.stroke();
      const leftX = rect.x + cardPad;
      const stationsX = leftX + labelW + colGap + Math.max(stationW, headStationsW);
      const lengthX = rect.x + rect.w - cardPad;
      let y = rect.y + cardPad;
      if (design.statsShowHeader) {
        haloText(ctx, 'Stations', stationsX, y + headPx * 1.15, {
          font: fontOf(design, 600, headPx), fill: textSub, halo: haloCol, haloWidth: 0, align: 'right',
        });
        haloText(ctx, lengthLabel, lengthX, y + headPx * 1.15, {
          font: fontOf(design, 600, headPx), fill: textSub, halo: haloCol, haloWidth: 0, align: 'right',
        });
        y += headerH;
      }
      stats.rows.forEach((row, i) => {
        const cy = y + i * rowH + rowH * 0.62;
        haloText(ctx, truncate(ctx, row.label, labelW), leftX, cy, {
          font: labelFont, fill: text, halo: haloCol, haloWidth: 0,
        });
        haloText(ctx, String(row.stations), stationsX, cy, {
          font: numberFont, fill: text, halo: haloCol, haloWidth: 0, align: 'right',
        });
        haloText(ctx, formatKm(toLength(row.km)), lengthX, cy, {
          font: numberFont, fill: text, halo: haloCol, haloWidth: 0, align: 'right',
        });
      });
    }
  }

  // ---- 8e. Minimap inset with the current viewport ----
  if (design.showInset) {
    const iw = Math.round(clampNum(w * clampNum(design.insetWidth, 0.1, 0.45), 100, Math.max(120, w * 0.5)));
    const ih = Math.round(iw * 0.68);
    const rect = reserve(design.insetAnchor, iw, ih);
    const radius = Math.round(Math.min(HU * 0.008, ih * 0.06));
    ctx.save();
    roundRect(ctx, rect.x, rect.y, rect.w, rect.h, radius);
    ctx.fillStyle = dark ? '#14171c' : '#ffffff';
    ctx.fill();
    ctx.lineWidth = Math.max(1, 1.4 * u);
    ctx.strokeStyle = dark ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.16)';
    ctx.stroke();
    ctx.clip();
    const b = boundsOfPoints(allPoints(state));
    const reveal: MiniReveal | null = actionTs !== null && actionProgress < 1
      ? {
        actionTs, travelled: o.growthDistance, progress: actionProgress,
        total: growth?.length ?? 0, windows: growth?.windows ?? new Map(),
      }
      : null;
    const mini = minimapLines(state, simT, reveal);
    if (b) {
      const z = fitZoom(b, iw - 10, ih - 10, 6);
      const mid = boundsCenter(b);
      // The inset shows a real map too, at the single scale of the whole mini view.
      if (o.showMapBg && basemapOf(design.basemap).url) {
        ctx.save();
        ctx.translate(rect.x, rect.y);
        ctx.beginPath();
        ctx.rect(0, 0, rect.w, rect.h);
        ctx.clip();
        ctx.globalAlpha = Math.max(0.25, Math.min(1, design.mapOpacity));
        drawBasemap(ctx, rect.w, rect.h, { lat: mid[0], lng: mid[1], zoom: z }, design, dark, Math.round(z));
        ctx.restore();
        ctx.globalAlpha = 1;
      }
      const pc = projectLL([mid[0], mid[1]], z);
      const toMini = (ll: LatLng) => {
        const p = projectLL(ll, z);
        return { x: rect.x + rect.w / 2 + (p.x - pc.x), y: rect.y + rect.h / 2 + (p.y - pc.y) };
      };
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      mini.forEach(({ color, pts }) => {
        if (pts.length < 2) return;
        ctx.beginPath();
        pts.forEach((ll, i) => {
          const p = toMini(ll);
          if (i) ctx.lineTo(p.x, p.y);
          else ctx.moveTo(p.x, p.y);
        });
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.92;
        ctx.lineWidth = Math.max(1, 1.25 * u);
        ctx.stroke();
      });
      ctx.globalAlpha = 1;
      if (design.insetShowViewport) {
        const vc = projectLL([view.lat, view.lng], z);
        const hw = (w / 2) / Math.pow(2, view.zoom - z);
        const hh = (h / 2) / Math.pow(2, view.zoom - z);
        const cx = rect.x + rect.w / 2 + (vc.x - pc.x);
        const cy = rect.y + rect.h / 2 + (vc.y - pc.y);
        const vw = Math.min(iw * 4, Math.max(6, hw * 2));
        const vh = Math.min(ih * 4, Math.max(6, hh * 2));
        ctx.strokeStyle = dark ? 'rgba(255,255,255,0.92)' : 'rgba(24, 27, 33, 0.85)';
        ctx.lineWidth = Math.max(1, 1.6 * u);
        const x0 = Math.max(rect.x, cx - vw / 2);
        const y0 = Math.max(rect.y, cy - vh / 2);
        const x1 = Math.min(rect.x + rect.w, cx + vw / 2);
        const y1 = Math.min(rect.y + rect.h, cy + vh / 2);
        if (x1 > x0 && y1 > y0) {
          ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
          ctx.fillStyle = dark ? 'rgba(255,255,255,0.10)' : 'rgba(24, 27, 33, 0.08)';
          ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        }
      }
    }
    ctx.restore();
  }

  // ---- 8f. Scale bar ----
  if (design.showScaleBar) {
    const scale = clampNum(design.scaleScale, 0.4, 2.5);
    const imperial = design.scaleUnits === 'imperial';
    const mpp = (156543.03392 * Math.cos((view.lat * Math.PI) / 180)) / Math.pow(2, view.zoom);
    const targetPx = Math.max(40, w * 0.11 * scale);
    const metricSteps = [25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10_000, 20_000, 25_000, 50_000, 100_000, 200_000];
    const imperialSteps = [25, 50, 100, 200, 400, 800, 1609.344, 3218.688, 8046.72, 16_093.44, 32_186.88, 80_467.2, 160_934.4].map((m) => m);
    const steps = imperial ? imperialSteps : metricSteps;
    let dist = steps[0];
    for (const step of steps) {
      if (step / mpp <= targetPx) dist = step;
      else break;
    }
    const barPx = Math.max(28, dist / mpp);
    const labelPx = Math.max(7, Math.round(HU * 0.0145 * scale));
    const fmtDist = (meters: number) => {
      if (imperial) {
        const feet = meters * 3.280839895;
        if (meters >= 1609.344) return `${+(meters / 1609.344).toFixed(1)} mi`;
        return `${Math.round(feet)} ft`;
      }
      return meters >= 1000 ? `${+(meters / 1000).toFixed(meters % 1000 === 0 ? 0 : 1)} km` : `${Math.round(meters)} m`;
    };
    const barH = Math.max(2, Math.round(HU * 0.0032));
    const blockH = Math.round(labelPx * 1.6 + barH + HU * 0.008);
    const rect = reserve(design.scaleAnchor, Math.round(barPx) + 4, blockH);
    const baseY = rect.y + rect.h;
    ctx.save();
    ctx.strokeStyle = dark ? 'rgba(255,255,255,0.92)' : 'rgba(17, 19, 24, 0.85)';
    ctx.lineWidth = barH;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(rect.x, baseY);
    ctx.lineTo(rect.x + barPx, baseY);
    ctx.stroke();
    ctx.lineWidth = Math.max(1, 1.2 * u);
    [0, 0.5, 1].forEach((f) => {
      const x = rect.x + barPx * f;
      ctx.beginPath();
      ctx.moveTo(x, baseY);
      ctx.lineTo(x, baseY - barH * 1.6);
      ctx.stroke();
    });
    const haloW = design.nameHalo > 0 ? Math.max(1.5, labelPx * 0.22) : 0;
    ctx.font = fontOf(design, 700, labelPx);
    const totalLabel = fmtDist(dist);
    const halfLabel = fmtDist(dist / 2);
    const totalW = ctx.measureText(totalLabel).width;
    const halfW = ctx.measureText(halfLabel).width;
    haloText(ctx, totalLabel, rect.x, baseY - barH * 2.2, {
      font: fontOf(design, 700, labelPx), fill: text, halo: haloCol, haloWidth: haloW,
    });
    // The half-distance label is only drawn when it cannot run into the total label.
    if (barPx / 2 - halfW / 2 > totalW + labelPx * 0.6) {
      haloText(ctx, halfLabel, rect.x + barPx / 2, baseY - barH * 2.2, {
        font: fontOf(design, 700, labelPx), fill: text, halo: haloCol, haloWidth: haloW, align: 'center',
      });
    }
    ctx.restore();
  }

  // The basemap credit sits along the bottom edge, so the cards leave that strip alone.
  if (o.showMapBg && design.showAttribution && !o.noCredit) {
    occupied.push({ x: w * 0.22, y: h - Math.max(12, h * 0.026), w: w * 0.56, h: Math.max(12, h * 0.026) });
  }

  // ---- 8g. Working rolling stock: a photo card per model, its name and the lines it runs on ----
  const vehicleEvents = fb ? fb.events.filter((e) => e.kind === 'vehicle' && e.vehicleId) : [];
  const focusedIds = vehicleEvents.map((e) => e.vehicleId).filter((id): id is string => Boolean(id));
  const base: VehicleStyle = design.vehicle ?? DEFAULT_VEHICLE_STYLE;
  /**
   * The cards stay on the frame: a model that took the stage on an earlier date is still printed
   * until its withdrawal date, and a model without one stays for the rest of the film. When the
   * film flies past that date the card fades out over the flight instead of just disappearing.
   */
  const flight = o.flight ?? null;
  const handed = new Map<string, number>();
  const stock = state.vehicles ? Object.values(state.vehicles) : [];
  const onFrame = stock.filter((v) => {
    if (!vehicleArrived(v, simT)) return false;
    const fade = vehicleRetireFade(v, simT, flight);
    handed.set(v.id, fade);
    return fade > 0.002;
  });
  // A line that is not in the legend right now has no badge on any card (see `lineBadgeAlpha`).
  const legendLiveSet = new Set(legendLiveIds);
  const legendBeforeSet = new Set(legendBeforeIds);
  const cards = [
    // The date that is playing comes first, the rest of the running stock follows, newest first.
    ...focusedIds.map((id) => state.vehicles?.[id]).filter((v): v is Vehicle => Boolean(v)),
    ...onFrame
      .filter((v) => !focusedIds.includes(v.id))
      .sort((a, b) => (parseDate(b.date) ?? 0) - (parseDate(a.date) ?? 0)),
  ]
    .filter((v, i, all) => all.findIndex((x) => x.id === v.id) === i)
    .slice(0, Math.max(1, Math.min(6, Math.round(base.maxCards))));
  /** How far a card has gone: 0 = steady, 1 = gone. Only the withdrawal fades a card. */
  const goneOf = (v: Vehicle) => 1 - (handed.get(v.id) ?? 1);
  // A full-screen note takes the frame over: the cards fade out with it instead of blinking away.
  // (Only a note counts — the beat's own focus fade must never dim cards that are already up.)
  const cardNoteFade = noteOnStage ? 1 - clampNum(noteAlpha, 0, 1) : 1;
  if (cards.length && cardNoteFade > 0.004) {
    const px1080 = (v: number) => (v * h) / 1080;
    const size = clampNum(base.size ?? 1, 0.5, 1.6);
    const gapPx = px1080(CARD_GAP * size);
    // The chosen corner is where the cards go: they shrink inside it to keep clear of the year,
    // the legend and the rest, and only a corner with no room left at all hands them to another.
    const spot = placeCardStack({
      frameW: w, frameH: h, pad: padOuter,
      width: cardWidthFor(w, size),
      aspect: CARD_ASPECT, gap: gapPx, count: cards.length,
      anchor: base.anchor, blocked: occupied,
    });
    const cardW = spot.cardW;
    const photoH = spot.cardH;
    const step = photoH + gapPx;
    // The stack the cards will sit in once the withdrawn ones are gone: the rest glide there
    // while the departing card fades, so nothing jumps when it finally goes.
    const staying = cards.filter((v) => goneOf(v) <= 0.002);
    const departing = cards.length - staying.length;
    const spotAfter = departing
      ? placeCardStack({
        frameW: w, frameH: h, pad: padOuter,
        width: cardWidthFor(w, size),
        aspect: CARD_ASPECT, gap: gapPx, count: staying.length,
        anchor: base.anchor, blocked: occupied,
      })
      : spot;
    const glide = departing ? Math.max(...cards.map((v) => goneOf(v))) : 0;
    /** Where card `i` of a stack sits, in frame pixels. */
    const slot = (layout: typeof spot, i: number) => ({
      x: layout.anchor.endsWith('left') ? layout.x : Math.round(layout.x + layout.w - cardW),
      y: layout.anchor.startsWith('bottom')
        ? Math.round(layout.y + layout.h - photoH - i * step)
        : Math.round(layout.y + i * step),
    });
    const left = spot.anchor.endsWith('left');
    const up = spot.anchor.startsWith('bottom');
    // Only the date that owns a card plays its entrance; on every other frame the card simply is
    // there — a card that took the stage earlier never blinks out when a new date starts.
    const own = focusedIds.length > 0;
    const progress = own ? clampNum(o.actionProgress ?? 1, 0, 1) : 1;
    const enter = easeOutCubic(progress);
    const arriving = own ? cards.filter((v) => focusedIds.includes(v.id)).length : 0;
    cards.forEach((vehicle, index) => {
      const style = resolveVehicleStyle(base, vehicle.style);
      const appears = own && focusedIds.includes(vehicle.id);
      const gone = goneOf(vehicle);
      // Fade in only the cards of this date; the ones already up keep their edge.
      const alpha = cardAlpha(appears, progress, cardNoteFade) * (1 - gone);
      const from = slot(spot, index);
      const to = departing && gone <= 0.002 ? slot(spotAfter, staying.indexOf(vehicle)) : from;
      let x = Math.round(from.x + (to.x - from.x) * glide);
      let y = Math.round(from.y + (to.y - from.y) * glide);
      const slide = appears ? (1 - enter) * step * style.entrance * 2.5 : 0;
      // The stack makes room: the cards that were already up glide from their old slots into the
      // new ones while the arrivals slide in, so nothing jumps when a date brings another model.
      const makeRoom = !appears && own ? (1 - enter) * step * arriving : 0;
      x += left ? -slide : slide;
      y += up ? slide : -slide;
      y += up ? makeRoom : -makeRoom;
      // The card being withdrawn drifts away from its corner while it fades out.
      const leave = gone * step * 0.55;
      const drawX = x + (left ? -leave : leave);
      const drawY = y + (up ? -leave : leave);
      const radius = px1080(CARD_RADIUS * size);
      const lineOf = (id: string) => state.lines[id];
      const accent = vehicle.lineIds.map(lineOf).find(Boolean)?.bg ?? (dark ? '#3b4654' : '#54606e');

      ctx.save();
      ctx.globalAlpha = alpha;

      // The plate: the photo sits on it, and it stays as the card's own backdrop while the
      // picture is still being decoded.
      ctx.beginPath();
      roundRect(ctx, drawX, drawY, cardW, photoH, radius);
      const plate = ctx.createLinearGradient(drawX, drawY, drawX, drawY + photoH);
      plate.addColorStop(0, accent);
      plate.addColorStop(1, dark ? '#12161b' : '#2b323a');
      if (style.shadow > 0.01) {
        ctx.shadowColor = `rgba(0,0,0,${0.5 * style.shadow})`;
        ctx.shadowBlur = px1080(10 + 22 * style.shadow);
        ctx.shadowOffsetY = px1080(3 * style.shadow);
      }
      ctx.fillStyle = plate;
      ctx.fill();
      ctx.shadowColor = 'transparent';

      // The photo is clipped to the card, cropped to fill it (never stretched).
      ctx.save();
      ctx.beginPath();
      roundRect(ctx, drawX, drawY, cardW, photoH, radius);
      ctx.clip();
      const photo = cachedImage(vehicle.photo ?? '');
      if (photo && photo.width > 0 && photo.height > 0) {
        const scale = Math.max(cardW / photo.width, photoH / photo.height);
        const dw = photo.width * scale;
        const dh = photo.height * scale;
        ctx.drawImage(photo, drawX + (cardW - dw) / 2, drawY + (photoH - dh) / 2, dw, dh);
      }

      // Scrim under the text, so the name reads on any photo.
      if (style.scrim > 0.01) {
        const scrim = ctx.createLinearGradient(drawX, drawY + photoH * 0.35, drawX, drawY + photoH);
        scrim.addColorStop(0, 'rgba(6,8,11,0)');
        scrim.addColorStop(1, `rgba(6,8,11,${Math.min(1, style.scrim)})`);
        ctx.fillStyle = scrim;
        ctx.fillRect(drawX, drawY, cardW, photoH);
      }

      // The model name, bottom-left, one or two lines.
      const namePx = Math.max(9, cardW * 0.155 * style.nameScale);
      const nameFont = fontOf(design, 800, namePx);
      ctx.font = nameFont;
      const rawName = style.nameUppercase ? vehicle.name.toUpperCase() : vehicle.name;
      const nameLines = wrapTextLines(ctx, rawName || '—', cardW * 0.86, 2);
      // Small lines under the name: the years in service the card knows from its two dates,
      // then the free-form second line ("депо 1"). Both are switched by the same design toggle.
      const smallLines = style.showDetail
        ? [servicePeriodText(vehicle), (vehicle.detail ?? '').trim()].filter(Boolean)
        : [];
      const detailPx = Math.max(7, namePx * 0.42 * style.detailScale);
      const lineH = namePx * 1.06;
      const nameY = drawY + photoH - Math.round(cardW * 0.07) - smallLines.length * detailPx * 1.5;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      nameLines.forEach((line, i) => {
        ctx.fillStyle = style.nameColor;
        ctx.fillText(line, drawX + cardW * 0.07, nameY - (nameLines.length - 1 - i) * lineH);
      });
      if (smallLines.length) {
        ctx.font = fontOf(design, 600, detailPx);
        ctx.fillStyle = style.detailColor;
        smallLines.forEach((line, i) => {
          ctx.fillText(line, drawX + cardW * 0.07, nameY + detailPx * 1.35 * (i + 1));
        });
      }

      // The badges of the lines the vehicle works on, in the top-right corner.
      if (style.badges !== 'none' && vehicle.lineIds.length) {
        const badgePx = Math.max(8, cardW * 0.085 * style.badgeScale);
        const padX = badgePx * 0.34;
        const padY = badgePx * 0.22;
        const bh = badgePx + padY * 2;
        let bx = drawX + cardW - Math.round(cardW * 0.06);
        const by = drawY + Math.round(cardW * 0.06);
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        // A line that has not opened yet is not on the map and not in the legend, so its badge waits
        // for it and arrives with the growth of its own stripe (`legendTravelOf`).
        const liveIds = legendLiveSet;
        for (const lineId of [...vehicle.lineIds].reverse()) {
          const line = state.lines[lineId];
          if (!line) continue;
          const badgeAlpha = lineBadgeAlpha(
            liveIds.has(lineId), legendBeforeSet.has(lineId), easeOutCubic(legendTravelOf(lineId)),
          );
          if (badgeAlpha <= 0.01) continue;
          // The badge is already the one the line opens with, even on the day it opens.
          const wear = lineBadgeAt(line, state, simT);
          const label = wear.label;
          ctx.font = fontOf(design, 800, badgePx);
          const bw = Math.max(bh, ctx.measureText(label).width + padX * 2);
          bx -= bw;
          ctx.save();
          ctx.globalAlpha *= badgeAlpha;
          ctx.beginPath();
          roundRect(ctx, bx, by, bw, bh, bh / 2);
          if (style.badges === 'filled') {
            ctx.fillStyle = wear.bg;
            ctx.fill();
            ctx.fillStyle = wear.fg;
            ctx.fillText(label, bx + bw / 2, by + bh / 2 + badgePx * 0.04);
          } else {
            ctx.strokeStyle = wear.bg;
            ctx.lineWidth = Math.max(1.2, badgePx * 0.12);
            ctx.stroke();
            ctx.fillStyle = wear.bg;
            ctx.fillText(label, bx + bw / 2, by + bh / 2 + badgePx * 0.04);
          }
          ctx.restore();
          bx -= padX * 0.6;
        }
      }
      ctx.restore();
      ctx.restore();
    });
  }

  // ---- 8h. The note text itself, on top of the dimmed map and the interface ----
  if (noteLayout) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = noteAlpha;
    ctx.font = fontOf(design, 800, noteLayout.textPx);
    ctx.fillStyle = '#ffffff';
    noteLayout.lines.forEach((line, i) => {
      ctx.fillText(line, w / 2, noteLayout.baseY + i * noteLayout.lineH);
    });
    ctx.restore();
  }

  if (o.showMapBg && design.showAttribution && !o.noCredit) drawBasemapCredit(ctx, w, h, design, dark);
}
