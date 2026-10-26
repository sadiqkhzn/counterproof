import { parse } from 'csv-parse/sync';
import type { IdentifierType, ListEntry } from '../types.ts';
import { aroundYears, clean, EntryBuilder, httpsUrl, identifier, leisInText } from './common.ts';

type Row = Record<string, string>;

const ID_TYPES = new Map<string, IdentifierType>([
  ['passport', 'PASSPORT'],
  ['id', 'NATIONAL_ID'],
  ['regnumber', 'REGISTRATION'],
  ['imo', 'IMO'],
]);

function toIsoDate(ddmmyyyy: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(ddmmyyyy.trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

export function loadEu(csv: string): { entries: ListEntry[]; publishedAt: string | null } {
  const rows = parse(csv, { columns: true, delimiter: ';', bom: true, relax_quotes: true, relax_column_count: true, skip_empty_lines: true }) as Row[];
  const builders = new Map<string, EntryBuilder>();
  let publishedAt: string | null = null;

  for (const row of rows) {
    const id = clean(row.Entity_LogicalId);
    if (!id) continue;
    publishedAt ??= toIsoDate(clean(row.fileGenerationDate));

    let builder = builders.get(id);
    if (!builder) {
      const subjectType = clean(row.Entity_SubjectType) === 'P' ? 'individual' : 'entity';
      builder = new EntryBuilder({ key: `EU:${id}`, regime: 'EU', sourceId: clean(row.Entity_EU_ReferenceNumber) || id, subjectType });
      builder.addProgramme(clean(row.Entity_Regulation_Programme));
      builder.listedOn = clean(row.Entity_DesignationDate) || clean(row.Entity_Regulation_PublicationDate) || null;
      builder.notice = httpsUrl(row.Entity_Regulation_PublicationUrl);
      builders.set(id, builder);
    }

    const name = clean(row.NameAlias_WholeName);
    if (name) builder.addName(name, builder.nameCount === 0 ? 'primary' : 'strong');

    const circa = clean(row.BirthDate_Circa).toUpperCase() === 'YES';
    const birthDate = clean(row.BirthDate_BirthDate);
    if (/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) builder.addDate(birthDate);
    const year = Number(clean(row.BirthDate_Year)) || (circa ? Number(birthDate.slice(0, 4)) : 0);
    if (year) builder.addYears(circa ? aroundYears([year]) : [year]);
    const from = Number(clean(row.BirthDate_YearRangeFrom));
    const to = Number(clean(row.BirthDate_YearRangeTo));
    if (from && to && to >= from && to - from <= 10) builder.addYears(Array.from({ length: to - from + 1 }, (_, i) => from + i));

    // The EU file fills only the ISO code for citizenship; the description column is empty.
    const citizenship = clean(row.Citizenship_CountryIso2Code);
    if (citizenship) builder.addNationalityCode(citizenship);
    else if (clean(row.Citizenship_CountryDescription)) builder.addNationality(clean(row.Citizenship_CountryDescription));

    const idType = ID_TYPES.get(clean(row.Identification_TypeCode));
    const idNumber = clean(row.Identification_Number);
    if (idType && idNumber) builder.addIdentifier(identifier(idType, idNumber));
    for (const lei of leisInText(idNumber)) builder.addIdentifier(identifier('LEI', lei));
  }

  return { entries: [...builders.values()].map((b) => b.build()), publishedAt };
}
