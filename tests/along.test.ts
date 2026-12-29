import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppState, LatLng, Line, LineNode, Station, WaypointNode } from '../src/types';
import { ALONG_DEFAULT_GAP, ALONG_REF_ZOOM, interchangeStartedAt, lineLinksAt, lineNodesAt, linesOfStation, projectLL } from '../src/geo';

const station = (id: string, lat: number, lng: number): Station => ({ id, name: id, latlng: [lat, lng], openDate: '1950-01-01' } as Station);
const stop = (id: string): LineNode => ({ type: 'station', id });
const lineOf = (id: string, nodes: LineNode[], extra: Partial<Line> = {}): Line => ({
  id, label: id, title: id, bg: '#e53935', fg: '#ffffff', openDate: '1950-01-01',
  circular: false, smooth: true, nodes, ...extra,
} as Line);

/** A curve with a station in the middle, and a second line that starts away from it. */
const A = station('A', 55.700, 37.500);
const B = station('B', 55.720, 37.560);
const C = station('C', 55.700, 37.620);
const D = station('D', 55.700, 37.480);
const reference = lineOf('REF', [stop('A'), stop('B'), stop('C')]);
const withAlong = (nodes: LineNode[], section: Partial<NonNullable<Line['along']>[number]> = {}): Line => lineOf('NEW', nodes, {
  bit: undefined,
  bg: '#1e88e5',
  along: [{ id: 'sec1', refLineId: 'REF', fromStationId: 'A', toStationId: 'C', ...section }],
} as Partial<Line>);

const stateOf = (newLine: Line): AppState => ({
  stations: { A, B, C, D },
  lines: { REF: reference, NEW: newLine },
  transfers: {}, closures: {}, notes: {}, captions: {},
} as unknown as AppState);

const T = new Date(1960, 0, 1).getTime();
/** Screen px per projected px — what the drawing layers pass in; the gap is a screen distance. */
const SCALE = Math.pow(2, 13 - ALONG_REF_ZOOM);
const px = (p: LatLng) => projectLL(p, ALONG_REF_ZOOM);
/** Perpendicular distance from a point to a polyline, positive to the left of its direction. */
const signedDistToPolyline = (p: LatLng, poly: LatLng[]): number => {
  const q = px(p);
  let best = { d: Infinity, sign: 1 };
  for (let i = 1; i < poly.length; i++) {
    const a = px(poly[i - 1]);
    const b = px(poly[i]);
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const len2 = vx * vx + vy * vy;
    if (len2 < 1e-12) continue;
    const t = Math.max(0, Math.min(1, ((q.x - a.x) * vx + (q.y - a.y) * vy) / len2));
    const d = Math.hypot(q.x - (a.x + vx * t), q.y - (a.y + vy * t));
    if (d >= best.d) continue;
    const cross = vx * (q.y - a.y) - vy * (q.x - a.x);
    best = { d, sign: cross >= 0 ? 1 : -1 };
  }
  return best.d * best.sign;
};
const distToPolyline = (p: LatLng, poly: LatLng[]): number => {
  const q = px(p);
  let best = Infinity;
  for (let i = 1; i < poly.length; i++) {
    const a = px(poly[i - 1]);
    const b = px(poly[i]);
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const len2 = vx * vx + vy * vy;
    const t = len2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((q.x - a.x) * vx + (q.y - a.y) * vy) / len2));
    best = Math.min(best, Math.hypot(q.x - (a.x + vx * t), q.y - (a.y + vy * t)));
  }
  return best;
};
/** All points the along line is actually drawn with, from its first to its last station. */
const alongLinePoints = (line: Line, state: AppState, scale = SCALE): LatLng[] =>
  lineLinksAt(line, state, T, scale).flatMap((link) => link.pts);
const generatedNodes = (line: Line, state: AppState, scale = SCALE): WaypointNode[] =>
  lineNodesAt(line, state, T, scale).filter((n): n is WaypointNode => n.type === 'waypoint');

test('the copied stretch runs beside the other line, a gap away from it', () => {
  const line = withAlong([stop('D'), stop('A'), stop('C')]);
  const state = stateOf(line);
  const refPoints = alongLinePoints(reference, state);
  const nodes = lineNodesAt(line, state, T, SCALE);
  const generated = nodes.filter((n): n is WaypointNode => n.type === 'waypoint');
  assert.ok(generated.length >= 6, 'the stretch is drawn with its own geometry');
  assert.ok(generated.every((n) => n.alongId === 'sec1'), 'and it is generated, not stored');
  // In the middle of the stretch the copy runs exactly one gap away, on one side…
  const middle = generated.slice(Math.floor(generated.length * 0.3), Math.ceil(generated.length * 0.7));
  for (const wp of middle) {
    const gap = signedDistToPolyline(wp.latlng, refPoints) * SCALE;
    assert.ok(Math.abs(Math.abs(gap) - ALONG_DEFAULT_GAP) < 1.5, `gap ${gap.toFixed(2)} px at ${wp.latlng.join(',')}`);
    assert.ok(gap > 0, 'always the same side of the reference track');
  }
  // …and it is pulled back onto both stations, so the two lines meet there and do not overlap.
  const first = signedDistToPolyline(generated[0].latlng, refPoints) * SCALE;
  const last = signedDistToPolyline(generated[generated.length - 1].latlng, refPoints) * SCALE;
  const inner = signedDistToPolyline(middle[0].latlng, refPoints) * SCALE;
  assert.ok(first > 0 && first < inner - 1, `the copy slides out of the first station (${first.toFixed(2)} px)`);
  assert.ok(last > 0 && last < inner - 1, `and back into the last one (${last.toFixed(2)} px)`);
});

test('a stretch can be mirrored to the other side and traversed backwards', () => {
  const forward = withAlong([stop('D'), stop('A'), stop('C')]);
  const mirrored = withAlong([stop('D'), stop('A'), stop('C')], { side: -1 });
  const reversed = withAlong([stop('D'), stop('C'), stop('A')]);
    const refPoints = alongLinePoints(reference, stateOf(forward));
  /** Signed gap of the middle of the copied stretch. */
  const sideOf = (line: Line) => {
    const generated = generatedNodes(line, stateOf(line));
    return signedDistToPolyline(generated[Math.floor(generated.length / 2)].latlng, refPoints) * SCALE;
  };
  const a = sideOf(forward);
  const b = sideOf(mirrored);
  assert.ok(Math.abs(a) > ALONG_DEFAULT_GAP / 2, 'the copy is not on the reference track');
  assert.ok(Math.abs(a + b) < 1.5, `the mirrored copy sits on the opposite side (${a.toFixed(1)} vs ${b.toFixed(1)})`);
  // Reversing the two stations gives the same stretch, drawn the other way round.
  const pointsOf = (line: Line) => generatedNodes(line, stateOf(line)).map((n) => n.latlng);
  const straight = pointsOf(reversed);
  const forwards = pointsOf(forward);
  assert.equal(straight.length, forwards.length, 'the same geometry either way');
  straight.forEach((p, i) => {
    assert.ok(distToPolyline(p, forwards) < 0.5, `point ${i} of the reversed copy is on the same track`);
  });
});

test('stations in between are not stops of the copied line and never become transfers', () => {
  const line = withAlong([stop('D'), stop('A'), stop('C')]);
  const state = stateOf(line);
  // B is served by the reference line only — counted once, not an interchange.
  assert.deepEqual(linesOfStation(state, 'B', T), ['REF']);
  assert.equal(interchangeStartedAt('B', state, T), false, 'the copy passing B makes no transfer');
  // The two ends are stops of both lines, so they do read as interchanges.
  assert.deepEqual(linesOfStation(state, 'A', T).sort(), ['NEW', 'REF']);
  assert.equal(interchangeStartedAt('A', state, T), true);
  assert.equal(interchangeStartedAt('C', state, T), true);
  // The line's own stops are just the ones it was given.
  const stops = lineNodesAt(line, state, T, SCALE).filter((n) => n.type === 'station').map((n) => n.id);
  assert.deepEqual(stops, ['D', 'A', 'C']);
});

test('the line keeps its own route up to the first station of the stretch', () => {
  const line = withAlong([stop('D'), stop('A'), stop('C')]);
  const state = stateOf(line);
  const nodes = lineNodesAt(line, state, T, SCALE);
  const ids = nodes.map((n) => (n.type === 'station' ? n.id : 'wp'));
  assert.deepEqual(ids.slice(0, 2), ['D', 'A'], 'the approach to the first station is untouched');
  assert.equal(ids[ids.length - 1], 'C');
  assert.ok(!ids.includes('B'), 'the reference line keeps its stations');
});

test('a line without stretches has no generated nodes', () => {
  const line = lineOf('NEW', [stop('D'), stop('A'), stop('C')], { bg: '#1e88e5' });
  const nodes = lineNodesAt(line, stateOf(line), T, SCALE);
  assert.deepEqual(nodes.map((n) => (n.type === 'station' ? n.id : 'wp')), ['D', 'A', 'C']);
});

test('the stretch is invisible before the line reaches its stations', () => {
  const line = withAlong([
    { type: 'station', id: 'D', openDate: '1950-01-01' },
    { type: 'station', id: 'A', openDate: '1970-01-01' },
    { type: 'station', id: 'C', openDate: '1970-01-01' },
  ]);
  const state = stateOf(line);
  const before = lineNodesAt(line, state, new Date(1965, 0, 1).getTime(), SCALE);
  assert.ok(!before.some((n) => n.type === 'waypoint'), 'no copied geometry yet');
  const after = lineNodesAt(line, state, new Date(1975, 0, 1).getTime(), SCALE);
  assert.ok(after.filter((n) => n.type === 'waypoint').length >= 6, 'and it appears with the stops');
});

test('the gap is a screen distance: it does not grow when the map is zoomed in', () => {
  const line = withAlong([stop('D'), stop('A'), stop('C')]);
  const state = stateOf(line);
  const refPoints = alongLinePoints(reference, state);
  const middleGap = (scale: number) => {
    const generated = generatedNodes(line, state, scale);
    const wp = generated[Math.floor(generated.length / 2)];
    return Math.abs(signedDistToPolyline(wp.latlng, refPoints)) * scale;
  };
  const near = middleGap(4);
  const far = middleGap(32);
  assert.ok(Math.abs(near - ALONG_DEFAULT_GAP) < 1.5, `gap ${near.toFixed(2)} px when zoomed out`);
  assert.ok(Math.abs(far - ALONG_DEFAULT_GAP) < 1.5, `gap ${far.toFixed(2)} px when zoomed in`);
});
