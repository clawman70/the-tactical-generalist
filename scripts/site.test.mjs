// Tests for two display bugs fixed Dec 24, 2026. Run with `npm test`.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { formatDate } from '../src/utils/formatDate.js';

test('dates show the stored day in every time zone', () => {
  const original = process.env.TZ;
  for (const zone of ['America/Chicago', 'Pacific/Honolulu', 'UTC', 'Asia/Tokyo']) {
    process.env.TZ = zone;
    assert.equal(formatDate('2026-12-17'), 'December 17, 2026', zone);
    assert.equal(formatDate('2026-01-01', 'short'), 'Jan 1, 2026', zone);
  }
  if (original === undefined) delete process.env.TZ;
  else process.env.TZ = original;
});

// React 19 blanks a <title> built from several pieces, e.g. <title>{name} | Site</title>.
// It has to be plain text or a single {`...`} string.
test('every page title is a single piece of text', () => {
  const dir = new URL('../src/pages/', import.meta.url);
  for (const file of readdirSync(dir)) {
    for (const [, inner] of readFileSync(new URL(file, dir), 'utf8').matchAll(/<title>(.*?)<\/title>/gs)) {
      assert.match(inner, /^([^{}]+|\{`[^`]*`\})$/, `${file}: ${inner}`);
    }
  }
});
