import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTimeline, evaluateTimeline, sampleViews } from '../src/playback/timeline';
import { planTileRefs, stageTileZooms, tilePlan, tileZoomAt } from '../src/playback/tiles';
import { BASEMAPS } from '../src/mapTiles';
import { clampEventDuration, normalizeEventDurations } from '../src/playerSettings';
import type { AppState } from '../src/types';

const state: AppState = {
  stations: {
    // No dates of their own: the line opens as a single event, so the camera can ride its tip.
    a: { id: 'a', name: 'A', latlng: [55.75, 37.6], openDate: '' },
    b: { id: 'b', name: 'B', latlng: [55.76, 37.62], openDate: '' },
    c: { id: 'c', name: 'C', latlng: [55.77, 37.64], openDate: '1960-01-01' },
  },
  lines: {
    l1: {
      id: 'l1', label: '1', title: 'Line 1', bg: '#e2231a', fg: '#ffffff', openDate: '1900-01-01',
      nodes: [
        { type: 'station', id: 'a' },
        { type: 'station', id: 'b' },
        { type: 'station', id: 'c' },
      ],
    },
  },
  transfers: {}, closures: {}, notes: {}, captions: {},
};

const W = 1280;
const H = 720;

test('a stage can be given a time of its own', () => {
  const auto = buildTimeline(state, W, H, { follow: true, trackGrowthSpeed: 0.5 });
  const beat = auto.beats.find((b) => b.growth) ?? auto.beats[0];
  const key = String(beat.ts);

  for (const seconds of [1.5, 4, 9]) {
    const tl = buildTimeline(state, W, H, { follow: true, trackGrowthSpeed: 0.5, eventDurations: { [key]: seconds } });
    const fixed = tl.beats.find((b) => b.ts === beat.ts);
    assert.ok(fixed, 'the stage is still there');
    assert.equal(Math.round(fixed.actionMs), Math.round(seconds * 1000), `the stage lasts ${seconds}s`);
    // The stage takes its full time even if the drawing speed says otherwise.
    assert.equal(Math.round(fixed.holdEndMs - fixed.holdStartMs >= fixed.actionMs), 1);
  }
});

test('the camera distance follows the time of the stage', () => {
  const auto = buildTimeline(state, W, H, { follow: true, trackGrowthSpeed: 0.5 });
  const beat = auto.beats.find((b) => b.growth);
  assert.ok(beat && beat.follow, 'the opening stage follows its track');
  const key = String(beat.ts);

  const zoomFor = (seconds: number) => {
    const tl = buildTimeline(state, W, H, { follow: true, trackGrowthSpeed: 0.5, eventDurations: { [key]: seconds } });
    const b = tl.beats.find((x) => x.ts === beat.ts);
    assert.ok(b?.follow, 'still a following camera');
    return b.follow.zoom;
  };

  const quick = zoomFor(1);
  const slow = zoomFor(12);
  // A quick stage is watched from further away, a slow one from closer — never the reverse.
  assert.ok(quick < slow, `a quick stage is wider (${quick.toFixed(2)} < ${slow.toFixed(2)})`);
  for (const z of [quick, slow]) assert.ok(z > 1 && z < 18, 'the zoom stays sane');
});

test('saved times are normalized and unknown stages are ignored', () => {
  assert.deepEqual(normalizeEventDurations({ a: 3.14, b: 'q', c: -1, d: 100 }), { a: 3.1, d: 30 });
  assert.equal(clampEventDuration(0), 0.6);
  assert.equal(clampEventDuration(0.1), 0.6);
});

test('every stage keeps one tile zoom and the plan covers the whole clip', () => {
  const tl = buildTimeline(state, W, H, { follow: true, trackGrowthSpeed: 0.5 });
  const provider = BASEMAPS['esri-light'];
  const spans = stageTileZooms(provider, tl, W, H, 'max');
  assert.ok(spans.length >= tl.beats.length, 'at least one span per stage');
  assert.equal(spans[0].fromMs, 0);
  assert.equal(spans[spans.length - 1].toMs, tl.totalDurationMs);
  for (let i = 1; i < spans.length; i++) assert.equal(spans[i].fromMs, spans[i - 1].toMs, 'spans touch, never overlap');
  for (const span of spans) assert.ok(span.z >= 1 && span.z <= provider.maxZoom, `usable zoom ${span.z}`);
  // Every stage is covered by exactly one span at any moment it is on screen.
  for (const beat of tl.beats) {
    const z = tileZoomAt(spans, (beat.holdStartMs + beat.holdEndMs) / 2);
    assert.ok(z !== null && z >= 1 && z <= provider.maxZoom, 'every shot has a zoom');
  }

  // Inside a stage every frame plans its tiles at that exact zoom: no rescaling mid-flight.
  const mid = spans[Math.floor(spans.length / 2)];
  for (const view of sampleViews(tl, W, H)) {
    assert.equal(tilePlan(provider, view, W, H, 'max', mid.z).z, mid.z);
    for (const ref of planTileRefs(provider, view, W, H, 'max', mid.z)) assert.equal(ref.z, mid.z);
  }

  // Same inputs, same plan — the zoom must not drift between rebuilds.
  assert.deepEqual(stageTileZooms(provider, tl, W, H, 'max'), spans);
  assert.equal(tileZoomAt(spans, 0), spans[0].z);
  assert.equal(tileZoomAt(spans, tl.totalDurationMs), spans[spans.length - 1].z);
  assert.equal(tileZoomAt(null, 0), null);
});

test('the zoom follows the stage instead of the widest frame of the whole clip', () => {
  const tl = buildTimeline(state, W, H, { follow: true, trackGrowthSpeed: 0.5 });
  const provider = BASEMAPS['esri-light'];
  const spans = stageTileZooms(provider, tl, W, H, 'max');
  // The base map is never blown up: at the middle of a stage the tiles are drawn at most
  // ~1:1, so the frame shows a map instead of a couple of enormous roads.
  for (const span of spans) {
    const view = evaluateTimeline(tl, (span.fromMs + span.toMs) / 2, W, H).view;
    const scale = 2 ** (view.zoom - span.z);
    assert.ok(scale < 2.2, `tiles are not magnified beyond 2.2x (got ${scale.toFixed(2)}x at zoom ${view.zoom}, tiles ${span.z})`);
  }
  // A stage the camera sits closer to keeps at least as much detail as a wide one.
  const detailAt = (uMs: number) => {
    const span = spans.find((s) => uMs < s.toMs) ?? spans[spans.length - 1];
    return { z: span.z, cam: evaluateTimeline(tl, uMs, W, H).view.zoom };
  };
  const overview = detailAt(tl.introHoldMs * 0.5);
  const close = detailAt(tl.totalDurationMs * 0.6);
  if (close.cam > overview.cam + 0.5) assert.ok(close.z >= overview.z, 'close-ups are not coarser than the overview');
});

test('a stage whose frame is very wide falls back to a coarser zoom instead of flooding the frame', () => {
  const provider = BASEMAPS['esri-light'];
  // A huge canvas at the same camera distance: the widest frame of the stage would need far
  // too many tiles, so the stage is painted at a coarser zoom.
  const tl = buildTimeline(state, W, H, { follow: true, trackGrowthSpeed: 0.5 });
  const spansSmall = stageTileZooms(provider, tl, W, H, 'max');
  const spansHuge = stageTileZooms(provider, tl, 3840, 2160, 'max');
  assert.ok(spansHuge.length > 0, 'the big frame still gets a plan');
  const minSmall = Math.min(...spansSmall.map((s) => s.z));
  const minHuge = Math.min(...spansHuge.map((s) => s.z));
  assert.ok(minHuge <= minSmall, `a bigger frame never asks for more detail (${minHuge} <= ${minSmall})`);
  for (const span of spansHuge) {
    const view = evaluateTimeline(tl, (span.fromMs + span.toMs) / 2, 3840, 2160).view;
    assert.ok(tilePlan(provider, view, 3840, 2160, 'max', span.z).count <= 576 * 2, 'the frame stays paintable');
  }
});
