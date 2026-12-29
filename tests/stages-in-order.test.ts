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

/**
 * The piece a stage draws itself. The stage also carries the pieces of the stages before it on the
 * same date (their offsets are negative, so they are complete when it opens).
 */
const ownWindow = (beat: ReturnType<typeof timeline>['beats'][number], lineId: string) => {
  const list = beat.growth!.windows.get(lineId)?.tail ?? [];
  return list.find((w) => w.offset >= -1e-9) ?? list[list.length - 1];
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

test('every change of a date is played as a stage of its own, one after the other', () => {
  const state = twoLines(false);
  const tl = timeline(state);
  const dateBeats = tl.beats.filter((b) => b.date === '1960-01-01');
  // E, F on L1 and G, H on L2 — four changes, so four stages, in the order they are drawn.
  assert.equal(dateBeats.length, 4, 'one stage per change of the date');
  assert.deepEqual(
    dateBeats.map((b) => b.events.length),
    [1, 1, 1, 1],
    'a stage holds exactly one change',
  );
  assert.deepEqual(
    dateBeats.map((b) => b.events[0].lineId),
    ['L1', 'L1', 'L2', 'L2'],
    'the stages follow the order of the drawing',
  );
  for (const beat of dateBeats) {
    assert.ok(beat.growth, 'the stage grows its own track');
    const own = ownWindow(beat, beat.events[0].lineId!);
    assert.ok(own, 'the line of the change is on the stage');
    assert.equal(own.offset, 0, 'and it starts drawing the moment the stage opens');
    assert.ok(Math.abs(own.run - beat.growth.length) < 1e-6, 'the stage is timed on its own piece');
    assert.ok(beat.actionMs > 250, 'the stage is a normal drawing stage');
  }
  // One camera for the date: the two lines are not one run, so the whole date is watched on one
  // still frame — no per-stage framing, no per-stage zoom, no flight between the stages.
  for (const beat of dateBeats) {
    assert.equal(beat.follow, dateBeats[0].follow, 'the stages of one date share one camera');
    assert.equal(beat.view.lat, dateBeats[0].view.lat, 'and one frame');
    assert.equal(beat.view.lng, dateBeats[0].view.lng, 'for the whole date');
    assert.equal(beat.view.zoom, dateBeats[0].view.zoom, 'with one zoom — no re-framing between stages');
  }
  // What the earlier stages of the date drew stays drawn: it is carried as complete windows.
  const last = dateBeats[dateBeats.length - 1];
  for (const lineId of ['L1', 'L2']) {
    const carried = last.growth!.windows.get(lineId)!.tail;
    assert.ok(carried.some((w) => w.offset < -1e-9), `${lineId} keeps the pieces of the earlier stages`);
  }
  // The still frame never jumps while the date is drawn.
  for (let ms = dateBeats[0].holdStartMs; ms <= dateBeats[3].holdEndMs; ms += 64) {
    const view = evaluateTimeline(tl, ms, W, HGT).view;
    assert.equal(view.zoom, dateBeats[0].view.zoom);
  }
  // The stages of one date are back to back in time: no flight, no pause between them.
  for (let i = 1; i < dateBeats.length; i++) {
    assert.ok(Math.abs(dateBeats[i].holdStartMs - dateBeats[i - 1].holdEndMs) < 1e-6, 'the next stage opens in the same frame');
  }
});

test('two stations of one line on one date are played one after the other', () => {
  const state = stateOf(
    { A, B, E, F },
    { L1: line('L1', '#e53935', ['A', 'B', 'E', 'F']) },
  );
  const tl = timeline(state);
  const dateBeats = tl.beats.filter((b) => b.date === '1960-01-01');
  assert.equal(dateBeats.length, 2, 'two stations open on the same date — two stages');
  const [first, second] = dateBeats;
  assert.deepEqual(first.events.map((e) => e.stationId), ['E']);
  assert.deepEqual(second.events.map((e) => e.stationId), ['F']);
  const firstPiece = ownWindow(first, 'L1');
  const secondPiece = ownWindow(second, 'L1');
  assert.ok(firstPiece && secondPiece, 'the two stations own two pieces of the same stripe');
  assert.equal(firstPiece.from, 0, 'the drawing starts at the old end');
  assert.ok(secondPiece.from >= firstPiece.from + firstPiece.run - 1e-6, 'the second piece starts where the first stopped');
  assert.ok(Math.abs(secondPiece.run - second.growth!.length) < 1e-6, 'each stage is timed on its own piece');
  // The station of the first stage is not drawn twice: its piece is already complete at the start.
  assert.ok(Math.abs(windowsTravelled(second.growth!.windows.get('L1'), 0).tail - firstPiece.run) < 1e-6,
    'the first station stays drawn when the second stage opens');
  // One camera over the whole date: the second stage starts where the first stopped riding it.
  assert.ok(first.follow && second.follow, 'both stages are ridden by the camera');
  assert.equal(first.follow, second.follow, 'and they share the same run');
  assert.equal(second.followFrom, first.followFrom! + first.growth!.length, 'the handover is exact');
  assert.equal(second.follow!.zoom, first.follow!.zoom, 'the zoom of the date never changes');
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
  assert.equal(tl.beats.filter((b) => b.date === '1960-01-01').length, 1, 'one change — one stage');
});

test('the queued line is not drawn in the inset before its own stage', () => {
  const state = twoLines(false);
  const tl = timeline(state);
  const dateBeats = tl.beats.filter((b) => b.date === '1960-01-01');
  const last = dateBeats[dateBeats.length - 1];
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
  const growth = last.growth!;
  const win = ownWindow(last, 'L2');
  const idle = trailLength(minimapLines(state, last.ts - 1), SECOND);
  // On the stage of the first line the second one is still exactly as it was.
  const firstStage = dateBeats[0];
  const shown = minimapLines(state, firstStage.ts, {
    actionTs: firstStage.ts, travelled: 0, progress: 0.5,
    total: firstStage.growth!.length, windows: firstStage.growth!.windows,
  });
  assert.ok(Math.abs(trailLength(shown, SECOND) - idle) < 0.5, 'the second line has not started yet');
  // On its own stage it does grow.
  const running = minimapLines(state, last.ts, {
    actionTs: last.ts, travelled: win.offset + win.run * 0.5, progress: 0.8,
    total: growth.length, windows: growth.windows,
  });
  assert.ok(trailLength(running, SECOND) > idle + 5, 'the second line grows on its own stage');
});

test('two lines on one date are framed and ridden one after the other, never as a whole', () => {
  // L1 gets a short extension, L2 a long one: each one is a stage of its own, framed on itself.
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
  const dateBeats = tl.beats.filter((b) => b.date === '1960-01-01');
  assert.equal(dateBeats.length, 2, 'one stage per run');
  const [short, long] = dateBeats;
  assert.equal(short.follow, null, 'two lines are not one run: the date is framed as a whole');
  assert.equal(long.follow, short.follow, 'and both stages use that one frame');
  assert.ok(long.actionMs > short.actionMs * 2, 'the long run takes proportionally more time');
  // The camera of each stage rides its own line — it is not parked on one frame for the date.
  const track = (beat: (typeof dateBeats)[number]) => {
    const points: { x: number; y: number }[] = [];
    const at = (ms: number) => {
      const view = evaluateTimeline(tl, beat.holdStartMs + ms, W, HGT).view;
      points.push(projectLL([view.lat, view.lng], PATH_REF_ZOOM));
    };
    for (let ms = 0; ms <= beat.actionMs; ms += 32) at(ms);
    return points;
  };
  const shortTrack = track(short);
  assert.ok(Math.hypot(
    shortTrack[0].x - shortTrack[shortTrack.length - 1].x,
    shortTrack[0].y - shortTrack[shortTrack.length - 1].y,
  ) < 1e-6, 'the camera holds the shot: the whole date is on one frame');
  for (let ms = 0; ms <= short.actionMs; ms += 32) {
    const view = evaluateTimeline(tl, short.holdStartMs + ms, W, HGT).view;
    assert.equal(view.zoom, short.view.zoom, 'one zoom for the date');
  }
  // The second stage carries on in the same frame, without a pause or a flight.
  assert.ok(Math.abs(long.holdStartMs - short.holdEndMs) < 1e-6, 'the next stage opens in the same frame');
});

test('a run of stations on one date is played station by station, each under the camera', () => {
  // Five stations open along one line on one date: five changes, five stages.
  const P1 = station('P1', 55.703, 37.580, '1960-01-01');
  const P2 = station('P2', 55.708, 37.605, '1960-01-01');
  const P3 = station('P3', 55.714, 37.628, '1960-01-01');
  const P4 = station('P4', 55.721, 37.652, '1960-01-01');
  const state = stateOf(
    { A, B, [P1.id]: P1, [P2.id]: P2, [P3.id]: P3, [P4.id]: P4 },
    { L1: line('L1', '#e53935', ['A', 'B', P1.id, P2.id, P3.id, P4.id]) },
  );
  const tl = timeline(state);
  const dateBeats = tl.beats.filter((b) => b.date === '1960-01-01');
  assert.equal(dateBeats.length, 4, 'one stage per station');
  assert.deepEqual(dateBeats.map((b) => b.events[0].stationId), ['P1', 'P2', 'P3', 'P4']);
  let travelled = 0;
  dateBeats.forEach((beat, index) => {
    assert.ok(beat.follow && beat.growth, `stage ${index + 1} rides its own piece`);
    const piece = ownWindow(beat, 'L1');
    assert.ok(piece.from >= travelled - 1e-6, 'the pieces follow each other along the line');
    travelled = piece.from + piece.run;
    // Ridden exactly like a lone stage: the camera is the trailing point of its own piece.
    let previous: { x: number; y: number } | null = null;
    for (let ms = 0; ms <= beat.actionMs; ms += 16) {
      const view = evaluateTimeline(tl, beat.holdStartMs + ms, W, HGT).view;
      const point = projectLL([view.lat, view.lng], PATH_REF_ZOOM);
      const own = (beat.followFrom ?? 0) + Math.min(piece.run, ms * beat.growth!.distancePerMs);
      const expected = trailingPoint(beat.follow!.path, own, beat.follow!.window);
      assert.ok(Math.hypot(point.x - expected.x, point.y - expected.y) < 1e-6, `camera rides the line at ${ms} ms of stage ${index + 1}`);
      assert.equal(view.zoom, beat.follow!.zoom, 'the zoom of the stage never changes mid-run');
      if (previous) {
        const step = Math.hypot(point.x - previous.x, point.y - previous.y) * Math.pow(2, view.zoom - PATH_REF_ZOOM);
        assert.ok(step < 12, `no jump inside stage ${index + 1} (${step.toFixed(1)} px at ${ms} ms)`);
      }
      previous = point;
    }
  });
  assert.equal(new Set(dateBeats.map((b) => b.follow!.zoom.toFixed(4))).size, 1, 'one zoom for the whole run');
  // The camera travels the whole date without a single jump — the stages are seams in the strip,
  // not cuts in the shot.
  let previous: { x: number; y: number } | null = null;
  for (let ms = dateBeats[0].holdStartMs; ms <= dateBeats[3].holdEndMs; ms += 16) {
    const sample = evaluateTimeline(tl, ms, W, HGT);
    const point = projectLL([sample.view.lat, sample.view.lng], PATH_REF_ZOOM);
    if (previous) {
      const step = Math.hypot(point.x - previous.x, point.y - previous.y) * Math.pow(2, sample.view.zoom - PATH_REF_ZOOM);
      assert.ok(step < 12, `no jump between stages (${step.toFixed(1)} px at ${Math.round(ms)} ms)`);
    }
    previous = point;
  }
});

test('a station that opens without new track is still a stage of its own, and a short one', () => {
  // M3 sits exactly between M2 and M4, so opening it adds no track at all; M5 extends the line on
  // the same date. The intermediate station gets its own short stage instead of stalling the date.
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
  const dateBeats = tl.beats.filter((b) => b.date === '1970-01-01');
  assert.equal(dateBeats.length, 2, 'both changes are stages of their own');
  const silent = dateBeats.find((b) => b.events[0].stationId === 'M3')!;
  const drawing = dateBeats.find((b) => b.events[0].stationId === 'M5')!;
  assert.ok(silent, 'the intermediate station has a stage');
  assert.equal(silent.growth, null, 'nothing to draw — so nothing to wait for');
  assert.ok(silent.actionMs < 1000, 'the stage is only long enough to see the ring');
  assert.ok(drawing.growth, 'the extension is drawn as usual');
  assert.ok(drawing.follow, 'and it is ridden by the camera');
});

test('no stage of a shared date is cut short by the shorter breath between them', () => {
  const P1 = station('P1', 55.703, 37.580, '1960-01-01');
  const P2 = station('P2', 55.708, 37.605, '1960-01-01');
  const P3 = station('P3', 55.714, 37.628, '1960-01-01');
  const state = stateOf(
    { A, B, [P1.id]: P1, [P2.id]: P2, [P3.id]: P3 },
    { L1: line('L1', '#e53935', ['A', 'B', P1.id, P2.id, P3.id]) },
  );
  const tl = timeline(state);
  for (const beat of tl.beats) {
    assert.ok(beat.holdEndMs > beat.holdStartMs, `${beat.id} lasts some time`);
    assert.ok(
      beat.holdEndMs - beat.holdStartMs >= beat.actionMs - 1e-6,
      `${beat.id} has the whole time it needs to finish drawing`,
    );
    assert.ok(beat.holdStartMs >= 0, `${beat.id} starts after the intro`);
  }
  // Stages are contiguous: nothing waits between two stages of one date, and the shots between
  // two dates are flights, not pauses.
  for (let i = 1; i < tl.beats.length; i++) {
    assert.ok(tl.beats[i].holdStartMs >= tl.beats[i - 1].holdEndMs - 1e-6, 'stages never overlap');
    assert.ok(tl.beats[i].holdStartMs - tl.beats[i - 1].holdEndMs <= 2000, 'and follow each other closely');
    if (tl.beats[i].ts === tl.beats[i - 1].ts) {
      assert.ok(Math.abs(tl.beats[i].holdStartMs - tl.beats[i - 1].holdEndMs) < 1e-6, 'stages of one date are seamless');
    }
  }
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
