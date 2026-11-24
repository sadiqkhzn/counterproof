// Counts a company's filings of one form on SEC EDGAR in a period, from the SEC's public submissions API
// (data.sec.gov, no key). The company and form can arrive in separate fields or inside one free-text question
// ("Form 10-Q filings by Tesla, Inc. (CIK 1318605) in calendar 2023"), so every field is parsed the same way.

export type FetchJson = (url: string) => Promise<unknown>;

export class FilingInputError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export type FilingQuery = { cik: number | null; name: string | null; form: string | null; from: string; to: string; period: string };

export type FilingCount = {
  answer: string;
  entity: string;
  company: string;
  cik: string;
  form: string;
  period: string;
  from: string;
  to: string;
  filing_count: number;
  confidence: number;
  filings: string[];
  urls: string[];
  source: string;
  checked_at: string;
};

const SEC_USER_AGENT = process.env.SEC_USER_AGENT ?? 'Counterproof filing counter (counterproof-screener.vercel.app)';
const CACHE_MS = 6 * 60 * 60 * 1000;
const MAX_TEXT = 300;

// Forms people ask about by name. Longest first so "10-K405" or "DEF 14A" win over shorter overlaps.
const FORMS = ['DEF 14A', 'DEFA14A', 'SC 13G', 'SC 13D', '10-KT', '10-QT', '10-K', '10-Q', '8-K', '20-F', '40-F', '6-K', '11-K', 'S-1', 'S-3', 'S-4', 'S-8', 'F-1', 'N-CSR', 'N-PORT', '13F-HR', '424B2', '424B3', '424B4', '424B5', 'ARS', 'SD', '144', '3', '4', '5'];

function clean(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT) : '';
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function parseForm(...texts: string[]): string | null {
  for (const text of texts) {
    if (!text) continue;
    for (const form of FORMS) {
      // Single-digit ownership forms (3, 4, 5) only count when written as "Form 4", never as a stray digit.
      const prefix = form.length === 1 ? 'form\\s+' : '(?:form\\s+)?';
      const re = new RegExp(`(?:^|[^A-Za-z0-9-])${prefix}(${escapeRegExp(form).replace(/ /g, '\\s*')})(\\/A)?(?![A-Za-z0-9-])`, 'i');
      const match = re.exec(text);
      if (match) return `${form}${match[2] ? '/A' : ''}`;
    }
  }
  return null;
}

export function parseCik(...texts: string[]): number | null {
  for (const text of texts) {
    const match = /\bCIK\s*[:#]?\s*0*(\d{1,10})\b/i.exec(text) ?? /^\s*0*(\d{4,10})\s*$/.exec(text);
    if (match) return Number(match[1]);
  }
  return null;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

function addMonths(d: Date, months: number): Date {
  const out = new Date(d);
  out.setUTCMonth(out.getUTCMonth() + months);
  return out;
}

// Returns an inclusive [from, to] date window. Unrecognised text is an error rather than a guess.
export function parsePeriod(text: string, now: Date): { from: string; to: string; label: string } {
  const t = text.toLowerCase();
  let m = /(\d{4}-\d{2}-\d{2})\s*(?:to|through|until|-|–|—|\.\.)\s*(\d{4}-\d{2}-\d{2})/.exec(t);
  if (m) return { from: m[1]!, to: m[2]!, label: `${m[1]} to ${m[2]}` };
  m = /\bq([1-4])\s*(?:of\s+)?(\d{4})\b/.exec(t) ?? /\b(\d{4})\s*q([1-4])\b/.exec(t);
  if (m) {
    const [q, y] = /^\d{4}$/.test(m[1]!) ? [Number(m[2]), Number(m[1])] : [Number(m[1]), Number(m[2])];
    const start = new Date(Date.UTC(y, (q - 1) * 3, 1));
    return { from: iso(start), to: iso(new Date(Date.UTC(y, q * 3, 0))), label: `Q${q} ${y}` };
  }
  m = /\b(last|past|previous|trailing)\s+(\d{1,3})\s+(day|week|month|year)s?\b/.exec(t) ?? /\b(last|past|previous|trailing)\s+(day|week|month|year)\b/.exec(t);
  if (m) {
    const n = m.length === 4 ? Number(m[2]) : 1;
    const unit = (m.length === 4 ? m[3] : m[2])!;
    const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const from = unit === 'day' ? new Date(to.getTime() - (n - 1) * 86_400_000)
      : unit === 'week' ? new Date(to.getTime() - (n * 7 - 1) * 86_400_000)
      : new Date(addMonths(to, -(unit === 'year' ? 12 * n : n)).getTime() + 86_400_000);
    return { from: iso(from), to: iso(to), label: `last ${n} ${unit}${n === 1 ? '' : 's'}` };
  }
  m = /\b(19\d{2}|20\d{2})-(0[1-9]|1[0-2])\b(?!-\d)/.exec(t);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]);
    return { from: `${m[1]}-${m[2]}-01`, to: iso(new Date(Date.UTC(y, mo, 0))), label: `${m[1]}-${m[2]}` };
  }
  m = /\b(19\d{2}|20\d{2})\b/.exec(t);
  if (m) return { from: `${m[1]}-01-01`, to: `${m[1]}-12-31`, label: `calendar ${m[1]}` };
  throw new FilingInputError('BAD_PERIOD', 'period not understood; use a year ("calendar 2023"), a quarter ("Q3 2023"), a month ("2023-07"), a date range ("2023-01-01 to 2023-06-30") or "last 12 months"');
}

// Strips the form, CIK, period and filler words so what is left is the company name.
export function parseName(text: string): string | null {
  let s = text
    .replace(/\(?\bCIK\s*[:#]?\s*\d{1,10}\)?/gi, ' ')
    .replace(/\bhow many\b|\bare on sec edgar\b|\bon sec edgar\b|\bsec edgar\b|\?/gi, ' ')
    .replace(/\b(?:in|during|for|over)\s+(?:calendar\s+|fiscal\s+)?(?:the\s+)?(?:year\s+)?(?:19|20)\d{2}\b.*$/i, ' ')
    .replace(/\b(?:in|during|over)\s+the\s+(?:last|past)\b.*$/i, ' ');
  s = s.replace(/^.*?\b(?:filings?|reports?|forms?)\s+(?:filed\s+)?(?:by|from|of)\s+/i, '');
  const form = parseForm(s);
  if (form) s = s.replace(new RegExp(`(?:form\\s+)?${escapeRegExp(form.replace('/A', '')).replace(/ /g, '\\s*')}(?:\\/A)?`, 'i'), ' ');
  s = s.replace(/^\s*(?:form|filings?|by|of|from)\s+/i, '').replace(/\s+/g, ' ').replace(/^[\s,.;:-]+|[\s,;:-]+$/g, '').trim();
  return s.length >= 2 ? s : null;
}

export function normaliseCompany(name: string): string {
  return name.toLowerCase().replace(/&/g, ' and ').replace(/[.,'’"()]/g, ' ')
    .replace(/\b(inc|incorporated|corp|corporation|co|company|ltd|limited|plc|llc|lp|sa|nv|ag|holdings?|group|the|class [a-z])\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

export function parseFilingQuery(raw: Record<string, unknown>, now: Date): FilingQuery {
  const entity = clean(raw.entity ?? raw.company ?? raw.name);
  const query = clean(raw.query ?? raw.question ?? raw.q);
  const formField = clean(raw.form);
  const periodField = clean(raw.period);
  if (!entity && !query) throw new FilingInputError('MISSING_ENTITY', 'give entity (a company name, ticker or CIK) or query (the full question)');
  const form = parseForm(formField, entity, query);
  const cik = parseCik(clean(raw.cik), entity, query);
  const name = cik === null ? parseName(entity || query) : null;
  // Period: the period field, else the entity or question text (which may carry "in calendar 2023").
  let window: { from: string; to: string; label: string };
  try {
    window = parsePeriod(periodField || query || entity, now);
  } catch (error) {
    if (periodField || !(error instanceof FilingInputError)) {
      try { window = parsePeriod(`${periodField} ${query} ${entity}`, now); } catch { throw error; }
    } else {
      window = parsePeriod('last 12 months', now);
    }
  }
  if (window.from > window.to) throw new FilingInputError('BAD_PERIOD', 'the period starts after it ends');
  if (cik === null && !name) throw new FilingInputError('MISSING_ENTITY', 'could not find a company name or CIK in the request');
  return { cik, name, form, from: window.from, to: window.to, period: window.label };
}

type Submissions = {
  cik?: string;
  name?: string;
  filings?: { recent?: Columns; files?: { name: string; filingFrom?: string; filingTo?: string }[] };
};
type Columns = { form?: string[]; filingDate?: string[]; accessionNumber?: string[]; primaryDocument?: string[]; reportDate?: string[]; primaryDocDescription?: string[] };

export class FilingCounter {
  private readonly cache = new Map<string, { at: number; value: unknown }>();
  private tickers: Promise<Map<string, number>> | null = null;

  private readonly fetchJson: FetchJson;
  private readonly now: () => Date;

  constructor(fetchJson: FetchJson = defaultFetchJson, now: () => Date = () => new Date()) {
    this.fetchJson = fetchJson;
    this.now = now;
  }

  private async cached(url: string): Promise<unknown> {
    const hit = this.cache.get(url);
    if (hit && this.now().getTime() - hit.at < CACHE_MS) return hit.value;
    const value = await this.fetchJson(url);
    if (this.cache.size > 500) this.cache.clear();
    this.cache.set(url, { at: this.now().getTime(), value });
    return value;
  }

  async resolveCik(name: string): Promise<number> {
    if (!this.tickers) {
      this.tickers = (async () => {
        const data = (await this.fetchJson('https://www.sec.gov/files/company_tickers.json')) as Record<string, { cik_str: number; ticker: string; title: string }>;
        const map = new Map<string, number>();
        for (const row of Object.values(data)) {
          map.set(`t:${row.ticker.toLowerCase()}`, row.cik_str);
          const key = `n:${normaliseCompany(row.title)}`;
          if (!map.has(key)) map.set(key, row.cik_str);
        }
        return map;
      })().catch((error) => { this.tickers = null; throw error; });
    }
    const map = await this.tickers;
    const byName = map.get(`n:${normaliseCompany(name)}`);
    if (byName !== undefined) return byName;
    const byTicker = /^[A-Za-z.\-]{1,6}$/.test(name) ? map.get(`t:${name.toLowerCase()}`) : undefined;
    if (byTicker !== undefined) return byTicker;
    throw new FilingInputError('UNKNOWN_COMPANY', `no SEC registrant matches "${name}"; give its CIK`);
  }

  async count(raw: Record<string, unknown>): Promise<FilingCount> {
    const q = parseFilingQuery(raw, this.now());
    const cik = q.cik ?? (await this.resolveCik(q.name!));
    const pad = String(cik).padStart(10, '0');
    const sub = (await this.cached(`https://data.sec.gov/submissions/CIK${pad}.json`)) as Submissions;
    const pages: Columns[] = [sub.filings?.recent ?? {}];
    for (const file of sub.filings?.files ?? []) {
      // Older filings live in extra files; fetch only those overlapping the window.
      if (file.filingTo && file.filingTo < q.from) continue;
      if (file.filingFrom && file.filingFrom > q.to) continue;
      pages.push((await this.cached(`https://data.sec.gov/submissions/${file.name}`)) as Columns);
    }
    const company = sub.name ?? q.name ?? `CIK ${cik}`;
    const rows = new Map<string, { date: string; form: string; title: string; url: string }>();
    for (const page of pages) {
      const forms = page.form ?? [];
      for (let i = 0; i < forms.length; i++) {
        const form = forms[i]!;
        const date = page.filingDate?.[i] ?? '';
        if (date < q.from || date > q.to) continue;
        if (q.form && form.toUpperCase() !== q.form.toUpperCase()) continue;
        const accession = page.accessionNumber?.[i] ?? `${date}-${i}`;
        const doc = page.primaryDocument?.[i];
        const url = doc ? `https://www.sec.gov/Archives/edgar/data/${cik}/${accession.replace(/-/g, '')}/${doc}` : `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${pad}&type=${encodeURIComponent(form)}`;
        const report = page.reportDate?.[i];
        rows.set(accession, { date, form, url, title: `${company} ${form} filed ${date}${report ? ` (period ending ${report})` : ''}` });
      }
    }
    const sorted = [...rows.values()].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const formLabel = q.form ? q.form : 'total';
    const answer = `${company} filed ${sorted.length} ${formLabel} ${sorted.length === 1 ? 'filing' : 'filings'} in ${q.period}, per SEC EDGAR.`;
    return {
      answer,
      entity: clean(raw.entity ?? raw.company ?? raw.name) || company,
      company,
      cik: String(cik),
      form: q.form ?? 'any',
      period: q.period,
      from: q.from,
      to: q.to,
      filing_count: sorted.length,
      // An exact count read live from the authoritative SEC EDGAR submissions API. The scored signal for this
      // deterministic intent needs a confidence alongside the count, as the ranked filing miners provide.
      confidence: 0.9,
      filings: sorted.map((r) => r.title),
      urls: sorted.map((r) => r.url),
      source: 'SEC EDGAR submissions API (data.sec.gov)',
      checked_at: this.now().toISOString(),
    };
  }
}

async function defaultFetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { 'User-Agent': SEC_USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (response.status === 404) throw new FilingInputError('UNKNOWN_COMPANY', 'SEC has no registrant with that CIK');
  if (!response.ok) throw new Error(`SEC returned HTTP ${response.status}`);
  return response.json();
}
