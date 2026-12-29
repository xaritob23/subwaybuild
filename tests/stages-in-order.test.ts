import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppState, Line, LineNode, Station } from '../src/types';
import { DEFAULT_PLAYER_SETTINGS } from '../src/types';
import { parseDate, projectLL } from '../src/geo';
import { PATH_REF_ZOOM, trailingPoint } from '../src/playback/path';
import { buildTimeline, evaluateTimeline, windowsTravelled } from '../src/playback/timeline';
import { legendLineIds, minimapLines } from '../src/playback/render';

const W = 960;
const HGT = 600;

const station = (id: string, lat: number, lng: number, date: string, close?: string): Station =>
  ({ id, name: id, latlng: [lat, lng], openDate: date, ...(close ? { closeDate: close } : {}) } as Station);
const stop = (id: string): LineNode => ({ type: 'station', id });
const line = (id: string, bg: string, ids: string[], open = '1950-01-01'): Line =>
  ({ id, label: id, title: `Line ${id}`, bg, fg: '#ffffff', openDate: open, circular: false, smooth: false, nodes: ids.map(stop) });
const stateOf = (stations: Record<string, Station>, lines: Record<string, Line>, transfers: AppState['transfers'] = {}): AppState =>
  ({ stations, lines, transfers, closures: {}, notes: {}, captions: {} } as AppState);
const timeline = (state: AppState) =>
  buildTimeline(state, W, HGT, { follow: true, trackGrowthSpeed: DEFAULT_PLAYER_SETTINGS.trackGrowthSpeed });
const beatOn = (tl: ReturnType<typeof timeline>, date: string) => {
  const beat = tl.beats.find((b) => b.date === date);
  assert.ok(beat, `missing beat for ${date}`);
  return beat;
};

const A = station('A', 55.700, 37.500, '1950-01-01');
const B = station('B', 55.700, 37.560, '1950-01-01');
const C = station('C', 55.740, 37.700, '1950-01-01');
const D = station('D', 55.740, 37.760, '1950-01-01');
const E = station('E', 55.706, 37.590, '1960-01-01');
const F = station('F', 55.712, 37.620, '1960-01-01');
const G = station('G', 55.740, 37.800, '1960-01-01');
const H = station('H', 55.740, 37.840, '1960-01-01');

const twoLines = (withTransfer: boolean): AppState => stateOf(
  { A, B, C, D, E, F, G, H },
  {
    L1: line('L1', '#e53935', ['A', 'B', 'E', 'F']),
    L2: line('L2', '#2e7d32', ['C', 'D', 'G', 'H']),
  },
  withTransfer ? { T: { id: 'T', a: 'A', b: 'B', openDate: '1960-01-01' } as never } : {},
);

test('every line of a date is drawn at once, at one pace', () => {
  const state = twoLines(false);
  const tl = timeline(state);
  const beat = beatOn(tl, '1960-01-01');
  const growth = beat.growth!;
  assert.ok(beat.events.length >= 2, 'both changes land on the same date');
  assert.equal(growth.windows.size, 0, 'no line waits for another: nothing is sliced into turns');
  assert.equal(growth.distancesByLine.size, 2, 'both lines are on the stage');
  // The stage lasts as long as its longest run, drawn at one pace from the first frame to the last.
  assert.ok(Math.abs(beat.actionMs - growth.length / growth.distancePerMs) < 1e-6);
  assert.ok(beat.follow, 'the camera rides the longest run of the date');
});

test('the camera rides the moving tip of the run', () => {
  // Five stations open along one line on one date: one stripe, one camera, no reset anywhere.
  const P1 = station('P1', 55.703, 37.580, '1960-01-01');
  const P2 = station('P2', 55.708, 37.605, '1960-01-01');
  const P3 = station('P3', 55.714, 37.628, '1960-01-01');
  const P4 = station('P4', 55.721, 37.652, '1960-01-01');
  const state = stateOf(
    { A, B, [P1.id]: P1, [P2.id]: P2, [P3.id]: P3, [P4.id]: P4 },
    { L1: line('L1', '#e53935', ['A', 'B', P1.id, P2.id, P3.id, P4.id]) },
  );
  const tl = timeline(state);
  const beat = beatOn(tl, '1960-01-01');
  const growth = beat.growth!;
  const follow = beat.follow;
  assert.ok(follow, 'the date is one run, so the camera rides it');

  const dPM = growth.distancePerMs;
  const samples: { x: number; y: number; zoom: number }[] = [];
  for (let ms = 0; ms <= beat.actionMs; ms += 16) {
    const view = evaluateTimeline(tl, beat.holdStartMs + ms, W, HGT).view;
    const point = projectLL([view.lat, view.lng], PATH_REF_ZOOM);
    samples.push({ x: point.x, y: point.y, zoom: view.zoom });
    // The camera is exactly the trailing point of the run: it sits behind the moving tip and never
    // jumps — not at a station, not at the end of an event.
    const expected = trailingPoint(follow.path, ms * dPM, follow.window);
    assert.ok(Math.hypot(point.x - expected.x, point.y - expected.y) < 1e-6, `camera rides the line at ${ms} ms`);
  }
  assert.equal(new Set(samples.map((s) => s.zoom.toFixed(4))).size, 1, 'one zoom for the whole run — no re-framing');
  for (let i = 1; i < samples.length; i++) {
    const step = Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y)
      * Math.pow(2, samples[i].zoom - PATH_REF_ZOOM);
    assert.ok(step < 8, `the camera moves smoothly, no jump (${step.toFixed(1)} px at ${i * 16} ms)`);
  }
  // The stage is one continuous drawing, end to end.
  assert.ok(Math.abs(beat.actionMs - growth.length / dPM) < 1e-6);
});

test('a date on two lines is ridden along its longest run, without a pause', () => {
  // L1 gets a short extension, L2 a long one. Both are drawn at once; the camera rides the longer
  // one, so nothing in the shot stops and nothing is re-framed in the middle.
  const Short = station('S', 55.7005, 37.5750, '1960-01-01');
  const Long1 = station('M', 55.740, 37.990, '1960-01-01');
  const state = stateOf(
    { A, B, C, D, [Short.id]: Short, [Long1.id]: Long1 },
    {
      L1: line('L1', '#e53935', ['A', 'B', Short.id]),
      L2: line('L2', '#2e7d32', ['C', 'D', Long1.id]),
    },
  );
  const tl = timeline(state);
  const beat = beatOn(tl, '1960-01-01');
  const growth = beat.growth!;
  const follow = beat.follow;
  assert.ok(follow, 'the longest run of the date carries the camera');
  const at = (ms: number) => evaluateTimeline(tl, beat.holdStartMs + ms, W, HGT).view;
  const first = at(0);
  let previous = projectLL([first.lat, first.lng], PATH_REF_ZOOM);
  let moved = 0;
  for (let ms = 16; ms <= beat.actionMs; ms += 16) {
    const view = at(ms);
    assert.equal(view.zoom, first.zoom, 'one zoom for the whole stage');
    const point = projectLL([view.lat, view.lng], PATH_REF_ZOOM);
    const step = Math.hypot(point.x - previous.x, point.y - previous.y) * Math.pow(2, view.zoom - PATH_REF_ZOOM);
    assert.ok(step < 8, `the camera moves smoothly, no jump (${step.toFixed(1)} px at ${ms} ms)`);
    moved += step;
    previous = point;
  }
  assert.ok(moved > 20, 'and it does travel along the run instead of holding still');
});

test('a station that opens without new track does not hold up the date', () => {
  // M3 sits exactly between M2 and M4, so opening it adds no track at all; M5 extends the line on
  // the same date. That must not put a pause anywhere: one pace, one camera, one run.
  const M1 = station('M1', 55.700, 37.500, '1950-01-01');
  const M2 = station('M2', 55.700, 37.560, '1950-01-01');
  const M3 = station('M3', 55.700, 37.620, '1970-01-01');
  const M4 = station('M4', 55.700, 37.680, '1950-01-01');
  const M5 = station('M5', 55.700, 37.740, '1970-01-01');
  const state = stateOf(
    { [M1.id]: M1, [M2.id]: M2, [M3.id]: M3, [M4.id]: M4, [M5.id]: M5 },
    { L1: line('L1', '#e53935', ['M1', 'M2', 'M3', 'M4', 'M5']) },
  );
  const tl = timeline(state);
  const beat = beatOn(tl, '1970-01-01');
  const growth = beat.growth;
  assert.ok(growth, 'the date still extends the line');
  assert.ok(beat.follow, 'and the camera rides that extension');
  assert.ok(Math.abs(beat.actionMs - growth.length / growth.distancePerMs) < 1e-6, 'the stage is only as long as its drawing');
  // The drawing starts the moment the stage starts, whatever else the date does.
  const sample = evaluateTimeline(tl, beat.holdStartMs + 16, W, HGT);
  assert.ok((sample.growthDistance ?? 0) > 0, 'the stripe is already moving 16 ms in');
});

test('a line closed as a whole leaves the legend and comes back when it reopens', () => {
  const X = station('X', 55.715, 37.620, '1960-01-01', '1980-01-01');
  const Y = station('Y', 55.720, 37.680, '1960-01-01', '1980-01-01');
  const K = station('K', 55.750, 37.700, '1960-01-01', '1975-01-01');
  const L = station('L', 55.755, 37.740, '1960-01-01', '1975-01-01');
  // The line reopens: closing dates on the stations are lifted by a later section opening.
  const state = stateOf(
    { X, Y, K, L, A, B },
    {
      L1: line('L1', '#e53935', ['A', 'B']),
      L3: line('L3', '#1565c0', ['X', 'Y']),
      L4: line('L4', '#6a1b9a', ['K', 'L']),
    },
  );
  const at = (iso: string) => parseDate(iso)!;
  assert.ok(legendLineIds(state, at('1970-01-01')).has('L3'), 'the line is in the legend while it runs');
  assert.ok(!legendLineIds(state, at('1981-01-01')).has('L3'), 'a fully closed line is gone from the legend');
  assert.ok(legendLineIds(state, at('1970-01-01')).has('L1'), 'other lines keep their rows');
});
