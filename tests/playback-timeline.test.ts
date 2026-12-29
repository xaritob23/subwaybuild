import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppState, LatLng, Line, LineNode, Station } from '../src/types';
import { DEFAULT_PLAYER_SETTINGS } from '../src/types';
import { normalizeTrackGrowthSpeed } from '../src/playerSettings';
import { projectLL } from '../src/geo';
import { measurePath, PATH_REF_ZOOM, projectPath, slicePath, vertexAtDistance, type MeasuredPath, type PathPoint } from '../src/playback/path';
import { drawScene } from '../src/playback/render';
import { buildTimeline, evaluateTimeline, remapTimelineTime, type TimelineSample } from '../src/playback/timeline';
import { lineTrackAt } from '../src/playback/track';
import { computeNetworkStats } from '../src/playback/stats';

const W = 960;
const H = 600;
const station = (id: string, lat: number, lng: number, date: string): Station => ({
  id, name: id, latlng: [lat, lng], openDate: date,
});
const stop = (id: string): LineNode => ({ type: 'station', id });
const waypoint = (id: string, lat: number, lng: number, date: string): LineNode => ({
  type: 'waypoint', id, latlng: [lat, lng], events: [{ id: `${id}_0`, date, latlng: [lat, lng] }],
});
// The first three stations carry no date of their own, so the line opens as one event (and the
// camera can ride its tip); a date that opens several stations plays them one by one instead.
const stations: Record<string, Station> = {
  A: station('A', 55.70, 37.50, ''),
  B: station('B', 55.70, 37.55, ''),
  C: station('C', 55.73, 37.55, ''),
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
const gap = (a: PathPoint, b: PathPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const zoomFactor = (zoom: number) => Math.pow(2, zoom - PATH_REF_ZOOM);
const cameraPx = (sample: TimelineSample) => px([sample.view.lat, sample.view.lng], sample.view.zoom);
const tipAt = (path: MeasuredPath, distance: number) => {
  const vertices = slicePath(path.points, 0, vertexAtDistance(path.distances, distance));
  return vertices[vertices.length - 1] ?? path.points[0];
};

const drawSample = (ctx: CanvasRenderingContext2D, sample: TimelineSample, fixture: AppState) => {
  drawScene(ctx, {
    w: W, h: H, dark: false, showMapBg: false, showLegend: false, simT: sample.simT,
    view: sample.view, focusBeat: sample.focusBeat, focusAlpha: 0, actionProgress: sample.actionProgress,
    eventProgress: sample.eventProgress, actionTs: sample.actionTs, showNames: false, nowMs: sample.uMs,
    stationScale: 1, lineWidth: 1, nameScale: 1, showLineNumbers: false,
    growthDistance: sample.growthDistance, actionMs: sample.focusBeat?.actionMs,
  }, fixture);
};

function drawnLengths(sample: TimelineSample, fixture: AppState) {
  const lengths = new Map<string, number>();
  let last: PathPoint | null = null;
  let length = 0;
  const values: Record<string, unknown> = {
    beginPath: () => { last = null; length = 0; },
    moveTo: (x: number, y: number) => { last = { x, y }; },
    lineTo: (x: number, y: number) => {
      if (last) length += gap(last, { x, y });
      last = { x, y };
    },
    stroke: () => {
      const color = String(values.strokeStyle);
      lengths.set(color, (lengths.get(color) ?? 0) + length);
    },
    measureText: () => ({ width: 18 }),
  };
  const ctx = new Proxy(values, { get: (target, key: string) => target[key] ?? (() => undefined) }) as unknown as CanvasRenderingContext2D;
  drawSample(ctx, sample, fixture);
  return lengths;
}

function straightFixture(span = 0.18): AppState {
  const date = '1950-01-01';
  return {
    stations: {
      A: station('A', 55.70, 37.50, ''),
      B: station('B', 55.70, 37.50 + span * 0.01, ''),
      C: station('C', 55.70, 37.50 + span, ''),
    },
    lines: { L: { ...line, nodes: [stop('A'), stop('B'), stop('C')] } },
  };
}

test('growth speed is independent of camera mode and other events', () => {
  const slow = timeline(true, 0.5);
  const fast = timeline(true, 2);
  const framed = timeline(false, 0.5);
  const slowOpening = beatOn(slow, '1950-01-01');
  const fastOpening = beatOn(fast, '1950-01-01');
  const framedOpening = beatOn(framed, '1950-01-01');
  assert.ok(slowOpening.growth && slowOpening.follow);
  assert.equal(slowOpening.actionMs, fastOpening.actionMs * 4);
  assert.equal(framedOpening.actionMs, slowOpening.actionMs);
  assert.equal(framedOpening.follow, null);

  // A date that draws no track at all (a rename) keeps the shortest stage…
  assert.equal(beatOn(slow, '1970-01-01').actionMs, 750);
  assert.equal(beatOn(fast, '1970-01-01').actionMs, 750);
  // …while a closure and a reopening are drawn for their own time, proportional to the speed.
  for (const date of ['1980-01-01', '1981-01-01']) {
    const slowClosure = beatOn(slow, date);
    const fastClosure = beatOn(fast, date);
    assert.ok(slowClosure.growth && fastClosure.growth, 'the track is withdrawn and grown again on screen');
    assert.equal(slowClosure.actionMs, fastClosure.actionMs * 4);
    assert.equal(fastClosure.actionMs, (fastClosure.actionMs / 750 > 0 ? fastClosure.actionMs : 0));
  }
  const duringGrowth = evaluateTimeline(slow, slowOpening.holdStartMs + 750, W, H);
  assert.equal(duringGrowth.eventProgress, 1);
  assert.ok(duringGrowth.actionProgress < 1);
});

test('the stripe keeps everything an earlier stage of the same date has drawn', () => {
  // Three stations open on one date: three stages, and the track of each one stays on the map
  // when the camera moves on to the next — no snap back to where the date started.
  const extra: Station[] = [
    station('K1', 55.785, 37.60, '1990-01-01'),
    station('K2', 55.800, 37.63, '1990-01-01'),
    station('K3', 55.815, 37.66, '1990-01-01'),
  ];
  const fixture: AppState = {
    ...state,
    stations: { ...state.stations, ...Object.fromEntries(extra.map((s) => [s.id, s])) },
    lines: { L: { ...line, nodes: [...line.nodes, ...extra.map((s) => stop(s.id))] } },
  };
  const tl = buildTimeline(fixture, W, H, { follow: true, trackGrowthSpeed: 0.5 });
  const dateBeats = tl.beats.filter((b) => b.date === '1990-01-01');
  assert.equal(dateBeats.length, 3, 'one stage per station');
  let previousEnd = 0;
  dateBeats.forEach((beat, index) => {
    assert.ok(beat.growth && beat.follow, `stage ${index + 1} draws and rides its own piece`);
    const openingDrawn = drawnLengths(evaluateTimeline(tl, beat.holdStartMs, W, H), fixture).get(line.bg) ?? 0;
    assert.ok(
      openingDrawn >= previousEnd - 1e-6,
      `stage ${index + 1} opens with the track of the earlier stages (${openingDrawn.toFixed(1)} < ${previousEnd.toFixed(1)})`,
    );
    const endDrawn = drawnLengths(evaluateTimeline(tl, beat.holdStartMs + beat.actionMs, W, H), fixture).get(line.bg) ?? 0;
    assert.ok(endDrawn > openingDrawn + 1, `stage ${index + 1} grows its own piece`);
    previousEnd = endDrawn;
  });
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
  assert.ok(beat.growth && sample.actionProgress < 1);
  assert.equal(sample.eventProgress, 1);
  const track = lineTrackAt(line, combined, sample.simT, sample.actionTs, sample.actionProgress, sample.eventProgress);
  assert.ok(track);
  const index = track.validNodes.findIndex((node) => node.id === 'C');
  assert.deepEqual(track.fullPath[index - track.origin], moved.latlng);
  assert.deepEqual(beat.growth.distancesByLine.get('L'), measurePath(projectPath(track.fullPath)).distances);
});

test('camera and line keep the same pace on a straight with uneven spacing', () => {
  const fixture = straightFixture();
  const tl = buildTimeline(fixture, W, H, { follow: true, trackGrowthSpeed: 0.5 });
  const beat = beatOn(tl, '1950-01-01');
  assert.ok(beat.growth && beat.follow);
  const pace = beat.growth.distancePerMs * zoomFactor(beat.follow.zoom);
  assert.ok(Math.abs(pace - 0.21) < 1e-9);

  const dt = 32;
  assert.ok(beat.actionMs - beat.follow.smoothingMs > dt);
  for (let elapsed = beat.follow.smoothingMs; elapsed < beat.actionMs - dt; elapsed += 128) {
    const a = evaluateTimeline(tl, beat.holdStartMs + elapsed, W, H);
    const b = evaluateTimeline(tl, beat.holdStartMs + elapsed + dt, W, H);
    const lineA = drawnLengths(a, fixture).get(line.bg) ?? 0;
    const lineB = drawnLengths(b, fixture).get(line.bg) ?? 0;
    assert.ok(Math.abs(lineA - elapsed * pace) < 1e-5, 'rendered length must be proportional to elapsed time');
    assert.ok(Math.abs(gap(cameraPx(a), cameraPx(b)) - (lineB - lineA)) < 1e-5, 'camera and growing track must advance equally');
  }
});

test('a curved track grows by equal distances for equal time steps', () => {
  const fixture = { ...state, lines: { L: { ...line, smooth: true } } };
  const tl = buildTimeline(fixture, W, H, { follow: true, trackGrowthSpeed: 0.5 });
  const beat = beatOn(tl, '1950-01-01');
  assert.ok(beat.follow && beat.growth);
  const scale = zoomFactor(beat.follow.zoom);
  for (let elapsed = 80; elapsed < beat.actionMs; elapsed += 80) {
    const frame = evaluateTimeline(tl, beat.holdStartMs + elapsed, W, H);
    const drawn = drawnLengths(frame, fixture).get(line.bg) ?? 0;
    assert.ok(Math.abs(drawn - elapsed * beat.growth.distancePerMs * scale) < 1e-5);
  }
});

test('two ends grow at the same pace and the shorter one finishes first', () => {
  // One event extends both ends at once (alignment points added together): the two tips have to
  // advance by the same distance per millisecond, and the shorter end is simply done sooner.
  const fixture: AppState = {
    stations: {
      A: station('A', 55.70, 37.51, ''),
      B: station('B', 55.70, 37.514, ''),
    },
    lines: {
      L: {
        ...line,
        nodes: [waypoint('w1', 55.70, 37.50, '1960-01-01'), stop('A'), stop('B'), waypoint('w2', 55.70, 37.64, '1960-01-01')],
      },
    },
  };
  const tl = buildTimeline(fixture, W, H, { follow: true });
  const beat = beatOn(tl, '1960-01-01');
  assert.ok(beat.growth && beat.follow);
  const head = gap(px([55.70, 37.51], PATH_REF_ZOOM), px([55.70, 37.50], PATH_REF_ZOOM));
  const tail = gap(px([55.70, 37.514], PATH_REF_ZOOM), px([55.70, 37.64], PATH_REF_ZOOM));
  const already = gap(px([55.70, 37.51], PATH_REF_ZOOM), px([55.70, 37.514], PATH_REF_ZOOM));
  assert.ok(head < tail, 'the head end is the shorter one here');
  const scale = zoomFactor(beat.follow.zoom);
  for (const distance of [head / 2, head * 1.8]) {
    const frame = evaluateTimeline(tl, beat.holdStartMs + distance / beat.growth.distancePerMs, W, H);
    const drawn = drawnLengths(frame, fixture).get(line.bg) ?? 0;
    assert.ok(Math.abs(drawn - (already + Math.min(distance, head) + Math.min(distance, tail)) * scale) < 1e-5);
  }
});

test('short and long runs have the same speed without a time cap', () => {
  const short = beatOn(buildTimeline(straightFixture(0.0001), W, H, { follow: true, trackGrowthSpeed: 1 }), '1950-01-01');
  const long = beatOn(buildTimeline(straightFixture(), W * 4, H * 4, { follow: true, trackGrowthSpeed: 1 }), '1950-01-01');
  assert.ok(short.follow && short.growth && long.follow && long.growth);
  assert.ok(short.actionMs < 1000 && long.actionMs > 7000);
  for (const beat of [short, long]) {
    assert.ok(beat.follow && beat.growth);
    assert.ok(Math.abs(beat.growth.length * zoomFactor(beat.follow.zoom) / beat.actionMs - 0.42) < 1e-9);
  }
});

test('a straight crossing the canvas is drawn with both vertices out of view', () => {
  const base = straightFixture();
  const fixture = { ...base, lines: { L: { ...base.lines.L, nodes: [stop('A'), stop('C')] } } };
  const tl = buildTimeline(fixture, W, H);
  const beat = beatOn(tl, '1950-01-01');
  const sample = evaluateTimeline(tl, beat.holdStartMs + beat.actionMs / 2, W, H);
  const view = { lat: 55.70, lng: 37.59, zoom: 17 };
  assert.ok(sample.growthDistance !== null);
  const drawn = drawnLengths({ ...sample, view }, fixture).get(line.bg) ?? 0;
  assert.ok(Math.abs(drawn - sample.growthDistance * zoomFactor(view.zoom)) < 1e-5);
});

test('follow camera remains nearby and settles after the line is complete', () => {
  const tl = timeline(true, 0.5);
  const beat = beatOn(tl, '1950-01-01');
  assert.ok(beat.follow);
  const follow = beat.follow;
  const scale = zoomFactor(follow.zoom);
  const start = evaluateTimeline(tl, beat.holdStartMs, W, H);
  assert.ok(gap(px([start.view.lat, start.view.lng], PATH_REF_ZOOM), follow.path.points[0]) * scale < 0.001);

  for (let elapsed = 0; elapsed < beat.actionMs; elapsed += 16) {
    const sample = evaluateTimeline(tl, beat.holdStartMs + elapsed, W, H);
    assert.ok(sample.growthDistance !== null);
    const tip = tipAt(follow.path, sample.growthDistance);
    const offset = gap(px([sample.view.lat, sample.view.lng], PATH_REF_ZOOM), tip) * scale;
    assert.ok(offset < Math.min(W, H) * 0.2 + 0.001, `camera too far from tip: ${offset}`);
    assert.deepEqual(sample, evaluateTimeline(tl, beat.holdStartMs + elapsed, W, H));
  }

  const done = evaluateTimeline(tl, beat.holdStartMs + beat.actionMs, W, H);
  const gliding = evaluateTimeline(tl, beat.holdStartMs + beat.actionMs + follow.smoothingMs / 2, W, H);
  const settled = evaluateTimeline(tl, beat.holdStartMs + beat.actionMs + follow.smoothingMs, W, H);
  const tip = follow.path.points[follow.path.points.length - 1];
  const distance = (view: typeof done.view) => gap(px([view.lat, view.lng], PATH_REF_ZOOM), tip) * scale;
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
  assert.ok(beat.follow && beat.growth);
  const follow = beat.follow;
  const smooth: PathPoint[] = [];
  const raw: PathPoint[] = [];
  const dt = 10;
  for (let elapsed = 0; elapsed < beat.actionMs + follow.smoothingMs; elapsed += dt) {
    const sample = evaluateTimeline(tl, beat.holdStartMs + elapsed, W, H);
    assert.ok(sample.growthDistance !== null);
    const point = px([sample.view.lat, sample.view.lng], PATH_REF_ZOOM);
    const previous = smooth[smooth.length - 1];
    if (previous) assert.ok(gap(previous, point) <= beat.growth.distancePerMs * dt + 1e-7, 'camera must not catch up faster than the line');
    smooth.push(point);
    raw.push(tipAt(follow.path, sample.growthDistance));
  }
  const maxTurn = (points: PathPoint[]) => {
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
      drawSample(ctx, sample, state);
    }
  }
});
test('the statistics counter grows while the stations of a beat open', () => {
  const tl = timeline(true, 0.5);
  const beat = tl.beats.find((b) => b.date === '1960-01-01');
  assert.ok(beat, 'the fixture has a 1960 beat');
  const ts = beat.ts;
  const full = computeNetworkStats(state, ts, 'total');
  assert.equal(full.totalStations, 4);

  // Mimic the reveal: A, B and C existed before the beat, D pops in during it.
  const appeared = new Set(['A', 'B', 'C']);
  const before = computeNetworkStats(state, ts, 'total', appeared);
  appeared.add('D');
  const after = computeNetworkStats(state, ts, 'total', appeared);
  assert.equal(before.totalStations, 3);
  assert.ok(before.totalStations < after.totalStations, 'the counter ticks up during the event');
  assert.equal(after.totalStations, full.totalStations);
  assert.ok(before.totalKm <= full.totalKm, 'the length column never runs ahead of the map');
  assert.ok(after.totalKm >= before.totalKm);
});
