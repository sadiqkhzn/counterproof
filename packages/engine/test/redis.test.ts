import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { RedisError, RedisSpendStore, UpstashRedis } from '../src/redis.ts';
import { SpendLimiter } from '../src/telegraph.ts';

const TOKEN = 'secret-token-value';

function fakeRedis(reply: (args: string[]) => Response | Promise<Response>) {
  const calls: { args: string[]; auth: string | null }[] = [];
  const redis = new UpstashRedis({
    url: 'https://example.upstash.io/',
    token: TOKEN,
    fetchFn: async (_url, init) => {
      const args = JSON.parse(String(init?.body)) as string[];
      calls.push({ args, auth: new Headers(init?.headers).get('authorization') });
      return reply(args);
    },
  });
  return { redis, calls };
}

test('sends each command as a JSON array of strings with the bearer token, and returns the result', async () => {
  const { redis, calls } = fakeRedis(() => Response.json({ result: 'PONG' }));
  assert.equal(await redis.command(['PING']), 'PONG');
  await redis.command(['SET', 'k', 5]);
  assert.deepEqual(calls.map((c) => c.args), [['PING'], ['SET', 'k', '5']]);
  assert.ok(calls.every((c) => c.auth === `Bearer ${TOKEN}`));
});

test('a Redis error, an HTTP error or no connection is a RedisError that never contains the token', async () => {
  const cases = [
    () => Response.json({ error: 'WRONGTYPE Operation against a key' }, { status: 400 }),
    () => new Response('bad gateway', { status: 502 }),
    () => Promise.reject(new TypeError('fetch failed')),
  ];
  for (const reply of cases) {
    const { redis } = fakeRedis(reply);
    await assert.rejects(redis.command(['GET', 'k']), (e: unknown) => e instanceof RedisError && !e.message.includes(TOKEN));
  }
});

test('configured from the Vercel integration variables, only over https', () => {
  assert.equal(UpstashRedis.fromEnv({}), null);
  assert.ok(UpstashRedis.fromEnv({ KV_REST_API_URL: 'https://x.upstash.io', KV_REST_API_TOKEN: 't' }) instanceof UpstashRedis);
  assert.throws(() => UpstashRedis.fromEnv({ KV_REST_API_URL: 'http://x.upstash.io', KV_REST_API_TOKEN: 't' }), /https/);
});

test('the spend store reserves with one atomic script and reads the day total', async () => {
  let total = 0;
  const { redis, calls } = fakeRedis((args) => {
    if (args[0] === 'GET') return Response.json({ result: total ? String(total) : null });
    const [amount, cap] = [Number(args[4]), Number(args[5])];
    if (total + amount > cap) return Response.json({ result: 0 });
    total += amount;
    return Response.json({ result: 1 });
  });
  const store = new RedisSpendStore(redis, 'test:');
  assert.equal(await store.spent('2026-11-01'), 0);
  assert.equal(await store.reserve('2026-11-01', 30_000, 50_000), true);
  assert.equal(await store.reserve('2026-11-01', 30_000, 50_000), false);
  assert.equal(await store.spent('2026-11-01'), 30_000);
  const evals = calls.filter((c) => c.args[0] === 'EVAL');
  assert.ok(evals.every((c) => c.args[2] === '1' && c.args[3] === 'test:2026-11-01'), 'one key, named by prefix and day');
});

// Runs only with real credentials (REDIS_LIVE_TEST=1 and the KV_REST_API_* variables): 20 instances' worth of
// reservations at once against the real database must never pass the cap together.
const live = process.env.REDIS_LIVE_TEST === '1' ? UpstashRedis.fromEnv() : null;
test('live Redis: concurrent reservations never pass the cap', { skip: live ? false : 'set REDIS_LIVE_TEST=1 with KV_REST_API_URL/TOKEN' }, async () => {
  const prefix = `counterproof:test:${randomUUID()}:`;
  const store = new RedisSpendStore(live!, prefix);
  const limiters = Array.from({ length: 20 }, () => new SpendLimiter({ perCallUusdc: 10_000, dailyUusdc: 50_000, store }));
  try {
    const results = await Promise.allSettled(limiters.map((l) => l.reserve(10_000)));
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 5);
    assert.equal(await limiters[0]!.spent(), 50_000);
  } finally {
    const day = new Date().toISOString().slice(0, 10);
    await live!.command(['DEL', `${prefix}${day}`]);
  }
});
