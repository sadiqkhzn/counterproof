import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countryFromIso, countryFromName, countryName, resolveCountry } from '../src/country.ts';

test('resolves the spellings the four lists actually use', () => {
  const cases: [string, string][] = [
    ['Democratic People’s Republic of Korea', 'KP'],
    ["democratic people's republic of korea", 'KP'],
    ['Korea, North', 'KP'],
    ['Burma', 'MM'],
    ['Myanmar', 'MM'],
    ['Turkey', 'TR'],
    ['Türkiye', 'TR'],
    ['Iran (Islamic Republic of)', 'IR'],
    ['Russian Federation', 'RU'],
    ['Congo (Democratic Republic)', 'CD'],
    ['Democratic Republic of the Congo', 'CD'],
    ['Congo', 'CG'],
    ['Palestinian', 'PS'],
    ['St Kitts and Nevis', 'KN'],
    ['Saint Kitts & Nevis', 'KN'],
    ['Bosnia and Herzegovina', 'BA'],
    ['Hong Kong', 'HK'],
    ['The Gambia', 'GM'],
    ['North Macedonia, The Republic of', 'MK'],
    ['Syrian Arab Republic', 'SY'],
    ['United Kingdom', 'GB'],
  ];
  for (const [raw, code] of cases) assert.equal(countryFromName(raw), code, raw);
});

test('strips OFAC remark qualifiers around the country', () => {
  assert.equal(countryFromName('of Registration Russia'), 'RU');
  assert.equal(countryFromName('possibly Palestinian'), 'PS');
  assert.equal(countryFromName('Mozambique false'), 'MZ');
});

test('values that name no country resolve to nothing', () => {
  for (const raw of ['unknown', 'none identified', 'NA', 'former Soviet Union', 'European Union', 'constructor', '']) {
    assert.equal(countryFromName(raw), null, raw);
  }
});

test('reads ISO codes, but not pseudo-regions', () => {
  assert.equal(countryFromIso('iq'), 'IQ');
  assert.equal(countryFromIso('XK'), 'XK');
  assert.equal(countryFromIso('EU'), null);
  assert.equal(countryFromIso('AA'), null);
  assert.equal(resolveCountry('IQ'), 'IQ');
  assert.equal(resolveCountry('Iraq'), 'IQ');
  assert.equal(resolveCountry('UK'), 'GB');
  assert.equal(countryFromIso('UK'), null, 'withdrawn code');
  assert.equal(countryFromIso('SU'), null, 'withdrawn code');
  assert.equal(countryName('KP'), 'North Korea');
});
