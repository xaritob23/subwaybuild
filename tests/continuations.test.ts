import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppState, LatLng, Line, LineNode, NetworkClosure, Station, WaypointNode } from '../src/types';
import { cutNodeIndices, lineLinksAt, lineNodesAt, parseDate, retiredTracesAt } from '../src/geo';
import { branchGrowthAt, closureRunsAt, lineTrackAt, trackSegments } from '../src/playback/track';
import { buildTimeline, evaluateTimeline } from '../src/playback/timeline';
import { drawScene } from '../src/playback/render';

const DATE = '2000-01-01';
const before = parseDate('1999-01-01')!;
const after = parseDate('2001-01-01')!;
const later = parseDate('2005-01-01')!;
const pos = (lng: number): LatLng => [45, lng];
const station = (id: string, lng: number, date = '1990-01-01'): Station => ({ id, name: id, latlng: pos(lng), openDate: date });
const stop = (id: string, extra: Partial<Extract<LineNode, { type: 'station' }>> = {}): LineNode => ({ type: 'station', id, ...extra });
const wp = (id: string, lng: number, extra: Partial<WaypointNode> = {}): WaypointNode => ({
  type: 'waypoint', id, latlng: pos(lng), events: [{ date: extra.branchFrom ?? '1990-01-01', latlng: pos(lng) }], ...extra,
});

function network(dir: 'after' | 'before', withNewStation = false): AppState {
  const stations: Record<string, Station> = {
    A: station('A', -93.10), B: station('B', -93.05), C: station('C', -92.95),
    N: station('N', dir === 'after' ? -93.025 : -93.075, '2005-01-01'),
  };
  const newNodes: LineNode[] = dir === 'after'
    ? [wp('new1', -93.045, { branchFrom: DATE }), wp('new2', -93.03, { branchFrom: DATE })]
    : [wp('new2', -93.085, { branchFrom: DATE }), wp('new1', -93.065, { branchFrom: DATE })];
  const branchStation = stop('N', { branchFrom: DATE });
  const old = [wp('old1', -93.035, { retiredBy: 'closure' }), wp('old2', -93.005, { retiredBy: 'closure' })];
  const nodes: LineNode[] = dir === 'after'
    ? [stop('A'), stop('B'), ...newNodes, ...(withNewStation ? [branchStation] : []), ...old, stop('C', { breakFrom: DATE })]
    : [stop('A'), ...old, ...(withNewStation ? [branchStation] : []), ...newNodes, stop('B', { breakFrom: DATE }), stop('C')];
  const line: Line = { id: 'L', label: '1', title: 'Test', bg: '#123456', fg: '#ffffff',
    nodes, openDate: '1990-01-01', circular: false, smooth: true };
  const closure: NetworkClosure = { id: 'closure', closeDate: DATE, stationIds: [],
    segments: [{ lineId: 'L', fromStationId: dir === 'after' ? 'B' : 'A', toStationId: dir === 'after' ? 'C' : 'B' }],
    continuations: [{ lineId: 'L', anchorId: 'B', farId: dir === 'after' ? 'C' : 'A', cutId: dir === 'after' ? 'C' : 'B', dir }],
    disappearAfterMonths: 0 };
  return { stations, lines: { L: line }, closures: { closure }, transfers: {} };
}

for (const dir of ['after', 'before'] as const) {
  for (const withNewStation of [false, true]) {
    test(`continue ${dir} with ${withNewStation ? 'new station' : 'waypoints only'}`, () => {
      const state = network(dir, withNewStation);
      const line = state.lines.L;
      const oldLink = dir === 'after' ? 'L:B:C' : 'L:A:B';
      const oldLinks = lineLinksAt(line, state, before);
      assert.ok(oldLinks.some((l) => l.key === oldLink && l.pts.length > 2), 'old route is intact before closure');
      assert.ok(!lineNodesAt(line, state, before).some((n) => n.branchFrom), 'branch is absent before its date');

      const links = lineLinksAt(line, state, after);
      assert.ok(!links.some((l) => l.key === oldLink && l.closed), 'new route is not covered by the old closure');
      assert.ok(links.some((l) => l.pts.some((p) => p[1] === state.lines.L.nodes.find((n) => n.id === 'new1')?.latlng?.[1])), 'new branch stays on the map');
      assert.equal(retiredTracesAt(line, state, parseDate(DATE)!).length, 1, 'old route remains a grey trace');
      assert.equal(retiredTracesAt(line, state, after).length, 0, 'immediate trace disappears after the event date');

      const track = lineTrackAt(line, state, after, null, 1)!;
      const segments = trackSegments(line, state, track, after);
      assert.equal(segments.filter((s) => s.cut).length, 1, 'exactly the original link is severed');
      const cut = segments.find((s) => s.cut)!;
      assert.equal(dir === 'after' ? cut.b : cut.a, dir === 'after' ? 'C' : 'A');
      if (withNewStation) {
        const laterTrack = lineTrackAt(line, state, later, null, 1)!;
        assert.ok(trackSegments(line, state, laterTrack, later).some((s) => !s.cut && (s.a === 'N' || s.b === 'N')));
      }
      const cutVertex = [...cutNodeIndices(line, state, track.subNodes, after)][0];
      assert.ok(cutVertex !== undefined, 'smoothing knows where the disconnected routes separate');
    });
  }
}

test('a new branch station connects to the selected anchor after it opens (both directions)', () => {
  for (const dir of ['after', 'before'] as const) {
    const state = network(dir, true);
    const links = lineLinksAt(state.lines.L, state, later);
    assert.ok(links.some((l) => (l.key === 'L:B:N' || l.key === 'L:N:B') && !l.closed), `${dir}: new station connects to B`);
    assert.ok(!links.some((l) => l.key === (dir === 'after' ? 'L:N:C' : 'L:A:N')), `${dir}: branch does not rejoin the far end`);
  }
});

test('branch growth starts at the chosen station and gradually draws interior waypoints', () => {
  for (const dir of ['after', 'before'] as const) {
    const state = network(dir, true);
    const runs = branchGrowthAt(state, parseDate(DATE)!);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].anchorId, 'B');
    assert.equal(runs[0].oldDistance, 0);
    assert.ok(runs[0].path.length > 0);
    const timeline = buildTimeline(state, 960, 600, { follow: true, trackGrowthSpeed: 0.5 });
    const beat = timeline.beats.find((b) => b.date === DATE)!;
    assert.ok(beat.growth, `${dir}: closure date has a distance clock`);
    const start = evaluateTimeline(timeline, beat.holdStartMs, 960, 600);
    const middle = evaluateTimeline(timeline, beat.holdStartMs + beat.actionMs * 0.5, 960, 600);
    assert.ok(start.growthDistance === 0 && (middle.growthDistance ?? 0) > 0);
  }
});

test('new branch station is not revealed ahead of the drawing stripe', () => {
  for (const dir of ['after', 'before'] as const) {
    const state = network(dir, true);
    const timeline = buildTimeline(state, 960, 600, { follow: false, trackGrowthSpeed: 0.5 });
    const beat = timeline.beats.find((b) => b.date === '2005-01-01')!;
    const render = (progress: number) => {
      const sample = evaluateTimeline(timeline, beat.holdStartMs + beat.actionMs * progress, 960, 600);
      const strokes: { color: string; pts: number }[] = [];
      let pathPoints = 0;
      const ctx = {
        strokeStyle: '', fillStyle: '', globalAlpha: 1, lineWidth: 1, lineCap: 'round', lineJoin: 'round',
        lineDashOffset: 0, font: '', textAlign: 'left', textBaseline: 'middle',
        beginPath() { pathPoints = 0; }, moveTo() { pathPoints++; }, lineTo() { pathPoints++; },
        arc() {}, arcTo() {}, quadraticCurveTo() {}, closePath() {}, fillRect() {}, fill() {},
        stroke() { strokes.push({ color: this.strokeStyle, pts: pathPoints }); },
        save() {}, restore() {}, setLineDash() {}, translate() {}, rotate() {},
        strokeText() {}, fillText() {}, measureText(value: string) { return { width: value.length * 7 }; },
      } as unknown as CanvasRenderingContext2D;
      drawScene(ctx, {
        w: 960, h: 600, dark: false, showMapBg: false, showLegend: false, showNames: false,
        simT: sample.simT, view: sample.view, focusBeat: sample.focusBeat, focusAlpha: sample.focusAlpha,
        actionProgress: sample.actionProgress, eventProgress: sample.eventProgress, actionTs: sample.actionTs,
        nowMs: 0, stationScale: 1, lineWidth: 1, nameScale: 1, showLineNumbers: false,
        showStationRipple: false, growthDistance: sample.growthDistance, actionMs: beat.actionMs,
      }, state);
      return strokes.filter((s) => s.color === '#123456' && s.pts >= 2).reduce((total, s) => total + s.pts, 0);
    };
    assert.ok(render(0.1) < render(0.95), `${dir}: the stripe draws toward N instead of jumping to it`);
  }
});

test('closure retreats toward the selected anchor and immediate trace vanishes only after its beat', () => {
  for (const dir of ['after', 'before'] as const) {
    const state = network(dir, false);
    const ts = parseDate(DATE)!;
    const runs = closureRunsAt(state, ts);
    assert.ok(runs.some((run) => run.length > 0), `${dir}: old link supplies a retreat path`);
    const timeline = buildTimeline(state, 960, 600, { follow: true, trackGrowthSpeed: 0.5 });
    const beat = timeline.beats.find((b) => b.date === DATE)!;
    assert.ok(beat.growth && beat.follow && beat.actionMs > 750, `${dir}: closure travels by distance`);
    assert.ok(retiredTracesAt(state.lines.L, state, ts).length > 0, `${dir}: old route remains during event`);
    assert.equal(retiredTracesAt(state.lines.L, state, ts + 86_400_000).length, 0,
      `${dir}: old route vanishes after the event date`);
  }
});