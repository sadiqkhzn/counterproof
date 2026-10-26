// The page (app/public/app.js) keeps its own copies of two pieces of engine logic, because it runs in the browser
// without a build step. These tests fail if either copy drifts from the engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canonicalJson as engineCanonical } from '../../packages/engine/src/pack.ts';
import { END_REASONS as engineReasons } from '../../packages/engine/src/ownership.ts';
import { canonicalJson as sdkCanonical } from '../../packages/sdk/src/index.ts';

const page = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

function extract(startPattern: RegExp): string {
  const start = page.search(startPattern);
  assert.ok(start >= 0, `could not find ${startPattern} in app.js`);
  const end = page.indexOf('\n}', start);
  return page.slice(start, end + 2);
}

const uiCanonical = new Function(`${extract(/^function canonicalJson\(/m)}\nreturn canonicalJson;`)() as (value: unknown) => string;
const uiReasons = new Function(`${extract(/^const END_REASONS = \{/m).replace(/^const /, 'return (')});`.replace(/;\);$/, ');'))() as Record<string, string>;

const samples: unknown[] = [
  null,
  'plain',
  0.1 + 0.2,
  { b: 1, a: [3, { z: 1, y: undefined, x: null }] },
  { 'ключ': 'Публичное акционерное общество "Сбербанк России"', emoji: '✓', sep: ' ', quote: '"\\' },
  { nested: { deeper: { deepest: [true, false, { k: 'v' }] } } },
  JSON.parse(readFileSync(new URL('../../packages/engine/test/fixtures/telegraph/signal.json', import.meta.url), 'utf8')),
];

test('the page seals packs exactly like the engine and the SDK', () => {
  for (const value of samples) {
    const engine = engineCanonical(value);
    assert.equal(uiCanonical(value), engine);
    assert.equal(sdkCanonical(value), engine);
  }
});

test('the page explains where an ownership chain ends in the engine’s words', () => {
  assert.deepEqual(uiReasons, engineReasons);
});
