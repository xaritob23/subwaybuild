import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppState, Line, LineNode, Station, Vehicle } from '../src/types';
import { DEFAULT_DESIGN_SETTINGS, DEFAULT_VEHICLE_STYLE } from '../src/types';
import { deriveEvents, lineBadgeAt, parseDate } from '../src/geo';
import { buildTimeline, evaluateTimeline } from '../src/playback/timeline';
import { cleanVehicleStyle, resolveVehicleStyle } from '../src/playerSettings';
import { cardAlpha, cardWidthFor, placeCardStack, type Rect } from '../src/playback/render';
import {
  followedCardDate, lineBadgeAlpha, servicePeriod, servicePeriodText, vehicleArrived, vehicleOnStage,
  vehicleRetireFade, vehiclesOnStage,
} from '../src/vehiclePeriod';
import { setLang } from '../src/i18n';

const W = 960;
const H = 600;

const station = (id: string, lat: number, lng: number, date = '1950-01-01'): Station =>
  ({ id, name: id, latlng: [lat, lng], openDate: date } as Station);
const stop = (id: string): LineNode => ({ type: 'station', id });
const line = (id: string, ids: string[], bg = '#e53935', open = '1950-01-01'): Line =>
  ({ id, label: id.replace('L', ''), title: `Line ${id}`, bg, fg: '#ffffff', openDate: open, circular: false, smooth: true, nodes: ids.map(stop) } as Line);

const A = station('A', 55.700, 37.500);
const B = station('B', 55.700, 37.560);
const C = station('C', 55.720, 37.600);
const D = station('D', 55.740, 37.560);
const E = station('E', 55.740, 37.680);

const baseState = (vehicles: Record<string, Vehicle> = {}, extra: Partial<AppState> = {}): AppState => ({
  stations: { A, B, C, D, E },
  lines: { L1: line('L1', ['A', 'B', 'C']), L2: line('L2', ['B', 'D', 'E'], '#1e88e5') },
  transfers: {}, closures: {}, notes: {}, vehicles, captions: {}, ...extra,
} as AppState);

const vehicle = (over: Partial<Vehicle> = {}): Vehicle => ({
  id: 'v1', name: 'МБ Brush', date: '1970-01-01', lineIds: ['L1'], ...over,
});

test('a vehicle becomes an event on its own date, tied to the lines it runs on', () => {
  const state = baseState({ v1: vehicle({ lineIds: ['L1', 'L2'], detail: '1930–1953' }) });
  const ev = deriveEvents(state).filter((e) => e.kind === 'vehicle');
  assert.equal(ev.length, 1, 'one card, one event');
  assert.equal(ev[0].date, '1970-01-01');
  assert.equal(ev[0].vehicleId, 'v1');
  assert.equal(ev[0].title, 'МБ Brush', 'the model name is the title');
  assert.ok((ev[0].focusPoints ?? []).length > 4, 'the camera has the lines to frame');
  assert.ok(ev[0].detail.length > 0, 'and a second line of text');
});

test('a date with only a vehicle takes a stage of its own, with no track to grow', () => {
  const state = baseState({ v1: vehicle() });
  const tl = buildTimeline(state, W, H, { follow: true });
  const beat = tl.beats.find((b) => b.date === '1970-01-01');
  assert.ok(beat, 'the vehicle has a stage');
  assert.equal(beat.kind, 'vehicle');
  assert.equal(beat.events.filter((e) => e.kind === 'vehicle').length, 1);
  assert.equal(beat.growth, null, 'a card grows no track');
  assert.ok(beat.actionMs > 0, 'but it does take time on screen');
});

test('a card on the same date as an opening is played with it, not after it', () => {
  const X = station('X', 55.700, 37.620, '1970-01-01');
  const state = baseState({ v1: vehicle() }, {
    stations: { A, B, X, C, D, E },
    lines: { L1: line('L1', ['A', 'B', 'X', 'C']), L2: line('L2', ['B', 'D', 'E'], '#1e88e5') },
  } as Partial<AppState>);
  const tl = buildTimeline(state, W, H, { follow: true });
  const beats = tl.beats.filter((b) => b.date === '1970-01-01');
  assert.equal(beats.length, 1, 'one date, one stage');
  assert.ok(beats[0].events.some((e) => e.kind === 'vehicle'), 'the card is on that stage');
  assert.ok(beats[0].events.some((e) => e.kind === 'station'), 'together with the opening');
  const sample = evaluateTimeline(tl, beats[0].holdStartMs + beats[0].actionMs * 0.5, W, H);
  assert.ok(sample.view.zoom >= tl.overview.zoom, 'the camera works on that stage as usual');
});

test('the card look is the general design with the card overrides on top', () => {
  const own = resolveVehicleStyle(DEFAULT_VEHICLE_STYLE, { nameColor: '#ffd54f', nameScale: 1.4 });
  assert.equal(own.nameColor, '#ffd54f', 'the model prints in its own colour');
  assert.equal(own.nameScale, 1.4);
  assert.equal(own.width, DEFAULT_VEHICLE_STYLE.width, 'everything else is the general design');
});

test('a stored card look is clamped field by field, and nonsense falls back', () => {
  const cleaned = cleanVehicleStyle({ nameColor: 'not-a-colour', nameScale: 99, anchor: 'top-right', badges: 'weird', width: -3 });
  assert.equal(cleaned.nameColor, DEFAULT_VEHICLE_STYLE.nameColor, 'a bad colour is replaced');
  assert.equal(cleaned.nameScale, 2.5, 'a size is clamped to its range');
  assert.equal(cleaned.anchor, 'top-right', 'a good value is kept');
  assert.equal(cleaned.badges, DEFAULT_VEHICLE_STYLE.badges);
  assert.ok(!('width' in cleaned), 'a setting that no longer exists is dropped, not kept around');
});

test('a note takes the stage with the map dimmed, and keeps the interface crisp', () => {
  const state = baseState({}, {
    notes: { n1: { id: 'n1', date: '1970-01-01', text: 'Трамвай выходит на маршрут' } },
  } as Partial<AppState>);
  const tl = buildTimeline(state, W, H, { follow: true });
  const beat = tl.beats.find((b) => b.date === '1970-01-01');
  assert.ok(beat, 'the note has a stage');
  assert.equal(beat.kind, 'note');
  assert.equal(beat.events[0].title, 'Трамвай выходит на маршрут');
  assert.equal(DEFAULT_DESIGN_SETTINGS.noteStyle, 'card', 'a note covers the frame by default');
  assert.ok(DEFAULT_DESIGN_SETTINGS.noteDim > 0, 'and dims the map behind it');
});

test('the clip opens without a dead second, and a note at the start opens it faster', () => {
  const state = baseState({}, {
    notes: { n1: { id: 'n1', date: '1950-01-01', text: 'Открытие' } },
  } as Partial<AppState>);
  const tl = buildTimeline(state, W, H, { follow: true });
  assert.ok(tl.beats[0].holdStartMs <= 700, `the first stage starts after ${Math.round(tl.beats[0].holdStartMs)} ms`);
  assert.ok(tl.introHoldMs < 400, 'the opening still frame is short');
  // With a note on the first date the camera does not need to travel, so the opening flight is short.
  const plain = buildTimeline(baseState(), W, H, { follow: true });
  assert.ok(tl.introFlyMs < plain.introFlyMs, 'a note at the start skips the long opening flight');
});

// ---------------------------------------------------------------- layout on the frame

const frame = { frameW: 1000, frameH: 640, pad: 20 };
const stack = (blocked: Rect[], anchor: 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right' = 'bottom-left') =>
  placeCardStack({ ...frame, width: 240, aspect: 0.62, gap: 12, count: 2, anchor, blocked });

const hits = (a: Rect, b: Rect) =>
  Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0;

test('the cards stay in the corner the design asks for while it is free', () => {
  const spot = stack([]);
  assert.equal(spot.anchor, 'bottom-left');
  assert.equal(spot.cardW, 240, 'and at the one size every card has');
  assert.equal(spot.x, 20);
  assert.equal(Math.round(spot.y + spot.h), 620, 'flush with the bottom padding');
});

test('the position setting decides the corner — the cards do not wander off on their own', () => {
  const year: Rect = { x: 20, y: 470, w: 190, h: 150 };
  const legend: Rect = { x: 860, y: 20, w: 120, h: 90 };
  for (const anchor of ['bottom-left', 'bottom-right', 'top-left', 'top-right'] as const) {
    const spot = stack([year, legend], anchor);
    assert.equal(spot.anchor, anchor, `the cards go to ${anchor}`);
    assert.equal(spot.cardW, 240, 'at full size — they step past the year instead of shrinking for it');
    assert.ok(!hits(spot, year) && !hits(spot, legend), `and keep clear of what is already in ${anchor}`);
    assert.ok(spot.x >= 20 && spot.x + spot.w <= 980, 'still on the frame');
    assert.ok(spot.y >= 20 && spot.y + spot.h <= 620);
  }
});

test('a card stack never covers the year counter, the legend or a note', () => {
  // The year block sits bottom-left, the legend top-right — both are already on the frame.
  const year: Rect = { x: 20, y: 470, w: 190, h: 150 };
  const legend: Rect = { x: 860, y: 20, w: 120, h: 90 };
  for (const blocked of [[year], [year, legend]]) {
    const spot = stack(blocked);
    assert.ok(!hits(spot, year), 'the year stays readable');
    assert.ok(!hits(spot, legend), 'and so does the legend');
    assert.equal(spot.cardW, 240, 'full size — the year is stepped over, not resized away');
  }
  // Something big in the middle of the frame pushes the cards out of it as well.
  const note: Rect = { x: 100, y: 250, w: 800, h: 120 };
  const spot = stack([year, legend, note]);
  for (const r of [year, legend, note]) assert.ok(!hits(spot, r));
});

test('when every corner is taken the cards give way by shrinking, not by covering', () => {
  const blocked: Rect[] = [
    { x: 0, y: 0, w: 1000, h: 200 },       // top band
    { x: 0, y: 440, w: 1000, h: 200 },     // bottom band
    { x: 0, y: 0, w: 1000, h: 640 },       // the whole frame
  ];
  const spot = stack(blocked);
  assert.ok(spot.cardW < 240, 'smaller than usual, because nothing else helped');
  assert.ok(spot.cardW > 0 && spot.cardH > 0, 'and still a card');
  assert.equal(spot.anchor, 'bottom-left', 'the chosen corner is the last thing to give up');
});

// ---------------------------------------------------------------- dates of service

test('a card knows the years its model spent in service', () => {
  setLang('ru');
  assert.equal(servicePeriodText({ from: '1935-04-01', to: '1968-11-20' }), '1935 — 1968', 'two dates, one period');
  assert.equal(servicePeriodText({ from: '1935-04-01' }), 'с 1935', 'no end date — the model still runs');
  assert.equal(servicePeriodText({ to: '1968-11-20' }), 'по 1968', 'only the withdrawal is known');
  assert.equal(servicePeriodText({}), '', 'nothing to print when neither date is set');
  assert.equal(servicePeriodText(undefined), '', 'and a card that does not exist prints nothing either');
  assert.equal(servicePeriodText({ from: '1935-01-01', to: '1935-12-31' }), '1935', 'one and the same year is printed once');
  setLang('en');
  assert.equal(servicePeriodText({ from: '1935-04-01' }), 'since 1935', 'the line follows the interface language');
  assert.equal(servicePeriodText({ from: '1935-04-01', to: '1968-11-20' }), '1935 — 1968');
  setLang('ru');
});

test('a mistyped pair of dates still reads as a period, never backwards', () => {
  assert.deepEqual(servicePeriod({ from: '1968-11-20', to: '1935-04-01' }), { from: 1935, to: 1968 });
  assert.equal(servicePeriodText({ from: '1968-11-20', to: '1935-04-01' }), '1935 — 1968');
  assert.deepEqual(servicePeriod({ from: '1935-04-01', to: 'not a date' }), { from: 1935, to: undefined },
    'a broken date is simply not known');
});

test('the dates of service ride along with the card into its event', () => {
  const state = baseState({ v1: vehicle({ from: '1930-01-01', to: '1953-06-01', detail: 'депо 1' }) });
  const ev = deriveEvents(state).filter((e) => e.kind === 'vehicle');
  assert.equal(ev.length, 1, 'the dates do not make a second event');
  assert.equal(state.vehicles!.v1.from, '1930-01-01');
  assert.equal(state.vehicles!.v1.to, '1953-06-01');
});

test('a card lands on the day its model entered service, unless it was placed elsewhere', () => {
  const fresh = { date: '1960-01-01', from: '1960-01-01' };
  assert.equal(followedCardDate(fresh, { from: '1959-06-01' }), '1959-06-01', 'the card moves with the start date');
  assert.equal(followedCardDate({ date: '1960-01-01' }, { from: '1959-06-01' }), '1959-06-01', 'and a card without a start date takes one');
  assert.equal(followedCardDate({ date: '1975-01-01', from: '1959-06-01' }, { from: '1950-01-01' }), undefined,
    'a card deliberately placed on another day stays there');
  assert.equal(followedCardDate(fresh, { from: '1959-06-01', date: '1980-01-01' }), undefined,
    'and typing the card date in the same step wins');
  assert.equal(followedCardDate(fresh, { to: '1970-01-01' }), undefined, 'the end date never moves the card');
});

// ---------------------------------------------------------------- how long a card stays up

const at = (iso: string) => parseDate(iso)!;

test('a card stays on the frame from its own date until the model is withdrawn', () => {
  const card = { date: '1960-01-01', to: '1968-06-01' };
  assert.equal(vehicleOnStage(card, at('1959-12-31')), false, 'not before its date');
  assert.equal(vehicleOnStage(card, at('1960-01-01')), true, 'it goes up on its date');
  assert.equal(vehicleOnStage(card, at('1965-03-04')), true, 'and does not vanish when the film moves on');
  assert.equal(vehicleOnStage(card, at('1968-06-01')), true, 'the withdrawal day still counts');
  assert.equal(vehicleOnStage(card, at('1968-06-02')), false, 'the day after it leaves');
});

test('a model without an end date stays on the frame for the rest of the film', () => {
  const forever = { date: '1960-01-01' };
  assert.equal(vehicleOnStage(forever, at('1960-01-01')), true);
  assert.equal(vehicleOnStage(forever, at('2035-01-01')), true, 'to the very end');
  assert.equal(vehicleOnStage({ date: '' }, at('1960-01-01')), false, 'a card without a date never shows');
});

test('the frame carries every model that is in service at that moment', () => {
  const stock = [
    { id: 'a', date: '1935-01-01', to: '1953-01-01' },
    { id: 'b', date: '1950-01-01' },
    { id: 'c', date: '1970-01-01' },
  ];
  const ids = (iso: string) => vehiclesOnStage(stock, at(iso)).map((v) => v.id);
  assert.deepEqual(ids('1934-06-01'), [], 'nothing has entered service yet');
  assert.deepEqual(ids('1940-01-01'), ['a']);
  assert.deepEqual(ids('1955-01-01'), ['b'], 'the first model is gone, the second runs on');
  assert.deepEqual(ids('1980-01-01'), ['b', 'c'], 'and a model without an end date never leaves');
});

test('the size setting is one knob that really scales a card', () => {
  assert.equal(cardWidthFor(1000, 1), 240, 'the standard card');
  assert.equal(Math.round(cardWidthFor(1000, 1.6)), 384, 'half as big again');
  assert.equal(cardWidthFor(1000, 0.5), 120, 'and half of it');
  assert.equal(cardWidthFor(1000, 99), 384, 'a wild number is clamped to the biggest card');
  assert.equal(cardWidthFor(1000, Number.NaN), 240, 'nonsense falls back to the standard size');
  assert.equal(cleanVehicleStyle({ size: 9 }).size, 1.6, 'the stored value is clamped to its range');
  assert.equal(DEFAULT_VEHICLE_STYLE.size, 1);
});

// ---------------------------------------------------------------- how a card comes and goes

test('a card never dims at the end of its date and blinks back on the next one', () => {
  // The card of the date that is playing fades in with the date's own action…
  assert.equal(cardAlpha(true, 0), 0, 'it starts invisible');
  assert.equal(cardAlpha(true, 0.2), 0.52, 'and fades in');
  assert.equal(cardAlpha(true, 1), 1, 'entirely up when the date is');
  // …but every other frame simply shows it: no fade-out of a card that is already up.
  for (const progress of [0, 0.01, 0.5, 1]) {
    assert.equal(cardAlpha(false, progress), 1, 'a card that is up stays up, whatever the beat is doing');
  }
  assert.equal(cardAlpha(true, 1), cardAlpha(false, 0), 'and the hand-over at the end of a date is seamless');
});

test('a full-screen note takes the cards away with it, in place', () => {
  assert.equal(cardAlpha(false, 1, 1), 1, 'no note — no change');
  assert.equal(cardAlpha(false, 1, 0.4), 0.4, 'the note sets the opacity');
  assert.equal(cardAlpha(true, 1, 0), 0, 'a note at full strength hides the cards completely');
  assert.equal(cardAlpha(false, 1, 0), 0);
});

// ---------------------------------------------------------------- the exit is a fade, not a blink

test('a card fades out over the flight that carries the film past its withdrawal day', () => {
  const card = { date: '1960-01-01', to: '1968-06-01' };
  const end = parseDate('1968-06-01')! + 86_400_000 - 1;
  assert.equal(vehicleRetireFade(card, end, null), 1, 'the whole withdrawal day still counts');
  assert.equal(vehicleRetireFade(card, end + 1, null), 0, 'and past it, without a flight, the card is gone');
  // The flight from 1960 to 1980 carries the film over the withdrawal: the card fades on the way.
  const flight = { fromTs: parseDate('1960-01-01')!, toTs: parseDate('1980-01-01')! };
  const mid = end + (flight.toTs - end) / 2;
  assert.ok(Math.abs(vehicleRetireFade(card, mid, flight) - 0.5) < 0.01, 'halfway through the tail it is half gone');
  assert.ok(vehicleRetireFade(card, end + 10, flight) > 0.9, 'it starts at full strength');
  assert.ok(vehicleRetireFade(card, flight.toTs, flight) < 0.01, 'and is gone when the flight lands');
  // A flight that starts after the withdrawal: the card is long gone and must not come back.
  const late = { fromTs: parseDate('1975-01-01')!, toTs: parseDate('1990-01-01')! };
  assert.equal(vehicleRetireFade(card, parseDate('1980-01-01')!, late), 0, 'no coming back for the ride');
  // Sanity: the fade is monotonic on the way out.
  let previous = 1;
  for (let i = 1; i <= 20; i++) {
    const ts = end + ((flight.toTs - end) * i) / 20;
    const fade = vehicleRetireFade(card, ts, flight);
    assert.ok(fade <= previous + 1e-9, 'the card only ever fades further');
    previous = fade;
  }
});

test('a card comes up on its own date and never grows back after the fade', () => {
  const card = { date: '1960-01-01', to: '1968-06-01' };
  assert.equal(vehicleArrived(card, parseDate('1959-12-31')!), false);
  assert.equal(vehicleArrived(card, parseDate('1960-01-01')!), true);
  const late = { fromTs: parseDate('1975-01-01')!, toTs: parseDate('1990-01-01')! };
  assert.equal(vehicleOnStage(card, parseDate('1980-01-01')!), false, 'gone is gone');
  assert.equal(vehicleRetireFade(card, parseDate('1980-01-01')!, late), 0);
});

test('the badge of a line that opens later already shows the number it will open with', () => {
  // The line is created as a plain "1" and renamed to "D" on the day it opens, in 1975.
  const late: Line = {
    ...line('LD', ['C'], '#8e24aa', '1975-01-01'),
    label: '1', title: 'Line 1', bg: '#8e24aa',
    renames: [{ id: 'r1', date: '1975-01-01', title: 'D line', label: 'D', bg: '#00897b', fg: '#ffffff' }],
  } as Line;
  // Its only station opens in 1975 too, so nothing of the line exists on the map in 1960.
  const far = station('F', 55.800, 37.900, '1975-01-01');
  const alone = { ...late, nodes: [stop('F')] } as Line;
  const state = baseState({}, { stations: { F: far }, lines: { LD: alone } as AppState['lines'] });
  const before = lineBadgeAt(alone, state, parseDate('1960-01-01')!);
  assert.equal(before.label, 'D', 'the badge already says D');
  assert.equal(before.bg, '#00897b', 'and wears the colour it will have');
  const after = lineBadgeAt(alone, state, parseDate('1980-01-01')!);
  assert.equal(after.label, 'D');
  // Once the line is open, later renames are followed as usual.
  const renamedLater = { ...alone, renames: [...(alone.renames ?? []), { id: 'r2', date: '1990-01-01', title: 'E line', label: 'E' }] } as Line;
  assert.equal(lineBadgeAt(renamedLater, state, parseDate('1985-01-01')!).label, 'D', 'the opening name holds until it changes');
  assert.equal(lineBadgeAt(renamedLater, state, parseDate('1995-01-01')!).label, 'E');
});

// ---------------------------------------------------------------- a badge waits for its line

test('a badge only appears once its line is on the map, and it arrives with the line', () => {
  // Not on the map, and it was not there before this beat: no badge at all.
  assert.equal(lineBadgeAlpha(false, false, 0.5), 0);
  // The line opens on this beat: the badge rides the same travel its stripe and legend row do.
  assert.equal(lineBadgeAlpha(true, false, 0), 0);
  assert.equal(lineBadgeAlpha(true, false, 0.5), 0.5);
  assert.equal(lineBadgeAlpha(true, false, 1), 1);
  // Already on the map when the beat started: nothing to animate.
  assert.equal(lineBadgeAlpha(true, true, 0), 1);
  assert.equal(lineBadgeAlpha(true, true, 1), 1);
  // Closed as a whole on this beat: it leaves the same way it came.
  assert.equal(lineBadgeAlpha(false, true, 0), 1);
  assert.equal(lineBadgeAlpha(false, true, 1), 0);
  // Monotonic on the way in and on the way out.
  let previous = 0;
  for (let i = 0; i <= 20; i++) {
    const alpha = lineBadgeAlpha(true, false, i / 20);
    assert.ok(alpha >= previous - 1e-9, 'the badge only ever fades in');
    previous = alpha;
  }
  previous = 1;
  for (let i = 0; i <= 20; i++) {
    const alpha = lineBadgeAlpha(false, true, i / 20);
    assert.ok(alpha <= previous + 1e-9, 'and only ever fades out');
    previous = alpha;
  }
});
