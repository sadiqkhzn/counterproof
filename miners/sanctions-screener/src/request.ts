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

function parseBirth(dob: string, now: Date): { birthDate: string | null; birthYear: number | null } {
  const thisYear = now.getUTCFullYear();
  const inRange = (year: number) => year >= EARLIEST_BIRTH_YEAR && year <= thisYear;
  if (/^\d{4}$/.test(dob)) {
    const year = Number(dob);
    if (!inRange(year)) throw new InputError('INVALID_DOB', `dob year must be between ${EARLIEST_BIRTH_YEAR} and ${thisYear}`);
    return { birthDate: null, birthYear: year };
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob);
  const date = match ? new Date(`${dob}T00:00:00Z`) : null;
  if (!match || !date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dob) {
    throw new InputError('INVALID_DOB', 'dob must be a date (YYYY-MM-DD) or a year (YYYY)');
  }
  if (!inRange(Number(match[1]))) throw new InputError('INVALID_DOB', `dob year must be between ${EARLIEST_BIRTH_YEAR} and ${thisYear}`);
  return { birthDate: dob, birthYear: null };
}

export function parseScreenRequest(raw: Record<string, unknown>, now: Date = new Date()): Query {
  // The intent's own parameter is `name`; `q` is this API's original name for it and wins if both are sent.
  const input = optionalString(raw, 'q') ?? optionalString(raw, 'name');
  if (!input) throw new InputError('MISSING_INPUT', 'q (or name) is required: a name, company, vessel IMO number or crypto wallet address');
  if (input.length > MAX_INPUT_LENGTH) throw new InputError('INPUT_TOO_LONG', `q is limited to ${MAX_INPUT_LENGTH} characters`);

  const type = optionalString(raw, 'type');
  if (type && !SUBJECT_TYPES.includes(type as SubjectType)) {
    throw new InputError('INVALID_TYPE', `type must be one of ${SUBJECT_TYPES.join(', ')}`);
  }

  const nationalityInput = optionalString(raw, 'nationality');
  const nationality = nationalityInput && nationalityInput.length <= MAX_NATIONALITY_LENGTH ? resolveCountry(nationalityInput) : null;
  if (nationalityInput && !nationality) {
    throw new InputError('INVALID_NATIONALITY', 'nationality must be a country name or ISO code, e.g. Iraq, Russian Federation or IQ');
  }

  const dob = optionalString(raw, 'dob');
  const birth = dob ? parseBirth(dob, now) : { birthDate: null, birthYear: null };

  return { input, subjectType: (type as SubjectType | null) ?? null, nationality, ...birth };
}
