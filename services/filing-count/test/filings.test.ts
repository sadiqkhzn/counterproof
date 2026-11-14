import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FilingCounter, FilingInputError, parseFilingQuery, parseForm, parsePeriod, parseName } from '../src/filings.ts';

const NOW = new Date('2026-11-14T12:00:00Z');

const recent = {
  form: ['10-Q', '8-K', '10-Q/A', '10-Q', '10-K', '10-Q', '4', '10-Q'],
  filingDate: ['2024-04-23', '2023-12-01', '2023-11-02', '2023-10-23', '2023-01-31', '2023-07-24', '2023-05-01', '2023-04-24'],
  accessionNumber: ['a-9', 'a-8', 'a-7', 'a-6', 'a-5', 'a-4', 'a-3', 'a-2'],
  primaryDocument: ['q1.htm', 'k8.htm', 'qa.htm', 'q3.htm', 'k.htm', 'q2.htm', 'f4.xml', 'q1.htm'],
  reportDate: ['2024-03-31', '', '2023-09-30', '2023-09-30', '2022-12-31', '2023-06-30', '', '2023-03-31'],
};
const older = { form: ['10-Q', '10-Q', '10-K'], filingDate: ['2019-10-24', '2019-07-29', '2019-02-19'], accessionNumber: ['o-3', 'o-2', 'o-1'], primaryDocument: ['x.htm', 'y.htm', 'z.htm'], reportDate: ['', '', ''] };

function fakeSec() {
  const calls: string[] = [];
  const fetchJson = async (url: string) => {
    calls.push(url);
    if (url.endsWith('company_tickers.json')) return { 0: { cik_str: 1318605, ticker: 'TSLA', title: 'Tesla, Inc.' }, 1: { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' } };
    if (url.endsWith('CIK0001318605.json')) return { cik: '1318605', name: 'Tesla, Inc.', filings: { recent, files: [{ name: 'CIK0001318605-submissions-001.json', filingFrom: '2010-06-29', filingTo: '2020-12-31' }] } };
    if (url.endsWith('CIK0001318605-submissions-001.json')) return older;
    throw new FilingInputError('UNKNOWN_COMPANY', 'SEC has no registrant with that CIK');
  };
  return { counter: new FilingCounter(fetchJson, () => NOW), calls };
}

test('the network question, whole, in one field', async () => {
  const { counter, calls } = fakeSec();
  const r = await counter.count({ query: 'How many Form 10-Q filings by Tesla, Inc. (CIK 1318605) in calendar 2023 are on SEC EDGAR?' });
  assert.equal(r.filing_count, 3);
  assert.equal(r.form, '10-Q');
  assert.equal(r.from, '2023-01-01');
  assert.equal(r.to, '2023-12-31');
  assert.deepEqual(r.urls, ['https://www.sec.gov/Archives/edgar/data/1318605/a6/q3.htm', 'https://www.sec.gov/Archives/edgar/data/1318605/a4/q2.htm', 'https://www.sec.gov/Archives/edgar/data/1318605/a2/q1.htm']);
  assert.ok(!calls.some((u) => u.includes('submissions-001')), 'older history not needed for 2023');
});

test('the question key split into entity and period, form inside entity', async () => {
  const { counter } = fakeSec();
  assert.equal((await counter.count({ entity: 'Form 10-Q filings by Tesla, Inc. (CIK 1318605)', period: 'calendar 2023' })).filing_count, 3);
  assert.equal((await counter.count({ entity: 'Tesla, Inc. (CIK 1318605)', period: '2023', form: '10-Q' })).filing_count, 3);
  assert.equal((await counter.count({ entity: 'Tesla, Inc. (CIK 1318605) in calendar 2023', form: 'Form 10-K' })).filing_count, 1);
});

test('amendments count only when asked for', async () => {
  const { counter } = fakeSec();
  assert.equal((await counter.count({ entity: 'CIK 1318605', form: '10-Q/A', period: '2023' })).filing_count, 1);
});

test('a company name resolves through the SEC ticker file', async () => {
  const { counter } = fakeSec();
  assert.equal((await counter.count({ entity: 'Tesla Inc', form: '10-Q', period: 'calendar 2023' })).filing_count, 3);
  assert.equal((await counter.count({ entity: 'TSLA', form: '10-Q', period: 'Q2 2023' })).filing_count, 1);
});

test('older filings come from the paged history', async () => {
  const { counter } = fakeSec();
  assert.equal((await counter.count({ entity: 'CIK 1318605', form: '10-Q', period: '2019' })).filing_count, 2);
});

test('relative periods end today', async () => {
  const { counter } = fakeSec();
  const r = await counter.count({ entity: 'CIK 1318605', form: '10-Q', period: 'last 12 months' });
  assert.equal(r.from, '2025-11-15');
  assert.equal(r.to, '2026-11-14');
  assert.equal(r.filing_count, 0);
});

test('unknown company and missing entity are input errors', async () => {
  const { counter } = fakeSec();
  await assert.rejects(counter.count({ entity: 'Nonexistent Widgets Plc', form: '10-K', period: '2023' }), (e: unknown) => e instanceof FilingInputError && e.code === 'UNKNOWN_COMPANY');
  assert.throws(() => parseFilingQuery({ period: '2023' }, NOW), (e: unknown) => e instanceof FilingInputError && e.code === 'MISSING_ENTITY');
});

test('form, period and name parsing', () => {
  assert.equal(parseForm('Form 10-K filings by Apple Inc.'), '10-K');
  assert.equal(parseForm('10-Q/A'), '10-Q/A');
  assert.equal(parseForm('DEF 14A proxy'), 'DEF 14A');
  assert.equal(parseForm('Apple Inc. 2023'), null);
  assert.equal(parseForm('Form 4 filings'), '4');
  assert.deepEqual(parsePeriod('Q3 2023', NOW), { from: '2023-07-01', to: '2023-09-30', label: 'Q3 2023' });
  assert.deepEqual(parsePeriod('2023-01-01 to 2023-06-30', NOW), { from: '2023-01-01', to: '2023-06-30', label: '2023-01-01 to 2023-06-30' });
  assert.equal(parsePeriod('2023-07', NOW).to, '2023-07-31');
  assert.throws(() => parsePeriod('recently', NOW), FilingInputError);
  assert.equal(parseName('Form 10-K filings by Apple Inc. in calendar 2023'), 'Apple Inc.');
  assert.equal(parseName('How many Form 10-Q filings by Tesla, Inc. in calendar 2023 are on SEC EDGAR?'), 'Tesla, Inc.');
});
