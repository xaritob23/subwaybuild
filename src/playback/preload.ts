import { basemapOf } from '../mapTiles';
import type { DesignSettings } from '../types';
import { evaluateTimeline, type BuiltTimeline } from './timeline';
import { planTileRefs, preloadTiles, type PreloadHooks, type PreloadProgress, type TileRef } from './tiles';

/**
 * Preloading limited to the tiles that actually appear in the video.
 *
 * The camera path is sampled over the time window that is about to be rendered and the
 * per-frame tile lists are merged into one set. Because every frame contributes only the
 * tiles inside the frame, a whole-city, max-detail map would still be a few hundred tiles —
 * never the entire map at that zoom.
 */

/** Safety cap: a single preload pass never exceeds this many tiles. */
export const MAX_PLAN_TILES = 1200;

export interface MapSize { w: number; h: number }

/**
 * Tile zoom for a preload pass: one number, or a function of the clip time — the animation
 * keeps one zoom per stage (`stageTileZooms`), so a window can span two detail levels.
 */
export type TileZoomSource = number | null | undefined | ((tMs: number) => number | null);

const zoomOf = (src: TileZoomSource, tMs: number): number | null =>
  (typeof src === 'function' ? src(tMs) : src ?? null);

export function planWindowTiles(
  timeline: BuiltTimeline,
  size: MapSize,
  design: DesignSettings,
  fromMs: number,
  toMs: number,
  stepMs = 220,
  tileZoom?: TileZoomSource,
): TileRef[] {
  const provider = basemapOf(design.basemap);
  if (!provider.url || size.w < 2 || size.h < 2) return [];
  const step = Math.max(60, stepMs);
  const last = Math.max(fromMs, Math.min(toMs, timeline.totalDurationMs || toMs));
  const out: TileRef[] = [];
  const seen = new Set<string>();
  for (let u = Math.max(0, fromMs); u <= last; u += step) {
    const sample = evaluateTimeline(timeline, u, size.w, size.h);
    for (const ref of planTileRefs(provider, sample.view, size.w, size.h, design.mapDetail, zoomOf(tileZoom, u))) {
      const id = `${ref.layer}/${ref.z}/${ref.x}/${ref.y}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(ref);
      if (out.length >= MAX_PLAN_TILES) return out;
    }
  }
  return out;
}

/** Download exactly the tiles of an upcoming window (used before recording and for PNG). */
export async function preloadWindow(
  timeline: BuiltTimeline,
  size: MapSize,
  design: DesignSettings,
  fromMs: number,
  toMs: number,
  hooks: PreloadHooks & { stepMs?: number; tileZoom?: TileZoomSource } = {},
): Promise<PreloadProgress> {
  const tiles = planWindowTiles(timeline, size, design, fromMs, toMs, hooks.stepMs, hooks.tileZoom);
  if (!tiles.length) return { total: 0, loaded: 0, failed: 0 };
  return preloadTiles(basemapOf(design.basemap), tiles, hooks);
}
