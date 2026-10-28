import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { ApiError, handleCheck, handleVerify, RateLimiter, type AppDeps } from '../src/api.ts';
import { loadConfig } from '../src/config.ts';
import { buildPack } from '../../packages/engine/src/pack.ts';
import { ScreenerError, type ScreenQuery, type ScreenResult } from '../../packages/engine/src/screener.ts';

const request = (body: unknown, contentType = 'application/json'): IncomingMessage => {
  const stream = Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]) as unknown as IncomingMessage;
  stream.headers = { 'content-type': contentType };
  return stream;
};

const result = (q: string): ScreenResult => ({
  input: { value: q, detected_as: 'name' }, label: 'CLEAR', is_match: false, confidence: 1, summary: 'clear',
  regimes: { US: 'clear', UN: 'clear', EU: 'clear', UK: 'clear' }, candidates: [], near_misses: [], screened_at: '',
  lists: [{ regime: 'US', published_at: '2026-10-21', fetched_at: '', sha256: 'aa', entries: 1, stale: false }],
});

function deps(screen: (q: ScreenQuery) => Promise<ScreenResult> = async (q) => result(q.q)): AppDeps & { queries: ScreenQuery[] } {
  const queries: ScreenQuery[] = [];
  return {
    queries,
    screener: { screen: async (q) => (queries.push(q), screen(q)) },
    signals: { signal: async () => null },
    status: async () => ({}),
    now: () => new Date('2026-10-24T12:00:00Z'),
  };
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

test('a check passes the fields through and returns a sealed pack', async () => {
  const d = deps();
  const outcome = (await handleCheck(d, request({ input: ' Ivan Petrov ', type: 'individual', dob: '1974', nationality: 'Cyprus' }))) as { pack: { digest: string } };
  assert.deepEqual(d.queries[0], { q: 'Ivan Petrov', type: 'individual', dob: '1974', nationality: 'Cyprus' });
  assert.match(outcome.pack.digest, /^sha256:/);
});

test('bad requests are rejected with a specific code', async () => {
  assert.equal(await code(handleCheck(deps(), request({}))), '400 MISSING_INPUT');
  assert.equal(await code(handleCheck(deps(), request({ input: 'x'.repeat(201) }))), '400 INVALID_INPUT');
  assert.equal(await code(handleCheck(deps(), request({ input: 'x', type: 'company' }))), '400 INVALID_TYPE');
  assert.equal(await code(handleCheck(deps(), request('[1]'))), '400 INVALID_JSON');
  assert.equal(await code(handleCheck(deps(), request('input=x', 'text/plain'))), '415 UNSUPPORTED_MEDIA_TYPE');
  assert.equal(await code(handleCheck(deps(), request({ input: 'x'.repeat(5000) }))), '413 BODY_TOO_LARGE');
});

test('screener errors become the user’s error or a 503', async () => {
  const fails = (c: string) => deps(async () => { throw new ScreenerError(c, 'message'); });
  assert.equal(await code(handleCheck(fails('INVALID_DOB'), request({ input: 'x', dob: '1990-13-01' }))), '400 INVALID_DOB');
  assert.equal(await code(handleCheck(fails('LISTS_INCOMPLETE'), request({ input: 'x' }))), '503 LISTS_INCOMPLETE');
  assert.equal(await code(handleCheck(fails('UNREACHABLE'), request({ input: 'x' }))), '503 UNREACHABLE');
});

test('verify accepts a pack, bare or wrapped, and rejects anything else', async () => {
  const pack = buildPack({ subject: { input: 'x' }, screening: result('x'), now: new Date('2026-10-24T12:00:00Z') });
  assert.equal(((await handleVerify(deps(), request({ pack }))) as { ok: boolean }).ok, true);
  assert.equal(((await handleVerify(deps(), request(pack))) as { ok: boolean }).ok, true);
  assert.equal(await code(handleVerify(deps(), request({ hello: 'world' }))), '400 NOT_A_PACK');
});

test('the rate limiter allows a burst per client per minute', () => {
  const limiter = new RateLimiter(2);
  assert.deepEqual([limiter.allow('a', 0), limiter.allow('a', 1), limiter.allow('a', 2), limiter.allow('b', 2)], [true, true, false, true]);
  assert.equal(limiter.allow('a', 60_001), true, 'the window slides');
});

test('config defaults are safe: no wallet, small caps', () => {
  const config = loadConfig({});
  assert.equal(config.walletKey, undefined);
  assert.deepEqual([config.perCallUusdc, config.dailyUusdc], [50_000, 5_000_000]);
  assert.throws(() => loadConfig({ MAX_PER_DAY_UUSDC: '-1' }), /non-negative/);
});

test('request paths that new URL() rejects are reported as unreadable, never thrown', async () => {
  const { requestPath } = await import('../src/api.ts');
  assert.equal(requestPath('/api/check?x=1'), '/api/check');
  for (const raw of ['//[', 'http://[', '//x:99999', '//a b']) assert.equal(requestPath(raw), null, raw);
});

test('a text/plain body that merely mentions JSON is refused (it would skip the browser preflight)', async () => {
  assert.equal(await code(handleCheck(deps(), request(JSON.stringify({ input: 'x' }), 'text/plain;charset=application/json'))), '415 UNSUPPORTED_MEDIA_TYPE');
  assert.equal(await code(handleCheck(deps(), request({ input: 'x' }, 'Application/JSON; charset=utf-8'))), null, 'real JSON in any case passes');
});

test('requests from other websites are refused; same-site pages and API clients are not', async () => {
  const { refuseCrossSite } = await import('../src/api.ts');
  const req = (headers: Record<string, string>) => ({ headers: { host: 'counterproof.example', ...headers } }) as unknown as IncomingMessage;
  const refused = (headers: Record<string, string>) => {
    try {
      refuseCrossSite(req(headers));
      return false;
    } catch (error) {
      return error instanceof ApiError && error.status === 403;
    }
  };
  assert.equal(refused({ 'sec-fetch-site': 'cross-site' }), true);
  assert.equal(refused({ origin: 'https://evil.example' }), true);
  assert.equal(refused({ origin: 'null' }), true);
  assert.equal(refused({ origin: 'https://counterproof.example', 'sec-fetch-site': 'same-origin' }), false);
  assert.equal(refused({}), false, 'the SDK, MCP server and curl send no Origin');
});

test('the client key uses the configured proxy header, ignores it otherwise, and groups IPv6 by /64', async () => {
  const { clientKey } = await import('../src/api.ts');
  const req = (remote: string, headers: Record<string, string> = {}) => ({ headers, socket: { remoteAddress: remote } }) as unknown as IncomingMessage;
  assert.equal(clientKey(req('10.0.0.1', { 'fly-client-ip': '203.0.113.7' }), 'Fly-Client-IP'), '203.0.113.7');
  assert.equal(clientKey(req('10.0.0.1', { 'fly-client-ip': '203.0.113.7' }), null), '10.0.0.1', 'not trusted unless configured');
  assert.equal(clientKey(req('::ffff:198.51.100.4'), null), '198.51.100.4');
  assert.equal(clientKey(req('2001:db8:abcd:12:1:2:3:4'), null), '2001:db8:abcd:12::/64');
  assert.equal(clientKey(req('2001:db8:abcd:12::99'), null), '2001:db8:abcd:12::/64', 'same /64 → same key');
  assert.equal(clientKey(req('2001:db8::1'), null), '2001:db8:0:0::/64');
});

test('the rate limiter refuses new keys past its memory bound', () => {
  const limiter = new RateLimiter(5);
  for (let i = 0; i < 50_000; i++) limiter.allow(`k${i}`, 0);
  assert.equal(limiter.allow('one-more', 1), false);
  assert.equal(limiter.allow('k1', 2), true, 'known keys keep working');
  assert.equal(limiter.allow('later', 61_002), true, 'room frees up once old entries expire');
});

test('verify refuses packs with more purchases than a real pack holds', async () => {
  const pack = { digest: 'sha256:x', lists: [], purchases: Array.from({ length: 11 }, () => ({ signal_hash: '0x1' })) };
  assert.equal(await code(handleVerify(deps(), request({ pack }))), '400 PACK_TOO_LARGE');
});

test('a failing screener is reported as a server problem, not as the user’s input error', async () => {
  const fails = (c: string) => deps(async () => { throw new ScreenerError(c, 'message'); });
  assert.equal(await code(handleCheck(fails('HTTP_500'), request({ input: 'x' }))), '502 HTTP_500');
  assert.equal(await code(handleCheck(fails('INTERNAL'), request({ input: 'x' }))), '502 INTERNAL');
  assert.equal(await code(handleCheck(fails('INPUT_TOO_LONG'), request({ input: 'x' }))), '400 INPUT_TOO_LONG');
  assert.equal(await code(handleCheck(fails('LISTS_LOADING'), request({ input: 'x' }))), '503 LISTS_LOADING');
});

test('cron routes open only for the exact CRON_SECRET bearer token', async () => {
  const { cronAuthorized } = await import('../src/api.ts');
  const secret = 'a-long-random-cron-secret';
  assert.equal(cronAuthorized(`Bearer ${secret}`, secret), true);
  for (const header of [undefined, '', secret, `Bearer ${secret}x`, 'Bearer wrong']) assert.equal(cronAuthorized(header, secret), false, String(header));
  assert.equal(cronAuthorized('Bearer ', undefined), false, 'closed without a secret');
  assert.equal(cronAuthorized('Bearer short', 'short'), false, 'closed with a short secret');
});
