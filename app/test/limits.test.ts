import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { UpstashRedis } from '../../packages/engine/src/redis.ts';
import { loadConfig } from '../src/config.ts';
import { RedisLimit } from '../src/limits.ts';

function counterRedis() {
  const counts = new Map<string, number>();
  const keys: string[] = [];
  return {
    keys,
    command: async <T>(args: (string | number)[]): Promise<T> => {
      const key = String(args[3]);
      keys.push(key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return counts.get(key) as T;
    },
  };
}

test('allows the per-minute count per client, then refuses until the next minute', async () => {
  let now = 0;
  const redis = counterRedis();
  const limit = new RedisLimit(redis, 'checks', 3, () => now);
  const outcomes = [];
  for (let i = 0; i < 5; i++) outcomes.push(await limit.allow('203.0.113.7'));
  assert.deepEqual(outcomes, [true, true, true, false, false]);
  assert.equal(await limit.allow('198.51.100.9'), true, 'another client has its own count');
  now = 60_000;
  assert.equal(await limit.allow('203.0.113.7'), true);
});

test('client addresses are never stored, only a short hash', async () => {
  const redis = counterRedis();
  await new RedisLimit(redis, 'checks', 3).allow('203.0.113.7');
  assert.ok(redis.keys.every((k) => !k.includes('203.0.113.7')));
  assert.match(redis.keys[0]!, /^counterproof:rate:checks:\d+:[0-9a-f]{16}$/);
});

test('when Redis is unavailable, the instance limit still applies', async () => {
  const down = { command: async () => { throw new Error('connection refused'); } };
  const limit = new RedisLimit(down, 'checks', 2, () => 0);
  assert.deepEqual([await limit.allow('a'), await limit.allow('a'), await limit.allow('a')], [true, true, false]);
});

test('on Vercel the client address comes from the header Vercel sets, unless configured otherwise', () => {
  assert.equal(loadConfig({ VERCEL: '1' }).clientIpHeader, 'x-vercel-forwarded-for');
  assert.equal(loadConfig({ VERCEL: '1', CLIENT_IP_HEADER: 'Fly-Client-IP' }).clientIpHeader, 'Fly-Client-IP');
  assert.equal(loadConfig({}).clientIpHeader, null);
});

// Runs only with real credentials: counts from many requests at once against the real database.
const live = process.env.REDIS_LIVE_TEST === '1' ? UpstashRedis.fromEnv() : null;
test('live Redis: 25 requests at once against a limit of 20 allow exactly 20', { skip: live ? false : 'set REDIS_LIVE_TEST=1 with KV_REST_API_URL/TOKEN' }, async () => {
  const limit = new RedisLimit(live!, `test-${randomUUID()}`, 20);
  const results = await Promise.all(Array.from({ length: 25 }, () => limit.allow('one-client')));
  assert.equal(results.filter(Boolean).length, 20);
});
