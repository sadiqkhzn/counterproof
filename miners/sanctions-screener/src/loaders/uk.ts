import { parse } from 'csv-parse/sync';
import type { ListEntry, NameStrength, SubjectType } from '../types.ts';
import { clean, EntryBuilder, identifier, leisInText } from './common.ts';

type Row = Record<string, string>;

const MONTHS: Record<string, string> = {
  Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06',
  Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12',
};

function subjectType(raw: string): SubjectType {
  const t = raw.trim().toLowerCase();
  if (t === 'individual') return 'individual';
  if (t === 'ship') return 'vessel';
  return 'entity';
}

function nameStrength(nameType: string, aliasStrength: string): NameStrength {
  const type = nameType.trim().toLowerCase();
  if (type === 'primary name') return 'primary';
  if (type === 'primary name variation') return 'strong';
  return aliasStrength.toLowerCase().startsWith('low') ? 'weak' : 'strong';
}

function reportDate(firstLine: string): string | null {
  const m = /Report Date:\s*(\d{2})-([A-Za-z]{3})-(\d{4})/.exec(firstLine);
  return m && MONTHS[m[2]!] ? `${m[3]}-${MONTHS[m[2]!]}-${m[1]}` : null;
}

function ukDate(raw: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw.trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

export function loadUk(csv: string): { entries: ListEntry[]; publishedAt: string | null } {
  const text = csv.replace(/^﻿/, '');
  const newline = text.indexOf('\n');
  const firstLine = text.slice(0, newline);
  const body = firstLine.startsWith('Report Date') ? text.slice(newline + 1) : text;
  const rows = parse(body, { columns: true, relax_quotes: true, relax_column_count: true, skip_empty_lines: true }) as Row[];
  const builders = new Map<string, EntryBuilder>();

  for (const row of rows) {
    const id = clean(row['Unique ID']);
    if (!id) continue;
    let builder = builders.get(id);
    if (!builder) {
      builder = new EntryBuilder({ key: `UK:${id}`, regime: 'UK', sourceId: id, subjectType: subjectType(row['Designation Type'] ?? '') });
      builder.addProgramme(clean(row['Regime Name']));
      builder.listedOn = ukDate(clean(row['Date Designated']));
      builder.notice = `https://sanctionslist.fcdo.gov.uk/#${encodeURIComponent(id)}`;
      builders.set(id, builder);
    }

    const name = ['Name 1', 'Name 2', 'Name 3', 'Name 4', 'Name 5', 'Name 6'].map((k) => clean(row[k])).filter(Boolean).join(' ');
    if (name) builder.addName(name, nameStrength(row['Name type'] ?? '', row['Alias strength'] ?? ''));

    const dob = clean(row['D.O.B']);
    const exact = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(dob);
    if (exact && exact[1] !== '00' && exact[2] !== '00') builder.addDate(`${exact[3]}-${exact[2]}-${exact[1]}`);
    else {
      const year = /(\d{4})$/.exec(dob);
      if (year) builder.addYears([Number(year[1])]);
    }

    const nationality = clean(row['Nationality(/ies)']);
    if (nationality) builder.addNationality(nationality);
    const imo = clean(row['IMO number']).replace(/^IMO/i, '');
    if (imo) builder.addIdentifier(identifier('IMO', imo));
    const registration = clean(row['Business registration number (s)']);
    if (registration) builder.addIdentifier(identifier('REGISTRATION', registration));
    for (const lei of leisInText(registration)) builder.addIdentifier(identifier('LEI', lei));
    const passport = clean(row['Passport number']);
    if (passport) builder.addIdentifier(identifier('PASSPORT', passport));
    const nationalId = clean(row['National Identifier number']);
    if (nationalId) builder.addIdentifier(identifier('NATIONAL_ID', nationalId));
  }

  return { entries: [...builders.values()].map((b) => b.build()), publishedAt: reportDate(firstLine) };
}
