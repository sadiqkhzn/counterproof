import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildPack, canonicalJson, packDigest, verifyPack } from '../src/pack.ts';
import type { OwnershipFinding } from '../src/ownership.ts';
import type { ScreenResult } from '../src/screener.ts';
import type { Purchase } from '../src/telegraph.ts';

const SIGNAL = JSON.parse(readFileSync(new URL('./fixtures/telegraph/signal.json', import.meta.url), 'utf8'));
const NOW = new Date('2026-10-24T12:00:00Z');

const screening: ScreenResult = {
  input: { value: 'SBERBANK CIB (UK) LIMITED', detected_as: 'name' }, label: 'CLEAR', is_match: false, confidence: 1,
  summary: 'No sanctions-list entry closely matches "SBERBANK CIB (UK) LIMITED" on the US, UN, EU or UK lists.',
  regimes: { US: 'clear', UN: 'clear', EU: 'clear', UK: 'clear' }, candidates: [], near_misses: [], screened_at: '2026-10-24T11:59:00Z',
  lists: [{ regime: 'US', published_at: '2026-10-21T16:35:23Z', fetched_at: '2026-10-24T04:33:42Z', sha256: '15e15ad188062594435e', entries: 19471, stale: false }],
};
const ownership: OwnershipFinding = { label: 'REVIEW', summary: 'Ultimately consolidated by Sberbank, which is on a sanctions list.', nodes: [], chainEnd: { kind: 'exception', reason: 'NON_PUBLIC' } };
const purchase: Purchase & { purpose: string } = {
  purpose: 'second-opinion screening', minerId: SIGNAL.payload.subnet_id, minerName: 'second-miner', intent: 'STORM_ALERT', endpoint: null, reasoning: null,
  result: SIGNAL.payload.response, costUsd: 0.01, durationMs: 10, signalHash: SIGNAL.signal_hash, receipt: null,
};

test('a failed part never lowers a worse verdict, and the worse finding still decides', () => {
  const coverage = [{ part: 'exposure' as const, status: 'failed' as const, note: 'exposure not checked: down' }];
  const block = buildPack({ subject: { input: 'x', type: null }, screening: { ...screening, label: 'BLOCK', summary: 'listed' }, coverage, now: NOW });
  assert.equal(block.verdict.label, 'BLOCK');
  assert.equal(block.verdict.reasons[0], 'Sanctions lists: listed');
  const review = buildPack({ subject: { input: 'x', type: null }, screening: { ...screening, label: 'CLEAR' }, ownership, coverage, now: NOW });
  assert.equal(review.verdict.label, 'REVIEW');
  assert.match(review.verdict.reasons[0]!, /^Ownership: /);
});

test('canonical JSON sorts keys at every level and drops undefined', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: undefined } }), '{"a":{"d":[3,{"y":2,"z":1}]},"b":1}');
  assert.equal(canonicalJson({ a: 1, b: 2 }), canonicalJson({ b: 2, a: 1 }));
});

test('the verdict is the most severe finding, with the deciding reason first', () => {
  const pack = buildPack({ subject: { input: 'SBERBANK CIB (UK) LIMITED', type: 'entity' }, screening, ownership, now: NOW });
  assert.equal(pack.verdict.label, 'REVIEW');
  assert.match(pack.verdict.reasons[0]!, /^Ownership: Ultimately consolidated by Sberbank/);
  assert.equal(pack.created_at, '2026-10-24T12:00:00.000Z');
  assert.match(pack.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(packDigest(pack), pack.digest);
});

test('a sealed pack verifies, and any edit is detected', async () => {
  const pack = buildPack({ subject: { input: 'x' }, screening, ownership, now: NOW });
  assert.equal((await verifyPack(pack)).ok, true);
  const edited = { ...pack, verdict: { ...pack.verdict, label: 'CLEAR' as const } };
  const result = await verifyPack(edited);
  assert.equal(result.ok, false);
  assert.match(result.checks.find((c) => c.name === 'digest')!.detail, /changed after sealing/);
});

test('purchases are checked against Telegraph when a node is given', async () => {
  const pack = buildPack({ subject: { input: 'x' }, screening, purchases: [purchase], now: NOW });
  const node = { signal: async (hash: string) => (hash === SIGNAL.signal_hash ? SIGNAL : null) };
  const checked = await verifyPack(pack, node);
  assert.equal(checked.ok, true);
  assert.match(checked.checks.find((c) => c.name.startsWith('purchase'))!.detail, /published by Telegraph, its hash checks out on the node, and the recorded answer matches the pack/);

  const offline = await verifyPack(pack);
  assert.equal(offline.checks.find((c) => c.name.startsWith('purchase'))!.ok, null);
  assert.equal(offline.ok, true, 'an unchecked purchase is not a failure');
});

test('a purchase whose recorded answer differs fails verification', async () => {
  const forged = buildPack({ subject: { input: 'x' }, screening, purchases: [{ ...purchase, result: { answer: 'forged' } }], now: NOW });
  const checked = await verifyPack(forged, { signal: async () => SIGNAL });
  assert.equal(checked.ok, false);
  assert.match(checked.checks.at(-1)!.detail, /recorded answer differs/);
});
