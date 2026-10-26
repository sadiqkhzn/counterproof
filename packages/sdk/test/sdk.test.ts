import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson, checkSeal, CounterproofClient, CounterproofError, type Pack } from '../src/index.ts';
// Test-only: packs sealed by the real engine, to prove the SDK's seal check agrees with the server's.
import { buildPack, canonicalJson as engineCanonical } from '../../engine/src/pack.ts';

const screening = {
  input: { value: 'Maersk', detected_as: 'name' }, label: 'CLEAR' as const, is_match: false, confidence: 1, summary: 'clear',
  regimes: { US: 'clear', UN: 'clear', EU: 'clear', UK: 'clear' } as const, candidates: [], near_misses: [], screened_at: '2026-10-26T10:00:00Z',
  lists: [{ regime: 'US' as const, published_at: '2026-10-21', fetched_at: '2026-10-26', sha256: 'abc', entries: 19471, stale: false }],
};
const sealed = () => buildPack({ subject: { input: 'Maersk «Ü»  ', type: 'entity' }, screening, now: new Date('2026-10-26T10:00:00Z') }) as unknown as Pack;

test('the seal check agrees with the server, byte for byte', async () => {
  const pack = sealed();
  assert.equal(canonicalJson(pack), engineCanonical(pack));
  const result = await checkSeal(pack);
  assert.equal(result.ok, true);
  assert.equal(result.actual, pack.digest);
});

test('any edit breaks the seal', async () => {
  const pack = sealed();
  const edited = { ...pack, verdict: { ...pack.verdict, label: 'CLEAR' as const, reasons: ['nothing to see'] } };
  assert.equal((await checkSeal(edited)).ok, false);
  const reordered = Object.fromEntries(Object.entries(pack).reverse()) as Pack;
  assert.equal((await checkSeal(reordered)).ok, true, 'key order does not matter');
});

function client(reply: (url: string, init?: RequestInit) => Response) {
  const calls: { url: string; init?: RequestInit }[] = [];
  return { calls, sdk: new CounterproofClient({ baseUrl: 'https://cp.test/', fetch: async (url, init) => (calls.push({ url, init }), reply(url, init)) }) };
}

test('check posts the request and returns the result', async () => {
  const pack = sealed();
  const { sdk, calls } = client(() => new Response(JSON.stringify({ pack, coverage: [], company: null })));
  const result = await sdk.check({ input: 'Maersk', type: 'entity' });
  assert.equal(result.pack.digest, pack.digest);
  assert.equal(calls[0]!.url, 'https://cp.test/api/check');
  assert.equal(calls[0]!.init?.method, 'POST');
  assert.deepEqual(JSON.parse(String(calls[0]!.init?.body)), { input: 'Maersk', type: 'entity' });
});

test('API errors keep their status and code', async () => {
  const { sdk } = client(() => new Response(JSON.stringify({ error: { code: 'INVALID_DOB', message: 'dob must be a date' } }), { status: 400 }));
  await assert.rejects(sdk.check({ input: 'x', dob: '1990-13-01' }), (e: unknown) => e instanceof CounterproofError && e.status === 400 && e.code === 'INVALID_DOB');
  const down = new CounterproofClient({ baseUrl: 'https://cp.test', fetch: async () => Promise.reject(new TypeError('fetch failed')) });
  await assert.rejects(down.status(), (e: unknown) => e instanceof CounterproofError && e.code === 'UNREACHABLE');
  await assert.rejects(new CounterproofClient({ baseUrl: 'x' }).check({ input: ' ' }), /input is required/);
});

test('verify sends the pack wrapped as the API expects', async () => {
  const pack = sealed();
  const { sdk, calls } = client(() => new Response(JSON.stringify({ ok: true, checks: [] })));
  assert.equal((await sdk.verify(pack)).ok, true);
  assert.equal(JSON.parse(String(calls[0]!.init?.body)).pack.digest, pack.digest);
});
