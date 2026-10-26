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

test('requests arriving together on a fresh start do not lose each other’s entries', () =>
  withStore(async (_store, file) => {
    const fresh = new WatchlistStore(file);
    await Promise.all([fresh.add(ALICE, q('First'), result('CLEAR')), fresh.list(ALICE), fresh.add(ALICE, q('Second'), result('CLEAR'))]);
    const reloaded = new WatchlistStore(file);
    assert.deepEqual((await reloaded.list(ALICE)).map((e) => e.query.q).sort(), ['First', 'Second']);
  }));

test('a failed write is not kept in memory and does not block later writes', () =>
  withStore(async (store, file) => {
    const { chmod, mkdir } = await import('node:fs/promises');
    const { dirname } = await import('node:path');
    await store.add(ALICE, q('Kept'), result('CLEAR'));
    await chmod(dirname(file), 0o500);
    try {
      await assert.rejects(store.add(ALICE, q('Lost'), result('CLEAR')));
      assert.deepEqual((await store.list(ALICE)).map((e) => e.query.q), ['Kept'], 'the unsaved entry was rolled back');
    } finally {
      await chmod(dirname(file), 0o700);
    }
    await mkdir(dirname(file), { recursive: true });
    await store.add(ALICE, q('After recovery'), result('CLEAR'));
    assert.deepEqual((await new WatchlistStore(file).list(ALICE)).map((e) => e.query.q), ['Kept', 'After recovery']);
  }));

test('the same query in a different field order is one entry', () =>
  withStore(async (store) => {
    const a = await store.add(ALICE, { q: 'Ivan Petrov', type: 'individual', dob: '1974' }, result('CLEAR'));
    const b = await store.add(ALICE, { dob: '1974', type: 'individual', q: 'Ivan Petrov' }, result('CLEAR'));
    assert.equal(a.id, b.id);
  }));

test('the store as a whole has a size limit, whatever keys are used', () =>
  withStore(async (_store, file) => {
    const capped = new WatchlistStore(file, { maxTotal: 3 });
    for (let i = 0; i < 3; i++) await capped.add(ownerOf(`key-${i}`), q(`Company ${i}`), result('CLEAR'));
    await assert.rejects(capped.add(ownerOf('key-new'), q('One more'), result('CLEAR')), (e: unknown) => e instanceof WatchlistError && e.code === 'STORE_FULL');
  }));

test('a re-screen pass that is still running is joined, not run twice', () =>
  withStore(async (store) => {
    await store.add(ALICE, q('Acme Shipping'), result('CLEAR', 'v1'));
    let calls = 0;
    const slow = { screen: async () => (calls++, await new Promise((r) => setTimeout(r, 20)), result('BLOCK', 'v2')) };
    const key = listsKey(result('CLEAR', 'v2').lists);
    const [first, second] = await Promise.all([store.rescreen(slow, key), store.rescreen(slow, key)]);
    assert.equal(calls, 1);
    assert.equal(first, second);
  }));
