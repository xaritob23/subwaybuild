import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTimeline, sampleViews } from '../src/playback/timeline';
import { animationTileZoom, planTileRefs, tilePlan } from '../src/playback/tiles';
import { BASEMAPS } from '../src/mapTiles';
import { clampEventDuration, normalizeEventDurations } from '../src/playerSettings';
import type { AppState } from '../src/types';

const state: AppState = {
  stations: {
    a: { id: 'a', name: 'A', latlng: [55.75, 37.6], openDate: '1900-01-01' },
    b: { id: 'b', name: 'B', latlng: [55.76, 37.62], openDate: '1900-01-01' },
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

test('the whole animation uses one tile zoom', () => {
  const tl = buildTimeline(state, W, H, { follow: true, trackGrowthSpeed: 0.5 });
  const views = sampleViews(tl, W, H);
  const provider = BASEMAPS['esri-light'];
  const z = animationTileZoom(provider, views, W, H, 'max');
  assert.ok(z !== null && z >= 1 && z <= provider.maxZoom, 'a usable zoom');

  // Every frame of the clip plans its tiles at that exact zoom: nothing rescales mid-flight.
  for (const view of [views[0], views[Math.floor(views.length / 2)], views[views.length - 1]]) {
    assert.equal(tilePlan(provider, view, W, H, 'max', z).z, z);
    for (const ref of planTileRefs(provider, view, W, H, 'max', z)) assert.equal(ref.z, z);
  }

  // Same inputs, same zoom — the plan must not drift between rebuilds.
  assert.equal(animationTileZoom(provider, sampleViews(tl, W, H), W, H, 'max'), z);
});

test('a very wide animation lowers the single zoom instead of flooding the frame', () => {
  const provider = BASEMAPS['esri-light'];
  const wide = { lat: 0, lng: 0, zoom: 2 };
  const narrow = { lat: 55.75, lng: 37.6, zoom: 15 };
  const z = animationTileZoom(provider, [wide, narrow], W, H, 'max');
  assert.ok(z !== null);
  assert.ok(z < provider.maxZoom, 'the world view pulls the zoom down');
  assert.ok(tilePlan(provider, wide, W, H, 'max', z).count < 400, 'and the widest frame stays paintable');
});
