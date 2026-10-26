import { countryFromIso, countryFromName } from '../country.ts';
import { isValidLei } from '../detect.ts';
import { normalizeCryptoAddress, normalizeIdentifier } from '../normalize.ts';
import type { Identifier, IdentifierType, ListEntry, NameStrength } from '../types.ts';

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

const MIN_YEAR = 1900;
const MAX_YEAR = 2030;

export function blank(value: string | undefined | null): boolean {
  const v = (value ?? '').trim();
  return v === '' || v === '-0-';
}

export function clean(value: string | undefined | null): string {
  return blank(value) ? '' : (value ?? '').trim();
}

export function yearsInText(text: string): number[] {
  const years = new Set<number>();
  for (const match of text.matchAll(/\b(\d{4})\s*(?:to|-)\s*(\d{4})\b/g)) {
    const from = Number(match[1]);
    const to = Number(match[2]);
    if (from >= MIN_YEAR && to <= MAX_YEAR && to >= from && to - from <= 10) {
      for (let y = from; y <= to; y++) years.add(y);
    }
  }
  for (const match of text.matchAll(/\b(\d{4})\b/g)) {
    const y = Number(match[1]);
    if (y >= MIN_YEAR && y <= MAX_YEAR) years.add(y);
  }
  return [...years];
}

// An approximate birth year ("DOB circa 1960", UN "APPROXIMATELY", EU circa) is kept as a small range, so a nearby
// real year is not counted as contradicting the listing.
export const APPROXIMATE_YEAR_SLACK = 2;

export function aroundYears(years: number[]): number[] {
  return [...new Set(years.flatMap((y) => Array.from({ length: 2 * APPROXIMATE_YEAR_SLACK + 1 }, (_, i) => y - APPROXIMATE_YEAR_SLACK + i)))];
}

export function exactDatesInText(text: string): string[] {
  const dates = new Set<string>();
  for (const match of text.matchAll(/\b(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})\b/g)) {
    const month = MONTHS[match[2]!.toLowerCase()];
    if (month) dates.add(`${match[3]}-${month}-${match[1]!.padStart(2, '0')}`);
  }
  for (const match of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) dates.add(match[0]);
  return [...dates];
}

// LEIs appear inside free-text ID fields ("984500SAI1E9CB88DC54 (other-Other identification number) (LEI)");
// the check digits make a chance 20-character match practically impossible.
export function leisInText(text: string): string[] {
  return [...text.matchAll(/\b[A-Z0-9]{18}\d{2}\b/g)].map((m) => m[0]).filter(isValidLei);
}

// A link taken from list data ends up in an <a href> on the page, so only web links are kept (never javascript:,
// data: and the like), and plain http is upgraded to https: older EU entries still cite http://eur-lex.europa.eu.
export function httpsUrl(raw: string | undefined | null): string | null {
  const value = clean(raw);
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'http:') url.protocol = 'https:';
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export function identifier(type: IdentifierType, raw: string, label?: string): Identifier | null {
  const value = type === 'CRYPTO' ? normalizeCryptoAddress(raw) : normalizeIdentifier(raw);
  if (!value) return null;
  return label ? { type, value, label } : { type, value };
}

export class EntryBuilder {
  private readonly names = new Map<string, NameStrength>();
  private readonly years = new Set<number>();
  private readonly dates = new Set<string>();
  private readonly nationalities = new Set<string>();
  private readonly programmes = new Set<string>();
  private readonly identifiers = new Map<string, Identifier>();
  listedOn: string | null = null;
  notice: string | null = null;

  private readonly base: Pick<ListEntry, 'key' | 'regime' | 'sourceId' | 'subjectType'>;

  constructor(base: Pick<ListEntry, 'key' | 'regime' | 'sourceId' | 'subjectType'>) {
    this.base = base;
  }

  addName(value: string, strength: NameStrength): void {
    const name = value.replace(/\s+/g, ' ').trim();
    if (!name) return;
    const rank = { primary: 3, strong: 2, weak: 1 } as const;
    const existing = this.names.get(name);
    if (!existing || rank[strength] > rank[existing]) this.names.set(name, strength);
  }

  get nameCount(): number {
    return this.names.size;
  }

  addYears(years: number[]): void {
    for (const y of years) this.years.add(y);
  }

  addDate(date: string): void {
    this.dates.add(date);
    this.years.add(Number(date.slice(0, 4)));
  }

  // Stored as ISO 3166 codes; values that name no country ("unknown", "none identified") are dropped, not compared.
  addNationality(raw: string): void {
    const code = countryFromName(raw);
    if (code) this.nationalities.add(code);
  }

  addNationalityCode(raw: string): void {
    const code = countryFromIso(raw);
    if (code) this.nationalities.add(code);
  }

  addProgramme(raw: string): void {
    const value = raw.trim();
    if (value) this.programmes.add(value);
  }

  addIdentifier(id: Identifier | null): void {
    if (id) this.identifiers.set(`${id.type}:${id.value}`, id);
  }

  build(): ListEntry {
    return {
      ...this.base,
      names: [...this.names].map(([value, strength]) => ({ value, strength })),
      birthYears: [...this.years].sort((a, b) => a - b),
      birthDates: [...this.dates].sort(),
      nationalities: [...this.nationalities],
      programmes: [...this.programmes],
      listedOn: this.listedOn,
      identifiers: [...this.identifiers.values()],
      notice: this.notice,
    };
  }
}
