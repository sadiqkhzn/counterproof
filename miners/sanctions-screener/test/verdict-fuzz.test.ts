import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHandler, responseDigest } from '../src/http.ts';
import { ScreeningService } from '../src/service.ts';
import type { RegimeStatus } from '../src/sources.ts';
import { REGIMES, type Regime } from '../src/types.ts';
import { loadAllFixtures } from './helpers.ts';

// The network's router fills /verdict's optional fields from free text. Whatever it sends next to a usable name, the
// answer must be a screening (200), never an error: an error scores 0 for the round.

const status = (regime: Regime): RegimeStatus => ({
  regime, fetchedAt: '2026-10-24T08:00:00.000Z', publishedAt: '2026-10-23T00:00:00.000Z',
  sha256: regime.toLowerCase().repeat(16), sourceUrls: [], entryCount: 1, stale: false,
});
const current = new ScreeningService(loadAllFixtures(), REGIMES.map(status));
const digests: ({ bytes: number; sha256: string } | null)[] = [];
const server = createServer((req, res) => {
  res.on('finish', () => digests.push(responseDigest(res)));
  void createHandler(() => current)(req, res);
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const NAMES = ['Katanga Germain', 'VTB Bank', 'IMO 9562233', 'TVXHp8bMrpRd5HGy3w1yu9f87qwRrMHFp8', 'Саддам Хусейн', 'Zyxwvut Qponmlk', 'a', 'x'.repeat(200)];
const DOBS = ['1978-04-28', '1978', '28/04/1978', '04/28/1978', '04/05/1978', '28 April 1978', 'April 28, 1978', 'circa 1978',
  '1978-02-30', '31/02/1978', '1960-1965', 'unknown', 'n/a', '', ' ', '0', '-1', '99999', '2031', '1850', '١٩٧٨', '28.04.1978',
  'born in the 70s', '1978-04-28T00:00:00Z', 'null', '[1978]', '<script>', 'x'.repeat(500)];
const NATIONALITIES = ['Iranian', 'an Iranian national', 'citizen of Iraq', 'Russian Federation', 'IR', 'North Korean', 'Korean',
  'Congolese', 'Atlantis', 'EU', 'UN', '', ' ', '123', 'Iran, Russia', 'stateless', 'unknown', 'Türkiye', 'x'.repeat(500)];
const TYPES = ['individual', 'entity', 'vessel', 'aircraft', 'company', 'person', 'Individual', '', 'wallet', 'x'.repeat(300)];

const get = async (params: Record<string, string>) => {
  const res = await fetch(`${base}/verdict?${new URLSearchParams(params)}`);
  return { status: res.status, body: (await res.json()) as any };
};

test('every optional field value, alone and combined, still gets a screening of the name', async () => {
  const seen = new Set<string>();
  const check = async (params: Record<string, string>) => {
    const { status: code, body } = await get(params);
    assert.equal(code, 200, `${JSON.stringify(params)} -> ${code} ${JSON.stringify(body.error ?? '')}`);
    assert.ok(['CLEAR', 'REVIEW', 'BLOCK'].includes(body.label));
    seen.add(body.label);
  };
  for (const name of NAMES) {
    for (const dob of DOBS) await check({ name, dob });
    for (const nationality of NATIONALITIES) await check({ name, nationality });
    for (const type of TYPES) await check({ name, type });
  }
  // A deterministic sample of all three together.
  let i = 0;
  for (const dob of DOBS) for (const nationality of NATIONALITIES) {
    if (i++ % 3 !== 0) continue;
    await check({ name: NAMES[i % NAMES.length]!, dob, nationality, type: TYPES[i % TYPES.length]! });
  }
  assert.ok(seen.has('BLOCK') || seen.has('REVIEW'), 'the fixtures still produce matches');
});

test('only a missing or over-long name is refused', async () => {
  assert.equal((await get({ dob: '1978' })).status, 400);
  assert.equal((await get({ name: '   ' })).status, 400);
  assert.equal((await get({ name: 'x'.repeat(201) })).status, 400);
});

test('each answer is logged by its size and sha256, never its content', async () => {
  digests.length = 0;
  const res = await fetch(`${base}/verdict?name=VTB%20Bank`);
  const text = await res.text();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(digests.at(-1), { bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') });
});
