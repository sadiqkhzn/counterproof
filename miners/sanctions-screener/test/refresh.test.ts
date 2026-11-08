import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ServiceHolder } from '../src/refresh.ts';
import type { ScreeningService } from '../src/service.ts';
import type { LoadedRegime } from '../src/sources.ts';
import type { Regime } from '../src/types.ts';
import { loadAllFixtures } from './helpers.ts';

const entries = loadAllFixtures();
const NOW = new Date('2026-10-24T09:00:00Z');

const loadedFor = (regimes: Regime[]): LoadedRegime[] =>
  regimes.map((regime) => ({
    status: { regime, fetchedAt: NOW.toISOString(), publishedAt: null, sha256: regime, sourceUrls: [], entryCount: 1, stale: false },
    entries: entries.filter((e) => e.regime === regime),
  }));

function fakeStore(results: Regime[][]) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    loadAll: async () => {
      const regimes = results[Math.min(calls, results.length - 1)]!;
      calls += 1;
      return { loaded: loadedFor(regimes), failures: [] };
    },
  };
}

test('builds the service on first refresh and records when', async () => {
  const holder = new ServiceHolder(fakeStore([['US', 'UN', 'EU', 'UK']]));
  const before = holder.current;
  assert.equal(before, null);
  assert.equal((await holder.refresh(NOW)).updated, true);
  const service = holder.current as ScreeningService | null;
  assert.equal(service?.lists.length, 4);
  assert.equal(service?.loadedAt, NOW.toISOString());
  assert.equal(typeof holder.lastTimings?.load_ms, 'number');
  assert.equal(typeof holder.lastTimings?.build_ms, 'number');
});

test('keeps the previous service when a refresh returns fewer lists', async () => {
  const holder = new ServiceHolder(fakeStore([['US', 'UN', 'EU', 'UK'], ['US', 'UN']]));
  await holder.refresh(NOW);
  const before = holder.current;
  assert.equal((await holder.refresh(NOW)).updated, false);
  assert.equal(holder.current, before);
});

test('does not build a service from nothing', async () => {
  const holder = new ServiceHolder(fakeStore([[]]));
  assert.equal((await holder.refresh(NOW)).updated, false);
  assert.equal(holder.current, null);
});

test('concurrent refreshes share one download', async () => {
  const store = fakeStore([['US', 'UN', 'EU', 'UK']]);
  const holder = new ServiceHolder(store);
  await Promise.all([holder.refresh(NOW), holder.refresh(NOW), holder.refresh(NOW)]);
  assert.equal(store.calls, 1);
  await holder.refresh(NOW);
  assert.equal(store.calls, 2, 'a later refresh downloads again');
});

test('reports itself incomplete until all four fresh lists are loaded', async () => {
  const holder = new ServiceHolder(fakeStore([['UN', 'EU', 'UK'], ['US', 'UN', 'EU', 'UK']]));
  assert.equal(holder.incomplete, true, 'nothing loaded yet');
  await holder.refresh(NOW);
  assert.equal(holder.incomplete, true, 'US missing');
  await holder.refresh(NOW);
  assert.equal(holder.incomplete, false);
});

test('a stale list counts as incomplete', async () => {
  const store = {
    loadAll: async () => {
      const loaded = loadedFor(['US', 'UN', 'EU', 'UK']);
      loaded[0]!.status.stale = true;
      return { loaded, failures: [] };
    },
  };
  const holder = new ServiceHolder(store);
  await holder.refresh(NOW);
  assert.equal(holder.incomplete, true);
});
