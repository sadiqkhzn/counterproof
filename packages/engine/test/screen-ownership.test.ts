import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LeiRecord } from '../src/gleif.ts';
import { describeEnd, screenOwnership, type OwnershipChain } from '../src/ownership.ts';
import { ScreenerClient, ScreenerError, type ScreenQuery, type ScreenResult } from '../src/screener.ts';

const rec = (lei: string, legalName: string, otherNames: string[] = []): LeiRecord => ({
  lei, legalName, otherNames: otherNames.map((name) => ({ name, type: 'ALTERNATIVE_LANGUAGE_LEGAL_NAME' })),
  jurisdiction: null, country: null, category: 'GENERAL', entityStatus: 'ACTIVE', registrationStatus: 'ISSUED',
});

const result = (label: ScreenResult['label'], q: string): ScreenResult => ({
  input: { value: q, detected_as: 'name' }, label, is_match: label === 'BLOCK', confidence: 1, summary: `${label} for ${q}`,
  regimes: { US: label === 'BLOCK' ? 'match' : 'clear', UN: 'clear', EU: 'clear', UK: 'clear' },
  candidates: label === 'CLEAR' ? [] : [{ key: 'US:1', regime: 'US', matched_name: q, matched_on: 'primary_name', score: 1, verdict: label, reasons: [], programmes: ['RUSSIA-EO14024'], notice: null }],
  near_misses: [], screened_at: '2026-10-24T10:00:00Z', lists: [],
});

// Labels by query text; anything not listed is CLEAR.
function fakeScreener(labels: Record<string, ScreenResult['label']>) {
  const queries: ScreenQuery[] = [];
  return { queries, screen: async (q: ScreenQuery) => (queries.push(q), result(labels[q.q] ?? 'CLEAR', q.q)) };
}

test('the screener client sends the query and returns the result', async () => {
  const urls: string[] = [];
  const client = new ScreenerClient({ baseUrl: 'http://screener.test/', fetchFn: async (url) => (urls.push(url), new Response(JSON.stringify(result('BLOCK', 'x')))) });
  const r = await client.screen({ q: 'VTB Bank', type: 'entity', dob: '' });
  assert.equal(r.label, 'BLOCK');
  assert.equal(urls[0], 'http://screener.test/screen?q=VTB+Bank&type=entity');
});

test('the screener client surfaces the API error code', async () => {
  const body = JSON.stringify({ error: { code: 'LISTS_INCOMPLETE', message: 'Cannot confirm a clear result' } });
  const client = new ScreenerClient({ baseUrl: 'http://s', fetchFn: async () => new Response(body, { status: 503 }) });
  await assert.rejects(client.screen({ q: 'x' }), (e: unknown) => e instanceof ScreenerError && e.code === 'LISTS_INCOMPLETE');
  const down = new ScreenerClient({ baseUrl: 'http://s', fetchFn: async () => Promise.reject(new TypeError('fetch failed')) });
  await assert.rejects(down.screen({ q: 'x' }), (e: unknown) => e instanceof ScreenerError && e.code === 'UNREACHABLE');
});

test('screens every company by LEI and by each of its names', async () => {
  const screener = fakeScreener({});
  const chain: OwnershipChain = { chain: [rec('A', 'Сбербанк', ['Sberbank of Russia'])], end: { kind: 'exception', reason: 'NO_KNOWN_PERSON' }, ultimate: { kind: 'exception', reason: 'NO_KNOWN_PERSON' }, ultimateInChain: true };
  const finding = await screenOwnership(screener, chain);
  assert.deepEqual(screener.queries, [{ q: 'A' }, { q: 'Сбербанк', type: 'entity' }, { q: 'Sberbank of Russia', type: 'entity' }]);
  assert.equal(finding.label, 'CLEAR');
  assert.equal(finding.summary, 'No parent to screen: GLEIF records that no entity consolidates it.');
});

test('a sanctioned ultimate parent outside the direct chain makes the subject REVIEW, not BLOCK', async () => {
  const chain: OwnershipChain = {
    chain: [rec('S', 'SBERBANK CIB (UK) LIMITED'), rec('H', 'SB Finance Holding')],
    end: { kind: 'exception', reason: 'NON_PUBLIC' },
    ultimate: { kind: 'parent', record: rec('P', 'Публичное акционерное общество "Сбербанк России"', ['Sberbank of Russia']) },
    ultimateInChain: false,
  };
  const finding = await screenOwnership(fakeScreener({ 'Sberbank of Russia': 'BLOCK' }), chain);
  assert.equal(finding.label, 'REVIEW');
  assert.deepEqual(finding.nodes.map((n) => [n.role, n.label]), [['subject', 'CLEAR'], ['parent', 'CLEAR'], ['ultimate parent', 'BLOCK']]);
  assert.match(finding.summary, /^Ultimately consolidated by .*Сбербанк России.*US 50 % rule.*confirm it\.$/);
});

test('a listed subject stays BLOCK whatever its owners', async () => {
  const chain: OwnershipChain = { chain: [rec('V', 'VTB Bank')], end: { kind: 'exception', reason: 'NO_KNOWN_PERSON' }, ultimate: { kind: 'exception', reason: 'NO_KNOWN_PERSON' }, ultimateInChain: true };
  const finding = await screenOwnership(fakeScreener({ V: 'BLOCK' }), chain);
  assert.equal(finding.label, 'BLOCK');
  assert.match(finding.summary, /^VTB Bank is itself on a sanctions list\. No parent to screen/);
});

test('a withheld parent is REVIEW; a company with no parent is not', async () => {
  const withheld: OwnershipChain = { chain: [rec('A', 'Alpha Trading LLC')], end: { kind: 'exception', reason: 'NON_PUBLIC' }, ultimate: { kind: 'unreported' }, ultimateInChain: true };
  const finding = await screenOwnership(fakeScreener({}), withheld);
  assert.equal(finding.label, 'REVIEW');
  assert.match(finding.summary, /the parent is withheld as non-public, so the owner above it is unknown/);
  assert.equal(describeEnd({ kind: 'cycle', lei: 'A' }), 'the reported parents loop back on themselves');
});
