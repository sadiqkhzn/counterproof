// Deterministic tests for the ASIC Australian-register resolver. No network: a stub fetchJson returns canned
// datastore rows, so the match/guard logic is tested in isolation. Run: node --test

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AsicResolver } from '../src/asic.ts';

const row = (name: string, status = 'REGD', acn = '155231619', abn = '50155231619') => ({
  'Company Name': name, ACN: acn, ABN: abn, Status: status, 'Date of Registration': '19/01/2012',
});
const stub = (records: any[]) => (async () => ({ result: { records } })) as any;

test('exact active match resolves with ACN + ABN', async () => {
  const r = new AsicResolver(stub([row('JUBILEE METALS LIMITED')]));
  const got = await r.lookup('Jubilee Metals Limited');
  assert.ok(got);
  assert.equal(got!.legal_name, 'JUBILEE METALS LIMITED');
  assert.equal(got!.acn, '155231619');
  assert.equal(got!.abn, '50155231619');
  assert.equal(got!.status, 'ACTIVE');
  assert.equal(got!.jurisdiction, 'AU');
});

test('form-insensitive exact match (Pty Ltd)', async () => {
  const r = new AsicResolver(stub([row('KIDSTON GOLD MINES PTY LTD', 'REGD', '009593711', '68009593711')]));
  const got = await r.lookup('Kidston Gold Mines Pty Ltd');
  assert.ok(got);
  assert.equal(got!.acn, '009593711');
});

test('foreign legal form (AG) is never resolved against the AU register', async () => {
  // Even if ASIC returns a same-name shell, a foreign-form query must not match it.
  const r = new AsicResolver(stub([row('SIEMENS AG PTY LTD', 'REGD')]));
  assert.equal(await r.lookup('Siemens AG'), null);
});

test('struck-off / deregistered exact match is rejected (not a confident identity)', async () => {
  const r = new AsicResolver(stub([row('TICK HILL MINING COMPANY PTY LTD', 'SOFF')]));
  assert.equal(await r.lookup('Tick Hill Mining Company Pty Ltd'), null);
});

test('a mere substring hit is not accepted', async () => {
  const r = new AsicResolver(stub([row('JUBILEE METALS AND MINING LIMITED')]));
  assert.equal(await r.lookup('Jubilee Metals Limited'), null);
});

test('no records → null', async () => {
  const r = new AsicResolver(stub([]));
  assert.equal(await r.lookup('Nonexistent Pty Ltd'), null);
});
