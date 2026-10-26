import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { ApiError } from '../src/api.ts';
import { addWatch, listWatch, removeWatch } from '../src/watchlist-api.ts';
import { WatchlistStore } from '../../packages/engine/src/watchlist.ts';
import { ScreenerError, type ScreenQuery, type ScreenResult } from '../../packages/engine/src/screener.ts';

const KEY_A = 'a'.repeat(40);
const KEY_B = 'b'.repeat(40);

function request(key: string | undefined, body?: unknown): IncomingMessage {
  const stream = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  stream.headers = { 'content-type': 'application/json', ...(key ? { 'x-watchlist-key': key } : {}) };
  return stream;
}

const result = (q: string): ScreenResult => ({
  input: { value: q, detected_as: 'name' }, label: 'REVIEW', is_match: false, confidence: 1, summary: `review ${q}`,
  regimes: { US: 'possible', UN: 'clear', EU: 'clear', UK: 'clear' }, candidates: [], near_misses: [], screened_at: '',
  lists: [{ regime: 'US', published_at: null, fetched_at: '', sha256: 'v1', entries: 1, stale: false }],
});

async function setup(screen: (q: ScreenQuery) => Promise<ScreenResult> = async (q) => result(q.q)) {
  const dir = await mkdtemp(join(tmpdir(), 'cp-app-watch-'));
  const queries: ScreenQuery[] = [];
  const deps = { store: new WatchlistStore(join(dir, 'w.json')), screener: { screen: async (q: ScreenQuery) => (queries.push(q), screen(q)) } };
  return { deps, queries, done: () => rm(dir, { recursive: true, force: true }) };
}

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return null;
  } catch (error) {
    assert.ok(error instanceof ApiError, String(error));
    return `${error.status} ${error.code}`;
  }
};

test('adding screens once, stores the label, and never returns the owner hash', async () => {
  const { deps, queries, done } = await setup();
  try {
    const { entry } = (await addWatch(deps, request(KEY_A, { input: ' Germain Katanga ', type: 'individual', dob: '1978' }))) as { entry: Record<string, unknown> };
    assert.deepEqual(queries[0], { q: 'Germain Katanga', type: 'individual', dob: '1978' });
    assert.equal(entry.label, 'REVIEW');
    assert.equal('owner' in entry, false);
    const listed = (await listWatch(deps, request(KEY_A))) as { entries: Record<string, unknown>[] };
    assert.equal(listed.entries.length, 1);
    assert.equal('owner' in listed.entries[0]!, false);
  } finally {
    await done();
  }
});

test('each browser key sees only its own watchlist, and only its owner can delete', async () => {
  const { deps, done } = await setup();
  try {
    const { entry } = (await addWatch(deps, request(KEY_A, { input: 'Acme' }))) as { entry: { id: string } };
    assert.deepEqual(((await listWatch(deps, request(KEY_B))) as { entries: unknown[] }).entries, []);
    assert.equal(await code(removeWatch(deps, request(KEY_B), entry.id)), '404 NOT_FOUND');
    assert.deepEqual(await removeWatch(deps, request(KEY_A), entry.id), { removed: entry.id });
  } finally {
    await done();
  }
});

test('a missing or weak key is refused', async () => {
  const { deps, done } = await setup();
  try {
    assert.equal(await code(listWatch(deps, request(undefined))), '401 NO_WATCHLIST_KEY');
    assert.equal(await code(listWatch(deps, request('short'))), '401 NO_WATCHLIST_KEY');
    assert.equal(await code(listWatch(deps, request('x'.repeat(31) + '!'))), '401 NO_WATCHLIST_KEY');
  } finally {
    await done();
  }
});

test('bad input and screener errors map to clear status codes', async () => {
  const { deps, done } = await setup(async () => { throw new ScreenerError('LISTS_INCOMPLETE', 'not loaded'); });
  try {
    assert.equal(await code(addWatch(deps, request(KEY_A, {}))), '400 MISSING_INPUT');
    assert.equal(await code(addWatch(deps, request(KEY_A, { input: 'x', type: 'company' }))), '400 INVALID_TYPE');
    assert.equal(await code(addWatch(deps, request(KEY_A, { input: 'x' }))), '503 LISTS_INCOMPLETE');
  } finally {
    await done();
  }
});
