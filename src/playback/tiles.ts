import { projectLL } from '../geo';
import { labelTileUrl, noteBasemapTile, tileUrl, type BasemapProvider } from '../mapTiles';
import type { MapDetail } from '../types';
import { evaluateTimeline, type BuiltTimeline, type View } from './timeline';

/**
 * Basemap tile pipeline shared by the preview, the PNG snapshot and the video export.
 *
 * Two ideas live here:
 *  1. `tilePlan()` picks the most detailed zoom the tile budget allows, so the exported
 *     video never shows upscaled (blurry) tiles — but it is still a *per frame* number.
 *  2. `planTileRefs()` / `preloadTiles()` fetch exactly the tiles that enter that frame
 *     and nothing else. The whole map is never downloaded.
 */

export type TileLayerName = 'base' | 'labels';

export interface TileRef {
  layer: TileLayerName;
  z: number;
  x: number;
  y: number;
}

/** Tiles per layer in a single frame. Keeps memory and network use bounded at 4K. */
export const TILE_BUDGET = 192;
/** Concurrent decoded-image cache entries (~256 KB each) shared by every tile request. */
const TILE_CACHE_LIMIT = 640;
/** Tiles the renderer may have in flight at once. */
const MAX_TILE_LOADS = 16;
/** Concurrent requests issued by the preloader. */
const PRELOAD_CONCURRENCY = 6;

type TileEntry = HTMLImageElement | 'loading' | number;

/**
 * `instanceof HTMLImageElement` is not available outside of a browser (headless renders,
 * unit tests), and a decoded tile is simply "the entry that is neither a timestamp nor
 * the loading marker".
 */
const isDecodedTile = (entry: TileEntry | undefined): entry is HTMLImageElement =>
  entry !== undefined && entry !== 'loading' && typeof entry !== 'number';
const tileCache = new Map<string, TileEntry>();
let loadingTiles = 0;

export const tileKey = (providerId: string, layer: TileLayerName, retina: boolean, z: number, x: number, y: number) =>
  `${providerId}${layer}${retina ? '@2x' : ''}/${z}/${x}/${y}`;

function remember(key: string, entry: TileEntry) {
  tileCache.delete(key);
  tileCache.set(key, entry);
  for (const [oldest, tile] of tileCache) {
    if (tileCache.size <= TILE_CACHE_LIMIT) break;
    if (tile !== 'loading') tileCache.delete(oldest);
  }
}

function urlOf(provider: BasemapProvider, layer: TileLayerName, retina: boolean, z: number, x: number, y: number) {
  return layer === 'labels' ? labelTileUrl(provider, z, x, y, retina) : tileUrl(provider, z, x, y, retina);
}

/** A decoded tile already in memory (or null). Used for the parent-tile fallback. */
export function cachedTile(
  provider: BasemapProvider, layer: TileLayerName, retina: boolean, z: number, x: number, y: number,
): HTMLImageElement | null {
  const entry = tileCache.get(tileKey(provider.id, layer, retina, z, x, y));
  return isDecodedTile(entry) ? entry : null;
}

/** True while a tile is still on its way (loading or not requested yet) — the frame must retry. */
export function tileWaiting(
  provider: BasemapProvider, layer: TileLayerName, retina: boolean, z: number, x: number, y: number,
): boolean {
  const entry = tileCache.get(tileKey(provider.id, layer, retina, z, x, y));
  return entry === undefined || entry === 'loading';
}

/** Request a tile for drawing. Returns it when it is already decoded, otherwise starts a load. */
export function requestTile(
  provider: BasemapProvider, layer: TileLayerName, retina: boolean, z: number, x: number, y: number,
): HTMLImageElement | null {
  const key = tileKey(provider.id, layer, retina, z, x, y);
  const cached = tileCache.get(key);
  if (isDecodedTile(cached)) {
    // Touch the entry so the LRU keeps tiles that are still on screen.
    tileCache.delete(key);
    tileCache.set(key, cached);
    return cached;
  }
  if (cached === 'loading' || (typeof cached === 'number' && cached > performance.now())) return null;
  if (loadingTiles >= MAX_TILE_LOADS) return null;
  const url = urlOf(provider, layer, retina, z, x, y);
  if (!url) return null;
  tileCache.set(key, 'loading');
  loadingTiles++;
  const img = new Image();
  // CORS is required: a tainted canvas cannot be recorded into a video.
  img.crossOrigin = 'anonymous';
  img.decoding = 'async';
  img.onload = () => {
    loadingTiles--;
    remember(key, img);
    noteBasemapTile(provider.id, true);
  };
  img.onerror = () => {
    loadingTiles--;
    remember(key, performance.now() + 60_000);
    noteBasemapTile(provider.id, false);
  };
  img.src = url;
  return null;
}

/* ---------------------------------- frame plan ---------------------------------- */

export interface TileFramePlan {
  provider: BasemapProvider;
  /** Tile zoom actually drawn. */
  z: number;
  /** Screen size of one tile, in px. */
  tilePx: number;
  originX: number;
  originY: number;
  /** Tile columns/rows covered by the frame (x may run past the world edge; it wraps). */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** Distinct tiles per layer. */
  count: number;
  /** The requested detail zoom was lowered to stay inside the tile budget. */
  reduced: boolean;
  layers: TileLayerName[];
}

/**
 * Geometry of one frame at a *fixed* tile zoom: where the tiles sit and which columns/rows
 * are covered. Exported so the renderer can paint a padded cache area at the zoom that the
 * frame plan chose.
 */
export function tileFrame(view: View, w: number, h: number, z: number) {
  const n = Math.pow(2, z);
  const scale = Math.pow(2, view.zoom - z);
  const tilePx = 256 * scale;
  const center = projectLL([view.lat, view.lng], z);
  const originX = center.x * scale - w / 2;
  const originY = center.y * scale - h / 2;
  const x0 = Math.floor(originX / tilePx);
  const x1 = Math.floor((originX + w) / tilePx);
  const y0 = Math.max(0, Math.floor(originY / tilePx));
  const y1 = Math.min(n - 1, Math.floor((originY + h) / tilePx));
  const count = Math.max(0, x1 - x0 + 1) * Math.max(0, y1 - y0 + 1);
  return { z, tilePx, originX, originY, x0, x1, y0, y1, count };
}

/**
 * Most detailed tile zoom that keeps the frame inside the tile budget.
 * `max` only stops early when a frame would otherwise need thousands of tiles.
 */
export function tilePlan(
  provider: BasemapProvider, view: View, w: number, h: number, detail: MapDetail = 'max',
  fixedZoom?: number | null,
): TileFramePlan {
  // One zoom for the whole clip: the base map never rescales while the camera moves.
  if (fixedZoom !== undefined && fixedZoom !== null && Number.isFinite(fixedZoom)) {
    const z = Math.max(1, Math.min(provider.maxZoom, Math.round(fixedZoom)));
    return {
      provider, ...tileFrame(view, w, h, z), reduced: false,
      layers: provider.labelUrl ? ['base', 'labels'] : ['base'],
    };
  }
  const camZ = Math.max(1, Math.min(provider.maxZoom, view.zoom));
  const nativeZ = Math.max(1, Math.min(provider.maxZoom, Math.round(camZ)));
  const wanted = detail === 'max' ? provider.maxZoom : detail === 'sharp' ? camZ + 1 : nativeZ;
  const targetZ = Math.max(1, Math.min(provider.maxZoom, Math.round(wanted)));
  let z = targetZ;
  let range = tileFrame(view, w, h, z);
  let reduced = z < targetZ;
  while (range.count > TILE_BUDGET && z > nativeZ) {
    z -= 1;
    range = tileFrame(view, w, h, z);
    reduced = true;
  }
  return { provider, ...range, reduced, layers: provider.labelUrl ? ['base', 'labels'] : ['base'] };
}

/** Every tile that this frame draws, both layers, wrapped x. Deduplicated. */
export function planTileRefs(
  provider: BasemapProvider, view: View, w: number, h: number, detail: MapDetail = 'max',
  fixedZoom?: number | null,
): TileRef[] {
  const plan = tilePlan(provider, view, w, h, detail, fixedZoom);
  const n = Math.pow(2, plan.z);
  const out: TileRef[] = [];
  const seen = new Set<string>();
  plan.layers.forEach((layer) => {
    for (let tx = plan.x0; tx <= plan.x1; tx++) {
      const x = ((tx % n) + n) % n;
      for (let y = plan.y0; y <= plan.y1; y++) {
        const id = `${layer}/${plan.z}/${x}/${y}`;
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({ layer, z: plan.z, x, y });
      }
    }
  });
  return out;
}

/* ---------------------------------- preloading ---------------------------------- */

export interface PreloadProgress {
  total: number;
  loaded: number;
  failed: number;
}

export interface PreloadHooks {
  onProgress?: (p: PreloadProgress) => void;
  signal?: AbortSignal;
}

function loadTile(provider: BasemapProvider, ref: TileRef): Promise<boolean> {
  const retina = provider.retina;
  const key = tileKey(provider.id, ref.layer, retina, ref.z, ref.x, ref.y);
  const cached = tileCache.get(key);
  if (isDecodedTile(cached)) return Promise.resolve(true);
  // Someone (the renderer or another preload) is already fetching it.
  if (cached === 'loading') return Promise.resolve(true);
  const url = urlOf(provider, ref.layer, retina, ref.z, ref.x, ref.y);
  if (!url) return Promise.resolve(false);
  tileCache.set(key, 'loading');
  return new Promise<boolean>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => {
      remember(key, img);
      noteBasemapTile(provider.id, true);
      resolve(true);
    };
    img.onerror = () => {
      remember(key, performance.now() + 60_000);
      noteBasemapTile(provider.id, false);
      resolve(false);
    };
    img.src = url;
  });
}

/**
 * Download and decode the given tiles (nothing else), with a small concurrency limit.
 * Already cached tiles are skipped, so calling this repeatedly is cheap.
 */
export async function preloadTiles(
  provider: BasemapProvider, refs: TileRef[], hooks: PreloadHooks = {},
): Promise<PreloadProgress> {
  const unique: TileRef[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const id = `${ref.layer}/${ref.z}/${ref.x}/${ref.y}`;
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push(ref);
  }
  const total = unique.length;
  const state: PreloadProgress = { total, loaded: 0, failed: 0 };
  if (!total) return state;

  let next = 0;
  const worker = async () => {
    for (;;) {
      if (hooks.signal?.aborted) return;
      const index = next++;
      if (index >= total) return;
      const ok = await loadTile(provider, unique[index]);
      if (ok) state.loaded++;
      else state.failed++;
      hooks.onProgress?.({ ...state });
    }
  };
  await Promise.all(Array.from({ length: Math.min(PRELOAD_CONCURRENCY, total) }, worker));
  return state;
}

/** Test/debug helper: how many decoded tiles are held right now. */
export function tileCacheSize(): number {
  return tileCache.size;
}

/** A stretch of the clip painted from one tile zoom (`stageTileZooms`). */
export interface TileZoomSpan {
  fromMs: number;
  toMs: number;
  z: number;
}

/**
 * Tile zoom per stage of the animation.
 *
 * One zoom for the whole clip forced a compromise that looked wrong at both ends: it had to
 * fit the widest frame, so close-ups were painted from tiles magnified several times — the
 * basemap turned into a couple of enormous roads and nothing else. One zoom *per step of the
 * animation* fixes that without bringing the popping back: the scale is constant while the
 * camera flies inside a stage, and it only steps at the cut between two events, where the
 * camera is already moving to the next place.
 *
 * The zoom of a stage follows the detail the viewer actually looks at — the camera's own
 * zoom of that event (`follow` while it travels along the track, `view` otherwise) — with a
 * margin from `detail`: `max` = one level sharper, `sharp` = exactly that zoom, `camera` =
 * one level wider. The stage still has to stay paintable, so the tile budget may pull it down;
 * flights between two close events keep the closer of the two zooms, flights to or from the
 * overview use the overview's.
 */
export function stageTileZooms(
  provider: BasemapProvider, tl: BuiltTimeline, w: number, h: number, detail: MapDetail = 'max',
): TileZoomSpan[] {
  const spans: TileZoomSpan[] = [];
  const beats = tl.beats;
  if (!beats.length || w < 2 || h < 2) return spans;
  const cap = TILE_BUDGET * 3;
  const total = Math.max(1, tl.totalDurationMs);
  const viewAt = (u: number): View => evaluateTimeline(tl, Math.max(0, Math.min(total, u)), w, h).view;
  const sampleIn = (from: number, to: number, steps = 8): View[] => {
    const out: View[] = [];
    for (let i = 0; i <= steps; i++) out.push(viewAt(from + ((to - from) * i) / steps));
    return out;
  };
  /** The zoom for one stretch of the clip: `basis` = the zoom of the thing being watched. */
  const zoomFor = (basis: number, views: readonly View[]): number => {
    const lo = views.reduce((a, v) => Math.min(a, v.zoom), Infinity);
    const widest = views.find((v) => v.zoom === lo) ?? views[0];
    const wanted = detail === 'max' ? basis + 1 : detail === 'sharp' ? basis : basis - 1;
    let z = Math.max(1, Math.min(provider.maxZoom, Math.round(wanted)));
    while (z > 1 && tileFrame(widest, w, h, z).count > cap) z -= 1;
    return z;
  };

  // The opening shot frames the whole network.
  const introZ = zoomFor(tl.overview.zoom, [tl.overview, ...sampleIn(0, beats[0].holdStartMs)]);
  const shotZ = beats.map((b) => zoomFor(b.follow ? b.follow.zoom : b.view.zoom, sampleIn(b.holdStartMs, b.holdEndMs)));
  // The closing shot is the overview again.
  const outroZ = zoomFor(tl.overview.zoom, [...sampleIn(beats[beats.length - 1].holdEndMs, total), tl.overview]);

  if (beats[0].holdStartMs > 0) spans.push({ fromMs: 0, toMs: beats[0].holdStartMs, z: introZ });
  for (let i = 0; i < beats.length; i++) {
    const from = Math.max(0, beats[i].holdStartMs);
    const to = Math.min(total, Math.max(from + 1, beats[i].holdEndMs));
    spans.push({ fromMs: from, toMs: to, z: shotZ[i] });
    // The flight to the next event: keep the coarser of the two shots it joins.
    const nextFrom = i + 1 < beats.length ? beats[i + 1].holdStartMs : total;
    if (nextFrom > to) {
      spans.push({ fromMs: to, toMs: nextFrom, z: Math.min(shotZ[i], i + 1 < beats.length ? shotZ[i + 1] : outroZ) });
    }
  }
  return spans;
}

/** The tile zoom of the clip at `tMs` (null = let every frame choose its own detail). */
export function tileZoomAt(spans: readonly TileZoomSpan[] | null | undefined, tMs: number): number | null {
  if (!spans || !spans.length) return null;
  for (const span of spans) if (tMs < span.toMs) return span.z;
  return spans[spans.length - 1].z;
}
