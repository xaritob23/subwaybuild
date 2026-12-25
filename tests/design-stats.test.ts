import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppState, Line, Station } from '../src/types';
import { DEFAULT_DESIGN_SETTINGS, DEFAULT_PLAYER_SETTINGS } from '../src/types';
import { parseDate } from '../src/geo';
import { computeNetworkStats, haversineKm } from '../src/playback/stats';
import { buildTimeline } from '../src/playback/timeline';
import { videoFrameSize, VIDEO_QUALITY_HEIGHTS } from '../src/playback/video';
import {
  basemapOf, noteBasemapTile as utilNoteFallback, onBasemapUnavailable, resetBasemapAvailability,
  resolveBasemapId, tileUrl,
} from '../src/mapTiles';
import { planTileRefs, TILE_BUDGET, tilePlan } from '../src/playback/tiles';

const st = (id: string, lat: number, lng: number, openDate: string): Station => ({ id, name: id, latlng: [lat, lng], openDate });
const node = (id: string) => ({ type: 'station' as const, id });
const line = (id: string, title: string, network: string, ids: string[], bg: string): Line => ({
  id, label: id, title, network, bg, fg: '#ffffff', openDate: '1950-01-01',
  circular: false, smooth: false, nodes: ids.map(node),
});

const state: AppState = {
  stations: {
    A: st('A', 55.7000, 37.5000, '1950-01-01'),
    B: st('B', 55.7000, 37.5500, '1950-01-01'),
    C: st('C', 55.7000, 37.6000, '1950-01-01'),
    D: st('D', 55.7200, 37.6000, '1960-01-01'),
    E: st('E', 55.7200, 37.6600, '1960-01-01'),
  },
  lines: {
    L1: line('L1', 'Line 1', 'Underground', ['A', 'B', 'C'], '#e53935'),
    L2: line('L2', 'Line 2', 'Underground', ['C', 'D'], '#2e7d32'),
    L3: line('L3', 'Dock line', 'DLR', ['D', 'E'], '#00838f'),
  },
  transfers: {},
  closures: {},
  notes: {},
};

const at = (iso: string) => parseDate(iso)!;

test('statistics count only stations already in service', () => {
  const early = computeNetworkStats(state, at('1955-01-01'), 'byNetwork');
  assert.equal(early.totalStations, 3);
  assert.equal(early.lineCount, 1);

  const late = computeNetworkStats(state, at('1970-01-01'), 'byNetwork');
  assert.equal(late.totalStations, 5);
  assert.equal(late.lineCount, 3);
  const names = late.rows.map((r) => r.label).sort();
  assert.deepEqual(names, ['DLR', 'Underground']);
  const underground = late.rows.find((r) => r.label === 'Underground');
  assert.equal(underground?.stations, 4); // C is shared but counted once
  assert.equal(underground?.lines, 2);
});

test('track length follows the geometry and grows when track opens', () => {
  const before = computeNetworkStats(state, at('1955-01-01'), 'total');
  const after = computeNetworkStats(state, at('1970-01-01'), 'total');
  assert.ok(after.totalKm > before.totalKm);
  // One degree of longitude at 55.7° is ~63 km; the two 0.05° hops are ~6.3 km each.
  assert.ok(Math.abs(before.totalKm - 6.3) < 1.2, `unexpected length ${before.totalKm}`);
});

test('per-line stats use the line identity at the given date', () => {
  const withRename: AppState = {
    ...state,
    lines: {
      ...state.lines,
      L1: {
        ...state.lines.L1,
        renames: [{ id: 'r1', date: '1975-01-01', title: 'Renamed line' }],
      },
    },
  };
  assert.equal(computeNetworkStats(withRename, at('1970-01-01'), 'byLine').rows.find((r) => r.label === 'Line 1')?.stations, 3);
  assert.equal(computeNetworkStats(withRename, at('1980-01-01'), 'byLine').rows.find((r) => r.label === 'Renamed line')?.stations, 3);
});

test('haversine distance is close to the real great-circle value', () => {
  // London → Paris ≈ 343.5 km
  assert.ok(Math.abs(haversineKm([51.5074, -0.1278], [48.8566, 2.3522]) - 343.5) < 3);
});

test('video frame sizes follow the chosen shape', () => {
  assert.deepEqual(videoFrameSize('1080p', '16:9'), { w: 1920, h: 1080 });
  assert.deepEqual(videoFrameSize('1080p', '9:16'), { w: 1080, h: 1920 });
  assert.deepEqual(videoFrameSize('1080p', '1:1'), { w: 1080, h: 1080 });
  assert.deepEqual(videoFrameSize('4k', '16:9'), { w: 3840, h: 2160 });
  // 'source' keeps the preview shape at the chosen height.
  const portrait = videoFrameSize('720p', 'source', 900, 1200);
  assert.equal(portrait.h, 720);
  assert.ok(Math.abs(portrait.w / portrait.h - 0.75) < 0.01);
  Object.values(VIDEO_QUALITY_HEIGHTS).forEach((h) => assert.ok(h >= 480));
});

test('design defaults stay inside the ranges the settings dialog offers', () => {
  const d = DEFAULT_DESIGN_SETTINGS;
  assert.ok(d.mapOpacity > 0 && d.mapOpacity <= 1);
  assert.ok(d.mapSaturation >= 0 && d.mapSaturation <= 1.6);
  assert.ok(d.captionWidth > 0.2 && d.captionWidth <= 1);
  assert.ok(d.yearScale >= 0.3 && d.yearScale <= 2);
  assert.equal(d.frameStyle, 'none');
  assert.equal(d.palette, 'light');
  // The animation design is part of the saved player settings.
  assert.equal(DEFAULT_PLAYER_SETTINGS.design, d);
  assert.equal(DEFAULT_PLAYER_SETTINGS.videoAspect, '16:9');
});

test('the default basemap is a keyless pale layer (CARTO required a key since 2025)', () => {
  assert.equal(DEFAULT_DESIGN_SETTINGS.basemap, 'esri-light');
  const provider = basemapOf(DEFAULT_DESIGN_SETTINGS.basemap);
  assert.equal(provider.keyless, true);
  assert.doesNotMatch(provider.url, /cartocdn/);
});

test('old CARTO projects are migrated to the Esri equivalents', () => {
  assert.equal(resolveBasemapId('carto-light'), 'esri-light');
  assert.equal(resolveBasemapId('carto-light-labels'), 'esri-light-labels');
  assert.equal(resolveBasemapId('carto-dark'), 'esri-dark');
  assert.equal(resolveBasemapId('esri-light'), 'esri-light');
  assert.equal(resolveBasemapId('nonsense'), null);
  assert.equal(basemapOf('carto-dark').id, 'esri-dark');
});

test('tile URLs are built from the provider template', () => {
  const light = basemapOf('esri-light');
  assert.equal(
    tileUrl(light, 12, 3, 4, false),
    'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/12/4/3',
  );
  const withLabels = basemapOf('esri-light-labels');
  assert.ok(withLabels.labelUrl && withLabels.url !== withLabels.labelUrl);
  const osm = basemapOf('osm');
  assert.equal(tileUrl(osm, 10, 1, 2, false), 'https://tile.openstreetmap.org/10/1/2.png');
});

test('a basemap that never loads is reported once so the app can fall back', () => {
  resetBasemapAvailability();
  const events: { failed: string; fallback: string }[] = [];
  const off = onBasemapUnavailable((failed, fallback) => events.push({ failed, fallback }));
  for (let i = 0; i < 3; i++) utilNoteFallback('esri-light');
  assert.equal(events.length, 0, 'a few failures are tolerated');
  for (let i = 0; i < 10; i++) utilNoteFallback('esri-light');
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], { failed: 'esri-light', fallback: 'osm' });
  for (let i = 0; i < 10; i++) utilNoteFallback('esri-light');
  assert.equal(events.length, 1, 'reported only once per provider');
  off();
  resetBasemapAvailability();
});

test('a basemap with at least one loaded tile never triggers the fallback', () => {
  resetBasemapAvailability();
  let fired = 0;
  const off = onBasemapUnavailable(() => { fired += 1; });
  utilNoteFallback('esri-dark', true);
  for (let i = 0; i < 30; i++) utilNoteFallback('esri-dark');
  assert.equal(fired, 0);
  off();
  resetBasemapAvailability();
});


/* ---------------- basemap detail: max zoom, only the tiles inside the frame ---------------- */

const LONDON = { lat: 51.5, lng: -0.12, zoom: 11 };

test('the video frame uses a sharper zoom than the camera, but stays inside the budget', () => {
  const provider = basemapOf('esri-light');
  const camera = tilePlan(provider, LONDON, 1920, 1080, 'camera');
  const maxDetail = tilePlan(provider, LONDON, 1920, 1080, 'max');
  assert.equal(camera.z, 11, 'camera detail keeps the editor zoom');
  assert.ok(maxDetail.z > camera.z, 'max detail renders finer tiles than the camera zoom');
  assert.ok(maxDetail.z <= provider.maxZoom, 'never beyond what the tile service offers');
  assert.ok(maxDetail.count <= TILE_BUDGET, 'a frame never needs more than the budget');
  assert.ok(maxDetail.count > 8, 'and it still fills the frame');
});

test('a zoomed-out 4K frame cannot explode into thousands of tiles', () => {
  const provider = basemapOf('esri-light');
  const plan = tilePlan(provider, { lat: 51.5, lng: -0.12, zoom: 6 }, 3840, 2160, 'max');
  assert.ok(plan.count <= TILE_BUDGET, `got ${plan.count} tiles`);
  assert.equal(plan.reduced, true);
  assert.ok(plan.z >= 6, 'never below the camera zoom');
});

test('only the tiles inside the frame are planned, for any format', () => {
  const provider = basemapOf('esri-light');
  const landscape = planTileRefs(provider, LONDON, 1920, 1080, 'camera');
  const portrait = planTileRefs(provider, LONDON, 1080, 1920, 'camera');
  assert.ok(landscape.length >= 32 && landscape.length <= 60, `landscape: ${landscape.length}`);
  assert.ok(portrait.length >= 24 && portrait.length <= 60, `portrait: ${portrait.length}`);
  assert.notEqual(landscape.length, portrait.length, 'the format changes the tile set');
  assert.equal(new Set(landscape.map((t) => `${t.layer}/${t.z}/${t.x}/${t.y}`)).size, landscape.length);
  // Both layers when the basemap carries labels.
  const labelled = planTileRefs(basemapOf('esri-light-labels'), LONDON, 1920, 1080, 'camera');
  assert.equal(labelled.length, landscape.length * 2);
  assert.ok(labelled.some((t) => t.layer === 'labels'));
});


/* ---------------- live station counter ---------------- */

test('the statistics panel can count only the stations that already appeared', () => {
  const ts = at('1970-01-01');
  const full = computeNetworkStats(state, ts, 'total');
  assert.equal(full.totalStations, 5);

  const partial = computeNetworkStats(state, ts, 'total', new Set(['A', 'B', 'C']));
  assert.equal(partial.totalStations, 3);
  assert.ok(partial.totalKm < full.totalKm, 'track of lines that have not started adds no length');

  const none = computeNetworkStats(state, ts, 'total', new Set<string>());
  assert.equal(none.totalStations, 0);

  // A per-network row follows the same rule.
  const rows = computeNetworkStats(state, ts, 'byNetwork', new Set(['A', 'B', 'C']));
  assert.deepEqual(rows.rows.map((r) => r.label), ['Underground']);
  assert.equal(rows.rows[0].stations, 3);

  // Growing the set never shrinks the numbers.
  let lastStations = -1;
  const seen = new Set<string>();
  for (const id of ['A', 'B', 'C', 'D', 'E']) {
    seen.add(id);
    const row = computeNetworkStats(state, ts, 'total', seen);
    assert.ok(row.totalStations >= lastStations);
    lastStations = row.totalStations;
  }
  assert.equal(lastStations, 5);
});
