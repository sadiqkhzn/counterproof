import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScreeningIndex } from '../src/index.ts';
import { screen } from '../src/match.ts';
import type { ListEntry } from '../src/types.ts';
import { loadAllFixtures } from './helpers.ts';

const index = new ScreeningIndex(loadAllFixtures());

test('an exact person name without corroboration is REVIEW, never BLOCK', () => {
  const r = screen(index, { input: 'Germain Katanga' });
  assert.equal(r.label, 'REVIEW');
  assert.ok(r.candidates[0]!.reasons.some((x) => x.includes('no date of birth or nationality')));
});

test('a matching date of birth confirms the person and blocks', () => {
  const r = screen(index, { input: 'Katanga Germain', birthDate: '1978-04-28' });
  assert.equal(r.label, 'BLOCK');
  assert.equal(r.regimes.UN, 'match');
});

test('typos and transliterations are still found', () => {
  assert.equal(screen(index, { input: 'Germain Kattanga' }).label, 'REVIEW');
  const r = screen(index, { input: 'Sadam Husayn al Tikriti', birthYear: 1937, nationality: 'Iraq' });
  assert.equal(r.label, 'BLOCK');
});

test('a contradicting birth year clears the match and explains why', () => {
  const r = screen(index, { input: 'Saddam Hussein Al-Tikriti', birthYear: 1985 });
  assert.equal(r.label, 'CLEAR');
  assert.ok(r.near_misses.some((c) => c.reasons.some((x) => x.startsWith('birth year differs'))));
  // The answer names the listed namesake and why it was ruled out, in the rewarded prose shape.
  assert.match(r.summary, /^Not this person\. ".+" on the .+ shares the name Saddam Hussein Al-Tikriti, but the stated birth date contradicts the listing, so it is not a match\. Keep the check on file\.$/);
  assert.equal(r.candidates.length, 0, 'the ruled-out entry is not reported as a match');
});

test('a CLEAR with no strong namesake still says nothing closely matches', () => {
  const r = screen(index, { input: 'Zyxwvut Qponmlk' });
  assert.equal(r.label, 'CLEAR');
  assert.equal(r.summary, 'Clear. Zyxwvut Qponmlk does not appear on the OFAC, UN, EU or UK sanctions lists. This covers the lists as published, not ownership or adverse media.');
});

test('crypto addresses from the overflow file block on the US list only', () => {
  const r = screen(index, { input: 'TVXHp8bMrpRd5HGy3w1yu9f87qwRrMHFp8' });
  assert.equal(r.label, 'BLOCK');
  assert.deepEqual(r.regimes, { US: 'match', UN: 'clear', EU: 'clear', UK: 'clear' });
  assert.equal(r.input.detected_as, 'TRON address');
});

test('an IMO number shows exactly which regimes list the ship', () => {
  const r = screen(index, { input: 'IMO9562233' });
  assert.equal(r.label, 'BLOCK');
  assert.equal(r.regimes.UK, 'match');
  assert.equal(r.candidates[0]!.matched_on, 'IMO');
});

test('an exact entity name blocks and prefers the closest listed name', () => {
  const r = screen(index, { input: 'Bank Melli Iran', subjectType: 'entity' });
  assert.equal(r.label, 'BLOCK');
  assert.equal(r.candidates[0]!.matched_name, 'BANK MELLI IRAN');
});

test('unlisted names are CLEAR', () => {
  assert.equal(screen(index, { input: 'Deutsche Bank AG', subjectType: 'entity' }).label, 'CLEAR');
  assert.equal(screen(index, { input: 'Maria Garcia', subjectType: 'individual' }).label, 'CLEAR');
  assert.equal(screen(index, { input: '' }).label, 'CLEAR');
});

test('a weak alias can raise a review but never blocks on its own', () => {
  const entry: ListEntry = {
    key: 'UK:TEST1', regime: 'UK', sourceId: 'TEST1', subjectType: 'entity',
    names: [{ value: 'Primary Holdings Group', strength: 'primary' }, { value: 'Zephyr Logistics', strength: 'weak' }],
    birthYears: [], birthDates: [], nationalities: [], programmes: ['TEST'], listedOn: null, identifiers: [], notice: null,
  };
  const r = screen(new ScreeningIndex([entry]), { input: 'Zephyr Logistics', subjectType: 'entity' });
  assert.equal(r.label, 'REVIEW');
  assert.equal(r.candidates[0]!.matched_on, 'weak_alias');
});

test('searching for a person does not block on an entity of the same name', () => {
  const entry: ListEntry = {
    key: 'US:TEST2', regime: 'US', sourceId: 'TEST2', subjectType: 'entity',
    names: [{ value: 'Orion Petrov', strength: 'primary' }],
    birthYears: [], birthDates: [], nationalities: [], programmes: [], listedOn: null, identifiers: [], notice: null,
  };
  const r = screen(new ScreeningIndex([entry]), { input: 'Orion Petrov', subjectType: 'individual' });
  assert.notEqual(r.label, 'BLOCK');
});

const single = (value: string, subjectType: ListEntry['subjectType'] = 'entity'): ListEntry => ({
  key: `US:${value}`, regime: 'US', sourceId: value, subjectType,
  names: [{ value, strength: 'primary' }],
  birthYears: [], birthDates: [], nationalities: [], programmes: [], listedOn: null, identifiers: [], notice: null,
});

test('a name made only of near-spellings is a different name, not a match', () => {
  const idx = new ScreeningIndex([single('SHELLEST', 'vessel'), single('INFOROS, OOO'), single('PETROPARS IRAN COMPANY')]);
  assert.equal(screen(idx, { input: 'Shell plc', subjectType: 'entity' }).label, 'CLEAR');
  assert.equal(screen(idx, { input: 'Infosys Limited', subjectType: 'entity' }).label, 'CLEAR');
  assert.equal(screen(idx, { input: 'Ivan Petrov' }).label, 'CLEAR');
});

test('a single typo in a long name part still matches', () => {
  const idx = new ScreeningIndex([single('ZAO BUDAPHONE LTD'), single('INTELLER LLC')]);
  assert.equal(screen(idx, { input: 'Budaphoe', subjectType: 'entity' }).candidates[0]?.matched_name, 'ZAO BUDAPHONE LTD');
  assert.equal(screen(idx, { input: 'Intller LLC', subjectType: 'entity' }).candidates[0]?.matched_name, 'INTELLER LLC');
});

test('an LEI published by OFAC blocks on the US list', () => {
  const r = screen(index, { input: '253400V1H6ART1UQ0N98' });
  assert.equal(r.label, 'BLOCK');
  assert.equal(r.input.detected_as, 'LEI');
  assert.equal(r.candidates[0]!.matched_name, 'VTB BANK PUBLIC JOINT STOCK COMPANY');
  assert.equal(r.candidates[0]!.matched_on, 'LEI');
  assert.deepEqual(r.regimes, { US: 'match', UN: 'clear', EU: 'clear', UK: 'clear' });
});

const listing = (regime: ListEntry['regime'], id: string, subjectType: ListEntry['subjectType'], name: string, extra: Partial<ListEntry> = {}): ListEntry => ({
  key: `${regime}:${id}`, regime, sourceId: id, subjectType,
  names: [{ value: name, strength: 'primary' }],
  birthYears: [], birthDates: [], nationalities: [], programmes: [], listedOn: null, identifiers: [], notice: null, ...extra,
});

test('an identifier hit also finds the same company listed by name on other lists', () => {
  const idx = new ScreeningIndex([
    listing('US', '1', 'entity', 'ACME HOLDINGS PUBLIC JOINT STOCK COMPANY', { identifiers: [{ type: 'LEI', value: '253400V1H6ART1UQ0N98' }] }),
    listing('UK', '2', 'entity', 'Acme Holdings Public Joint Stock Company'),
    listing('EU', '3', 'entity', 'Acme Trading GmbH'),
  ]);
  const r = screen(idx, { input: '253400V1H6ART1UQ0N98' });
  assert.deepEqual(r.regimes, { US: 'match', UN: 'clear', EU: 'clear', UK: 'match' });
  const uk = r.candidates.find((c) => c.regime === 'UK')!;
  assert.match(uk.reasons[0]!, /same entity as the US listing matched by LEI, found here by name/);
});

test('a wallet owner is found on another list only when the birth year agrees', () => {
  const owner = listing('US', '10', 'individual', 'PETROV, Oleg Ivanovich', { birthYears: [1971], identifiers: [{ type: 'CRYPTO', value: '0x098b716b8aaf21512996dc57eb0615e2383e2f96' }] });
  const sameYear = listing('UK', '11', 'individual', 'Oleg Ivanovich PETROV', { birthYears: [1971] });
  const otherYear = listing('EU', '12', 'individual', 'Oleg Ivanovich Petrov', { birthYears: [1990] });
  const r = screen(new ScreeningIndex([owner, sameYear, otherYear]), { input: '0x098b716b8aaf21512996dc57eb0615e2383e2f96' });
  assert.equal(r.regimes.UK, 'match');
  assert.equal(r.regimes.EU, 'clear', 'a namesake born in 1990 is a different person');
});

test('with no type given, a company name with its legal form still matches the listed company', () => {
  // "PJSC" and "Public Joint Stock Company" are dropped from listed company names; the query must be read the same way.
  for (const input of ['VTB Bank PJSC', 'VTB Bank Public Joint Stock Company', 'JSC VTB Bank']) {
    const r = screen(index, { input });
    assert.equal(r.label, 'BLOCK', input);
    assert.equal(r.candidates[0]!.source_id, '17013', `${input} should match VTB Bank's OFAC listing (by its name or an alias)`);
  }
  assert.equal(screen(index, { input: 'Germain Katanga' }).label, 'REVIEW', 'people are still read as people');
});

test('an address split between OFAC remarks and the overflow file is matched whole', () => {
  // sdn.csv ends "... TRX TSbGiFzG9xFXUYgGA6Rw" and sdn_comments.csv continues "bS3jvKNpeA4c3R;".
  const r = screen(index, { input: 'TSbGiFzG9xFXUYgGA6RwbS3jvKNpeA4c3R' });
  assert.equal(r.label, 'BLOCK');
  assert.equal(r.regimes.US, 'match');
  assert.equal(screen(index, { input: 'TSbGiFzG9xFXUYgGA6Rw' }).label, 'CLEAR', 'the truncated fragment is no longer indexed');
});

test('a listed address on a chain with no pattern of its own (Monero) is matched exactly', () => {
  const r = screen(index, { input: '44dZUJ7w1T3fKAvFW8XyXUVoAGSbFvXef2wcbnsjNKGWYorpLJBjth5VKSFhLGkpYKJb2J341tdZHBnbpv72WL7e8zuxfR2' });
  assert.equal(r.label, 'BLOCK');
  assert.equal(r.input.detected_as, 'crypto address');
  assert.equal(screen(index, { input: 'A'.repeat(30) }).input.detected_as, 'name', 'an unlisted long token is still screened as a name');
});

test('a ship filed as an entity is still found when searched as a vessel', () => {
  const idx = new ScreeningIndex([listing('EU', '501', 'entity', 'SEA STAR TANKER')]);
  assert.equal(screen(idx, { input: 'Sea Star Tanker', subjectType: 'vessel' }).label, 'BLOCK');
});

test('a wrong type guess never turns an exact name into CLEAR', () => {
  const idx = new ScreeningIndex([listing('US', '502', 'entity', 'ZEPHYR TRADING HOLDINGS')]);
  const r = screen(idx, { input: 'Zephyr Trading Holdings', subjectType: 'individual' });
  assert.equal(r.label, 'REVIEW');
  assert.match(r.candidates[0]!.reasons.join(' '), /listed as entity, you searched for individual/);
});

test('a confirmed match is never pushed out by ten name-only matches', () => {
  const many = Array.from({ length: 12 }, (_, i) => listing('US', `6${i}`, 'individual', 'HASSAN, Ali'));
  const confirmed = listing('UK', '700', 'individual', 'Ali HASSAN', { birthYears: [1970], nationalities: ['IQ'] });
  const r = screen(new ScreeningIndex([...many, confirmed]), { input: 'Ali Hassan', birthYear: 1970, nationality: 'Iraq' });
  assert.equal(r.label, 'BLOCK');
  assert.equal(r.regimes.UK, 'match');
  assert.equal(r.candidates[0]!.regime, 'UK', 'the BLOCK is shown first');
  assert.equal(r.candidates.length, 10, 'the shown list is still capped');
});

test('a query of many common words looks up its rarest words first and stays within budget', () => {
  // 5 000 listings share "common", 3 500 share "frequent", and one listing has the rare word "zanzibarite".
  const entries = [
    ...Array.from({ length: 5_000 }, (_, i) => listing('US', `c${i}`, 'individual', `Common Person${i}`)),
    ...Array.from({ length: 3_500 }, (_, i) => listing('UK', `f${i}`, 'individual', `Frequent Other${i}`)),
    listing('EU', 'rare', 'individual', 'Zanzibarite Frequent Common'),
  ];
  const idx = new ScreeningIndex(entries);
  const positions = idx.candidates(['frequent', 'common', 'zanzibarite']);
  assert.ok(positions.length < 5_000, `scanned ${positions.length}`);
  assert.ok(positions.some((p) => idx.names[p]!.entry.key === 'EU:rare'), 'the listing with the rare word is always reached');
  assert.equal(screen(idx, { input: 'Zanzibarite Frequent Common' }).candidates[0]?.key, 'EU:rare');
});

test('a close short word counts for less in a company name, but never hides a name that otherwise matches', () => {
  const idx = new ScreeningIndex([
    single('TARA STEEL TRADING GMBH'),
    single('AL-INMA HOLDING COMPANY FOR TOURISM INVESTMENT'),
    single('AL-ARABI TRADING COMPANY'),
    listing('US', 'person', 'individual', 'Yury Alekseevich Volkov'),
  ]);
  assert.equal(screen(idx, { input: 'Tata Steel Limited' }).label, 'CLEAR', 'one common word and a near-miss brand is another company');
  assert.notEqual(screen(idx, { input: 'Tara Steel Trading GmbH' }).label, 'CLEAR', 'the same company is still found');
  assert.notEqual(screen(idx, { input: 'Al-InVa Holding Company for Tourism Investment' }).label, 'CLEAR', 'a typo in a long matching name stays flagged');
  assert.notEqual(screen(idx, { input: 'Al-Arbi Trading Company' }).label, 'CLEAR', 'a dropped letter stays flagged');
  assert.notEqual(screen(idx, { input: 'Yuri Alekseevich Volkov' }).label, 'CLEAR', 'a person with another spelling is still found');
});

test("a match on OFAC's non-SDN list is a REVIEW that names the programme, never a BLOCK", () => {
  for (const input of ['Huawei Technologies', 'HUAWEI TECHNOLOGIES CO., LTD.', 'Hangzhou Hikvision Digital Technology']) {
    const r = screen(index, { input, subjectType: 'entity' });
    assert.equal(r.label, 'REVIEW', input);
    assert.ok(r.candidates[0]!.reasons.some((x) => x.includes("OFAC's non-SDN list (CMIC-EO13959)")), input);
  }
  assert.equal(screen(index, { input: 'OAO Novatek' }).label, 'REVIEW');
});

test('a person searched by given name and surname only is at least a REVIEW, never a BLOCK', () => {
  const person = (key: string, value: string): ListEntry => ({ ...single(value, 'individual'), key: `UN:${key}`, regime: 'UN', sourceId: key });
  const ix = new ScreeningIndex([person('T1', 'Tarek Ben Omar Ben Ali Zubayri'), person('T2', 'ZUBAYRI, Nadim Ben Youssef Ben Salah')]);
  for (const q of ['Tarek Zubayri', 'Zubayri Tarek', 'Nadim Zubayri']) {
    const r = screen(ix, { input: q });
    assert.equal(r.label, 'REVIEW', q);
  }
  assert.equal(screen(ix, { input: 'Tarek Haddad' }).label, 'CLEAR');
  assert.equal(screen(ix, { input: 'Tarek Zubayri' }).candidates[0]!.key, 'UN:T1');
});
