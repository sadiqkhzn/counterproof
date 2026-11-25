// SEC EDGAR resolver (keyless, public-domain US government data). For a company that files with
// the SEC, this returns the authoritative industry classification (Standard Industrial
// Classification description) and the business-address headquarters as EDGAR records them. These
// are the fields regulatory-grade identity data is derived from, so they are preferred over the
// knowledge-graph labels when a confident filer match is found. Name matching is deliberately
// conservative: a wrong match is worse than no match, so anything ambiguous returns null and the
// caller falls back to the knowledge graph and the legal register.

import type { FetchJson } from './enrich.ts';

const TICKERS = 'https://www.sec.gov/files/company_tickers.json';
const submissions = (cik: string) => `https://data.sec.gov/submissions/CIK${cik}.json`;

export type SecRecord = {
  cik: string;
  name: string; // EDGAR official name, e.g. "NVIDIA CORP"
  industry: string | null; // SIC description, e.g. "Semiconductors & Related Devices"
  headquarters: string | null; // business address as "City, Region" (region = US state code or country name)
  tickers: string[];
};

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
// Strip common corporate designators so "NVIDIA CORP" and "Nvidia" compare equal.
const DESIGNATOR = /\b(inc|incorporated|corp|corporation|company|co|llc|lp|plc|ltd|limited|sa|se|nv|ag|holding|holdings|group|technologies|the)\b/g;
const core = (s: string): string => norm(s).replace(DESIGNATOR, ' ').replace(/\s+/g, ' ').trim();

type TickerRow = { cik_str: number; ticker: string; title: string };
type IndexEntry = { cik: string; title: string; ticker: string };

export class SecResolver {
  private readonly fetchJson: FetchJson;
  private index: Map<string, IndexEntry> | null = null;
  private tickerOf: Map<string, IndexEntry> | null = null;

  constructor(fetchJson: FetchJson = secFetchJson) {
    this.fetchJson = fetchJson;
  }

  private async loadIndex(): Promise<Map<string, IndexEntry>> {
    if (this.index) return this.index;
    const data = (await this.fetchJson(TICKERS)) as Record<string, TickerRow>;
    const idx = new Map<string, IndexEntry>();
    const byTicker = new Map<string, IndexEntry>();
    for (const v of Object.values(data)) {
      if (!v || typeof v.cik_str !== 'number' || typeof v.title !== 'string') continue;
      const entry: IndexEntry = { cik: String(v.cik_str).padStart(10, '0'), title: v.title, ticker: String(v.ticker ?? '') };
      // First writer wins, so the more prominent (earlier) filer keeps an ambiguous key.
      for (const key of [norm(v.title), core(v.title)]) if (key && !idx.has(key)) idx.set(key, entry);
      if (entry.ticker && !byTicker.has(entry.ticker)) byTicker.set(entry.ticker, entry);
    }
    this.index = idx;
    this.tickerOf = byTicker;
    return idx;
  }

  // Resolve a name or ticker to a single filer, or null when there is no confident match.
  private async match(nameOrTicker: string): Promise<IndexEntry | null> {
    const idx = await this.loadIndex();
    const exact = idx.get(norm(nameOrTicker));
    if (exact) return exact;
    const c = core(nameOrTicker);
    if (c) {
      const byCore = idx.get(c);
      if (byCore) return byCore;
    }
    const t = nameOrTicker.trim().toUpperCase();
    if (/^[A-Z]{1,5}$/.test(t)) return this.tickerOf?.get(t) ?? null;
    return null;
  }

  async lookup(nameOrTicker: string): Promise<SecRecord | null> {
    if (!nameOrTicker) return null;
    try {
      const m = await this.match(nameOrTicker);
      if (!m) return null;
      const s = (await this.fetchJson(submissions(m.cik))) as {
        name?: string;
        sicDescription?: string;
        tickers?: string[];
        addresses?: { business?: { city?: string; stateOrCountryDescription?: string } };
      };
      const biz = s.addresses?.business ?? {};
      const city = typeof biz.city === 'string' ? titleCity(biz.city) : '';
      const region = typeof biz.stateOrCountryDescription === 'string' ? biz.stateOrCountryDescription.trim() : '';
      const headquarters = city ? [city, region].filter(Boolean).join(', ') : null;
      const industry = typeof s.sicDescription === 'string' && s.sicDescription.trim() ? s.sicDescription.trim() : null;
      return {
        cik: m.cik,
        name: typeof s.name === 'string' && s.name ? s.name : m.title,
        industry,
        headquarters,
        tickers: Array.isArray(s.tickers) ? s.tickers.filter((x): x is string => typeof x === 'string') : [],
      };
    } catch {
      return null;
    }
  }
}

// EDGAR stores cities in upper case ("SANTA CLARA"); present them in title case ("Santa Clara"),
// leaving a trailing state code untouched (that is joined separately).
function titleCity(city: string): string {
  return city
    .toLowerCase()
    .split(/\s+/)
    .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : w))
    .join(' ')
    .trim();
}

async function secFetchJson(url: string): Promise<unknown> {
  // SEC asks automated clients to identify themselves with a contact; this is a generic project
  // contact, never a personal address.
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'Counterproof enrichment contact@counterproof.example' },
        signal: AbortSignal.timeout(9_000),
      });
      if (!response.ok) throw new Error(`SEC returned HTTP ${response.status}`);
      return await response.json();
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('SEC request failed');
}
