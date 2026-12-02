// Australian company resolution from the ASIC Company Register (data.gov.au, keyless, CC-BY).
//
// GLEIF and the knowledge graph miss most Australian private/public companies (a small ASX explorer rarely has an
// LEI or a Wikidata item), so a query like "Jubilee Metals Limited" came back unresolved — and an app that then
// screens the name alone can imply a "clear" entity that was never actually resolved. This resolver fills that gap
// with the authoritative national register: the ACN, ABN, registration status and date for a real AU company.
//
// It is deliberately STRICT: it returns a company only on an exact normalised-name match (optionally ignoring the
// trailing legal form), and only when the register status is REGD. A wrong-country same-name match is worse than
// no match for a payment decision, so anything less than an exact AU-register hit returns null.

import type { FetchJson } from './enrich.ts';

// ASIC "Company Dataset — Current" on data.gov.au (datastore-active; queryable without a key).
const RESOURCE_ID = '5c3914e6-413e-4a2c-b890-bf8efe3eabf2';
const CKAN = 'https://data.gov.au/data/api/3/action/datastore_search';

export type AsicCompany = {
  legal_name: string;
  acn: string | null;
  abn: string | null;
  status: string;          // register status, normalised to ACTIVE / DEREGISTERED / <raw>
  status_raw: string;      // ASIC's own code, e.g. REGD
  registration_date: string | null;
  jurisdiction: 'AU';
  registry: 'ASIC (data.gov.au)';
};

function norm(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

const AU_FORMS = ['proprietary limited', 'pty limited', 'pty ltd', 'pty. ltd.', 'limited', 'ltd', 'ltd.', 'pty', 'pty.'];

// Non-Australian legal forms. A query carrying one of these names a foreign company (Siemens AG, Acme GmbH,
// Foo S.A.), so it must NOT be resolved against the Australian register — otherwise a struck-off AU shell that
// happens to share the name ("SIEMENS AG PTY LTD") is substituted, which is exactly the wrong-country match a
// payment decision must never make.
const FOREIGN_FORMS = new Set(['ag', 'gmbh', 'sa', 'nv', 'bv', 'plc', 'inc', 'llc', 'llp', 'spa', 'ab', 'oy', 'oyj', 'as', 'sas', 'sarl', 'kg', 'kgaa', 'srl', 'aps', 'gesmbh', 'co', 'corp', 'corporation', 'se', 'oao', 'pao', 'ojsc', 'pjsc']);
function hasForeignForm(name: string): boolean {
  const toks = norm(name).split(' ');
  const last = toks[toks.length - 1] ?? '';
  const last2 = toks.slice(-2).join(' ');
  return FOREIGN_FORMS.has(last) || last2 === 'co kg' || last2 === 'co ltd';
}

// A name with its trailing Australian legal form removed, for a form-insensitive exact comparison.
function stripAuForm(n: string): string {
  let s = norm(n);
  for (const f of AU_FORMS) { if (s.endsWith(' ' + f)) { s = s.slice(0, -(f.length + 1)).trim(); break; } }
  return s;
}

function mapStatus(raw: string): string {
  const r = (raw || '').toUpperCase();
  if (r === 'REGD' || r === 'REGISTERED') return 'ACTIVE';
  if (r.startsWith('DEREG') || r === 'DRGD') return 'DEREGISTERED';
  return r || 'UNKNOWN';
}

export class AsicResolver {
  private readonly fetchJson: FetchJson;
  constructor(fetchJson: FetchJson) { this.fetchJson = fetchJson; }

  // Resolve an Australian company by name. Returns the authoritative register record only on an exact
  // (form-insensitive) name match with an active (REGD) status, else null.
  async lookup(name: string): Promise<AsicCompany | null> {
    const wanted = norm(name);
    const wantedBare = stripAuForm(name);
    if (!wanted) return null;
    // A foreign-legal-form name is not an Australian company — do not risk a wrong-country namesake.
    if (hasForeignForm(name)) return null;
    const url = `${CKAN}?resource_id=${RESOURCE_ID}&q=${encodeURIComponent(name)}&limit=20`;
    let records: Record<string, any>[];
    try {
      const d = (await this.fetchJson(url)) as { result?: { records?: Record<string, any>[] } };
      records = d?.result?.records ?? [];
    } catch {
      return null;
    }
    if (records.length === 0) return null;

    // Rank: exact full-name match first, then exact bare-name (form-insensitive), preferring REGD and the
    // closest legal-form. Never return a mere substring/fuzzy hit.
    let best: { rec: Record<string, any>; score: number } | null = null;
    for (const r of records) {
      const cname = String(r['Company Name'] ?? r['Current Name'] ?? '');
      if (!cname) continue;
      const cn = norm(cname);
      const cnBare = stripAuForm(cname);
      let score = 0;
      if (cn === wanted) score = 3;
      else if (wantedBare && cnBare === wantedBare) score = 2;
      else continue; // not an exact match — skip (strict)
      const statusRaw = String(r['Status'] ?? '');
      if (mapStatus(statusRaw) === 'ACTIVE') score += 1;
      // Prefer a company that carries the same legal form the query used.
      if (norm(cname).endsWith('limited') && wanted.endsWith('limited')) score += 0.5;
      if (!best || score > best.score) best = { rec: r, score };
    }
    if (!best) return null;

    const r = best.rec;
    const statusRaw = String(r['Status'] ?? '');
    // Only resolve a company that is currently ACTIVE on the register. A struck-off / deregistered exact
    // namesake is not a confident identity for a payment decision, so it is not substituted — the caller
    // gets "not resolved" and reviews, rather than a false active identity.
    if (mapStatus(statusRaw) !== 'ACTIVE') return null;
    const acn = (String(r['ACN'] ?? '').replace(/\s+/g, '') || null);
    const abnRaw = String(r['ABN'] ?? '').replace(/\s+/g, '');
    return {
      legal_name: String(r['Company Name'] ?? r['Current Name'] ?? name),
      acn,
      abn: abnRaw || (acn ? null : null),
      status: mapStatus(statusRaw),
      status_raw: statusRaw.toUpperCase() || 'UNKNOWN',
      registration_date: (String(r['Date of Registration'] ?? '') || null),
      jurisdiction: 'AU',
      registry: 'ASIC (data.gov.au)',
    };
  }
}
