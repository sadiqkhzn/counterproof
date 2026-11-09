import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InputError, parseScreenRequest, readScreenRequest } from '../src/request.ts';

const NOW = new Date('2026-10-24T09:00:00Z');
const code = (raw: Record<string, unknown>) => {
  try {
    parseScreenRequest(raw, NOW);
    return null;
  } catch (error) {
    assert.ok(error instanceof InputError);
    return error.code;
  }
};

test('parses a full request and trims values', () => {
  assert.deepEqual(parseScreenRequest({ q: '  Germain Katanga ', type: 'individual', dob: '1978-04-28', nationality: ' Democratic Republic of the Congo ' }, NOW), {
    input: 'Germain Katanga',
    subjectType: 'individual',
    nationality: 'CD',
    birthDate: '1978-04-28',
    birthYear: null,
  });
});

test('accepts a birth year as text or number', () => {
  assert.equal(parseScreenRequest({ q: 'x', dob: '1937' }, NOW).birthYear, 1937);
  assert.equal(parseScreenRequest({ q: 'x', dob: 1937 }, NOW).birthYear, 1937);
});

test('treats blank optional fields as absent', () => {
  const query = parseScreenRequest({ q: 'Bank Melli', type: '', dob: ' ', nationality: '' }, NOW);
  assert.equal(query.subjectType, null);
  assert.equal(query.birthDate, null);
  assert.equal(query.nationality, null);
});

test('rejects bad input with a specific code', () => {
  assert.equal(code({}), 'MISSING_INPUT');
  assert.equal(code({ q: '   ' }), 'MISSING_INPUT');
  assert.equal(code({ q: 'a'.repeat(201) }), 'INPUT_TOO_LONG');
  assert.equal(code({ q: ['a'] }), 'INVALID_INPUT');
  assert.equal(code({ q: 'x', type: 'company' }), 'INVALID_TYPE');
  assert.equal(code({ q: 'x', dob: '1978-02-30' }), 'INVALID_DOB');
  assert.equal(code({ q: 'x', dob: 'sometime in the seventies' }), 'INVALID_DOB');
  assert.equal(code({ q: 'x', dob: '1960-1965' }), 'INVALID_DOB');
  assert.equal(code({ q: 'x', dob: '31/02/1978' }), 'INVALID_DOB');
  assert.equal(code({ q: 'x', dob: '2031' }), 'INVALID_DOB');
  assert.equal(code({ q: 'x', dob: '1850-01-01' }), 'INVALID_DOB');
  assert.equal(code({ q: 'x', nationality: '<script>' }), 'INVALID_NATIONALITY');
  assert.equal(code({ q: 'x', nationality: 'Atlantis' }), 'INVALID_NATIONALITY');
  assert.equal(code({ q: 'x', nationality: 'EU' }), 'INVALID_NATIONALITY');
});

test('takes the intent\'s own parameter name as well as q', () => {
  assert.equal(parseScreenRequest({ name: ' VTB Bank ' }, NOW).input, 'VTB Bank');
  assert.equal(parseScreenRequest({ q: 'Katanga', name: 'ignored' }, NOW).input, 'Katanga', 'q wins when both are sent');
  assert.equal(code({ name: '' }), 'MISSING_INPUT');
});

test('reads a date of birth written the ways people write it', () => {
  const birth = (dob: string) => {
    const q = parseScreenRequest({ q: 'x', dob }, NOW);
    return q.birthDate ?? q.birthYear;
  };
  for (const dob of ['1978-04-28', '1978/4/28', '28/04/1978', '04/28/1978', '28 April 1978', '28th of April 1978', 'April 28, 1978', 'Apr. 28 1978', 'born 28 April 1978']) {
    assert.equal(birth(dob), '1978-04-28', dob);
  }
  for (const dob of ['1978', '1978-04', 'April 1978', 'circa 1978', 'c. 1978', 'born 1978', '04/05/1978']) assert.equal(birth(dob), 1978, dob);
});

test('reads a nationality given as an adjective or in a phrase', () => {
  const nationality = (value: string) => parseScreenRequest({ q: 'x', nationality: value }, NOW).nationality;
  assert.equal(nationality('Iranian'), 'IR');
  assert.equal(nationality('an Iranian national'), 'IR');
  assert.equal(nationality('citizen of Iraq'), 'IQ');
  assert.equal(nationality('North Korean'), 'KP');
  assert.equal(nationality('UAE'), 'AE');
  assert.equal(code({ q: 'x', nationality: 'Korean' }), 'INVALID_NATIONALITY', 'ambiguous adjectives are not guessed');
});

test('lenient reading leaves out an unreadable optional field instead of failing', () => {
  const { query, ignored } = readScreenRequest({ name: 'Katanga', type: 'company', dob: 'sometime', nationality: 'Atlantis' }, NOW, { lenient: true });
  assert.deepEqual(query, { input: 'Katanga', subjectType: null, nationality: null, birthDate: null, birthYear: null });
  assert.deepEqual(ignored, ['type', 'nationality', 'dob']);
  assert.throws(() => readScreenRequest({ name: ' ' }, NOW, { lenient: true }), (e: unknown) => e instanceof InputError && e.code === 'MISSING_INPUT');
});
