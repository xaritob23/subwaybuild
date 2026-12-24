/**
 * Basemap registry shared by the editor (Leaflet) and the animation renderer (canvas).
 *
 * The default is Esri's Light Gray Canvas — a pale, label-free street basemap that keeps
 * coloured metro lines legible, matches the look of most YouTube metro animations and,
 * unlike CARTO's basemaps, needs no API key (CARTO started returning "API KEY REQUIRED"
 * tiles in 2025).
 *
 * If a tile service starts failing (offline, blocked, retired), the app reports it once and
 * falls back to OpenStreetMap so the animation never ends up without a map.
 */

export type BasemapId =
  | 'esri-light'
  | 'esri-light-labels'
  | 'esri-dark'
  | 'esri-dark-labels'
  | 'osm'
  | 'esri-imagery'
  | 'none';

export interface BasemapProvider {
  id: BasemapId;
  label: string;
  /** Tile URL template of the base layer: {s} subdomain, {z}/{x}/{y}, {r} = '@2x' retina suffix. */
  url: string;
  /** Optional second tile layer with place/street labels drawn on top of the base. */
  labelUrl?: string;
  subdomains: string;
  maxZoom: number;
  attribution: string;
  /** Dark basemap: the animation uses a dark veil / darker UI. */
  dark: boolean;
  /** Tiles ship 512 px images at the same scale as a 256 px tile ({r}). */
  retina: boolean;
  hint: string;
  /** Used by the automatic fallback when this provider cannot be loaded. */
  keyless?: boolean;
}

const OSM_CREDIT = '\u00a9 OpenStreetMap contributors';
const ESRI_GRAY_CREDIT = '\u00a9 Esri, HERE, Garmin, \u00a9 OpenStreetMap contributors';
const ESRI_BASE = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const ESRI_LIGHT = `${ESRI_BASE}/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}`;
const ESRI_LIGHT_REF = `${ESRI_BASE}/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}`;
const ESRI_DARK = `${ESRI_BASE}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`;
const ESRI_DARK_REF = `${ESRI_BASE}/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`;

export const BASEMAPS: Record<BasemapId, BasemapProvider> = {
  'esri-light': {
    id: 'esri-light',
    label: 'Light, no labels',
    url: ESRI_LIGHT,
    subdomains: '',
    maxZoom: 16,
    attribution: ESRI_GRAY_CREDIT,
    dark: false,
    retina: false,
    keyless: true,
    hint: 'Pale streets only, no API key — the classic look of metro-history videos.',
  },
  'esri-light-labels': {
    id: 'esri-light-labels',
    label: 'Light, with labels',
    url: ESRI_LIGHT,
    labelUrl: ESRI_LIGHT_REF,
    subdomains: '',
    maxZoom: 16,
    attribution: ESRI_GRAY_CREDIT,
    dark: false,
    retina: false,
    keyless: true,
    hint: 'Adds street and district names on top of the pale basemap.',
  },
  'esri-dark': {
    id: 'esri-dark',
    label: 'Dark, no labels',
    url: ESRI_DARK,
    subdomains: '',
    maxZoom: 16,
    attribution: ESRI_GRAY_CREDIT,
    dark: true,
    retina: false,
    keyless: true,
    hint: 'Dark slate basemap for a night-style animation.',
  },
  'esri-dark-labels': {
    id: 'esri-dark-labels',
    label: 'Dark, with labels',
    url: ESRI_DARK,
    labelUrl: ESRI_DARK_REF,
    subdomains: '',
    maxZoom: 16,
    attribution: ESRI_GRAY_CREDIT,
    dark: true,
    retina: false,
    keyless: true,
    hint: 'Dark basemap with place and street names.',
  },
  osm: {
    id: 'osm',
    label: 'OpenStreetMap',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    subdomains: '',
    maxZoom: 19,
    attribution: OSM_CREDIT,
    dark: false,
    retina: false,
    keyless: true,
    hint: 'Colourful and busy; details compete with the map. Used automatically if the light basemap is unavailable.',
  },
  'esri-imagery': {
    id: 'esri-imagery',
    label: 'Esri satellite',
    url: `${ESRI_BASE}/World_Imagery/MapServer/tile/{z}/{y}/{x}`,
    subdomains: '',
    maxZoom: 18,
    attribution: '\u00a9 Esri, Maxar, Earthstar Geographics',
    dark: true,
    retina: false,
    keyless: true,
    hint: 'Satellite imagery. Heavy, and lines are harder to read.',
  },
  none: {
    id: 'none',
    label: 'No basemap',
    url: '',
    subdomains: '',
    maxZoom: 19,
    attribution: '',
    dark: false,
    retina: false,
    keyless: true,
    hint: 'Clean schematic background with a subtle grid.',
  },
};

/** Old project files stored CARTO basemaps, which now require an API key. */
const ALIASES: Record<string, BasemapId> = {
  'carto-light': 'esri-light',
  'carto-light-labels': 'esri-light-labels',
  'carto-dark': 'esri-dark',
  'carto-dark-labels': 'esri-dark-labels',
};

export const DEFAULT_BASEMAP_ID: BasemapId = 'esri-light';
/** Basemap used when the chosen one cannot be loaded at all. */
export const FALLBACK_BASEMAP_ID: BasemapId = 'osm';

export const BASEMAP_ORDER: BasemapId[] = [
  'esri-light', 'esri-light-labels', 'esri-dark', 'esri-dark-labels', 'osm', 'esri-imagery', 'none',
];

/** Resolve a stored id (including retired CARTO ids); null when it is unknown. */
export function resolveBasemapId(id: unknown): BasemapId | null {
  if (typeof id !== 'string') return null;
  if ((BASEMAPS as Record<string, BasemapProvider>)[id]) return id as BasemapId;
  return ALIASES[id] ?? null;
}

export function basemapOf(id: unknown): BasemapProvider {
  return BASEMAPS[resolveBasemapId(id) ?? DEFAULT_BASEMAP_ID];
}

// Constants kept for backwards compatibility with older imports.
export const OSM_TILE_ORIGIN = 'https://tile.openstreetmap.org';
export const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';
export const OSM_ATTRIBUTION = OSM_CREDIT;

/** Tile URL for one tile. `retina` doubles the physical resolution of the tile image. */
export function tileUrl(provider: BasemapProvider, z: number, x: number, y: number, retina: boolean): string {
  return fillTemplate(provider.url, provider, z, x, y, retina);
}

/** Tile URL of the optional label layer, or '' when the provider has none. */
export function labelTileUrl(provider: BasemapProvider, z: number, x: number, y: number, retina: boolean): string {
  return provider.labelUrl ? fillTemplate(provider.labelUrl, provider, z, x, y, retina) : '';
}

function fillTemplate(
  template: string, provider: BasemapProvider, z: number, x: number, y: number, retina: boolean,
): string {
  if (!template) return '';
  const subs = provider.subdomains || '';
  const sub = subs ? subs[((x + y) % subs.length + subs.length) % subs.length] : '';
  return template
    .replace('{s}', sub)
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y))
    .replace('{r}', retina && provider.retina ? '@2x' : '');
}

/* ---------------- Availability reporting (automatic fallback) ---------------- */

type BasemapListener = (failedId: BasemapId, fallbackId: BasemapId) => void;
const listeners = new Set<BasemapListener>();
const tileStats = new Map<BasemapId, { ok: number; fail: number; reported: boolean }>();

/**
 * Subscribe to "this basemap cannot be loaded" events. Returns an unsubscribe function.
 * The event fires once per provider per session, after several tiles failed without a single success.
 */
export function onBasemapUnavailable(fn: BasemapListener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Record the outcome of loading one tile of `id`; fires the fallback event when it is hopeless. */
export function noteBasemapTile(id: BasemapId, ok: boolean): void {
  const provider = BASEMAPS[id];
  if (!provider || !provider.url) return;
  const entry = tileStats.get(id) ?? { ok: 0, fail: 0, reported: false };
  if (ok) entry.ok += 1;
  else entry.fail += 1;
  tileStats.set(id, entry);
  if (entry.reported || entry.ok > 0) return;
  if (entry.fail < (provider.url.includes('{s}') ? 10 : 6)) return;
  entry.reported = true;
  const fallback = FALLBACK_BASEMAP_ID === id ? 'none' : FALLBACK_BASEMAP_ID;
  listeners.forEach((fn) => {
    try { fn(id, fallback); } catch { /* a broken listener must not break rendering */ }
  });
}

/** Forget the counters (used when the user picks a basemap manually). */
export function resetBasemapAvailability(): void {
  tileStats.clear();
}
