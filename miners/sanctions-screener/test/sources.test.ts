import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { codeFingerprint, ListStore, PARSER_FINGERPRINT, SOURCES, SourceError, type ListFiles } from '../src/sources.ts';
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

const LATER = new Date(NOW.getTime() + 60_000);
const snapshotPath = (dir: string) => join(dir, 'UN', 'entries.json.gz');

test('parsed entries are saved and reused on the next start, without parsing the raw files again', () =>
  withStore(async (dir) => {
    const { fn } = fakeFetch(() => new Response(UN_XML));
    const first = await new ListStore({ dataDir: dir, fetchFn: fn, retryDelayMs: 0, minEntries: TINY }).load('UN', NOW);
    const saved = JSON.parse(gunzipSync(await readFile(snapshotPath(dir))).toString('utf8'));
    assert.equal(saved.sha256, first.status.sha256);
    assert.equal(saved.parser, PARSER_FINGERPRINT);
    // Proof the raw file is not parsed again: break it, and the next start still has both entries.
    await writeFile(join(dir, 'UN', 'consolidated.xml'), '<not-xml');
    const again = await new ListStore({ dataDir: dir, fetchFn: fn, retryDelayMs: 0, minEntries: TINY }).load('UN', LATER);
    assert.deepEqual(again.entries, first.entries);
  }));

test('a saved snapshot is ignored when the raw files or the parsing code differ, or when it is unreadable', () =>
  withStore(async (dir) => {
    const { fn } = fakeFetch(() => new Response(UN_XML));
    const { status, entries } = await new ListStore({ dataDir: dir, fetchFn: fn, retryDelayMs: 0, minEntries: TINY }).load('UN', NOW);
    const fake = [{ ...entries[0]!, key: 'UN:FAKE' }];
    const reload = () => new ListStore({ dataDir: dir, fetchFn: fn, retryDelayMs: 0, minEntries: TINY }).load('UN', LATER);
    for (const snapshot of [
      { sha256: 'other-files', parser: PARSER_FINGERPRINT, entries: fake },
      { sha256: status.sha256, parser: 'older-loader-code', entries: fake },
    ]) {
      await writeFile(snapshotPath(dir), gzipSync(JSON.stringify(snapshot)));
      assert.deepEqual((await reload()).entries, entries);
    }
    await writeFile(snapshotPath(dir), 'not gzip');
    assert.deepEqual((await reload()).entries, entries);
    // The rebuilt snapshot is the real one again.
    assert.equal(JSON.parse(gunzipSync(await readFile(snapshotPath(dir))).toString('utf8')).sha256, status.sha256);
  }));

test('the loader fingerprint covers compiled code too, and changes when the code does', () =>
  withStore(async (dir) => {
    const loaders = join(dir, 'loaders');
    await mkdir(loaders);
    const url = new URL(`file://${loaders}/`);
    await assert.rejects(async () => codeFingerprint(url), /no loader code/);
    await writeFile(join(loaders, 'eu.mjs'), 'export const a = 1;');
    const first = codeFingerprint(url);
    await writeFile(join(loaders, 'eu.mjs'), 'export const a = 2;');
    assert.notEqual(codeFingerprint(url), first);
  }));

test('a file store that cannot be reached is an error, never an empty store that triggers a download', async () => {
  const unreachable: ListFiles = { read: async () => { throw new Error('ECONNRESET'); }, write: async () => undefined };
  const { fn, calls } = fakeFetch(() => new Response(UN_XML));
  await assert.rejects(new ListStore({ files: unreachable, fetchFn: fn, retryDelayMs: 0, minEntries: TINY }).load('UN', NOW), /ECONNRESET/);
  assert.equal(calls.length, 0);
});

test('lists can be kept in any file store, with the same layout', async () => {
  const saved = new Map<string, Buffer>();
  const memory: ListFiles = { read: async (path) => saved.get(path) ?? null, write: async (path, data) => void saved.set(path, Buffer.from(data)) };
  const { fn, calls } = fakeFetch(() => new Response(UN_XML));
  const first = await new ListStore({ files: memory, fetchFn: fn, retryDelayMs: 0, minEntries: TINY }).load('UN', NOW);
  assert.deepEqual([...saved.keys()].sort(), ['UN/consolidated.xml', 'UN/entries.json.gz', 'UN/meta.json']);
  const again = await new ListStore({ files: memory, fetchFn: fn, retryDelayMs: 0, minEntries: TINY }).load('UN', LATER);
  assert.deepEqual(again.entries, first.entries);
  assert.equal(calls.length, 1, 'the second store reads the saved copy');
});

test('saved copies of all four lists are read in parallel, and a list that fails does not stop the others', async () => {
  const saved = new Map<string, Buffer>();
  for (const regime of ['US', 'UN', 'EU', 'UK'] as const) {
    const meta = { regime, fetchedAt: NOW.toISOString(), publishedAt: null, sha256: `sha-${regime}`, sourceUrls: [], entryCount: 1 };
    saved.set(`${regime}/meta.json`, Buffer.from(JSON.stringify(meta)));
    const entries = [{ key: `${regime}-1`, regime, names: [] }];
    saved.set(`${regime}/entries.json.gz`, gzipSync(JSON.stringify({ sha256: meta.sha256, parser: PARSER_FINGERPRINT, entries })));
  }
  let inFlight = 0;
  let peak = 0;
  const memory: ListFiles = {
    read: async (path) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      if (path === 'EU/entries.json.gz') throw new Error('store timeout');
      return saved.get(path) ?? null;
    },
    write: async () => undefined,
  };
  const { fn, calls } = fakeFetch(() => new Response('', { status: 500 }));
  const { loaded, failures } = await new ListStore({ files: memory, fetchFn: fn, retryDelayMs: 0, maxAgeMs: Number.POSITIVE_INFINITY, minEntries: TINY }).loadAll(NOW);
  assert.deepEqual(loaded.map((l) => l.status.regime), ['US', 'UN', 'UK']);
  assert.deepEqual(failures, [{ regime: 'EU', error: 'store timeout' }]);
  assert.equal(peak, 4, 'the four lists are read at the same time');
  assert.equal(calls.length, 0, 'nothing is downloaded');
});

// US downloads by file name: the SDN fixtures, and the non-SDN ones unless `nonSdn` answers 404.
function usFetch(nonSdn: boolean) {
  const files: Record<string, string> = {
    'sdn.csv': fixture('ofac_sdn.csv', 'latin1'), 'alt.csv': fixture('ofac_alt.csv', 'latin1'), 'sdn_comments.csv': fixture('ofac_comments.csv', 'latin1'),
    ...(nonSdn && { 'cons_prim.csv': fixture('ofac_cons_prim.csv', 'latin1'), 'cons_alt.csv': fixture('ofac_cons_alt.csv', 'latin1'), 'cons_comments.csv': ' ' }),
  };
  const calls: string[] = [];
  const fn = async (url: string) => {
    const name = url.split('/').pop()!;
    calls.push(name);
    return name in files ? new Response(Buffer.from(files[name]!, 'latin1'), { status: 200 }) : new Response('not found', { status: 404 });
  };
  return { fn, calls };
}

test("a saved US copy from before the non-SDN files is completed by a fresh download", () =>
  withStore(async (dir) => {
    // A copy saved without the non-SDN files, as every copy is before this change.
    await new ListStore({ dataDir: dir, fetchFn: usFetch(false).fn, retryDelayMs: 0, minEntries: TINY }).load('US', NOW);
    const later = new Date(NOW.getTime() + 60_000);
    const { fn, calls } = usFetch(true);
    const loaded = await new ListStore({ dataDir: dir, fetchFn: fn, retryDelayMs: 0, minEntries: TINY }).load('US', later);
    assert.ok(calls.includes('cons_prim.csv'), 'the incomplete copy is downloaded again');
    assert.ok(loaded.entries.some((e) => e.restrictedOnly), 'the non-SDN entries are loaded');
    assert.equal(loaded.status.stale, false);
  }));

test('a non-SDN file that cannot be downloaded does not cost the SDN list', () =>
  withStore(async (dir) => {
    const loaded = await new ListStore({ dataDir: dir, fetchFn: usFetch(false).fn, retryDelayMs: 0, minEntries: TINY }).load('US', NOW);
    assert.ok(loaded.entries.length > 0);
    assert.ok(loaded.entries.every((e) => !e.restrictedOnly));
  }));
