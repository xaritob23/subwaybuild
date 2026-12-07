import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppState, LatLng, Line, LineNode, Station } from '../src/types';
import { DEFAULT_PLAYER_SETTINGS } from '../src/types';
import { normalizeTrackGrowthSpeed } from '../src/playerSettings';
import { projectLL } from '../src/geo';
import { drawScene } from '../src/playback/render';
import { buildTimeline, evaluateTimeline, remapTimelineTime } from '../src/playback/timeline';
import { lineTrackAt, pointAlong } from '../src/playback/track';

const W = 960;
const H = 600;
const station = (id: string, lat: number, lng: number, date: string): Station => ({
  id, name: id, latlng: [lat, lng], openDate: date,
});
const stop = (id: string): LineNode => ({ type: 'station', id });
const stations: Record<string, Station> = {
  A: station('A', 55.70, 37.50, '1950-01-01'),
  B: station('B', 55.70, 37.55, '1950-01-01'),
  C: station('C', 55.73, 37.55, '1950-01-01'),
  D: station('D', 55.76, 37.62, '1960-01-01'),
};
const line: Line = {
  id: 'L', label: '1', title: 'Test line', bg: '#e53935', fg: '#ffffff',
  openDate: '1950-01-01', circular: false, smooth: false,
  nodes: [stop('A'), stop('B'), stop('C'), stop('D')],
  renames: [{ id: 'rename', date: '1970-01-01', title: 'Renamed line' }],
};
const state: AppState = {
  stations, lines: { L: line }, transfers: {},
  closures: {
    closure: { id: 'closure', closeDate: '1980-01-01', reopenDate: '1981-01-01', stationIds: [],
      segments: [{ lineId: 'L', fromStationId: 'B', toStationId: 'C' }] },
  },
};

const timeline = (follow: boolean, speed: number) => buildTimeline(state, W, H, { follow, trackGrowthSpeed: speed });
const beatOn = (tl: ReturnType<typeof timeline>, date: string) => {
  const beat = tl.beats.find((b) => b.date === date);
  assert.ok(beat, `missing beat for ${date}`);
  return beat;
};
const px = (p: LatLng, zoom: number) => projectLL(p, zoom);
const gap = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

test('growth speed is independent of camera mode and other events', () => {
  const slow = timeline(true, 0.5);
  const fast = timeline(true, 2);
  const framed = timeline(false, 0.5);
  const slowOpening = beatOn(slow, '1950-01-01');
  const fastOpening = beatOn(fast, '1950-01-01');
  const framedOpening = beatOn(framed, '1950-01-01');
  assert.ok(slowOpening.hasGrowth && slowOpening.follow);
  assert.ok(Math.abs(slowOpening.actionMs - fastOpening.actionMs * 4) <= 2);
  assert.equal(framedOpening.actionMs, slowOpening.actionMs);
  assert.equal(framedOpening.follow, null);

  for (const date of ['1970-01-01', '1980-01-01', '1981-01-01']) {
    assert.equal(beatOn(slow, date).actionMs, 750);
    assert.equal(beatOn(fast, date).actionMs, 750);
  }
  const duringGrowth = evaluateTimeline(slow, slowOpening.holdStartMs + 750, W, H);
  assert.equal(duringGrowth.eventProgress, 1);
  assert.ok(duringGrowth.actionProgress < 1);
});

test('a simultaneous relocation finishes independently of slow track growth', () => {
  const moved: Station = {
    ...stations.C,
    latlng: [55.735, 37.565],
    moves: [
      { id: 'start', date: null, latlng: stations.C.latlng },
      { id: 'move', date: '1960-01-01', latlng: [55.735, 37.565] },
    ],
  };
  const combined: AppState = { ...state, stations: { ...stations, C: moved } };
  const tl = buildTimeline(combined, W, H, { follow: true, trackGrowthSpeed: 0.5 });
  const beat = beatOn(tl, '1960-01-01');
  const sample = evaluateTimeline(tl, beat.holdStartMs + 750, W, H);
  assert.ok(beat.hasGrowth && sample.actionProgress < 1);
  assert.equal(sample.eventProgress, 1);
  const track = lineTrackAt(line, combined, sample.simT, sample.actionTs, sample.actionProgress, sample.eventProgress);
  assert.ok(track);
  const index = track.validNodes.findIndex((node) => node.id === 'C');
  assert.deepEqual(track.fullPath[index - track.origin], moved.latlng);
});

test('follow camera remains nearby and settles after the line is complete', () => {
  const tl = timeline(true, 0.5);
  const beat = beatOn(tl, '1950-01-01');
  assert.ok(beat.follow);
  const follow = beat.follow;
  const start = evaluateTimeline(tl, beat.holdStartMs, W, H);
  assert.ok(gap(px([start.view.lat, start.view.lng], follow.zoom), px(follow.pts[0], follow.zoom)) < 0.001);

  for (let elapsed = 0; elapsed < beat.actionMs; elapsed += 16) {
    const sample = evaluateTimeline(tl, beat.holdStartMs + elapsed, W, H);
    const tip = pointAlong(follow.pts, sample.actionEase);
    const offset = gap(px([sample.view.lat, sample.view.lng], follow.zoom), px(tip, follow.zoom));
    assert.ok(offset < Math.min(W, H) * 0.2 + 0.001, `camera too far from tip: ${offset}`);
    assert.deepEqual(sample, evaluateTimeline(tl, beat.holdStartMs + elapsed, W, H));
  }

  const done = evaluateTimeline(tl, beat.holdStartMs + beat.actionMs, W, H);
  const gliding = evaluateTimeline(tl, beat.holdStartMs + beat.actionMs + follow.smoothingMs / 2, W, H);
  const settled = evaluateTimeline(tl, beat.holdStartMs + beat.actionMs + follow.smoothingMs, W, H);
  const tip = px(follow.pts[follow.pts.length - 1], follow.zoom);
  const distance = (view: typeof done.view) => gap(px([view.lat, view.lng], follow.zoom), tip);
  assert.ok(distance(done.view) > 0.01, 'camera should continue gliding after the track stops');
  assert.ok(distance(gliding.view) < distance(done.view));
  assert.ok(distance(settled.view) < 0.001);

  const beforeNext = evaluateTimeline(tl, beat.holdEndMs, W, H);
  const afterNext = evaluateTimeline(tl, beat.holdEndMs + 0.01, W, H);
  assert.ok(gap(px([beforeNext.view.lat, beforeNext.view.lng], follow.zoom),
    px([afterNext.view.lat, afterNext.view.lng], follow.zoom)) < 0.01);
});

test('smoothing reduces abrupt camera turns on a sharp track', () => {
  const tl = timeline(true, 0.5);
  const beat = beatOn(tl, '1950-01-01');
  assert.ok(beat.follow);
  const follow = beat.follow;
  const smooth: { x: number; y: number }[] = [];
  const raw: { x: number; y: number }[] = [];
  for (let elapsed = beat.actionMs * 0.3; elapsed < beat.actionMs * 0.7; elapsed += 10) {
    const sample = evaluateTimeline(tl, beat.holdStartMs + elapsed, W, H);
    smooth.push(px([sample.view.lat, sample.view.lng], follow.zoom));
    raw.push(px(pointAlong(follow.pts, sample.actionEase), follow.zoom));
  }
  const maxTurn = (points: { x: number; y: number }[]) => {
    let max = 0;
    for (let i = 1; i < points.length - 1; i++) {
      max = Math.max(max, Math.hypot(points[i + 1].x - 2 * points[i].x + points[i - 1].x,
        points[i + 1].y - 2 * points[i].y + points[i - 1].y));
    }
    return max;
  };
  assert.ok(maxTurn(smooth) < maxTurn(raw) * 0.5, 'camera should round the sharp corner');
});

test('rebuilding a timeline retains the same beat and drawing progress', () => {
  const previous = timeline(true, 0.5);
  const next = timeline(false, 2);
  const beat = beatOn(previous, '1960-01-01');
  const time = beat.holdStartMs + beat.actionMs * 0.42;
  const before = evaluateTimeline(previous, time, W, H);
  const mapped = remapTimelineTime(previous, next, time);
  const after = evaluateTimeline(next, mapped, W, H);
  assert.equal(after.focusBeat?.date, before.focusBeat?.date);
  assert.ok(Math.abs(after.actionProgress - before.actionProgress) < 1e-9);
  assert.equal(remapTimelineTime(previous, next, previous.totalDurationMs), next.totalDurationMs);
});

test('older and invalid settings use a safe drawing speed', () => {
  assert.equal(DEFAULT_PLAYER_SETTINGS.trackGrowthSpeed, 0.5);
  assert.equal(normalizeTrackGrowthSpeed(undefined), 0.5);
  assert.equal(normalizeTrackGrowthSpeed(-1), 0.5);
  assert.equal(normalizeTrackGrowthSpeed(0.01), 0.1);
  assert.equal(normalizeTrackGrowthSpeed(10), 3);
  assert.equal(normalizeTrackGrowthSpeed('0.8'), 0.8);
});

test('both camera modes render throughout the timeline', () => {
  const values: Record<string, unknown> = {};
  const ctx = new Proxy(values, {
    get: (target, key: string) => key === 'measureText' ? () => ({ width: 18 }) :
      (key in target ? target[key] : () => undefined),
    set: (target, key: string, value: unknown) => { target[key] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
  for (const follow of [false, true]) {
    const tl = timeline(follow, 0.5);
    for (let time = 0; time <= tl.totalDurationMs; time += 113) {
      const sample = evaluateTimeline(tl, time, W, H);
      assert.ok([sample.view.lat, sample.view.lng, sample.view.zoom].every(Number.isFinite));
      drawScene(ctx, {
        w: W, h: H, dark: false, showMapBg: false, showLegend: false, simT: sample.simT,
        view: sample.view, focusBeat: null, focusAlpha: 0, actionProgress: sample.actionProgress,
        eventProgress: sample.eventProgress, actionTs: sample.actionTs, showNames: false, nowMs: time,
        stationScale: 1, lineWidth: 1, nameScale: 1, showLineNumbers: false,
        actionEase: sample.actionEase, actionMs: sample.focusBeat?.actionMs,
      }, state);
    }
  }
});