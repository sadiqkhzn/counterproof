import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEu } from '../src/loaders/eu.ts';
import { loadOfac } from '../src/loaders/ofac.ts';
import { loadUk } from '../src/loaders/uk.ts';
import { leisInText } from '../src/loaders/common.ts';
import { loadUn } from '../src/loaders/un.ts';
import { fixture, ofacNonSdnFiles } from './helpers.ts';

const ofac = () => loadOfac({ sdn: fixture('ofac_sdn.csv', 'latin1'), alt: fixture('ofac_alt.csv', 'latin1'), comments: fixture('ofac_comments.csv', 'latin1') });

test('OFAC: types, programmes, aliases and date of birth from remarks', () => {
  const entries = ofac();
  assert.equal(entries.length, 7);
  const saddam = entries.find((e) => e.names[0]?.value === 'AL-TIKRITI, Saddam Hussein')!;
  assert.equal(saddam.subjectType, 'individual');
  assert.ok(saddam.birthYears.includes(1937));
  assert.ok(saddam.names.some((n) => n.strength === 'strong'), 'aliases from alt.csv');
  const markazi = entries.find((e) => e.names[0]?.value === 'BANK MARKAZI JOMHOURI ISLAMI IRAN')!;
  assert.equal(markazi.subjectType, 'entity');
  assert.ok(markazi.programmes.length >= 2, 'bracket-joined programmes are split');
});

test('OFAC: vessels carry IMO numbers', () => {
  const vessel = ofac().find((e) => e.subjectType === 'vessel')!;
  assert.ok(vessel.identifiers.some((i) => i.type === 'IMO' && /^\d{7}$/.test(i.value)));
});

test('OFAC: crypto addresses are read from the overflow comments file', () => {
  const isis = ofac().find((e) => e.names[0]?.value === 'ISIL KHORASAN')!;
  const crypto = isis.identifiers.filter((i) => i.type === 'CRYPTO');
  assert.ok(crypto.some((i) => i.value === 'TVXHp8bMrpRd5HGy3w1yu9f87qwRrMHFp8' && i.label === 'TRX'));
});

test('UN: names, aliases, exact date of birth, nationality, publication time', () => {
  const { entries, publishedAt } = loadUn(fixture('un.xml'));
  assert.match(publishedAt ?? '', /^\d{4}-\d{2}-\d{2}T/);
  const katanga = entries.find((e) => e.subjectType === 'individual')!;
  assert.equal(katanga.names[0]?.value, 'GERMAIN KATANGA');
  assert.deepEqual(katanga.birthDates, ['1978-04-28']);
  assert.deepEqual(katanga.nationalities, ['CD']);
  assert.equal(entries.filter((e) => e.subjectType === 'entity').length, 1);
});

test('EU: one row per fact is grouped into one entry per entity', () => {
  const { entries, publishedAt } = loadEu(fixture('eu.csv'));
  assert.equal(publishedAt, '2026-10-23');
  const saddam = entries.find((e) => e.sourceId.startsWith('EU.') && e.names.some((n) => n.value.includes('Saddam')))!;
  assert.equal(saddam.subjectType, 'individual');
  assert.ok(saddam.names.length >= 1);
  assert.ok(saddam.birthYears.includes(1937));
  assert.ok(saddam.notice?.startsWith('http'));
});

test('EU: citizenship is read from the ISO code column, the only one the file fills', () => {
  const { entries } = loadEu(fixture('eu.csv'));
  const byId = (id: string) => entries.find((e) => e.key === `EU:${id}`)!;
  assert.deepEqual(byId('13').nationalities, ['IQ']);
  assert.deepEqual(byId('3183').nationalities, ['CD']);
});

test('UK: report date, ships with IMO, name types in any casing, placeholder dates', () => {
  const { entries, publishedAt } = loadUk(fixture('uk.csv'));
  assert.equal(publishedAt, '2026-10-16');
  const ship = entries.find((e) => e.subjectType === 'vessel')!;
  assert.ok(ship.identifiers.some((i) => i.type === 'IMO' && i.value === '9562233'));
  assert.ok(ship.names.some((n) => n.strength === 'primary'));
  const people = entries.filter((e) => e.subjectType === 'individual');
  assert.ok(people.length >= 1);
  assert.ok(people.every((p) => p.birthDates.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))), 'dd/mm placeholders never become dates');
});

test('OFAC: Legal Entity Numbers in remarks become LEI identifiers', () => {
  const vtb = loadOfac({ sdn: fixture('ofac_sdn.csv', 'latin1'), alt: fixture('ofac_alt.csv', 'latin1'), comments: fixture('ofac_comments.csv', 'latin1') }).find((e) => e.sourceId === '17013')!;
  assert.ok(vtb.identifiers.some((i) => i.type === 'LEI' && i.value === '253400V1H6ART1UQ0N98'));
  assert.ok(vtb.names.some((n) => n.value === 'JSC VTB BANK' && n.strength === 'strong'));
});

test('LEIs are found inside free-text ID fields only when the check digits are valid', () => {
  assert.deepEqual(leisInText('984500SAI1E9CB88DC54 (other-Other identification number) (LEI)'), ['984500SAI1E9CB88DC54']);
  assert.deepEqual(leisInText('OGRN 1027739609391; 984500SAI1E9CB88DC55'), []);
});

test('only web links from list data are kept as notice links, upgraded to https', async () => {
  const { httpsUrl } = await import('../src/loaders/common.ts');
  assert.equal(httpsUrl('https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32014R0269'), 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32014R0269');
  assert.equal(httpsUrl('http://eur-lex.europa.eu/LexUriServ/LexUriServ.do?uri=OJ:L:2003:169'), 'https://eur-lex.europa.eu/LexUriServ/LexUriServ.do?uri=OJ:L:2003:169');
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'ftp://example.com/x', '//evil.example', '', '-0-']) assert.equal(httpsUrl(bad), null, bad);
  const eu = loadEu(fixture('eu.csv')).entries;
  assert.ok(eu.every((e) => e.notice === null || e.notice.startsWith('https://')));
});

test('approximate birth years are kept as a range of two years either side', () => {
  const approxUn = fixture('un.xml').replace('<TYPE_OF_DATE>EXACT</TYPE_OF_DATE>', '<TYPE_OF_DATE>APPROXIMATELY</TYPE_OF_DATE>');
  const katanga = loadUn(approxUn).entries.find((e) => e.subjectType === 'individual')!;
  assert.deepEqual(katanga.birthDates, [], 'an approximate date is not an exact date');
  assert.deepEqual([...katanga.birthYears].sort(), [1976, 1977, 1978, 1979, 1980]);

  const sdn = fixture('ofac_sdn.csv', 'latin1').replace('DOB 28 Apr 1937', 'DOB circa 1937');
  const saddam = loadOfac({ sdn, alt: fixture('ofac_alt.csv', 'latin1'), comments: fixture('ofac_comments.csv', 'latin1') }).find((e) => e.names[0]?.value === 'AL-TIKRITI, Saddam Hussein')!;
  assert.ok([1935, 1939].every((y) => saddam.birthYears.includes(y)));
  assert.ok(!saddam.birthDates.some((d) => d.startsWith('1937-04-28')));

  const [header, ...rows] = fixture('eu.csv').split('\n');
  const columns = header!.split(';');
  const circa = columns.indexOf('BirthDate_Circa');
  const id = columns.indexOf('Entity_LogicalId');
  const birthYear = columns.indexOf('BirthDate_Year');
  const eu = [header, ...rows.map((row) => {
    const cells = row.split(';');
    if (cells.length !== columns.length || cells[id] !== '13' || !cells[birthYear]) return row;
    cells[circa] = 'YES';
    return cells.join(';');
  })].join('\n');
  const euSaddam = loadEu(eu).entries.find((e) => e.key === 'EU:13')!;
  assert.ok([1935, 1939].every((y) => euSaddam.birthYears.includes(y)));
});

test("OFAC's non-SDN entries keep their own keys and are marked as restrictions only", () => {
  const entries = loadOfac(ofacNonSdnFiles(), { nonSdn: true });
  const huawei = entries.find((e) => e.names[0]!.value === 'HUAWEI TECHNOLOGIES CO., LTD.')!;
  assert.equal(huawei.key, `US-NS:${huawei.sourceId}`);
  assert.equal(huawei.regime, 'US');
  assert.equal(huawei.restrictedOnly, true);
  assert.deepEqual(huawei.programmes, ['CMIC-EO13959']);
  assert.ok(entries.every((e) => e.restrictedOnly === true));
  assert.ok(ofac().every((e) => e.restrictedOnly === undefined), 'SDN entries are not marked');
});
