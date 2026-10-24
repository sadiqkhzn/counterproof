// Client for the GLEIF LEI API (https://api.gleif.org, CC0 data, no key). Level 1 data says who a company is;
// level 2 says who consolidates it, or why no parent is reported.

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export type LeiRecord = {
  lei: string;
  legalName: string;
  // English and other alternative names, transliterations and previous names: the lists use Latin script.
  otherNames: { name: string; type: string }[];
  jurisdiction: string | null;
  country: string | null;
  entityStatus: string;
  registrationStatus: string;
};

export type ParentLink =
  | { kind: 'parent'; record: LeiRecord }
  // GLEIF reasons: NO_KNOWN_PERSON, NATURAL_PERSONS, NON_CONSOLIDATING, NON_PUBLIC, NO_LEI, BINDING_LEGAL_COMMITMENTS...
  | { kind: 'exception'; reason: string }
  | { kind: 'unreported' };

export type ParentLevel = 'direct' | 'ultimate';

export class GleifError extends Error {}

const DEFAULT_BASE = 'https://api.gleif.org/api/v1';
const TIMEOUT_MS = 15_000;

type RecordJson = {
  id: string;
  attributes: {
    entity: {
      legalName: { name: string };
      otherNames?: { name: string; type: string }[];
      transliteratedOtherNames?: { name: string; type: string }[];
      jurisdiction?: string | null;
      legalAddress?: { country?: string | null };
      status: string;
    };
    registration: { status: string };
  };
};

export function toLeiRecord(json: RecordJson): LeiRecord {
  const entity = json.attributes.entity;
  return {
    lei: json.id,
    legalName: entity.legalName.name,
    otherNames: [...(entity.otherNames ?? []), ...(entity.transliteratedOtherNames ?? [])].map(({ name, type }) => ({ name, type })),
    jurisdiction: entity.jurisdiction ?? null,
    country: entity.legalAddress?.country ?? null,
    entityStatus: entity.status,
    registrationStatus: json.attributes.registration.status,
  };
}

export class GleifClient {
  private readonly fetchFn: FetchFn;
  private readonly base: string;

  constructor(options: { fetchFn?: FetchFn; baseUrl?: string } = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.base = options.baseUrl ?? DEFAULT_BASE;
  }

  // Returns the parsed body, or null for 404 (GLEIF's answer for "no such record or relationship").
  private async get<T>(path: string): Promise<T | null> {
    const url = `${this.base}${path}`;
    let response: Response;
    try {
      response = await this.fetchFn(url, { headers: { Accept: 'application/vnd.api+json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      throw new GleifError(`GLEIF unreachable: ${(error as Error).message}`);
    }
    if (response.status === 404) return null;
    if (!response.ok) throw new GleifError(`GLEIF ${path}: HTTP ${response.status}`);
    return (await response.json()) as T;
  }

  async record(lei: string): Promise<LeiRecord | null> {
    const body = await this.get<{ data: RecordJson }>(`/lei-records/${encodeURIComponent(lei)}`);
    return body ? toLeiRecord(body.data) : null;
  }

  // Matches legal and other names (so "Sberbank of Russia" finds the Cyrillic-named record). GLEIF's ranking puts
  // branches and funds first, so callers should rank the candidates themselves.
  async search(name: string, limit = 20): Promise<LeiRecord[]> {
    const query = `filter[entity.names]=${encodeURIComponent(name)}&page[size]=${limit}`;
    const body = await this.get<{ data: RecordJson[] }>(`/lei-records?${query}`);
    return (body?.data ?? []).map(toLeiRecord);
  }

  async parent(lei: string, level: ParentLevel): Promise<ParentLink> {
    const id = encodeURIComponent(lei);
    const parent = await this.get<{ data: RecordJson }>(`/lei-records/${id}/${level}-parent`);
    if (parent) return { kind: 'parent', record: toLeiRecord(parent.data) };
    const exception = await this.get<{ data: { attributes: { reason: string } } }>(`/lei-records/${id}/${level}-parent-reporting-exception`);
    return exception ? { kind: 'exception', reason: exception.data.attributes.reason } : { kind: 'unreported' };
  }
}
