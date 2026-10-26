import { XMLParser } from 'fast-xml-parser';
import type { ListEntry, NameStrength } from '../types.ts';
import { aroundYears, EntryBuilder, identifier } from './common.ts';

type Node = Record<string, unknown>;

const ARRAYS = new Set([
  'INDIVIDUAL', 'ENTITY', 'INDIVIDUAL_ALIAS', 'ENTITY_ALIAS', 'INDIVIDUAL_DATE_OF_BIRTH',
  'INDIVIDUAL_DOCUMENT', 'VALUE',
]);

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => ARRAYS.has(name),
});

function text(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
  if (typeof value === 'object' && '#text' in (value as Node)) return String((value as Node)['#text']).trim();
  return '';
}

function list(value: unknown): Node[] {
  return Array.isArray(value) ? (value as Node[]) : [];
}

function aliasStrength(quality: string): NameStrength {
  return quality.toLowerCase() === 'low' ? 'weak' : 'strong';
}

function fullName(node: Node): string {
  return ['FIRST_NAME', 'SECOND_NAME', 'THIRD_NAME', 'FOURTH_NAME'].map((k) => text(node[k])).filter(Boolean).join(' ');
}

function baseBuilder(node: Node, subjectType: 'individual' | 'entity'): EntryBuilder | null {
  const ref = text(node.REFERENCE_NUMBER) || text(node.DATAID);
  const name = fullName(node);
  if (!ref || !name) return null;
  const builder = new EntryBuilder({ key: `UN:${ref}`, regime: 'UN', sourceId: ref, subjectType });
  builder.addName(name, 'primary');
  builder.addProgramme(text(node.UN_LIST_TYPE));
  builder.listedOn = text(node.LISTED_ON) || null;
  builder.notice = `https://main.un.org/securitycouncil/en/content/un-sc-consolidated-list#${encodeURIComponent(ref)}`;
  return builder;
}

export function loadUn(xml: string): { entries: ListEntry[]; publishedAt: string | null } {
  const doc = parser.parse(xml) as Node;
  const root = (doc.CONSOLIDATED_LIST ?? {}) as Node;
  const entries: ListEntry[] = [];

  for (const person of list((root.INDIVIDUALS as Node | undefined)?.INDIVIDUAL)) {
    const builder = baseBuilder(person, 'individual');
    if (!builder) continue;
    for (const alias of list(person.INDIVIDUAL_ALIAS)) {
      builder.addName(text(alias.ALIAS_NAME), aliasStrength(text(alias.QUALITY)));
    }
    for (const dob of list(person.INDIVIDUAL_DATE_OF_BIRTH)) {
      const date = text(dob.DATE);
      const year = Number(text(dob.YEAR));
      if (text(dob.TYPE_OF_DATE).toUpperCase() === 'APPROXIMATELY') {
        const approx = year || Number(date.slice(0, 4));
        if (approx) builder.addYears(aroundYears([approx]));
        continue;
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(date)) builder.addDate(date);
      if (year) builder.addYears([year]);
      const from = Number(text(dob.FROM_YEAR));
      const to = Number(text(dob.TO_YEAR));
      if (from && to && to >= from && to - from <= 10) {
        builder.addYears(Array.from({ length: to - from + 1 }, (_, i) => from + i));
      }
    }
    for (const value of list((person.NATIONALITY as Node | undefined)?.VALUE)) builder.addNationality(text(value));
    for (const doc of list(person.INDIVIDUAL_DOCUMENT)) {
      const type = text(doc.TYPE_OF_DOCUMENT).toLowerCase();
      const number = text(doc.NUMBER);
      if (!number) continue;
      builder.addIdentifier(identifier(type.includes('passport') ? 'PASSPORT' : 'NATIONAL_ID', number));
    }
    entries.push(builder.build());
  }

  for (const entity of list((root.ENTITIES as Node | undefined)?.ENTITY)) {
    const builder = baseBuilder(entity, 'entity');
    if (!builder) continue;
    for (const alias of list(entity.ENTITY_ALIAS)) {
      builder.addName(text(alias.ALIAS_NAME), aliasStrength(text(alias.QUALITY)));
    }
    entries.push(builder.build());
  }

  const generated = text(root['@_dateGenerated']);
  return { entries, publishedAt: generated || null };
}
