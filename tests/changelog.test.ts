import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { APP_VERSION, CHANGELOG, LATEST_RELEASE, type ChangeKind } from '../src/changelog';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const KINDS: ChangeKind[] = ['new', 'better', 'fix'];

test('the version in the code is the version in the package and the top of the list', () => {
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/, 'a plain semantic version');
  assert.equal(pkg.version, APP_VERSION, 'package.json and the app agree');
  assert.equal(LATEST_RELEASE, CHANGELOG[0], 'the newest release is the first one');
  assert.equal(LATEST_RELEASE.version, APP_VERSION, 'and it is the release we are shipping');
});

test('every release is complete and written in both languages', () => {
  const seen = new Set<string>();
  CHANGELOG.forEach((rel, i) => {
    assert.match(rel.version, /^\d+\.\d+\.\d+$/, `${rel.version}: a semantic version`);
    assert.ok(!seen.has(rel.version), `${rel.version}: listed once`);
    seen.add(rel.version);
    assert.match(rel.date, /^\d{4}-\d{2}-\d{2}$/, `${rel.version}: a date`);
    assert.ok(rel.ru.trim() && rel.en.trim(), `${rel.version}: a headline in both languages`);
    if (i > 0) assert.ok(CHANGELOG[i - 1].version > rel.version, 'newest first');
    assert.ok(rel.changes.length >= 1, `${rel.version}: at least one change`);
    rel.changes.forEach((c, n) => {
      assert.ok(KINDS.includes(c.kind), `${rel.version} #${n}: a known kind`);
      assert.ok(c.ru.trim().length > 8 && c.en.trim().length > 8, `${rel.version} #${n}: a sentence in both languages`);
      assert.ok(!/^\p{Ll}/u.test(c.ru), `${rel.version} #${n}: the Russian line starts with a capital or an emoji`);
    });
  });
});

test('the changes of this version cover the features it ships', () => {
  const text = LATEST_RELEASE.changes.map((c) => c.ru + ' ' + c.en).join(' ');
  for (const topic of ['эксплуатации', 'metromap', 'заметк', 'карточк']) {
    assert.ok(text.toLowerCase().includes(topic), `the list mentions “${topic}”`);
  }
});

test('CHANGELOG.md tells the same story as the dialog', () => {
  const md = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  assert.ok(md.includes(`## [${APP_VERSION}]`), 'the current version has its own section in the file');
  assert.ok(md.includes(LATEST_RELEASE.date), 'with the day it went out');
  // The file writes the same story in markdown, so the words are shared even where the layout is not.
  const long = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]{6,}/gu) ?? []);
  LATEST_RELEASE.changes.forEach((c) => {
    const words = long(c.ru);
    const kept = words.filter((word) => md.toLowerCase().includes(word));
    assert.ok(words.length > 0, 'every change has something to say');
    assert.ok(kept.length / words.length >= 0.7,
      `the file repeats the change “${c.ru.slice(0, 40)}…” (${kept.length}/${words.length} words found)`);
  });
});
