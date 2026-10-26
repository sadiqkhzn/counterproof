import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listsKey, ownerOf, WatchlistError, WatchlistStore } from '../src/watchlist.ts';
import type { ScreenQuery, ScreenResult } from '../src/screener.ts';

const result = (label: ScreenResult['label'], sha = 'v1'): ScreenResult => ({
  input: { value: 'x', detected_as: 'name' }, label, is_match: label === 'BLOCK', confidence: 1, summary: `${label} summary`,
  regimes: { US: 'clear', UN: 'clear', EU: 'clear', UK: 'clear' }, candidates: [], near_misses: [], screened_at: '',
  lists: [{ regime: 'US', published_at: null, fetched_at: '', sha256: sha, entries: 1, stale: false }, { regime: 'UK', published_at: null, fetched_at: '', sha256: 'uk1', entries: 1, stale: false }],
});

async function withStore(run: (store: WatchlistStore, file: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'cp-watch-'));
  try {
    await run(new WatchlistStore(join(dir, 'nested', 'watchlist.json')), join(dir, 'nested', 'watchlist.json'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const ALICE = ownerOf('alice-random-key');
const BOB = ownerOf('bob-random-key');
const q = (input: string): ScreenQuery => ({ q: input, type: 'entity' });

test('owners only see their own entries, and the store holds only a hash of their key', () =>
  withStore(async (store, file) => {
    await store.add(ALICE, q('Acme Shipping'), result('CLEAR'));
    await store.add(BOB, q('Beta Trading'), result('REVIEW'));
    assert.deepEqual((await store.list(ALICE)).map((e) => e.query.q), ['Acme Shipping']);
    const raw = await readFile(file, 'utf8');
    assert.ok(!raw.includes('alice-random-key'));
    assert.ok(raw.includes(ALICE));
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  }));

test('adding the same query twice keeps one entry; removing needs the right owner', () =>
  withStore(async (store) => {
    const first = await store.add(ALICE, q('Acme Shipping'), result('CLEAR'));
    const again = await store.add(ALICE, q('Acme Shipping'), result('CLEAR'));
    assert.equal(again.id, first.id);
    assert.equal(await store.remove(BOB, first.id), false);
    assert.equal(await store.remove(ALICE, first.id), true);
    assert.deepEqual(await store.list(ALICE), []);
  }));

test('a new list version re-screens entries and records label changes', () =>
  withStore(async (store, file) => {
    await store.add(ALICE, q('Acme Shipping'), result('CLEAR', 'v1'));
    await store.add(ALICE, q('Quiet Holdings'), result('CLEAR', 'v1'));
    const screened: string[] = [];
    const screener = { screen: async (query: ScreenQuery) => (screened.push(query.q), result(query.q === 'Acme Shipping' ? 'BLOCK' : 'CLEAR', 'v2')) };
    const v2 = listsKey(result('CLEAR', 'v2').lists);

    const changed = await store.rescreen(screener, v2, new Date('2026-11-03T09:00:00Z'));
    assert.deepEqual(changed.map((e) => e.query.q), ['Acme Shipping']);
    assert.deepEqual(changed[0]!.history, [{ at: '2026-11-03T09:00:00.000Z', from: 'CLEAR', to: 'BLOCK', lists_key: v2 }]);
    assert.equal(screened.length, 2);

    assert.deepEqual(await store.rescreen(screener, v2), [], 'nothing to do until the lists change again');
    assert.equal(screened.length, 2);

    const reloaded = new WatchlistStore(file);
    assert.equal((await reloaded.list(ALICE)).find((e) => e.query.q === 'Acme Shipping')!.label, 'BLOCK', 'changes are saved to disk');
  }));

test('a screener failure leaves the entry for the next pass', () =>
  withStore(async (store) => {
    await store.add(ALICE, q('Acme Shipping'), result('CLEAR', 'v1'));
    const down = { screen: async () => { throw new Error('LISTS_INCOMPLETE'); } };
    assert.deepEqual(await store.rescreen(down, 'new-key'), []);
    assert.equal((await store.list(ALICE))[0]!.lists_key, listsKey(result('CLEAR', 'v1').lists));
  }));

test('a watchlist has a size limit', () =>
  withStore(async (store) => {
    for (let i = 0; i < 200; i++) await store.add(ALICE, q(`Company ${i}`), result('CLEAR'));
    await assert.rejects(store.add(ALICE, q('One more'), result('CLEAR')), (e: unknown) => e instanceof WatchlistError && e.code === 'WATCHLIST_FULL');
  }));
