import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { getObservations, InputError, resolveWindow } from '../src/handler.ts';
import { clearCache, parseIemCsv, UpstreamError } from '../src/iem.ts';

const NOW = Date.UTC(2026, 9, 23, 12, 0);

const CSV = [
  'station,valid,metar',
  'EGSS,2026-10-01 05:20,EGSS 010520Z 21008KT 9999 FEW030 14/11 Q1016',
  'EGSS,2026-10-01 05:50,EGSS 010550Z 21010KT 9999 FEW030 14/11 Q1016',
  'EGSS,2026-10-01 06:20,EGSS 010620Z 22012G26KT 3000 TSRA BKN015CB 15/13 Q1014',
  'EGSS,2026-10-01 06:50,EGSS 010650Z 22009KT 9999 SCT030 15/12 Q1015',
].join('\n');

function fakeFetch(body: string, status = 200) {
  const calls: string[] = [];
  const fn = async (url: string) => {
    calls.push(url);
    return new Response(body, { status });
  };
  return { fn, calls };
}

beforeEach(() => clearCache());

test('returns parsed reports, nearest wind and significance for a when query', async () => {
  const { fn, calls } = fakeFetch(CSV);
  const out = await getObservations({ site: 'egss', when: '2026-10-01T06:00' }, fn, NOW);
  assert.equal(out.site, 'EGSS');
  assert.equal(out.report_count, 4);
  assert.equal(out.nearest_report?.observed_at, '2026-10-01T05:50:00Z');
  assert.equal(out.wind_kmh_milli, Math.round(10 * 1.852 * 1000));
  assert.equal(out.significant_weather, true);
  assert.match(out.summary, /THUNDERSTORM/);
  assert.equal(out.coverage, 'complete');
  assert.ok(calls[0]?.includes('station=EGSS'));
});

test('caches identical archive requests', async () => {
  const { fn, calls } = fakeFetch(CSV);
  await getObservations({ site: 'EGSS', when: '2026-10-01T06:00' }, fn, NOW);
  await getObservations({ site: 'EGSS', when: '2026-10-01T06:00' }, fn, NOW);
  assert.equal(calls.length, 1);
});

test('reports no coverage when the archive has nothing', async () => {
  const { fn } = fakeFetch('station,valid,metar\n');
  const out = await getObservations({ site: 'EGSS', start: '2026-10-01T05:00', end: '2026-10-01T07:00' }, fn, NOW);
  assert.equal(out.report_count, 0);
  assert.equal(out.coverage, 'none');
  assert.equal(out.wind_kmh_milli, null);
});

test('marks partial coverage when reports leave a gap over 90 minutes', async () => {
  const sparse = 'station,valid,metar\nEGSS,2026-10-01 05:10,EGSS 010510Z 21008KT 9999 FEW030 14/11 Q1016\n';
  const { fn } = fakeFetch(sparse);
  const out = await getObservations({ site: 'EGSS', start: '2026-10-01T05:00', end: '2026-10-01T09:00' }, fn, NOW);
  assert.equal(out.coverage, 'partial');
});

test('rejects bad input with specific codes', () => {
  const code = (q: Record<string, string>) => {
    try {
      resolveWindow(q, NOW);
      return 'none';
    } catch (e) {
      return (e as InputError).code;
    }
  };
  assert.equal(code({ site: 'NOT-AN-AIRPORT', when: '2026-10-01T06:00' }), 'INVALID_SITE');
  assert.equal(code({ site: 'EGSS' }), 'MISSING_TIME');
  assert.equal(code({ site: 'EGSS', when: 'yesterday' }), 'INVALID_TIME');
  assert.equal(code({ site: 'EGSS', start: '2026-10-02T00:00', end: '2026-10-01T00:00' }), 'INVALID_WINDOW');
  assert.equal(code({ site: 'EGSS', start: '2026-10-01T00:00', end: '2026-10-04T00:00' }), 'WINDOW_TOO_LONG');
  assert.equal(code({ site: 'EGSS', when: '2027-01-01T00:00' }), 'IN_FUTURE');
});

test('rejects a future when even if its window starts in the past', () => {
  assert.throws(() => resolveWindow({ site: 'EGSS', when: new Date(NOW + 30 * 60_000).toISOString() }, NOW), /future/);
  assert.doesNotThrow(() => resolveWindow({ site: 'EGSS', when: new Date(NOW - 60_000).toISOString() }, NOW));
});

test('accepts hour-only and date-only times', () => {
  assert.equal(resolveWindow({ site: 'EGSS', when: '2026-10-01T06' }, NOW).target?.toISOString(), '2026-10-01T06:00:00.000Z');
  assert.equal(resolveWindow({ site: 'EGSS', when: '2026-10-01' }, NOW).target?.toISOString(), '2026-10-01T00:00:00.000Z');
});

test('shares one archive download between concurrent identical requests', async () => {
  const { fn, calls } = fakeFetch(CSV);
  await Promise.all([
    getObservations({ site: 'EGSS', when: '2026-10-01T06:00' }, fn, NOW),
    getObservations({ site: 'EGSS', when: '2026-10-01T06:00' }, fn, NOW),
  ]);
  assert.equal(calls.length, 1);
});

test('surfaces upstream HTTP errors and malformed archive responses', async () => {
  await assert.rejects(getObservations({ site: 'EGSS', when: '2026-10-01T06:00' }, fakeFetch('', 503).fn, NOW), UpstreamError);
  assert.throws(() => parseIemCsv('<html>error</html>'), UpstreamError);
});
