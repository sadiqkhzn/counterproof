import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { UpstashRedis } from '../src/redis.ts';
import type { ScreenQuery, ScreenResult } from '../src/screener.ts';
import { RedisWatchlist } from '../src/watchlist-redis.ts';
import { listsKey, ownerOf, WatchlistError } from '../src/watchlist.ts';

// These run only against a real Redis (REDIS_LIVE_TEST=1 with KV_REST_API_URL/TOKEN): the atomic steps are Lua
// scripts that only Redis can execute. Each test uses its own namespace and deletes it afterwards.
const redis = process.env.REDIS_LIVE_TEST === '1' ? UpstashRedis.fromEnv() : null;
const skip = redis ? false : 'set REDIS_LIVE_TEST=1 with KV_REST_API_URL/TOKEN';

const result = (label: ScreenResult['label'], sha = 'v1'): ScreenResult => ({
  input: { value: 'x', detected_as: 'name' }, label, is_match: label === 'BLOCK', confidence: 1, summary: `${label} summary`,
  regimes: { US: 'clear', UN: 'clear', EU: 'clear', UK: 'clear' }, candidates: [], near_misses: [], screened_at: '',
  lists: [{ regime: 'US', published_at: null, fetched_at: '', sha256: sha, entries: 1, stale: false }],
});
const ALICE = ownerOf('alice-random-key');
const BOB = ownerOf('bob-random-key');
const q = (input: string): ScreenQuery => ({ q: input, type: 'entity' });

async function withWatchlist(run: (store: RedisWatchlist, namespace: string) => Promise<void>, options: { maxTotal?: number; budgetMs?: number } = {}) {
  const namespace = `counterproof:test:${randomUUID()}`;
  try {
    await run(new RedisWatchlist(redis!, { namespace, ...options }), namespace);
  } finally {
    let cursor = '0';
    do {
      const [next, keys] = await redis!.command<[string, string[]]>(['SCAN', cursor, 'MATCH', `{${namespace}}*`, 'COUNT', 500]);
      cursor = next;
      if (keys.length) await redis!.command(['DEL', ...keys]);
    } while (cursor !== '0');
  }
}

test('Redis watchlist: owners see only their entries, and only a hash of their key is stored', { skip }, () =>
  withWatchlist(async (store, ns) => {
    await store.add(ALICE, q('Acme Shipping'), result('CLEAR'));
    await store.add(BOB, q('Beta Trading'), result('REVIEW'));
    assert.deepEqual((await store.list(ALICE)).map((e) => e.query.q), ['Acme Shipping']);
    const raw = JSON.stringify(await redis!.command(['HGETALL', `{${ns}}:entries`]));
    assert.ok(!raw.includes('alice-random-key') && raw.includes(ALICE));
  }));

test('Redis watchlist: the same query once, in any field order; removing needs the owner and frees the query', { skip }, () =>
  withWatchlist(async (store) => {
    const first = await store.add(ALICE, { q: 'Ivan Petrov', type: 'individual', dob: '1974' }, result('CLEAR'));
    assert.equal((await store.add(ALICE, { dob: '1974', type: 'individual', q: 'Ivan Petrov' }, result('CLEAR'))).id, first.id);
    assert.equal(await store.remove(BOB, first.id), false);
    assert.equal(await store.remove(ALICE, first.id), true);
    assert.deepEqual(await store.list(ALICE), []);
    assert.notEqual((await store.add(ALICE, { q: 'Ivan Petrov', type: 'individual', dob: '1974' }, result('CLEAR'))).id, first.id);
  }));

test('Redis watchlist: ten parallel adds of one query save one entry', { skip }, () =>
  withWatchlist(async (store) => {
    const added = await Promise.all(Array.from({ length: 10 }, () => store.add(ALICE, q('Acme Shipping'), result('CLEAR'))));
    assert.equal(new Set(added.map((e) => e.id)).size, 1);
    assert.equal((await store.list(ALICE)).length, 1);
  }));

test('Redis watchlist: parallel adds stop exactly at the per-owner and total caps', { skip }, async () => {
  await withWatchlist(async (store) => {
    // Filled in batches (a burst of hundreds of requests from far away times out), then 15 adds at the same moment
    // across the 200 boundary: exactly 10 fit.
    for (let start = 0; start < 190; start += 20) {
      await Promise.all(Array.from({ length: Math.min(20, 190 - start) }, (_, i) => store.add(ALICE, q(`Company ${start + i}`), result('CLEAR'))));
    }
    const outcomes = await Promise.allSettled(Array.from({ length: 15 }, (_, i) => store.add(ALICE, q(`Late ${i}`), result('CLEAR'))));
    const reasons = outcomes.flatMap((o) => (o.status === 'rejected' ? [`${(o.reason as Error).message}`] : []));
    assert.equal(outcomes.filter((o) => o.status === 'fulfilled').length, 10, JSON.stringify([...new Set(reasons)]));
    assert.ok(outcomes.every((o) => o.status === 'fulfilled' || (o.reason instanceof WatchlistError && o.reason.code === 'WATCHLIST_FULL')));
    assert.equal((await store.list(ALICE)).length, 200);
  });
  await withWatchlist(async (store) => {
    const outcomes = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => store.add(ownerOf(`key-${i}`), q(`Company ${i}`), result('CLEAR'))));
    assert.equal(outcomes.filter((o) => o.status === 'fulfilled').length, 3);
  }, { maxTotal: 3 });
});

test('Redis watchlist: a new list version re-screens and records changes; a failure waits for the next pass', { skip }, () =>
  withWatchlist(async (store) => {
    await store.add(ALICE, q('Acme Shipping'), result('CLEAR', 'v1'));
    await store.add(ALICE, q('Quiet Holdings'), result('CLEAR', 'v1'));
    const v2 = listsKey(result('CLEAR', 'v2').lists);
    const down = { screen: async () => { throw new Error('LISTS_INCOMPLETE'); } };
    assert.deepEqual(await store.rescreen(down, v2), []);
    const screened: string[] = [];
    const screener = { screen: async (query: ScreenQuery) => (screened.push(query.q), result(query.q === 'Acme Shipping' ? 'BLOCK' : 'CLEAR', 'v2')) };
    const changed = await store.rescreen(screener, v2, new Date('2026-11-03T09:00:00Z'));
    assert.deepEqual(changed.map((e) => e.query.q), ['Acme Shipping']);
    assert.deepEqual(changed[0]!.history, [{ at: '2026-11-03T09:00:00.000Z', from: 'CLEAR', to: 'BLOCK', lists_key: v2 }]);
    assert.deepEqual(await store.rescreen(screener, v2), [], 'nothing to do until the lists change again');
    assert.equal(screened.length, 2);
    assert.equal((await store.list(ALICE)).find((e) => e.query.q === 'Acme Shipping')!.label, 'BLOCK');
  }));

test('Redis watchlist: an entry removed during a re-screen stays removed', { skip }, () =>
  withWatchlist(async (store, ns) => {
    const entry = await store.add(ALICE, q('Acme Shipping'), result('CLEAR', 'v1'));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = { screen: async () => (await gate, result('BLOCK', 'v2')) };
    const pass = store.rescreen(slow, listsKey(result('CLEAR', 'v2').lists));
    await new Promise((r) => setTimeout(r, 1_500)); // the pass has read the entry and is screening it
    assert.equal(await store.remove(ALICE, entry.id), true);
    release();
    await pass;
    assert.deepEqual(await store.list(ALICE), []);
    assert.equal(await redis!.command(['HEXISTS', `{${ns}}:entries`, entry.id]), 0);
  }));

test('Redis watchlist: a pass stops at its time budget and the next pass continues', { skip }, () =>
  withWatchlist(async (store) => {
    await store.add(ALICE, q('Acme Shipping'), result('CLEAR', 'v1'));
    let calls = 0;
    const screener = { screen: async () => (calls++, result('CLEAR', 'v2')) };
    assert.deepEqual(await store.rescreen(screener, listsKey(result('CLEAR', 'v2').lists)), []);
    assert.equal(calls, 0, 'no time left, nothing screened');
  }, { budgetMs: -1 }));
