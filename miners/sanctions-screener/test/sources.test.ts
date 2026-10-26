import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ListStore, SOURCES, SourceError } from '../src/sources.ts';
import { fixture } from './helpers.ts';

const UN_XML = fixture('un.xml');
const NOW = new Date('2026-10-24T09:00:00Z');
// The fixtures are small real slices; production keeps the default floors (MIN_ENTRIES).
const TINY = { US: 1, UN: 1, EU: 1, UK: 1 };

function fakeFetch(respond: () => Response) {
  const calls: string[] = [];
  return { calls, fn: async (url: string) => { calls.push(url); return respond(); } };
}

async function withStore<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'cp-sources-'));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('downloads a list, records its hash and publication date, and caches it', () =>
  withStore(async (dir) => {
    const { fn, calls } = fakeFetch(() => new Response(UN_XML, { status: 200 }));
    const store = new ListStore({ dataDir: dir, fetchFn: fn, retryDelayMs: 0, minEntries: TINY });
    const first = await store.load('UN', NOW);
    assert.equal(first.status.sha256, createHash('sha256').update(Buffer.from(UN_XML)).digest('hex'));
    assert.match(first.status.publishedAt ?? '', /^\d{4}-/);
    assert.equal(first.status.stale, false);
    assert.equal(first.entries.length, 2);
    const meta = JSON.parse(await readFile(join(dir, 'UN', 'meta.json'), 'utf8'));
    assert.equal(meta.entryCount, 2);

    await store.load('UN', new Date(NOW.getTime() + 60_000));
    assert.equal(calls.length, 1, 'a fresh cached snapshot is reused');
  }));

test('keeps serving the last good list when a refresh fails', () =>
  withStore(async (dir) => {
    let up = true;
    const { fn } = fakeFetch(() => (up ? new Response(UN_XML) : new Response('down', { status: 503 })));
    const store = new ListStore({ dataDir: dir, fetchFn: fn, retryDelayMs: 0, minEntries: TINY, maxAgeMs: 1000 });
    await store.load('UN', NOW);
    up = false;
    const later = await store.load('UN', new Date(NOW.getTime() + 10_000));
    assert.equal(later.status.stale, true);
    assert.equal(later.entries.length, 2);
  }));

test('fails clearly when there is no list at all', () =>
  withStore(async (dir) => {
    const { fn } = fakeFetch(() => new Response('down', { status: 503 }));
    await assert.rejects(new ListStore({ dataDir: dir, fetchFn: fn, retryDelayMs: 0, minEntries: TINY }).load('UN', NOW), SourceError);
  }));

test('rejects a download that parses to zero entries', () =>
  withStore(async (dir) => {
    const empty = '<CONSOLIDATED_LIST dateGenerated="2026-10-22T00:00:00Z"><INDIVIDUALS/><ENTITIES/></CONSOLIDATED_LIST>';
    const { fn } = fakeFetch(() => new Response(empty));
    await assert.rejects(new ListStore({ dataDir: dir, fetchFn: fn, retryDelayMs: 0, minEntries: TINY }).load('UN', NOW), /zero entries/);
  }));

test('retries a dropped connection or server error, then succeeds', () =>
  withStore(async (dir) => {
    const replies = [
      () => Promise.reject(new TypeError('fetch failed', { cause: { code: 'UND_ERR_SOCKET' } })),
      () => Promise.resolve(new Response('busy', { status: 503 })),
      () => Promise.resolve(new Response(UN_XML)),
    ];
    let calls = 0;
    const store = new ListStore({ dataDir: dir, fetchFn: () => replies[calls++]!(), retryDelayMs: 0, minEntries: TINY });
    const loaded = await store.load('UN', NOW);
    assert.equal(calls, 3);
    assert.equal(loaded.entries.length, 2);
  }));

test('gives up after three attempts and names the cause', () =>
  withStore(async (dir) => {
    let calls = 0;
    const fn = () => {
      calls += 1;
      return Promise.reject(new TypeError('fetch failed', { cause: { code: 'UND_ERR_SOCKET' } }));
    };
    await assert.rejects(new ListStore({ dataDir: dir, fetchFn: fn, retryDelayMs: 0, minEntries: TINY }).load('UN', NOW), /fetch failed \(UND_ERR_SOCKET\)/);
    assert.equal(calls, 3);
  }));

test('does not retry a client error such as 404', () =>
  withStore(async (dir) => {
    const { fn, calls } = fakeFetch(() => new Response('gone', { status: 404 }));
    await assert.rejects(new ListStore({ dataDir: dir, fetchFn: fn, retryDelayMs: 0, minEntries: TINY }).load('UN', NOW), /HTTP 404/);
    assert.equal(calls.length, 1);
  }));

test('downloads OFAC files from the Sanctions List Service directly', () => {
  for (const file of SOURCES.US) assert.match(file.url, /^https:\/\/sanctionslistservice\.ofac\.treas\.gov\/api\/publicationpreview\/exports\//);
});

test('gives slow IPv4 handshakes time before falling back to another address', async () => {
  const { getDefaultAutoSelectFamilyAttemptTimeout } = await import('node:net');
  assert.ok(getDefaultAutoSelectFamilyAttemptTimeout() >= 5_000);
});

test('a download far smaller than the previous copy is refused and the previous copy kept', () =>
  withStore(async (dir) => {
    let body = UN_XML;
    const { fn } = fakeFetch(() => new Response(body));
    const store = new ListStore({ dataDir: dir, fetchFn: fn, retryDelayMs: 0, minEntries: TINY, maxAgeMs: 1000 });
    assert.equal((await store.load('UN', NOW)).entries.length, 2);
    // Same file with one of the two entries removed: half the list is gone.
    body = UN_XML.replace(/<INDIVIDUAL>[\s\S]*?<\/INDIVIDUAL>/, '');
    const later = await store.load('UN', new Date(NOW.getTime() + 10_000));
    assert.equal(later.status.stale, true);
    assert.equal(later.entries.length, 2, 'still the previous, complete copy');
  }));

test('a first download below the floor for that list is refused', () =>
  withStore(async (dir) => {
    const { fn } = fakeFetch(() => new Response(UN_XML));
    const store = new ListStore({ dataDir: dir, fetchFn: fn, retryDelayMs: 0 });
    await assert.rejects(store.load('UN', NOW), /only 2 entries \(expected at least 250\)/);
  }));
