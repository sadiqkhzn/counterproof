import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toLeiRecord, type LeiRecord, type ParentLink } from '../src/gleif.ts';
import { companyTokens, legalForm, nameAgreement } from '../src/names.ts';
import { isValidLei, ownershipChain, rankCandidate, resolveCompany } from '../src/ownership.ts';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/gleif/${name}.json`, import.meta.url), 'utf8'));
const searchFixture = (name: string): LeiRecord[] => fixture(name).data.map(toLeiRecord);
const fuzzyFixture = (name: string) =>
  fixture(name).data.flatMap((c: any) => (c.relationships?.['lei-records']?.data?.id ? [{ name: c.attributes.value, lei: c.relationships['lei-records'].data.id }] : []));

function recordedGleif(search: string, fuzzy: string, records: Record<string, string> = {}) {
  return {
    search: async () => searchFixture(search),
    fuzzyNames: async () => fuzzyFixture(fuzzy),
    record: async (lei: string) => (records[lei] ? toLeiRecord(fixture(records[lei]!).data) : null),
    parent: async (): Promise<ParentLink> => ({ kind: 'unreported' }),
  };
}

test('legal forms are ignored when comparing company names', () => {
  assert.deepEqual(companyTokens('DEUTSCHE BANK AKTIENGESELLSCHAFT'), ['deutsche', 'bank']);
  assert.deepEqual(companyTokens('VTB Bank (Public Joint-Stock Company)'), ['vtb', 'bank']);
  assert.equal(nameAgreement('Deutsche Bank AG', 'DEUTSCHE BANK AKTIENGESELLSCHAFT'), 1);
  assert.equal(nameAgreement('Deutsche Bank AG', 'Deutsche WertpapierService Bank AG'), 2 / 3);
  assert.deepEqual(companyTokens('AG'), ['ag'], 'a name made only of legal words is kept');
});

test('validates LEI check digits', () => {
  assert.equal(isValidLei('7LTWFZYICNSX8D621K86'), true);
  assert.equal(isValidLei('7LTWFZYICNSX8D621K87'), false);
  assert.equal(isValidLei('Deutsche Bank AG'), false);
});

test('picks the bank, not its branches, funds or foundations', async () => {
  const gleif = recordedGleif('search-deutsche-bank-ag', 'fuzzy-deutsche-bank-ag', { '7LTWFZYICNSX8D621K86': 'record-db-ag' });
  const result = await resolveCompany(gleif, 'Deutsche Bank AG');
  assert.equal(result.chosen?.lei, '7LTWFZYICNSX8D621K86');
  assert.equal(result.chosen?.legalName, 'DEUTSCHE BANK AKTIENGESELLSCHAFT');
  const branch = result.candidates.find((c) => c.record.category === 'BRANCH');
  assert.ok(!branch || branch.score < 1, 'branches rank below the company');
});

test('picks VTB Bank PJSC through its English alternative name, over a branch named JSC VTB BANK', async () => {
  const result = await resolveCompany(recordedGleif('search-vtb-bank', 'fuzzy-vtb-bank'), 'VTB Bank');
  assert.equal(result.chosen?.lei, '253400V1H6ART1UQ0N98');
  const top = result.candidates[0]!;
  assert.match(top.matchedName, /VTB Bank/);
  const branch = result.candidates.find((c) => c.record.lei === '335800LW6BBDNFASPG17');
  assert.ok(branch && branch.notes.some((n) => n.includes('branch')));
});

test('an LEI resolves directly', async () => {
  const gleif = recordedGleif('search-vtb-bank', 'fuzzy-vtb-bank', { '7LTWFZYICNSX8D621K86': 'record-db-ag' });
  const result = await resolveCompany(gleif, ' 7ltwfzyicnsx8d621k86 ');
  assert.equal(result.chosen?.legalName, 'DEUTSCHE BANK AKTIENGESELLSCHAFT');
});

test('does not guess when nothing agrees well enough', async () => {
  const result = await resolveCompany(recordedGleif('search-vtb-bank', 'fuzzy-vtb-bank'), 'Acme Shipping Holdings');
  assert.equal(result.chosen, null);
});

test('retired and inactive records are demoted', () => {
  const base = toLeiRecord(fixture('record-db-ag').data);
  const retired = { ...base, entityStatus: 'INACTIVE', registrationStatus: 'RETIRED' };
  assert.equal(rankCandidate('Deutsche Bank AG', base).score, 1);
  assert.equal(rankCandidate('Deutsche Bank AG', retired).score, 0.6);
});

const rec = (lei: string, name: string): LeiRecord => ({
  lei, legalName: name, otherNames: [], jurisdiction: null, country: null, category: 'GENERAL', entityStatus: 'ACTIVE', registrationStatus: 'ISSUED',
});

function graphGleif(direct: Record<string, ParentLink>, ultimate: Record<string, ParentLink> = {}) {
  return {
    search: async () => [], fuzzyNames: async () => [], record: async () => null,
    parent: async (lei: string, level: 'direct' | 'ultimate') => (level === 'direct' ? direct[lei] : ultimate[lei]) ?? { kind: 'unreported' as const },
  };
}

test('walks direct parents and records why the chain stops', async () => {
  const a = rec('A', 'Sub'), b = rec('B', 'Holding'), c = rec('C', 'Group');
  const result = await ownershipChain(
    graphGleif({ A: { kind: 'parent', record: b }, B: { kind: 'parent', record: c }, C: { kind: 'exception', reason: 'NON_PUBLIC' } }, { A: { kind: 'parent', record: c } }),
    a,
  );
  assert.deepEqual(result.chain.map((r) => r.lei), ['A', 'B', 'C']);
  assert.deepEqual(result.end, { kind: 'exception', reason: 'NON_PUBLIC' });
  assert.equal(result.ultimateInChain, true);
});

test('flags an ultimate parent that the direct links do not reach', async () => {
  const a = rec('A', 'Sub'), z = rec('Z', 'Hidden Group');
  const result = await ownershipChain(graphGleif({ A: { kind: 'exception', reason: 'NON_PUBLIC' } }, { A: { kind: 'parent', record: z } }), a);
  assert.deepEqual(result.chain.map((r) => r.lei), ['A']);
  assert.equal(result.ultimateInChain, false);
});

test('stops on a cycle and at the depth limit', async () => {
  const a = rec('A', 'One'), b = rec('B', 'Two');
  const cycle = await ownershipChain(graphGleif({ A: { kind: 'parent', record: b }, B: { kind: 'parent', record: a } }), a);
  assert.deepEqual(cycle.end, { kind: 'cycle', lei: 'A' });
  const chainOf = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`L${i}`, { kind: 'parent' as const, record: rec(`L${i + 1}`, `Level ${i + 1}`) }]));
  const deep = await ownershipChain(graphGleif(chainOf(20)), rec('L0', 'Level 0'), 3);
  assert.equal(deep.chain.length, 4);
  assert.deepEqual(deep.end, { kind: 'depth-limit' });
});

test('reads the legal form from the end of the name', () => {
  assert.equal(legalForm('DEUTSCHE BANK AKTIENGESELLSCHAFT'), 'ag');
  assert.equal(legalForm('Deutsche Bank AG'), 'ag');
  assert.equal(legalForm('DEUTSCHE BANK ANONİM ŞİRKETİ'), 'as');
  assert.equal(legalForm('VTB Bank (Public Joint-Stock Company)'), 'pjsc');
  assert.equal(legalForm('Maersk'), null);
});

test('the typed legal form breaks a tie between equally named companies', () => {
  const de = { lei: 'DE', legalName: 'DEUTSCHE BANK AKTIENGESELLSCHAFT', otherNames: [], jurisdiction: 'DE', country: 'DE', category: 'GENERAL', entityStatus: 'ACTIVE', registrationStatus: 'ISSUED' };
  const tr = { ...de, lei: 'TR', legalName: 'DEUTSCHE BANK ANONİM ŞİRKETİ', jurisdiction: 'TR', country: 'TR' };
  const [a, b] = [rankCandidate('Deutsche Bank AG', tr), rankCandidate('Deutsche Bank AG', de)];
  assert.equal(a.score, b.score);
  assert.deepEqual([a.formMatch, b.formMatch], [-1, 1]);
});

test('finds the main company even when fuzzy completion lists it last', async () => {
  const noise = ['SIEMENS AS', 'Siemens Aktiebolag', 'SIEMENS ACTIONNARIAT', 'SIEMENS AKTIESELSKAB', 'Siemens Global Growth', 'Siemens Absolute Return', 'Siemens Global Equities', 'Siemens Auszahlungsfonds', 'SIEMENS ADVANTA IBERIA SLU'];
  const all = [...noise.map((name, i) => ({ name, lei: `N${i}` })), { name: 'Siemens Aktiengesellschaft', lei: 'W22LROWP2IHZNBB6K528' }];
  const fetched: string[] = [];
  const gleif = {
    search: async () => [],
    fuzzyNames: async () => all,
    record: async (lei: string) => {
      fetched.push(lei);
      return rec(lei, all.find((a) => a.lei === lei)!.name);
    },
    parent: async (): Promise<ParentLink> => ({ kind: 'unreported' }),
  };
  const result = await resolveCompany(gleif, 'Siemens AG');
  assert.equal(result.chosen?.lei, 'W22LROWP2IHZNBB6K528');
  assert.ok(fetched.length <= 6, 'still fetches at most six records');
});
