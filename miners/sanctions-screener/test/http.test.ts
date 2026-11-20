import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHandler } from '../src/http.ts';
import { ScreeningService } from '../src/service.ts';
import type { RegimeStatus } from '../src/sources.ts';
import { REGIMES, type Regime } from '../src/types.ts';
import { loadAllFixtures } from './helpers.ts';

const status = (regime: Regime): RegimeStatus => ({
  regime,
  fetchedAt: '2026-10-24T08:00:00.000Z',
  publishedAt: '2026-10-23T00:00:00.000Z',
  sha256: regime.toLowerCase().repeat(16),
  sourceUrls: [],
  entryCount: 1,
  stale: false,
});

const entries = loadAllFixtures();
let current: ScreeningService | null = null;
const server = createServer((req, res) => void createHandler(() => current)(req, res));
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const getJson = async (path: string, init?: RequestInit) => {
  const res = await fetch(`${base}${path}`, init);
  return { status: res.status, body: (await res.json()) as any };
};
const post = (body: string, contentType = 'application/json') =>
  getJson('/screen', { method: 'POST', headers: { 'Content-Type': contentType }, body });

test('returns 503 until the lists are loaded', async () => {
  current = null;
  const { status: code, body } = await getJson('/screen?q=x');
  assert.equal(code, 503);
  assert.equal(body.error.code, 'LISTS_LOADING');
});

test('GET /screen returns the verdict with list provenance', async () => {
  current = new ScreeningService(entries, REGIMES.map(status));
  const { status: code, body } = await getJson(`/screen?q=${encodeURIComponent('Katanga Germain')}&dob=1978-04-28`);
  assert.equal(code, 200);
  assert.equal(body.label, 'BLOCK');
  assert.equal(body.is_match, true);
  assert.equal(body.regimes.UN, 'match');
  assert.deepEqual(body.lists.map((l: any) => l.regime), ['US', 'UN', 'EU', 'UK']);
  assert.equal(body.lists[0].sha256, 'us'.repeat(16));
  assert.match(body.screened_at, /^\d{4}-\d{2}-\d{2}T/);
});

test('answers in the intent\'s own fields, asked by name', async () => {
  current = new ScreeningService(entries, REGIMES.map(status));
  const { status: code, body } = await getJson(`/screen?name=${encodeURIComponent('Katanga Germain')}&dob=1978-04-28`);
  assert.equal(code, 200);
  assert.equal(body.name, 'Katanga Germain');
  assert.equal(body.matched, true);
  assert.ok(body.match_score > 0.9 && body.match_score <= 1);
  assert.ok(Array.isArray(body.matches) && body.matches.length > 0);
  assert.equal(typeof body.matches[0].name, 'string');
  const clear = (await getJson('/screen?name=Zyxwvut%20Qponmlk')).body;
  assert.equal(clear.matched, false);
  assert.equal(clear.match_score, 0);
  assert.deepEqual(clear.matches, []);
});

test('GET /verdict answers in a short form with the canonical fields first', async () => {
  current = new ScreeningService(entries, REGIMES.map(status));
  const { status: code, body } = await getJson(`/verdict?name=${encodeURIComponent('Katanga Germain')}&dob=1978-04-28`);
  assert.equal(code, 200);
  assert.deepEqual(Object.keys(body).slice(0, 7), ['answer', 'name', 'matched', 'match_score', 'summary', 'lists', 'matches'], 'the plain answer, then the canonical fields');
  // The scored answer is one concise rewarded verdict: word, subject vs listed name and list(s), then the action.
  assert.match(body.answer, /^Listed\. Katanga Germain matches ".+" on the .+\. Block the transaction and check the official notice\.$/, 'the answer is the rewarded one-line verdict with an action');
  // Every field telegraph.yaml maps is still there.
  for (const key of ['label', 'confidence', 'is_match', 'notice', 'regimes', 'list_versions', 'screened_at']) assert.ok(key in body, key);
  assert.equal(body.name, 'Katanga Germain');
  assert.equal(body.matched, true);
  assert.equal(body.label, 'BLOCK');
  assert.equal(body.is_match, true);
  assert.ok(body.matches.length >= 1 && body.matches.length <= 3);
  assert.deepEqual(Object.keys(body.matches[0]), ['name', 'list', 'list_name', 'score', 'verdict']);
  // list is the regime code; list_name is the displayable list a routed app can show.
  assert.match(body.matches[0].list, /^(US|UN|EU|UK)$/);
  assert.equal(typeof body.matches[0].list_name, 'string');
  assert.ok(body.matches[0].list_name.length > body.matches[0].list.length);
  assert.match(body.notice, /^https?:\/\//, 'the top match keeps its official notice');
  assert.deepEqual(Object.keys(body.list_versions), ['US', 'UN', 'EU', 'UK']);
  assert.equal(body.candidates, undefined);
  assert.equal(body.near_misses, undefined);
  // Each list screened, with the version used: what a CLEAR was checked against.
  assert.equal(body.lists.length, 4);
  assert.match(body.lists[0], /^US OFAC SDN and non-SDN Consolidated lists \(published \d{4}-\d{2}-\d{2}\)$/);
});

test('/verdict stays short when many names come close', async () => {
  current = new ScreeningService(entries, REGIMES.map(status));
  for (const q of ['Katanga', 'Bank', 'Mohammad Ali', 'Trading Company']) {
    const { status: code, body } = await getJson(`/verdict?name=${encodeURIComponent(q)}`);
    assert.equal(code, 200);
    assert.ok(body.matches.length <= 3, q);
    assert.ok(JSON.stringify(body).length < 1400, `${q}: ${JSON.stringify(body).length} characters`);
  }
});

test('/verdict reports a clear result and a missing name the same way as /screen', async () => {
  current = new ScreeningService(entries, REGIMES.map(status));
  const clear = (await getJson('/verdict?name=Zyxwvut%20Qponmlk')).body;
  assert.deepEqual([clear.matched, clear.label, clear.match_score, clear.matches, clear.notice], [false, 'CLEAR', 0, [], null]);
  assert.equal(clear.answer, 'Clear. Zyxwvut Qponmlk does not appear on the OFAC, UN, EU or UK sanctions lists. This covers the lists as published, not ownership or adverse media.');
  assert.equal((await getJson('/verdict')).body.error.code, 'MISSING_INPUT');
  assert.equal((await getJson('/screen?q=x&type=company')).status, 400, '/screen stays strict');
  const post = await getJson('/verdict', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Katanga Germain', dob: '1978-04-28' }) });
  assert.equal(post.body.label, 'BLOCK');
});

test('/verdict screens the name when an optional field cannot be read, and says so', async () => {
  current = new ScreeningService(entries, REGIMES.map(status));
  const { status: code, body } = await getJson(`/verdict?name=${encodeURIComponent('Katanga Germain')}&dob=sometime&nationality=Atlantis&type=company`);
  assert.equal(code, 200);
  assert.notEqual(body.label, 'CLEAR');
  assert.match(body.summary, /The subject type, nationality and date of birth given could not be read, so they were not used\.$/);
  const prose = (await getJson(`/verdict?name=${encodeURIComponent('Katanga Germain')}&dob=${encodeURIComponent('28 April 1978')}&nationality=Congolese`)).body;
  assert.equal(prose.label, 'BLOCK', 'a written-out birth date still confirms the person');
  assert.match(prose.summary, /The nationality given could not be read, so it was not used\.$/);
  const clean = (await getJson(`/verdict?name=${encodeURIComponent('Katanga Germain')}&dob=1978-04-28`)).body;
  assert.doesNotMatch(clean.summary, /could not be read/);
});

test('POST /screen accepts a JSON body', async () => {
  current = new ScreeningService(entries, REGIMES.map(status));
  const { status: code, body } = await post(JSON.stringify({ q: 'IMO 9562233' }));
  assert.equal(code, 200);
  assert.equal(body.input.detected_as, 'IMO number');
  assert.equal(body.regimes.UK, 'match');
});

test('with a list missing, a clear result is refused rather than claimed', async () => {
  current = new ScreeningService(
    entries.filter((e) => e.regime !== 'US'),
    REGIMES.filter((r) => r !== 'US').map(status),
  );
  // This wallet is only on the US list, so without it the answer would wrongly be CLEAR.
  const { status: code, body } = await getJson('/screen?q=TVXHp8bMrpRd5HGy3w1yu9f87qwRrMHFp8');
  assert.equal(code, 503);
  assert.equal(body.error.code, 'LISTS_INCOMPLETE');
  assert.deepEqual(body.error.missing, ['US']);
});

test('with a list missing, a match on the other lists is still reported', async () => {
  current = new ScreeningService(
    entries.filter((e) => e.regime !== 'UK'),
    REGIMES.filter((r) => r !== 'UK').map(status),
  );
  const { status: code, body } = await getJson('/screen?q=Katanga%20Germain&dob=1978-04-28');
  assert.equal(code, 200);
  assert.equal(body.label, 'BLOCK');
  assert.equal(body.regimes.UK, 'unavailable');
  assert.match(body.summary, /Not checked: the UK list was unavailable\./);
});

test('healthz reports readiness', async () => {
  current = null;
  assert.deepEqual(await getJson('/healthz'), { status: 503, body: { ok: false } });
  current = new ScreeningService(entries, REGIMES.map(status));
  assert.deepEqual(await getJson('/healthz'), { status: 200, body: { ok: true } });
});

test('GET /lists shows each snapshot and which lists are unavailable', async () => {
  current = null;
  assert.equal((await getJson('/lists')).status, 503);
  current = new ScreeningService(entries, ['US', 'UN', 'EU'].map((r) => status(r as Regime)), new Date('2026-10-24T08:30:00Z'));
  const { status: code, body } = await getJson('/lists');
  assert.equal(code, 200);
  assert.equal(body.loaded_at, '2026-10-24T08:30:00.000Z');
  assert.deepEqual(body.lists.map((l: any) => l.regime), ['US', 'UN', 'EU']);
  assert.deepEqual(body.unavailable, ['UK']);
  assert.deepEqual(Object.keys(body.lists[0]).sort(), ['entries', 'fetched_at', 'published_at', 'regime', 'sha256', 'stale']);
});

test('rejects bad requests with clear status codes', async () => {
  current = new ScreeningService(entries, REGIMES.map(status));
  assert.equal((await getJson('/screen')).body.error.code, 'MISSING_INPUT');
  assert.equal((await getJson('/screen?q=x&type=company')).status, 400);
  assert.equal((await post('{not json')).body.error.code, 'INVALID_JSON');
  assert.equal((await post('[1]')).body.error.code, 'INVALID_JSON');
  assert.equal((await post('q=x', 'application/x-www-form-urlencoded')).status, 415);
  assert.equal((await post(JSON.stringify({ q: 'x'.repeat(20_000) }))).status, 413);
  assert.equal((await getJson('/nope')).status, 404);
  assert.equal((await getJson('/screen', { method: 'DELETE' })).status, 404);
});

test('a malformed request target gets a 400 and the server keeps serving', async () => {
  const { connect } = await import('node:net');
  const port = new URL(base).port;
  const raw = await new Promise<string>((resolve) => {
    const socket = connect(Number(port), '127.0.0.1', () => socket.write('GET //[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'));
    let data = '';
    socket.on('data', (chunk) => (data += chunk));
    socket.on('end', () => resolve(data));
  });
  assert.match(raw, /^HTTP\/1\.1 400/);
  current = new ScreeningService(entries, REGIMES.map(status));
  assert.equal((await getJson('/healthz')).status, 200, 'still alive');
});

test('serves its own Telegraph config for the registry', async () => {
  const res = await fetch(`${base}/telegraph.yaml`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /yaml/);
  const text = await res.text();
  assert.match(text, /^slug: counterproof-sanctions-screener$/m);
  assert.match(text, /^base_url: https:\/\/counterproof-screener\.vercel\.app$/m);
});

test('/verdict gives a concise rewarded answer: a clear statement, and a hit with the action to take', async () => {
  const clear = (await getJson('/verdict?name=Zyxwvut%20Qponmlk')).body;
  assert.equal(clear.label, 'CLEAR');
  // A clear result is stated plainly and scoped to the published lists — no appended metadata.
  assert.match(clear.answer, /^Clear\. Zyxwvut Qponmlk does not appear on the OFAC, UN, EU or UK sanctions lists\./);
  assert.ok(clear.answer.endsWith('not ownership or adverse media.'));
  const hit = (await getJson(`/verdict?name=${encodeURIComponent('Katanga Germain')}&dob=1978-04-28`)).body;
  assert.equal(hit.label, 'BLOCK');
  assert.ok(hit.answer.endsWith('Block the transaction and check the official notice.'), 'a hit ends with the action to take');
});
