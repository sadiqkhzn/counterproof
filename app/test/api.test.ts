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
