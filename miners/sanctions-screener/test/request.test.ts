import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InputError, parseScreenRequest } from '../src/request.ts';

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
  assert.equal(code({ q: 'x', dob: '28/04/1978' }), 'INVALID_DOB');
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
