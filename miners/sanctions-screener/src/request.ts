import { resolveCountry } from './country.ts';
import type { Query } from './match.ts';
import type { SubjectType } from './types.ts';

export class InputError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const SUBJECT_TYPES: readonly SubjectType[] = ['individual', 'entity', 'vessel', 'aircraft'];
const MAX_INPUT_LENGTH = 200;
const MAX_NATIONALITY_LENGTH = 60;
const EARLIEST_BIRTH_YEAR = 1900;

function optionalString(raw: Record<string, unknown>, field: string): string | null {
  const value = raw[field];
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && field === 'dob') return String(value);
  if (typeof value !== 'string') throw new InputError('INVALID_INPUT', `${field} must be a string`);
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11,
  december: 12,
};
const MONTH = `(${Object.keys(MONTHS).join('|')})\\.?`;
const DAY = '(\\d{1,2})(?:st|nd|rd|th)?';
// "c. 1965", "circa 1965", "about 1965": only the year is meant.
const APPROXIMATE = /^(?:c\.?|ca\.?|circa|about|around|approx\.?|approximately)\s+/;

type Birth = { birthDate: string | null; birthYear: number | null };

// A date of birth as a person or a router writes it: 1978-04-28, 1978, 28/04/1978, 28 April 1978, April 28, 1978,
// 1978-04, April 1978, circa 1978. A day and month that could be either way round (04/05/1978) give only the year.
function parseBirth(raw: string, now: Date): Birth {
  const thisYear = now.getUTCFullYear();
  const yearOnly = (year: number): Birth => {
    if (year < EARLIEST_BIRTH_YEAR || year > thisYear) throw new InputError('INVALID_DOB', `dob year must be between ${EARLIEST_BIRTH_YEAR} and ${thisYear}`);
    return { birthDate: null, birthYear: year };
  };
  const date = (year: number, month: number, day: number): Birth => {
    yearOnly(year);
    const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const parsed = new Date(`${iso}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) {
      throw new InputError('INVALID_DOB', `dob ${raw} is not a real date`);
    }
    return { birthDate: iso, birthYear: null };
  };
  let text = raw.toLowerCase().replace(/^(?:born|b\.|dob:?)\s*/, '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  const approximate = APPROXIMATE.test(text);
  text = text.replace(APPROXIMATE, '');
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})$/.exec(text))) return yearOnly(Number(m[1]));
  if (approximate) throw new InputError('INVALID_DOB', 'an approximate dob must be a year (YYYY)');
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text))) return date(Number(m[1]), Number(m[2]), Number(m[3]));
  if ((m = /^(\d{4})[-/.](\d{1,2})$/.exec(text)) && Number(m[2]) >= 1 && Number(m[2]) <= 12) return yearOnly(Number(m[1]));
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text))) {
    const [a, b, year] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (a > 12 && b <= 12) return date(year, b, a);
    if (b > 12 && a <= 12) return date(year, a, b);
    if (a === b) return date(year, a, b);
    if (a <= 12 && b <= 12 && a >= 1 && b >= 1) return yearOnly(year);
  }
  if ((m = new RegExp(`^${DAY} (?:of )?${MONTH} (\\d{4})$`).exec(text))) return date(Number(m[3]), MONTHS[m[2]!]!, Number(m[1]));
  if ((m = new RegExp(`^${MONTH} ${DAY} (\\d{4})$`).exec(text))) return date(Number(m[3]), MONTHS[m[1]!]!, Number(m[2]));
  if ((m = new RegExp(`^${MONTH} (\\d{4})$`).exec(text))) return yearOnly(Number(m[2]));
  throw new InputError('INVALID_DOB', 'dob must be a date (YYYY-MM-DD) or a year (YYYY)');
}

export type OptionalField = 'type' | 'dob' | 'nationality';
export type ScreenRequest = { query: Query; ignored: OptionalField[] };

// With lenient set, an optional field that cannot be read is left out and listed in `ignored` instead of failing the
// request: a screen of the name is a better answer than an error. Only the name is ever required.
export function readScreenRequest(raw: Record<string, unknown>, now: Date = new Date(), { lenient = false } = {}): ScreenRequest {
  // The intent's own parameter is `name`; `q` is this API's original name for it and wins if both are sent.
  const input = optionalString(raw, 'q') ?? optionalString(raw, 'name');
  if (!input) throw new InputError('MISSING_INPUT', 'q (or name) is required: a name, company, vessel IMO number or crypto wallet address');
  if (input.length > MAX_INPUT_LENGTH) throw new InputError('INPUT_TOO_LONG', `q is limited to ${MAX_INPUT_LENGTH} characters`);

  const ignored: OptionalField[] = [];
  const optional = <T>(field: OptionalField, read: () => T, absent: T): T => {
    try {
      return read();
    } catch (error) {
      if (!lenient || !(error instanceof InputError)) throw error;
      ignored.push(field);
      return absent;
    }
  };

  const type = optional('type', () => {
    const value = optionalString(raw, 'type');
    if (value && !SUBJECT_TYPES.includes(value as SubjectType)) {
      throw new InputError('INVALID_TYPE', `type must be one of ${SUBJECT_TYPES.join(', ')}`);
    }
    return (value as SubjectType | null) ?? null;
  }, null);

  const nationality = optional('nationality', () => {
    const value = optionalString(raw, 'nationality');
    const code = value && value.length <= MAX_NATIONALITY_LENGTH ? resolveCountry(value) : null;
    if (value && !code) throw new InputError('INVALID_NATIONALITY', 'nationality must be a country name or ISO code, e.g. Iraq, Russian Federation or IQ');
    return code;
  }, null);

  const birth = optional('dob', () => {
    const dob = optionalString(raw, 'dob');
    return dob ? parseBirth(dob, now) : { birthDate: null, birthYear: null };
  }, { birthDate: null, birthYear: null });

  return { query: { input, subjectType: type, nationality, ...birth }, ignored };
}

export function parseScreenRequest(raw: Record<string, unknown>, now: Date = new Date()): Query {
  return readScreenRequest(raw, now).query;
}
