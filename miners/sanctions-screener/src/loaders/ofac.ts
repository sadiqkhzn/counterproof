import { parse } from 'csv-parse/sync';
import type { ListEntry, SubjectType } from '../types.ts';
import { aroundYears, blank, clean, EntryBuilder, exactDatesInText, identifier, yearsInText } from './common.ts';

export type OfacFiles = { sdn: string; alt: string; comments: string };

const CSV_OPTIONS = { relax_quotes: true, relax_column_count: true, skip_empty_lines: true } as const;

function subjectType(raw: string): SubjectType {
  const t = raw.trim().toLowerCase();
  if (t === 'individual') return 'individual';
  if (t === 'vessel') return 'vessel';
  if (t === 'aircraft') return 'aircraft';
  return 'entity';
}

function applyRemarks(builder: EntryBuilder, remarks: string): void {
  for (const m of remarks.matchAll(/(?:alt\. )?DOB ([^;]+)/gi)) {
    if (/\b(?:circa|approx(?:imately)?)\b/i.test(m[1]!)) {
      builder.addYears(aroundYears(yearsInText(m[1]!)));
      continue;
    }
    builder.addYears(yearsInText(m[1]!));
    for (const d of exactDatesInText(m[1]!)) builder.addDate(d);
  }
  for (const m of remarks.matchAll(/(?:alt\. )?(?:nationality|citizen) ([^;]+)/gi)) builder.addNationality(m[1]!);
  for (const m of remarks.matchAll(/\bIMO (\d{7})\b/g)) builder.addIdentifier(identifier('IMO', m[1]!));
  for (const m of remarks.matchAll(/Digital Currency Address - ([A-Z0-9]+) ([A-Za-z0-9]+)/g)) {
    builder.addIdentifier(identifier('CRYPTO', m[2]!, m[1]!));
  }
  for (const m of remarks.matchAll(/Registration (?:ID|Number) ([A-Za-z0-9][A-Za-z0-9 -]*?)(?=\s*(?:\(|;|$))/g)) {
    builder.addIdentifier(identifier('REGISTRATION', m[1]!));
  }
  for (const m of remarks.matchAll(/Legal Entity Number ([A-Z0-9]{20})\b/g)) builder.addIdentifier(identifier('LEI', m[1]!));
  for (const m of remarks.matchAll(/Passport ([A-Za-z0-9]+)/g)) builder.addIdentifier(identifier('PASSPORT', m[1]!));
  for (const m of remarks.matchAll(/National ID No\. ([A-Za-z0-9]+)/g)) builder.addIdentifier(identifier('NATIONAL_ID', m[1]!));
}

// OFAC's consolidated non-SDN files (sectoral sanctions, the Chinese military companies list and others) use the same
// layout as the SDN files. Their entries are restrictions, not asset freezes, and keep their own keys.
export function loadOfac(files: OfacFiles, { nonSdn = false }: { nonSdn?: boolean } = {}): ListEntry[] {
  const overflow = new Map<string, string>();
  for (const row of parse(files.comments, CSV_OPTIONS) as string[][]) {
    // The overflow file continues the remarks exactly where sdn.csv cut them off, often mid-word or mid-address,
    // so the pieces are joined raw, with nothing added or trimmed at the seam.
    if (row[0]) overflow.set(row[0].trim(), (overflow.get(row[0].trim()) ?? '') + (row[1] ?? ''));
  }

  const builders = new Map<string, EntryBuilder>();
  for (const row of parse(files.sdn, CSV_OPTIONS) as string[][]) {
    const id = clean(row[0]);
    const name = clean(row[1]);
    if (!id || !name) continue;
    const builder = new EntryBuilder({ key: `${nonSdn ? 'US-NS' : 'US'}:${id}`, regime: 'US', sourceId: id, subjectType: subjectType(row[2] ?? '') });
    builder.addName(name, 'primary');
    for (const programme of clean(row[3]).split(/\]\s*\[/)) builder.addProgramme(programme.replace(/[[\]]/g, ''));
    if (!blank(row[9])) builder.addNationality(row[9]!);
    applyRemarks(builder, clean(`${blank(row[11]) ? '' : row[11]}${overflow.get(id) ?? ''}`));
    builder.notice = `https://sanctionssearch.ofac.treas.gov/Details.aspx?id=${id}`;
    builders.set(id, builder);
  }

  for (const row of parse(files.alt, CSV_OPTIONS) as string[][]) {
    const builder = builders.get(clean(row[0]));
    const name = clean(row[3]);
    if (builder && name) builder.addName(name, 'strong');
  }

  return [...builders.values()].map((b) => (nonSdn ? { ...b.build(), restrictedOnly: true } : b.build()));
}
