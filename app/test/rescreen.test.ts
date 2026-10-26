import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rescreenPass } from '../src/rescreen.ts';
import { listsKey } from '../../packages/engine/src/watchlist.ts';

const lists = [
  { regime: 'US' as const, published_at: null, fetched_at: '', sha256: 'us2', entries: 1, stale: false },
  { regime: 'UK' as const, published_at: null, fetched_at: '', sha256: 'uk2', entries: 1, stale: false },
];
const screener = { screen: async () => { throw new Error('not used'); } };

test('re-screens against the current list versions and reports how many changed', async () => {
  const seen: string[] = [];
  const store = { rescreen: async (_s: unknown, key: string) => (seen.push(key), [{}, {}] as never[]) };
  const outcome = await rescreenPass(store, screener, async () => ({ lists, unavailable: [] }));
  assert.deepEqual(outcome, { ran: true, reason: 'lists complete', changed: 2 });
  assert.deepEqual(seen, [listsKey(lists)]);
});

test('waits while a list is unavailable, and when the screener cannot be reached', async () => {
  let calls = 0;
  const store = { rescreen: async () => (calls++, []) };
  assert.deepEqual(await rescreenPass(store, screener, async () => ({ lists, unavailable: ['EU'] })), { ran: false, reason: 'waiting for lists: EU', changed: 0 });
  assert.deepEqual(await rescreenPass(store, screener, async () => { throw new Error('ECONNREFUSED'); }), { ran: false, reason: 'screener unreachable', changed: 0 });
  assert.deepEqual(await rescreenPass(store, screener, async () => null), { ran: false, reason: 'screener unreachable', changed: 0 });
  assert.equal(calls, 0);
});
