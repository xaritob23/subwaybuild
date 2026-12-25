import { projectLL } from '../geo';
import { labelTileUrl, noteBasemapTile, tileUrl, type BasemapProvider } from '../mapTiles';
import type { MapDetail } from '../types';
import type { View } from './timeline';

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

/**
 * The single tile zoom used by a whole animation.
 *
 * The camera may still fly and zoom, but the tiles keep one scale for the entire clip: the
 * map is drawn as one image of the city that the camera flies over, so tiles never pop or
 * blur-in between zoom levels. The zoom is the sharpest one the animation asks for, lowered
 * only when the widest frame of the clip would need an unreasonable number of tiles.
 */
export function animationTileZoom(
  provider: BasemapProvider, views: readonly View[], w: number, h: number, detail: MapDetail = 'max',
): number | null {
  if (!views.length || w < 2 || h < 2) return null;
  const zooms = views.map((v) => Math.max(1, Math.min(provider.maxZoom, v.zoom)));
  const maxCam = Math.max(...zooms);
  const wanted = detail === 'max' ? provider.maxZoom : detail === 'sharp' ? maxCam + 1 : Math.round(maxCam);
  let z = Math.max(1, Math.min(provider.maxZoom, Math.round(wanted)));
  const widest = views[zooms.indexOf(Math.min(...zooms))];
  // The widest frame of the clip has to stay paintable, and it is the one that decides how
  // far down the zoom may go. Lowering the zoom makes the tiles bigger, so this always ends.
  const cap = TILE_BUDGET * 3;
  while (z > 1 && tileFrame(widest, w, h, z).count > cap) z -= 1;
  return z;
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
