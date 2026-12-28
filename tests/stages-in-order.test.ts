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

test('two events on one date are grown one after another, not all at once', () => {
  const state = twoLines(false);
  const tl = timeline(state);
  const beat = beatOn(tl, '1960-01-01');
  assert.ok(beat.growth, 'the stage grows track');
  assert.ok(beat.events.length >= 2, 'both changes land on the same date');
  const { windows, length, turns } = beat.growth;
  assert.equal(windows.size, 2, 'both lines are on the stage');
  const first = windows.get('L1')!.tail;
  const second = windows.get('L2')!.tail;
  assert.equal(first[0].offset, 0, 'the first line starts the stage');
  const l1End = Math.max(...first.map((w) => w.offset + w.run));
  const l2Start = Math.min(...second.map((w) => w.offset));
  assert.ok(Math.abs(l2Start - l1End) < 1e-6, 'the second line starts exactly when the first finishes');
  const drawn = Math.max(...[...first, ...second].map((w) => w.offset + w.run));
  assert.ok(Math.abs(length - drawn) < 1e-6, 'the stage lasts for both of them');
  assert.equal(beat.follow, null, 'the camera stays put so both events are seen');
  assert.ok(turns.length >= 2, 'every event of the date gets its own turn');
});

test('two stations of one line on one date are played one after the other', () => {
  const state = stateOf(
    { A, B, E, F },
    { L1: line('L1', '#e53935', ['A', 'B', 'E', 'F']) },
  );
  const tl = timeline(state);
  const beat = beatOn(tl, '1960-01-01');
  const growth = beat.growth!;
  assert.equal(beat.events.length, 2, 'two stations open on the same date');
  assert.equal(growth.turns.length, 2, 'so the date plays in two turns');
  const [first, second] = growth.windows.get('L1')!.tail;
  assert.ok(first && second, 'the two stations own two pieces of the same stripe');
  assert.equal(first.offset, 0);
  assert.equal(first.from, 0);
  assert.ok(Math.abs(first.from + first.run - second.from) < 1e-6, 'the pieces are contiguous');
  assert.ok(Math.abs(second.offset - first.run) < 1e-6, 'the second one starts when the first is done');
  // The first station is reached exactly when the first turn ends, the second one at the very end.
  assert.ok(Math.abs(windowsTravelled(growth.windows.get('L1'), first.run).tail - first.run) < 1e-6);
  assert.ok(Math.abs(windowsTravelled(growth.windows.get('L1'), growth.length).tail - (first.run + second.run)) < 1e-6);
});

test('a date with a single event keeps the plain one-slot growth and the following camera', () => {
  const state = stateOf(
    { A, B, E },
    { L1: line('L1', '#e53935', ['A', 'B', 'E']) },
  );
  const tl = timeline(state);
  const beat = beatOn(tl, '1960-01-01');
  assert.ok(beat.growth);
  assert.equal(beat.growth.windows.size, 1);
  const win = beat.growth.windows.get('L1')!.tail;
  assert.equal(win.length, 1);
  assert.equal(win[0].offset, 0);
  assert.ok(Math.abs(win[0].run - beat.growth.length) < 1e-6);
  assert.ok(beat.follow, 'a single opening point is still ridden by the camera');
});

test('the queued lines are not drawn in the inset before their turn', () => {
  const state = twoLines(false);
  const tl = timeline(state);
  const beat = beatOn(tl, '1960-01-01');
  const growth = beat.growth!;
  const win = growth.windows.get('L2')!.tail[0];

  const SECOND = '#2e7d32';
  const trailLength = (lines: ReturnType<typeof minimapLines>, color?: string) => {
    let total = 0;
    lines.forEach(({ color: c, pts }) => {
      if (color && c !== color) return;
      const px = pts.map((p) => projectLL(p, PATH_REF_ZOOM));
      for (let i = 1; i < px.length; i++) total += Math.hypot(px[i].x - px[i - 1].x, px[i].y - px[i - 1].y);
    });
    return total;
  };
  const idle = trailLength(minimapLines(state, beat.ts - 1), SECOND);
  // Halfway through the first line's turn the second one is still exactly as it was.
  const queue = minimapLines(state, beat.ts, {
    actionTs: beat.ts, travelled: win.offset * 0.5, progress: 0.1,
    total: growth.length, windows: growth.windows,
  });
  assert.ok(Math.abs(trailLength(queue, SECOND) - idle) < 0.5, 'the second line has not started yet');
  // Once its turn comes it does grow.
  const running = minimapLines(state, beat.ts, {
    actionTs: beat.ts, travelled: win.offset + win.run * 0.5, progress: 0.8,
    total: growth.length, windows: growth.windows,
  });
  assert.ok(trailLength(running, SECOND) > trailLength(queue, SECOND) + 5, 'the second line grows on its own turn');
});

test('each event of a stage plays like a stage of its own, and the camera glides to the next one', () => {
  // L1 gets a short extension, L2 a long one: as separate stages they would be framed differently.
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
  assert.equal(growth.turns.length, 2, 'one turn per event of the date');
  const shortRun = growth.windows.get('L1')!.tail[0];
  const longRun = growth.windows.get('L2')!.tail[0];
  const turnFor = (win: { offset: number }) => growth.turns.find((t) => Math.abs(t.offset - win.offset) < 1e-6)!;
  const shortTurn = turnFor(shortRun);
  const longTurn = turnFor(longRun);
  // Every event rides its own tip, exactly like a stage of its own.
  assert.ok(shortTurn.follow && longTurn.follow, 'each event has its own camera along its own drawing');
  assert.ok(shortTurn.follow.zoom >= longTurn.follow.zoom, 'a shorter run is never framed wider than a longer one');

  const at = (ms: number) => evaluateTimeline(tl, beat.holdStartMs + ms, W, HGT).view;
  const toPx = (v: { lat: number; lng: number }) => projectLL([v.lat, v.lng], PATH_REF_ZOOM);
  // The camera follows its own event, not the middle of the whole stage.
  assert.ok(Math.abs(at(shortTurn.growthMs * 0.5).lat - 55.700) < 0.02, 'the short extension is watched on its own area');
  assert.ok(Math.abs(at(longTurn.timeStart + longTurn.growthMs * 0.5).lat - 55.740) < 0.02, 'the long extension is watched on its own area');

  // The camera rests on the event that just finished, then glides to where the next one starts.
  const restStart = shortTurn.timeStart + shortTurn.growthMs;
  const tipEnd = toPx(at(restStart + 50));
  const nextHead = toPx(at(longTurn.timeStart));
  const half = toPx(at((restStart + longTurn.timeStart) / 2));
  const between = Math.hypot(tipEnd.x - nextHead.x, tipEnd.y - nextHead.y);
  assert.ok(between > 20, 'the two events are far enough apart for the glide to matter');
  assert.ok(Math.hypot(half.x - tipEnd.x, half.y - tipEnd.y) > 2, 'the camera is on its way');
  assert.ok(Math.hypot(half.x - nextHead.x, half.y - nextHead.y) > 2, 'and has not arrived yet');

  // No sharp transitions anywhere in the stage: frame by frame the camera moves like a camera.
  let worst = 0;
  let prev = at(0);
  for (let ms = 16; ms <= beat.actionMs; ms += 16) {
    const now = at(ms);
    const a = projectLL([prev.lat, prev.lng], PATH_REF_ZOOM);
    const b = projectLL([now.lat, now.lng], PATH_REF_ZOOM);
    const scale = Math.pow(2, (prev.zoom + now.zoom) / 2 - PATH_REF_ZOOM);
    worst = Math.max(worst, Math.hypot(b.x - a.x, b.y - a.y) * scale);
    prev = now;
  }
  assert.ok(worst < 70, `the camera never jumps (worst step ${worst.toFixed(1)} px)`);
});

test('a run of stations on one date is drawn without a single pause, under one camera', () => {
  // Five stations open along one line on one date: five events, but one stripe and one camera.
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
  assert.equal(growth.turns.length, 4, 'one event per station');
  const follow = growth.turns[0].follow;
  assert.ok(follow, 'the first event has a camera');
  for (const turn of growth.turns) {
    assert.equal(turn.follow, follow, 'every event of the run rides the same path — no reset per station');
  }
  const dPM = growth.distancePerMs;
  const samples: { x: number; y: number; own: number; zoom: number }[] = [];
  for (let ms = 0; ms <= beat.actionMs; ms += 16) {
    const view = evaluateTimeline(tl, beat.holdStartMs + ms, W, HGT).view;
    let turn = growth.turns[0];
    for (const candidate of growth.turns) if (candidate.timeStart <= ms) turn = candidate;
    const own = turn.from + Math.min(turn.run, Math.max(0, (ms - turn.timeStart) * dPM));
    const point = projectLL([view.lat, view.lng], PATH_REF_ZOOM);
    samples.push({ x: point.x, y: point.y, own, zoom: view.zoom });
    // The camera is exactly the trailing point of the shared path, i.e. it rides the line.
    const expected = trailingPoint(follow.path, own, follow.window);
    assert.ok(Math.hypot(point.x - expected.x, point.y - expected.y) < 1e-6, `camera rides the line at ${ms} ms`);
  }
  assert.equal(new Set(samples.map((s) => s.zoom.toFixed(4))).size, 1, 'one zoom for the whole run — no re-framing per station');
  for (let i = 1; i < samples.length; i++) {
    assert.ok(samples[i].own >= samples[i - 1].own - 1e-9, 'the camera never goes back along the line');
    const step = Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y)
      * Math.pow(2, samples[i].zoom - PATH_REF_ZOOM);
    assert.ok(step < 8, `no jump between stations (${step.toFixed(1)} px at ${i * 16} ms)`);
  }
  // The handover between two events is a no-op for the camera.
  growth.turns.slice(1).forEach((turn, index) => {
    const before = growth.turns[index];
    assert.ok(Math.abs(turn.from - (before.from + before.run)) < 1e-6, 'the next event starts where the drawing stopped');
    // No pause between two stations: the next one starts drawing the moment the previous stops.
    assert.ok(
      Math.abs(turn.timeStart - (before.timeStart + before.growthMs)) < 1e-6,
      'the stripe never stops between two stations of one date',
    );
    assert.equal(turn.restMs, 0, 'a drawing event runs straight on into the next one');
  });
  const drawnMs = growth.turns.reduce((sum, turn) => sum + turn.growthMs, 0);
  assert.ok(Math.abs(beat.actionMs - drawnMs) < 1e-6, 'the stage is one continuous drawing, end to end');
});

test('a station that opens without new track never pauses the date', () => {
  // M3 sits exactly between M2 and M4, so opening it adds no track at all; M5 extends the line on
  // the same date. Neither of them may stop the drawing.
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
  const silent = growth.turns.filter((turn) => turn.run < 1e-6);
  assert.equal(silent.length, 1, 'the intermediate station opens no track');
  for (const turn of silent) {
    assert.equal(turn.growthMs, 0, 'nothing to draw — so nothing to wait for');
    assert.equal(turn.restMs, 0, 'and no pause of its own');
  }
  for (const turn of growth.turns) assert.equal(turn.restMs, 0, 'no event of a date holds the shot');
  // The drawing starts the moment the stage starts, whatever else the date does.
  const drawing = growth.turns.find((turn) => turn.growthMs > 0)!;
  assert.equal(drawing.timeStart, 0, 'the stripe does not wait for the station to be placed');
  const drawnMs = growth.turns.reduce((sum, turn) => sum + turn.growthMs, 0);
  assert.ok(Math.abs(beat.actionMs - drawnMs) < 1e-6, 'the stage is only as long as its drawing');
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
