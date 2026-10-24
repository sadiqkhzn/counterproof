import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BlockscoutClient, ExposureError, walletExposure, type Transfer } from '../src/exposure.ts';
import type { ScreenQuery, ScreenResult } from '../src/screener.ts';

// Recorded from eth.blockscout.com on 24 Oct 2026 for the OFAC-listed Lazarus Group address, trimmed to six items.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/blockscout/${name}.json`, import.meta.url), 'utf8');
const LAZARUS = '0x098b716b8aaf21512996dc57eb0615e2383e2f96';

test('reads coin and token transfers and follows pagination up to the page limit', async () => {
  const urls: string[] = [];
  const client = new BlockscoutClient({
    fetchFn: async (url) => {
      urls.push(url);
      return new Response(fixture(url.includes('token-transfers') ? 'lazarus-token-transfers' : 'lazarus-transactions'));
    },
  });
  const transfers = await client.transfers(LAZARUS, 2);
  assert.equal(transfers.length, 24, '6 transactions and 6 token transfers per page, two pages each');
  assert.equal(urls.length, 4);
  assert.ok(urls.some((u) => u.includes('/transactions?') && u.includes('block_number=')), 'second page uses next_page_params');
  assert.ok(transfers.some((t) => t.asset === 'ETH') && transfers.some((t) => t.asset === 'SEND'));
});

test('explorer errors are reported, not swallowed', async () => {
  const blocked = new BlockscoutClient({ fetchFn: async () => new Response('Just a moment...', { status: 403 }) });
  await assert.rejects(blocked.transfers(LAZARUS, 1), /HTTP 403/);
});

const clear = (q: string): ScreenResult => ({
  input: { value: q, detected_as: 'EVM address' }, label: 'CLEAR', is_match: false, confidence: 1, summary: '', regimes: { US: 'clear', UN: 'clear', EU: 'clear', UK: 'clear' },
  candidates: [], near_misses: [], screened_at: '', lists: [],
});
const listed = (q: string): ScreenResult => ({
  ...clear(q), label: 'BLOCK', is_match: true, regimes: { US: 'match', UN: 'clear', EU: 'clear', UK: 'clear' },
  candidates: [{ key: 'US:1', regime: 'US', matched_name: 'LAZARUS GROUP', matched_on: 'CRYPTO', score: 1, verdict: 'BLOCK', reasons: [], programmes: ['DPRK3'], notice: null }],
});

function fakes(transfers: Transfer[], sanctioned: string[]) {
  const screened: string[] = [];
  return {
    screened,
    explorer: { transfers: async () => transfers },
    screener: { screen: async (q: ScreenQuery) => (screened.push(q.q), sanctioned.includes(q.q) ? listed(q.q) : clear(q.q)) },
  };
}

const ME = '0x1111111111111111111111111111111111111111';
const BAD = '0x2222222222222222222222222222222222222222';
const OK = '0x3333333333333333333333333333333333333333';
const t = (from: string, to: string, timestamp: string): Transfer => ({ hash: `0x${timestamp}`, timestamp, from, to, asset: 'ETH', value: '1' });

test('funds sent to a sanctioned address make the wallet REVIEW', async () => {
  const f = fakes([t(ME, BAD, '2026-09-01'), t(OK, ME, '2026-08-01'), t(ME, OK, '2026-10-01')], [BAD]);
  const finding = await walletExposure(f.explorer, f.screener, ME.toUpperCase().replace('0X', '0x'));
  assert.equal(finding.label, 'REVIEW');
  assert.deepEqual(finding.flagged.map((c) => [c.address, c.sentTo, c.receivedFrom]), [[BAD, 1, 0]]);
  assert.match(finding.summary, /1 sanctioned counterparty among 2 of 2 counterparties from the latest 3 transfers \(since 2026-08-01\)\. The wallet sent funds to 1 of them\./);
});

test('only received from a sanctioned address: REVIEW, with the dusting caveat', async () => {
  const f = fakes([t(BAD, ME, '2026-09-01')], [BAD]);
  const finding = await walletExposure(f.explorer, f.screener, ME);
  assert.equal(finding.label, 'REVIEW');
  assert.match(finding.summary, /received, not sent/);
});

test('a listed wallet is BLOCK, and its own screening comes first', async () => {
  const f = fakes([t(BAD, OK, '2026-09-01')], [BAD]);
  const finding = await walletExposure(f.explorer, f.screener, BAD);
  assert.equal(finding.label, 'BLOCK');
  assert.equal(f.screened[0], BAD);
  assert.match(finding.summary, /^This wallet is itself on a sanctions list\./);
});

test('caps the counterparties screened, busiest first, and says so', async () => {
  const many = Array.from({ length: 5 }, (_, i) => `0x${String(i + 4).repeat(40)}`);
  const transfers = [...many.map((a, i) => t(ME, a, `2026-0${i + 1}-01`)), t(ME, many[4]!, '2026-07-01')];
  const f = fakes(transfers, []);
  const finding = await walletExposure(f.explorer, f.screener, ME, { maxCounterparties: 2 });
  assert.equal(finding.label, 'CLEAR');
  assert.deepEqual(finding.coverage, { transfers: 6, counterparties: 5, screened: 2, since: '2026-01-01' });
  assert.equal(f.screened[1], many[4], 'the most frequent counterparty is screened first');
  assert.match(finding.summary, /No sanctioned counterparty among 2 of 5 counterparties/);
});

test('rejects anything but an EVM address', async () => {
  const f = fakes([], []);
  await assert.rejects(walletExposure(f.explorer, f.screener, 'TVXHp8bMrpRd5HGy3w1yu9f87qwRrMHFp8'), ExposureError);
});
