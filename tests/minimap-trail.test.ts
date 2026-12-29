import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppState, LatLng, Line, LineNode, Station } from '../src/types';
import { DEFAULT_PLAYER_SETTINGS } from '../src/types';
import { projectLL } from '../src/geo';
import { PATH_REF_ZOOM } from '../src/playback/path';
import { buildTimeline, evaluateTimeline, type BuiltTimeline } from '../src/playback/timeline';
import { minimapLines, type MiniLine, type MiniReveal } from '../src/playback/render';

const W = 960;
const H = 600;

const station = (id: string, lat: number, lng: number, date: string): Station =>
  ({ id, name: id, latlng: [lat, lng], openDate: date });
const stop = (id: string): LineNode => ({ type: 'station', id });
const lineOf = (stations: string[], date: string): Line => ({
  id: 'L', label: '1', title: 'Test line', bg: '#e53935', fg: '#ffffff',
  openDate: date, circular: false, smooth: false, nodes: stations.map(stop),
});
const stateOf = (stations: Record<string, Station>, line: Line): AppState =>
  ({ stations, lines: { L: line }, transfers: {}, closures: {}, notes: {}, captions: {} } as AppState);

const A = station('A', 55.700, 37.500, '1950-01-01');
const B = station('B', 55.700, 37.560, '1950-01-01');
// 1960 carries a single station, so its beat is the whole event.
const C = station('C', 55.715, 37.600, '1955-01-01');
const D = station('D', 55.730, 37.640, '1960-01-01');

const timeline = (state: AppState): BuiltTimeline =>
  buildTimeline(state, W, H, { follow: true, trackGrowthSpeed: DEFAULT_PLAYER_SETTINGS.trackGrowthSpeed });
const beatOn = (tl: BuiltTimeline, date: string) => {
  const beat = tl.beats.find((b) => b.date === date);
  assert.ok(beat, `missing beat for ${date}`);
  return beat;
};


/** What the inset is told about the running beat: its distance clock and the per-chain slices. */
const revealOf = (beat: { ts: number; growth: { length: number; windows: ReadonlyMap<string, { offset: number; run: number }> } | null }, sample: { growthDistance: number | null; actionProgress: number }): MiniReveal => ({
  actionTs: beat.ts,
  travelled: sample.growthDistance,
  progress: sample.actionProgress,
  total: beat.growth?.length ?? 0,
  windows: beat.growth?.windows ?? new Map(),
});

/** Length of the mini-map trail in projected pixels at PATH_REF_ZOOM — the unit the stripe grows in. */
const trailLength = (lines: MiniLine[]): number => {
  let total = 0;
  lines.forEach(({ pts }) => {
    const px = pts.map((p: LatLng) => projectLL(p, PATH_REF_ZOOM));
    for (let i = 1; i < px.length; i++) total += Math.hypot(px[i].x - px[i - 1].x, px[i].y - px[i - 1].y);
  });
  return total;
};

/** How far the mini trail has reached from the start of the line. */
const trailReach = (lines: MiniLine[], start: LatLng): number => {
  const origin = projectLL(start, PATH_REF_ZOOM);
  let best = 0;
  lines.forEach(({ pts }) => {
    pts.forEach((p) => {
      const px = projectLL(p, PATH_REF_ZOOM);
      best = Math.max(best, Math.hypot(px.x - origin.x, px.y - origin.y));
    });
  });
  return best;
};

test('the mini trail grows exactly as far as the stripe on the big map', () => {
  const state = stateOf({ A, B, C, D }, lineOf(['A', 'B', 'C', 'D'], '1950-01-01'));
  const tl = timeline(state);
  const beat = beatOn(tl, '1960-01-01');
  const before = trailLength(minimapLines(state, beat.ts - 1));
  const full = trailLength(minimapLines(state, beat.ts));
  let previous = 0;

  for (const fraction of [0.1, 0.25, 0.5, 0.75, 0.95]) {
    const uMs = beat.holdStartMs + (beat.holdEndMs - beat.holdStartMs) * fraction;
    const sample = evaluateTimeline(tl, uMs, W, H);
    assert.equal(sample.actionTs, beat.ts, 'the beat is running');
    assert.ok(sample.growthDistance !== null, 'the tips have a distance clock');
    const trail = minimapLines(state, sample.simT, revealOf(beat, sample));
    const length = trailLength(trail);
    // Track that was already there plus what the stripe has covered, cut off at the line's end.
    const expected = Math.min(full, before + sample.growthDistance!);
    assert.ok(
      Math.abs(length - expected) < 0.5,
      `at ${fraction}: trail ${length.toFixed(1)}px vs stripe ${expected.toFixed(1)}px`,
    );
    assert.ok(length >= previous - 1e-6, 'the trail never shrinks while the stripe grows');
    previous = length;
  }
});

test('the mini trail never runs ahead of the stripe toward the far end', () => {
  const state = stateOf({ A, B, C, D }, lineOf(['A', 'B', 'C', 'D'], '1950-01-01'));
  const tl = timeline(state);
  const beat = beatOn(tl, '1960-01-01');
  const start = projectLL(A.latlng, PATH_REF_ZOOM);
  const end = projectLL(D.latlng, PATH_REF_ZOOM);
  const full = Math.hypot(end.x - start.x, end.y - start.y);

  // A quarter into the event's own drawing time: the stripe is partway, and the trail has to
  // stop exactly there instead of running ahead to the far end.
  const sample = evaluateTimeline(tl, beat.holdStartMs + beat.actionMs * 0.25, W, H);
  const trail = minimapLines(state, sample.simT, revealOf(beat, sample));
  const reach = trailReach(trail, A.latlng);
  assert.ok(reach > 1, 'the trail has started');
  assert.ok(reach < full - 1, `the trail stops at ${(reach / full).toFixed(2)} of the line, not at the end`);
});

test('a brand-new first section grows from its start, like the big map', () => {
  // No dates on the stations: the line opens as one event, so the whole stripe grows in one run.
  const state = stateOf(
    { A: { ...A, openDate: '' }, B: { ...B, openDate: '' } },
    lineOf(['A', 'B'], '1950-01-01'),
  );
  const tl = timeline(state);
  const beat = tl.beats[0];
  const sample = evaluateTimeline(tl, beat.holdStartMs + (beat.holdEndMs - beat.holdStartMs) * 0.4, W, H);
  const trail = minimapLines(state, sample.simT, revealOf(beat, sample));
  assert.ok(sample.growthDistance !== null);
  assert.ok(Math.abs(trailLength(trail) - sample.growthDistance!) < 0.5, 'only the travelled part is drawn');
});

test('a station opening in the middle of a finished line shows no half-drawn track', () => {
  // A, B and D are already in service; C opens between them without moving the track ends.
  const D0 = station('D', 55.730, 37.640, '1950-01-01');
  const state = stateOf({ A, B, C, D: D0 }, lineOf(['A', 'B', 'C', 'D'], '1950-01-01'));
  const tl = timeline(state);
  const beat = beatOn(tl, '1955-01-01');
  const done = trailLength(minimapLines(state, beat.ts));
  const sample = evaluateTimeline(tl, beat.holdStartMs + (beat.holdEndMs - beat.holdStartMs) * 0.3, W, H);
  const trail = trailLength(minimapLines(state, sample.simT, revealOf(beat, sample)));
  assert.ok(Math.abs(trail - done) < 0.5, 'the whole line is on the mini map before the new station pops');
});
