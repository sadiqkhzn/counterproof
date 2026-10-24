import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { exactMatchBaseline, pct, scoreRun, type BenchCase, type Outcome } from '../bench/score.ts';
import { ScreeningIndex } from '../src/index.ts';
import { loadAllFixtures } from './helpers.ts';

const c = (id: string, truth: BenchCase['truth'], category = 'cat', confirm = false): BenchCase => ({ id, category, truth, confirm, query: { q: id } });
const o = (id: string, label: Outcome['label'], baseline = false, ms = 1): Outcome => ({ id, label, baseline, ms });

test('scores detection, confirmation, false positives and homonyms separately', () => {
  const cases = [c('a', 'listed', 'x', true), c('b', 'listed', 'x'), c('c', 'listed', 'y'), c('d', 'not-listed', 'z'), c('e', 'not-listed', 'z'), c('f', 'homonym', 'h'), c('g', 'homonym', 'h')];
  const report = scoreRun(cases, [o('a', 'BLOCK', true), o('b', 'REVIEW'), o('c', 'CLEAR', true), o('d', 'REVIEW'), o('e', 'CLEAR', true), o('f', 'REVIEW'), o('g', 'BLOCK')]);
  assert.deepEqual(report.detection, { hit: 2, total: 3 });
  assert.deepEqual(report.baselineDetection, { hit: 2, total: 3 });
  assert.deepEqual(report.autoConfirm, { hit: 1, total: 1 });
  assert.deepEqual(report.falsePositives, { hit: 1, total: 2 });
  assert.deepEqual(report.baselineFalsePositives, { hit: 1, total: 2 });
  assert.deepEqual(report.homonymsReviewed, { hit: 1, total: 2 }, 'BLOCK on a homonym is wrong');
  assert.deepEqual(report.misses, ['c']);
  assert.deepEqual(report.falsePositiveIds, ['d (REVIEW)']);
  const z = report.byCategory.find((r) => r.category === 'z')!;
  assert.deepEqual(z.screener, { hit: 1, total: 2 }, 'a correct CLEAR counts for not-listed');
});

test('reports latency percentiles', () => {
  const cases = Array.from({ length: 20 }, (_, i) => c(`n${i}`, 'not-listed'));
  const report = scoreRun(cases, cases.map((x, i) => o(x.id, 'CLEAR', false, i + 1)));
  assert.deepEqual(report.latencyMs, { p50: 10, p95: 19, max: 20 });
  assert.equal(pct({ hit: 1, total: 3 }), '33.3 % (1/3)');
  assert.equal(pct({ hit: 0, total: 0 }), 'n/a');
});

test('the exact-match baseline ignores case and punctuation but nothing else', () => {
  const index = new ScreeningIndex(loadAllFixtures());
  assert.equal(exactMatchBaseline(index, 'katanga, germain'), true);
  assert.equal(exactMatchBaseline(index, 'Germain Katanga'), true, 'the UN lists this word order');
  assert.equal(exactMatchBaseline(index, 'Germain Kattanga'), false);
  assert.equal(exactMatchBaseline(index, 'IMO 9562233'), true);
  assert.equal(exactMatchBaseline(index, ''), false);
});

test('every case file entry is well formed and uniquely named', () => {
  const { cases } = JSON.parse(readFileSync(new URL('../bench/cases.json', import.meta.url), 'utf8')) as { cases: BenchCase[] };
  assert.ok(cases.length >= 100);
  assert.equal(new Set(cases.map((x) => x.id)).size, cases.length);
  for (const x of cases) {
    assert.ok(['listed', 'not-listed', 'homonym'].includes(x.truth), x.id);
    assert.ok(x.query.q.trim().length > 0, x.id);
    if (x.confirm) assert.equal(x.truth, 'listed', x.id);
  }
});
