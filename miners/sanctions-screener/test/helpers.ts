import { readFileSync } from 'node:fs';
import { loadEu } from '../src/loaders/eu.ts';
import { loadOfac } from '../src/loaders/ofac.ts';
import { loadUk } from '../src/loaders/uk.ts';
import { loadUn } from '../src/loaders/un.ts';
import type { ListEntry } from '../src/types.ts';

const dir = new URL('./fixtures/', import.meta.url);
export const fixture = (name: string, encoding: BufferEncoding = 'utf8') => readFileSync(new URL(name, dir), encoding);

// Rows cut from OFAC's consolidated non-SDN files (5 Nov 2026): Huawei and Hikvision (CMIC-EO13959), Novatek (UKRAINE-EO13662).
export const ofacNonSdnFiles = () => ({ sdn: fixture('ofac_cons_prim.csv', 'latin1'), alt: fixture('ofac_cons_alt.csv', 'latin1'), comments: fixture('ofac_cons_comments.csv', 'latin1') });

export function loadAllFixtures(): ListEntry[] {
  return [
    ...loadOfac({ sdn: fixture('ofac_sdn.csv', 'latin1'), alt: fixture('ofac_alt.csv', 'latin1'), comments: fixture('ofac_comments.csv', 'latin1') }),
    ...loadOfac(ofacNonSdnFiles(), { nonSdn: true }),
    ...loadUn(fixture('un.xml')).entries,
    ...loadEu(fixture('eu.csv')).entries,
    ...loadUk(fixture('uk.csv')).entries,
  ];
}
