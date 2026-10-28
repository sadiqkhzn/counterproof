import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cronAuthorized, listsChanged, ReloadSchedule } from '../src/cron.ts';
import type { ListProvenance } from '../src/service.ts';
import type { SnapshotMeta } from '../src/sources.ts';

const SECRET = 'a-long-random-cron-secret';

test('the cron endpoint opens only for the exact bearer secret, and stays closed without a usable secret', () => {
  assert.equal(cronAuthorized(`Bearer ${SECRET}`, SECRET), true);
  for (const header of [undefined, '', SECRET, `Bearer ${SECRET}x`, `bearer ${SECRET}`, 'Bearer wrong']) assert.equal(cronAuthorized(header, SECRET), false, String(header));
  assert.equal(cronAuthorized('Bearer ', ''), false, 'no secret configured');
  assert.equal(cronAuthorized('Bearer short', 'short'), false, 'a short secret is refused');
});

const loaded: ListProvenance = { regime: 'UN', published_at: null, fetched_at: '2026-10-28T06:00:00.000Z', sha256: 'aa', entries: 1007, stale: false };
const meta = (sha256: string, fetchedAt: string): SnapshotMeta => ({ regime: 'UN', fetchedAt, publishedAt: null, sha256, sourceUrls: [], entryCount: 1007 });

test('a running instance reloads only when the shared store holds a different copy', async () => {
  assert.equal(await listsChanged({ meta: async () => meta('aa', loaded.fetched_at) }, [loaded]), false);
  assert.equal(await listsChanged({ meta: async () => meta('bb', '2026-10-29T06:00:00.000Z') }, [loaded]), true);
  assert.equal(await listsChanged({ meta: async () => meta('aa', '2026-10-29T06:00:00.000Z') }, [loaded]), true, 're-downloaded, same content');
  assert.equal(await listsChanged({ meta: async () => null }, [loaded]), false);
});

test('reload checks happen at most once per interval', () => {
  let now = 0;
  const schedule = new ReloadSchedule(600_000, () => now);
  assert.equal(schedule.due(), false);
  now = 600_000;
  assert.equal(schedule.due(), true);
  assert.equal(schedule.due(), false);
  now = 1_200_000;
  assert.equal(schedule.due(), true);
});

test('vercel.json schedules the daily refresh on the cron path the server answers', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as { framework: string; crons: { path: string; schedule: string }[] };
  assert.equal(config.framework, 'node');
  assert.deepEqual(config.crons, [{ path: '/cron/refresh', schedule: '0 6 * * *' }]);
});
