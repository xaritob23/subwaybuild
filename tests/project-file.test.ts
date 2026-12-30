import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  METROMAP_MAGIC, extractAssets, isMetromap, metromapFileName, packMetromap, parseProjectFile, restoreAssets,
} from '../src/projectFile';

/** A tiny "photo" and "song" — the container does not care what the bytes mean. */
const BINARY = (() => {
  const bytes = new Uint8Array(4096);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 37 + 11) % 256;
  return bytes;
})();
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const PHOTO = `data:image/jpeg;base64,${b64(BINARY)}`;
const SONG = `data:audio/mpeg;base64,${b64(new Uint8Array([1, 2, 3, 4, 5]))}`;

const project = () => ({
  version: 33,
  stations: { s1: { id: 's1', name: 'One', latlng: [55.7, 37.6] } },
  lines: {},
  vehicles: {
    v1: { id: 'v1', name: 'МБ Brush', date: '1930-01-01', from: '1930-01-01', to: '1953-06-01', lineIds: ['L1'], photo: PHOTO },
    v2: { id: 'v2', name: 'МФ', date: '1935-01-01', lineIds: [] },
  },
  playerSettings: { customTracks: [{ id: 'c1', name: 'Song', dataUrl: SONG }] },
});

test('the file starts with the .metromap magic and is smaller than base64 JSON', () => {
  const bytes = packMetromap(project());
  assert.equal(new TextDecoder().decode(bytes.subarray(0, 8)), METROMAP_MAGIC);
  assert.ok(isMetromap(bytes), 'the magic is recognised');
  const json = JSON.stringify(project());
  assert.ok(bytes.length < json.length, 'binary assets do not pay the base64 tax');
});

test('a project goes through the container untouched, photos and songs included', () => {
  const original = project();
  const back = parseProjectFile(packMetromap(original)) as typeof original;
  assert.deepEqual(back.stations, original.stations);
  assert.equal(back.vehicles.v1.photo, PHOTO, 'the photo comes back byte for byte');
  assert.equal(back.vehicles.v1.name, 'МБ Brush', 'and the text stays text');
  assert.equal(back.vehicles.v1.from, '1930-01-01', 'the dates of service come back as plain dates');
  assert.equal(back.vehicles.v1.to, '1953-06-01');
  assert.equal(back.playerSettings.customTracks[0].dataUrl, SONG, 'the song too');
});

test('every data URL becomes an asset reference, nothing else does', () => {
  const { project: lean, assets } = extractAssets(project());
  assert.equal(assets.length, 2, 'one photo and one song');
  assert.deepEqual(assets.map((a) => a.mime), ['image/jpeg', 'audio/mpeg']);
  const vehicles = (lean as { vehicles: Record<string, { photo?: unknown }> }).vehicles;
  assert.ok(!String(vehicles.v1.photo).startsWith('data:'), 'the photo is a reference now');
  assert.deepEqual(vehicles.v1.photo, { $asset: assets[0].id });
  assert.equal((lean as { version: number }).version, 33, 'plain values are left alone');
  const restored = restoreAssets(lean, assets) as ReturnType<typeof project>;
  assert.equal(restored.vehicles.v1.photo, PHOTO, 'and the reference resolves back');
});

test('an asset that is missing resolves to an empty string instead of breaking the project', () => {
  const restored = restoreAssets({ photo: { $asset: 'gone' } }, []) as { photo: string };
  assert.equal(restored.photo, '');
});

test('an old plain-JSON project still opens', () => {
  const bytes = new TextEncoder().encode(JSON.stringify({ version: 12, stations: {} }));
  const parsed = parseProjectFile(bytes) as { version: number };
  assert.equal(parsed.version, 12);
  assert.ok(!isMetromap(bytes));
});

test('the suggested file name carries the .metromap extension', () => {
  assert.match(metromapFileName(new Date(2026, 4, 9, 7, 5)), /^metro-20260509-0705\.metromap$/);
});
