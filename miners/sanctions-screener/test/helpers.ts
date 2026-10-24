import { readFileSync } from 'node:fs';
import { loadEu } from '../src/loaders/eu.ts';
import { loadOfac } from '../src/loaders/ofac.ts';
import { loadUk } from '../src/loaders/uk.ts';
import { loadUn } from '../src/loaders/un.ts';
import type { ListEntry } from '../src/types.ts';

const dir = new URL('./fixtures/', import.meta.url);
export const fixture = (name: string, encoding: BufferEncoding = 'utf8') => readFileSync(new URL(name, dir), encoding);

export function loadAllFixtures(): ListEntry[] {
  return [
    ...loadOfac({ sdn: fixture('ofac_sdn.csv', 'latin1'), alt: fixture('ofac_alt.csv', 'latin1'), comments: fixture('ofac_comments.csv', 'latin1') }),
    ...loadUn(fixture('un.xml')).entries,
    ...loadEu(fixture('eu.csv')).entries,
    ...loadUk(fixture('uk.csv')).entries,
  ];
}
