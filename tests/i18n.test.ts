import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getLang, setLang, t } from '../src/i18n';

test('the interface starts in Russian and translates known strings', () => {
  setLang('ru');
  assert.equal(getLang(), 'ru');
  assert.equal(t('Add Line'), 'Добавить линию');
  assert.equal(t('Save scene'), 'Сохранить сцену');
});

test('switching to English gives the original strings', () => {
  setLang('en');
  assert.equal(t('Add Line'), 'Add Line');
  assert.equal(t('Save scene'), 'Save scene');
  setLang('ru');
});

test('unknown strings fall back to the English text instead of breaking', () => {
  setLang('ru');
  assert.equal(t('Something nobody translated'), 'Something nobody translated');
  assert.equal(t(''), '');
});

test('placeholders are filled in', () => {
  setLang('ru');
  assert.equal(t('Line {label} — click to add {what} · 1 station · 2 waypoint · drag markers to move', { label: '2', what: 'станции' }),
    'Линия 2 — клик добавляет станции · 1 станция · 2 точка · маркеры можно перетаскивать');
  assert.equal(t('Download {name}', { name: 'video.mp4' }), 'Скачать video.mp4');
});

test('the animation strings are not part of the translation table', () => {
  setLang('ru');
  // The renderer's own labels (year, date, legend, statistics) stay as they are.
  assert.equal(t('Stations'), 'Stations');
  assert.equal(t('Length (km)'), 'Length (km)');
});
