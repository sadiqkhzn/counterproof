import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ListStore, SourceError } from '../src/sources.ts';
import { fixture } from './helpers.ts';

const UN_XML = fixture('un.xml');
const NOW = new Date('2026-10-24T09:00:00Z');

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
    const store = new ListStore({ dataDir: dir, fetchFn: fn });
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
    const store = new ListStore({ dataDir: dir, fetchFn: fn, maxAgeMs: 1000 });
    await store.load('UN', NOW);
    up = false;
    const later = await store.load('UN', new Date(NOW.getTime() + 10_000));
    assert.equal(later.status.stale, true);
    assert.equal(later.entries.length, 2);
  }));

test('fails clearly when there is no list at all', () =>
  withStore(async (dir) => {
    const { fn } = fakeFetch(() => new Response('down', { status: 503 }));
    await assert.rejects(new ListStore({ dataDir: dir, fetchFn: fn }).load('UN', NOW), SourceError);
  }));

test('rejects a download that parses to zero entries', () =>
  withStore(async (dir) => {
    const empty = '<CONSOLIDATED_LIST dateGenerated="2026-10-22T00:00:00Z"><INDIVIDUALS/><ENTITIES/></CONSOLIDATED_LIST>';
    const { fn } = fakeFetch(() => new Response(empty));
    await assert.rejects(new ListStore({ dataDir: dir, fetchFn: fn }).load('UN', NOW), /zero entries/);
  }));
