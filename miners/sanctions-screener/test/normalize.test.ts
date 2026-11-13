import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldAscii, nameTokens, skeleton } from '../src/normalize.ts';
import { jaroWinkler, withinOneEdit } from '../src/similarity.ts';
import { detectInput, isValidLei } from '../src/detect.ts';

test('folds diacritics and special letters', () => {
  assert.equal(foldAscii('Müller Ørsted Łódź Straße'), 'Muller Orsted Lodz Strasse');
});

test('canonicalises name variants, particles and abd- compounds', () => {
  assert.deepEqual(nameTokens('Mohamed Al-Hussein'), ['muhammad', 'husayn']);
  assert.deepEqual(nameTokens('Abdulrahman bin Yousef'), ['abd', 'rahman', 'bin', 'yusuf']);
  assert.deepEqual(nameTokens('Abd al-Rahman ibn Yusuf'), ['abd', 'rahman', 'bin', 'yusuf']);
  assert.deepEqual(nameTokens('Dr. Aleksandr Ivanov'), ['aleksandr', 'ivanov']);
});

test('drops legal suffixes and stopwords for entities only', () => {
  assert.deepEqual(nameTokens('The Bank of Melli Iran ZAO', 'entity'), ['bank', 'melli', 'iran']);
  assert.deepEqual(nameTokens('Gulf Trading Co. LLC', 'entity'), ['gulf', 'trading']);
  assert.deepEqual(nameTokens('Co Ltd'), ['co', 'ltd']);
});

test('treats JavaScript property names as ordinary words', () => {
  assert.deepEqual(nameTokens('Constructor Prototype Holdings', 'entity'), ['constructor', 'prototype', 'holdings']);
});


test('builds consonant skeletons that survive vowel spelling differences', () => {
  assert.equal(skeleton('katanga'), skeleton('kattanga'));
  assert.equal(skeleton('2014'), '2014');
});

test('matches published Jaro-Winkler reference values', () => {
  assert.equal(jaroWinkler('martha', 'marhta').toFixed(3), '0.961');
  assert.equal(jaroWinkler('dwayne', 'duane').toFixed(3), '0.840');
  assert.equal(jaroWinkler('dixon', 'dicksonx').toFixed(3), '0.813');
  assert.equal(jaroWinkler('same', 'same'), 1);
  assert.equal(jaroWinkler('', 'abc'), 0);
});

test('detects identifier inputs', () => {
  assert.deepEqual(detectInput('0x252A8BD2319D8A555B872990601221B3A2053BCE'), { kind: 'identifier', type: 'CRYPTO', value: '0x252a8bd2319d8a555b872990601221b3a2053bce', label: 'EVM address' });
  assert.equal(detectInput('TNiq9AXBp9EjUqhDhrwrfvAA8U3GUQZH81').kind, 'identifier');
  assert.equal(detectInput('bc1qa5wkgaew2dkv56kfvj49j0av5nml45x9ek9hz6').kind, 'identifier');
  assert.deepEqual(detectInput('IMO 9562233'), { kind: 'identifier', type: 'IMO', value: '9562233', label: 'IMO number' });
  assert.deepEqual(detectInput('  Germain Katanga '), { kind: 'name', value: 'Germain Katanga' });
});

test('recognises one insertion, deletion, substitution or adjacent swap', () => {
  assert.equal(withinOneEdit('budaphone', 'budaphoe'), true);
  assert.equal(withinOneEdit('inteller', 'intller'), true);
  assert.equal(withinOneEdit('katanga', 'katnaga'), true);
  assert.equal(withinOneEdit('katanga', 'kotanga'), true);
  assert.equal(withinOneEdit('katanga', 'katangas'), true);
  assert.equal(withinOneEdit('shell', 'shellest'), false);
  assert.equal(withinOneEdit('infosys', 'inforos'), false);
  assert.equal(withinOneEdit('abc', 'cba'), false);
});

test('detects an LEI only when its check digits are valid', () => {
  assert.deepEqual(detectInput('253400V1H6ART1UQ0N98'), { kind: 'identifier', type: 'LEI', value: '253400V1H6ART1UQ0N98', label: 'LEI' });
  assert.deepEqual(detectInput('lei 549300we6taf5eewqs81'), { kind: 'identifier', type: 'LEI', value: '549300WE6TAF5EEWQS81', label: 'LEI' });
  assert.equal(detectInput('253400V1H6ART1UQ0N99').kind, 'name', 'one digit off fails the checksum');
  assert.equal(isValidLei('7LTWFZYICNSX8D621K86'), true);
});

test('reads identifiers typed with separators or in other capitalisations', () => {
  assert.deepEqual(detectInput('IMO: 9562233'), { kind: 'identifier', type: 'IMO', value: '9562233', label: 'IMO number' });
  assert.equal(detectInput('IMO-9562233').kind, 'identifier');
  assert.equal(detectInput('imo#9562233').kind, 'identifier');
  assert.deepEqual(detectInput('LEI: 253400V1H6ART1UQ0N98'), { kind: 'identifier', type: 'LEI', value: '253400V1H6ART1UQ0N98', label: 'LEI' });
  assert.equal(detectInput('0X252A8BD2319D8A555B872990601221B3A2053BCE').kind, 'identifier');
  assert.deepEqual(detectInput('BC1QA5WKGAEW2DKV56KFVJ49J0AV5NML45X9EK9HZ6'), { kind: 'identifier', type: 'CRYPTO', value: 'bc1qa5wkgaew2dkv56kfvj49j0av5nml45x9ek9hz6', label: 'Bitcoin address' });
  assert.equal(detectInput('Imogen Smith').kind, 'name', 'a name starting with "Imo" is still a name');
});

test('a misspelt long legal form is dropped like the legal form itself', () => {
  assert.deepEqual(nameTokens('Limiteq Liability Compnay Orbital Krest', 'entity'), nameTokens('Limited Liability Company Orbital Krest', 'entity'));
  assert.ok(nameTokens('Coq Holdings', 'entity').includes('coq'), 'short words are never treated as a misspelt legal form');
});
