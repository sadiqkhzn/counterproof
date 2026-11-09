import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { describeRequest, redisWriter, RequestLog, type RequestRecord } from '../src/requestlog.ts';

const req = (method: string, url: string, userAgent?: string) => ({ method, url, headers: userAgent ? { 'user-agent': userAgent } : {} }) as IncomingMessage;

test('a record keeps parameter names and the name length, never the name', () => {
  const described = describeRequest(req('GET', '/verdict?name=Ivan%20Petrov&dob=1974', 'telegraph-node/1'));
  assert.deepEqual(described, { params: ['dob', 'name'], name_length: 11, user_agent: 'telegraph-node/1', origin: null });
  assert.ok(!JSON.stringify(described).includes('Petrov'));
  assert.deepEqual(describeRequest(req('GET', '/screen?q=Sberbank')), { params: ['q'], name_length: 8, user_agent: null, origin: null });
  assert.deepEqual(describeRequest(req('GET', '/verdict')), { params: [], name_length: null, user_agent: null, origin: null });
  assert.deepEqual(describeRequest(req('POST', '/verdict')), { params: null, name_length: null, user_agent: null, origin: null });
});

test("a record keeps the caller's country and edge location from Vercel's headers, never its IP", () => {
  const headers = { 'x-vercel-ip-country': 'AU', 'x-vercel-id': 'syd1::iad1::abc12-1700000000000-0123456789ab', 'x-forwarded-for': '13.237.89.59' };
  const described = describeRequest({ method: 'GET', url: '/verdict?name=x', headers } as unknown as IncomingMessage);
  assert.equal(described.origin, 'AU syd1');
  assert.ok(!JSON.stringify(described).includes('13.237'));
  assert.equal(describeRequest({ method: 'GET', url: '/verdict', headers: { 'x-vercel-id': 'fra1::abc' } } as unknown as IncomingMessage).origin, 'fra1');
});

const record = (at: string): RequestRecord => ({ at, method: 'GET', path: '/verdict', status: 200, ms: 5, cold: false, params: ['name'], name_length: 4, user_agent: null });

test('records are saved by day, and a write failure does not throw', async () => {
  const saved: [string, string][] = [];
  const log = new RequestLog(async (key, body) => {
    saved.push([key, body]);
    if (saved.length === 2) throw new Error('store down');
  });
  log.record(record('2026-11-08T12:00:00.000Z'));
  log.record(record('2026-11-08T12:00:01.000Z'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(saved.length, 2);
  assert.equal(saved[0]![0], 'requests:2026-11-08');
  assert.equal(JSON.parse(saved[0]![1]).path, '/verdict');
});

test('only the first request of an instance is cold', () => {
  const log = new RequestLog(async () => {});
  assert.equal(log.takeCold(), true);
  assert.equal(log.takeCold(), false);
});

test('at most 500 records a day per instance, and the count restarts the next day', () => {
  let writes = 0;
  const log = new RequestLog(async () => void writes++);
  for (let i = 0; i < 510; i++) log.record(record('2026-11-08T12:00:00.000Z'));
  assert.equal(writes, 500);
  log.record(record('2026-11-09T00:00:00.000Z'));
  assert.equal(writes, 501);
});

test('records go to Redis, one list per day that expires; nothing is logged without a Redis store', async () => {
  assert.equal(redisWriter({}), null);
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response('[{"result":1},{"result":1}]', { status: 200 });
  }) as unknown as typeof fetch;
  const write = redisWriter({ KV_REST_API_URL: 'https://kv.example', KV_REST_API_TOKEN: 't0k' }, fakeFetch)!;
  await write('requests:2026-11-09', '{"path":"/verdict"}');
  assert.equal(calls[0]!.url, 'https://kv.example/pipeline');
  assert.equal((calls[0]!.init.headers as Record<string, string>).Authorization, 'Bearer t0k');
  assert.deepEqual(JSON.parse(calls[0]!.init.body as string), [['RPUSH', 'requests:2026-11-09', '{"path":"/verdict"}'], ['EXPIRE', 'requests:2026-11-09', String(45 * 24 * 3600)]]);
  const failing = redisWriter({ KV_REST_API_URL: 'https://kv.example', KV_REST_API_TOKEN: 't' }, (async () => new Response('', { status: 503 })) as unknown as typeof fetch)!;
  await assert.rejects(failing('k', 'v'), /status 503/);
});
