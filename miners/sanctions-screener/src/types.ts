export type Regime = 'US' | 'UN' | 'EU' | 'UK';

export const REGIMES: readonly Regime[] = ['US', 'UN', 'EU', 'UK'];

export type SubjectType = 'individual' | 'entity' | 'vessel' | 'aircraft';

export type NameStrength = 'primary' | 'strong' | 'weak';

export type IdentifierType = 'IMO' | 'CRYPTO' | 'LEI' | 'PASSPORT' | 'NATIONAL_ID' | 'REGISTRATION';

export type Identifier = { type: IdentifierType; value: string; label?: string };

export type ListEntry = {
  key: string;
  regime: Regime;
  sourceId: string;
  subjectType: SubjectType;
  names: { value: string; strength: NameStrength }[];
  birthYears: number[];
  birthDates: string[];
  nationalities: string[];
  programmes: string[];
  listedOn: string | null;
  identifiers: Identifier[];
  notice: string | null;
  // On a list of restrictions short of a full asset freeze (OFAC's non-SDN lists): a match is REVIEW, never BLOCK.
  restrictedOnly?: boolean;
};

export type ListSnapshot = {
  regime: Regime;
  publishedAt: string | null;
  fetchedAt: string;
  sha256: string;
  sourceUrls: string[];
  entries: ListEntry[];
};
