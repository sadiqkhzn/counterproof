// Business-identity enrichment for B2B_IDENTITY_ENRICHMENT_GENERAL.
// Resolves the real company from the open knowledge graph first (canonical name, website, industry,
// headquarters and reported headcount), then attaches the registered legal identity (legal name, LEI,
// jurisdiction, status, legal form) from the Global LEI Index. Both sources are keyless and openly
// licensed. A legal name, a 20-character LEI, a stock ticker or a whole question are all accepted, and
// an answer is only reported when a confident company match is found.

import { SecResolver } from './sec.ts';
import { AsicResolver, type AsicCompany } from './asic.ts';

export type FetchJson = (url: string) => Promise<unknown>;

export class EnrichInputError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export type Enrichment = {
  query: string;
  company: string | null;
  legal_name: string | null;
  lei: string | null;
  acn: string | null;   // Australian Company Number (ASIC register)
  abn: string | null;   // Australian Business Number
  domain: string | null;
  industry: string | null;
  headquarters: string | null;
  jurisdiction: string | null;
  status: string | null;
  legal_form: string | null;
  employee_count: number | null;
  employee_count_asof: string | null;
  found: boolean;
  confidence: number;
  source: string;
  summary: string;
  answer: string;
};

const WD = 'https://www.wikidata.org/w/api.php';
const GLEIF = 'https://api.gleif.org/api/v1/lei-records';
const LEI_RE = /\b[0-9A-Z]{18}[0-9]{2}\b/;
// Wikidata "instance of" (P31) values that mark an item as a company/organisation. Combined with the
// presence of an official website (P856), this identifies the real company among the search hits far
// more reliably than matching words in a free-text description.
const COMPANY_TYPES = new Set([
  'Q4830453', // business
  'Q6881511', // enterprise
  'Q783794', // company
  'Q891723', // public company
  'Q1589009', // privately held company
  'Q18388277', // technology company
  'Q43229', // organization
  'Q161726', // multinational corporation
  'Q134161', // joint-stock company
]);

function clean(v: unknown): string {
  return typeof v !== 'string' ? '' : v.replace(/\s+/g, ' ').trim().slice(0, 160);
}

function nameFromQuestion(q: string): string {
  let s = q.trim();
  s = s.replace(/^[^A-Za-z0-9]*(please\s+)?/i, '');
  s = s.replace(/^(enrich|look\s*up|resolve|identify|who\s+is|tell\s+me\s+about|what\s+is|find|get)\b/i, '');
  s = s.replace(/\b(the\s+)?(business|company|corporate|legal)?\s*(identity|entity|profile|details?|information|record)\s+(of|for)\b/i, '');
  s = s.replace(/[?.]+\s*$/, '').trim();
  return s || q.trim();
}

const CORP_SUFFIX = new Set(['inc', 'inc.', 'incorporated', 'ltd', 'ltd.', 'limited', 'llc', 'corp', 'corp.', 'corporation', 'co', 'co.', 'company', 'plc', 'pty', 'pty.', 'gmbh', 'sa', 'ag', 'nv', 'bv', 'llp', 'lp', 'trust', 'foundation', 'partners', 'group', 'holdings']);

// Drop trailing corporate-form words from a name so a query like "Siemens AG" or "Citigroup Inc."
// also searches on the bare name a knowledge-graph label usually uses ("Siemens", "Citigroup").
function stripCorpSuffix(name: string): string {
  const parts = name.trim().split(/\s+/);
  while (parts.length > 1 && CORP_SUFFIX.has((parts[parts.length - 1] ?? '').toLowerCase().replace(/[.,]+$/, ''))) {
    parts.pop();
  }
  return parts.join(' ') || name.trim();
}

// A "Surname, Given" input whose second part is not a corporate suffix names an individual, not a
// registered company. Individuals must not be resolved or screened as entities (they false-match a
// company or charity that happens to share the surname).
function looksIndividual(s: string): boolean {
  const m = s.match(/^([\p{L}][\p{L}'’.-]+),\s+(\p{L}.*)$/u);
  if (!m) return false;
  const after = ((m[2] ?? '').trim().toLowerCase().split(/\s+/)[0] ?? '').replace(/[.,]/g, '');
  return !CORP_SUFFIX.has(after);
}

const NAME_STOP = new Set(['limited', 'ltd', 'inc', 'incorporated', 'corp', 'corporation', 'company', 'co', 'plc', 'pty', 'llc', 'llp', 'group', 'holdings', 'the', 'and', 'of', 'for', 'trust', 'foundation', 'gold', 'mining', 'mines', 'minerals', 'resources']);

// Significant words of a name: at least three characters and not a generic corporate suffix or sector
// word. Used to measure whether a resolved entity actually corresponds to the query.
function sigTokens(s: string): string[] {
  return s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').split(/\s+/).filter((w) => w.length >= 3 && !NAME_STOP.has(w));
}

// Fraction of the query's significant words that appear in the candidate name (0..1).
function nameCoverage(query: string, candidate: string): number {
  const q = sigTokens(query);
  if (q.length === 0) return 0;
  const c = new Set(sigTokens(candidate));
  let hit = 0;
  for (const t of q) if (c.has(t)) hit++;
  return hit / q.length;
}

// Normalise a name for exact comparison: lowercase, strip diacritics and punctuation, collapse spaces.
function normName(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

// Country part of a GLEIF jurisdiction code ("US-DE" -> "US", "DE" -> "DE").
function jurisCountry(j: unknown): string | null {
  return typeof j === 'string' && j ? (j.split('-')[0] ?? '').toUpperCase() || null : null;
}

// Every name a GLEIF entity is known by: the registered legal name plus any other or transliterated
// names. For a company registered under a non-Latin legal name (e.g. a Chinese entity whose legalName
// is "杭州海康威视数字技术股份有限公司"), the English name the query uses lives in otherNames as an
// ALTERNATIVE_LANGUAGE_LEGAL_NAME, so matching only legalName would never resolve it.
function entityNames(e: Record<string, any> | undefined): string[] {
  if (!e) return [];
  const out: string[] = [];
  const ln = e?.legalName?.name;
  if (typeof ln === 'string' && ln) out.push(ln);
  for (const arr of [e?.otherNames, e?.transliteratedOtherNames]) {
    if (Array.isArray(arr)) for (const n of arr) { const v = n?.name; if (typeof v === 'string' && v) out.push(v); }
  }
  return out;
}

// Score a GLEIF candidate against the query name(s) and, when known, the company's country.
// A name that merely contains the query but adds its own significant words (CITIGROUP CONGO for
// "Citigroup") is a different entity and is penalised; a jurisdiction in the wrong country is demoted
// hard. This is what stops the first fuzzy hit from being returned as the registered identity.
function scoreGleif(attrs: Record<string, any>, targets: string[], country: string | null): number {
  const e = attrs?.entity ?? {};
  const names = entityNames(e);
  if (names.length === 0) return -1;
  let best = 0;
  // Match the query against every name the entity carries (legal, other and transliterated) and keep
  // the strongest, so an English query resolves a company whose legalName is in another script via its
  // alternative-language name, while the extra-words penalty still rejects a different same-root entity.
  for (const name of names) {
    const nn = normName(name);
    const cTok = sigTokens(name);
    const cSet = new Set(cTok);
    for (const t of targets) {
      const tn = normName(t);
      if (!tn) continue;
      const tTok = sigTokens(t);
      let s: number;
      if (nn === tn) s = 1;
      else if (tTok.length === 0) s = 0;
      else {
        let hit = 0;
        for (const w of tTok) if (cSet.has(w)) hit++;
        const coverage = hit / tTok.length; // how much of the query the candidate contains
        const extra = cTok.filter((w) => !tTok.includes(w)).length; // candidate's surplus words = other entity
        s = coverage - 0.5 * extra;
      }
      if (s > best) best = s;
    }
  }
  const cc = jurisCountry(e?.jurisdiction);
  if (country) {
    if (cc === country) best += 0.5;
    else if (cc) best -= 0.6;
  }
  if (e?.status === 'ACTIVE') best += 0.1;
  if (e?.category && e.category !== 'GENERAL') best -= 0.3; // demote FUND / BRANCH / etc.
  return best;
}

// Map a Wikidata country item id to its ISO 3166-1 alpha-2 code via the item's P297 claim.
function alpha2FromCountryItem(ent: WdEntity | undefined): string | null {
  const code = ent?.claims?.P297?.map((c) => c?.mainsnak?.datavalue?.value).find((v) => typeof v === 'string');
  return typeof code === 'string' ? code.toUpperCase() : null;
}

function notFound(query: string, reason: string): Enrichment {
  const msg = `No registered company was resolved for "${query}". ${reason}.`;
  return {
    query, company: null, legal_name: null, lei: null, acn: null, abn: null, domain: null, industry: null, headquarters: null,
    jurisdiction: null, status: null, legal_form: null, employee_count: null, employee_count_asof: null,
    found: false, confidence: 0.4, source: reason, summary: msg, answer: msg,
  };
}

// Reduce an official-website URL to a bare registrable host (drops scheme, www and any path/locale).
function toDomain(url: string): string | null {
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    return h || null;
  } catch {
    return null;
  }
}

type WdEntity = { labels?: Record<string, { value: string }>; claims?: Record<string, any[]> };

export class Enricher {
  private readonly fetchJson: FetchJson;
  private readonly sec: SecResolver;
  private readonly asic: AsicResolver;
  constructor(fetchJson: FetchJson = defaultFetchJson, sec: SecResolver = new SecResolver(), asic?: AsicResolver) {
    this.fetchJson = fetchJson;
    this.sec = sec;
    this.asic = asic ?? new AsicResolver(fetchJson);
  }

  // Resolve a name to the real company item: search, then pick the candidate that actually looks like
  // a company (official website and/or an organisation "instance of"), preferring higher search rank.
  // Returns null rather than guessing when nothing among the hits is clearly a company.
  private async wdResolve(name: string): Promise<WdEntity | null> {
    const stripped = stripCorpSuffix(name);
    const idLists = await Promise.all(
      [name, stripped !== name ? stripped : null]
        .filter((n): n is string => Boolean(n))
        .map((n) => this.wdSearchIds(n, 10).catch(() => [])),
    );
    const ids: string[] = [];
    for (const list of idLists) for (const id of list) if (!ids.includes(id)) ids.push(id);
    const top = ids.slice(0, 8);
    if (top.length === 0) return null;
    const ents = await this.wdEntities(top);
    const want = sigTokens(stripped);
    let best: WdEntity | null = null;
    let bestScore = -1;
    for (let rank = 0; rank < top.length; rank++) {
      const e = ents[top[rank]!];
      if (!e) continue;
      const claims = e.claims ?? {};
      const hasSite = Array.isArray(claims.P856) && claims.P856.length > 0;
      const hasLei = Array.isArray(claims.P1278) && claims.P1278.length > 0;
      const hasParent = Array.isArray(claims.P749) && claims.P749.length > 0; // a subsidiary/division
      const types = (claims.P31 ?? []).map((c) => c?.mainsnak?.datavalue?.value?.id).filter(Boolean) as string[];
      const isCompany = types.some((t) => COMPANY_TYPES.has(t));
      if (!hasSite && !isCompany && !hasLei) continue; // not a company item — skip
      // A registered entity (one that carries its own LEI) and a close name match are the strongest
      // signals that this is the company asked about, not a same-named division or foreign namesake.
      // An item that declares a parent organisation is a subsidiary, so it is demoted unless its name
      // matches exactly — "Toyota Motor Corporation" should resolve to the group, not Toyota Motor Europe.
      const label = e.labels?.en?.value ?? '';
      const lTok = new Set(sigTokens(label));
      const exact = normName(label) === normName(stripped);
      const covered = want.length > 0 && want.every((w) => lTok.has(w));
      const nameMatch = exact ? 2 : covered ? 1 : 0;
      const subsidiaryPenalty = hasParent && !exact ? 2.5 : 0;
      const score = (hasLei ? 3 : 0) + (isCompany ? 2 : 0) + (hasSite ? 1 : 0) + nameMatch + (top.length - rank) * 0.1 - subsidiaryPenalty;
      if (score > bestScore) { best = e; bestScore = score; }
    }
    return best;
  }

  private async wdSearchIds(name: string, limit: number): Promise<string[]> {
    const d = (await this.fetchJson(
      `${WD}?action=wbsearchentities&search=${encodeURIComponent(name)}&language=en&format=json&limit=${limit}&type=item`,
    )) as { search?: { id: string }[] };
    return (d?.search ?? []).map((h) => h.id).filter(Boolean);
  }

  private async wdEntities(ids: string[]): Promise<Record<string, WdEntity>> {
    if (ids.length === 0) return {};
    const d = (await this.fetchJson(
      `${WD}?action=wbgetentities&ids=${ids.join('|')}&props=claims|labels&languages=en&format=json`,
    )) as { entities?: Record<string, WdEntity> };
    return d?.entities ?? {};
  }

  private async gleifByLei(lei: string): Promise<Record<string, any> | null> {
    const d = (await this.fetchJson(`${GLEIF}/${encodeURIComponent(lei)}`)) as { data?: { attributes?: any } };
    return d?.data?.attributes ?? null;
  }

  // Among registry records for a company's listed LEIs, pick the most authoritative current one:
  // prefer the active, ordinary (non-fund/branch) entity in the company's own country.
  private bestRegistryRecord(records: Record<string, any>[], country: string | null): Record<string, any> | null {
    let best: Record<string, any> | null = null;
    let bestScore = -Infinity;
    for (const a of records) {
      const e = a?.entity ?? {};
      let s = 0;
      if (country && jurisCountry(e?.jurisdiction) === country) s += 2;
      if (e?.status === 'ACTIVE') s += 1;
      if (!e?.category || e.category === 'GENERAL') s += 0.5;
      if (s > bestScore) { bestScore = s; best = a; }
    }
    return best;
  }

  // Fetch a pool of registry candidates whose legal name contains the query term. The GLEIF name
  // filter is a partial, arbitrarily ordered match, so we take many and rank them ourselves rather
  // than trusting the first row.
  private async gleifCandidates(name: string): Promise<Record<string, any>[]> {
    // Two passes: the legalName filter (exact register name) and a fulltext filter, which also searches
    // other and transliterated names. The fulltext pass is what surfaces a company registered under a
    // non-Latin legal name from its English alternative-language name; scoreGleif then ranks the pool.
    const urls = [
      `${GLEIF}?filter[entity.legalName]=${encodeURIComponent(name)}&page[size]=15`,
      `${GLEIF}?filter[fulltext]=${encodeURIComponent(name)}&page[size]=15`,
    ];
    const out: Record<string, any>[] = [];
    const seen = new Set<string>();
    for (const url of urls) {
      const d = (await this.fetchJson(url).catch(() => null)) as { data?: { attributes?: any }[] } | null;
      for (const r of d?.data ?? []) {
        const a = r?.attributes;
        const lei = a?.lei;
        if (a && typeof lei === 'string' && !seen.has(lei)) { seen.add(lei); out.push(a); }
      }
    }
    return out;
  }

  async enrich(raw: Record<string, unknown>): Promise<Enrichment> {
    const direct = clean(raw.name ?? raw.company ?? raw.legal_name);
    const leiIn = clean(raw.lei).toUpperCase();
    const ticker = clean(raw.ticker ?? raw.symbol);
    const question = clean(raw.question ?? raw.q ?? raw.query);
    const subject = direct || (question ? nameFromQuestion(question) : '') || ticker;
    const leiHit = leiIn && LEI_RE.test(leiIn) ? leiIn : (question && LEI_RE.exec(question)?.[0]) || '';
    if (!subject && !leiHit) {
      throw new EnrichInputError('MISSING_SUBJECT', 'give a company legal name, a 20-character LEI, a ticker, or a question naming the company');
    }
    const query = subject || leiHit;

    // Do not resolve or screen an individual. "Surname, Given" names a person, not a registered entity.
    if (subject && !leiHit && looksIndividual(subject)) {
      return notFound(subject, 'the query names an individual, not a registered company; individuals are not resolved or screened');
    }

    // SEC EDGAR, when the subject is a US filer, is the authoritative source for the industry
    // classification and headquarters; kick it off now so it resolves in parallel with the graph.
    const secPromise = subject ? this.sec.lookup(subject) : Promise.resolve(null);

    // --- Knowledge-graph resolution of the real company (name, website, industry, HQ, headcount) ---
    let company: string | null = null, domain: string | null = null, industry: string | null = null;
    let headquarters: string | null = null, wdLegalName: string | null = null;
    let employee_count: number | null = null, employee_count_asof: string | null = null;
    let country: string | null = null;
    let wdLeis: string[] = [];
    let wdMatched = false;
    try {
      const main = subject ? await this.wdResolve(subject) : null;
      if (main) {
        wdMatched = true;
        company = main.labels?.en?.value ?? null;
        const claims = main.claims ?? {};
        const site = claims.P856?.map((c) => c.mainsnak?.datavalue?.value).find(Boolean);
        if (typeof site === 'string') domain = toDomain(site);
        const ln = claims.P1448?.map((c) => c.mainsnak?.datavalue?.value?.text).find(Boolean);
        if (typeof ln === 'string') wdLegalName = ln;
        // P1278 is the entity's authoritative LEI, curated and alias-resolved; prefer it over any
        // fuzzy name search. An item may list more than one (e.g. a former code), so keep them all
        // and let the registry read pick the active, in-country one.
        wdLeis = (claims.P1278 ?? []).map((c) => c.mainsnak?.datavalue?.value).filter((v): v is string => typeof v === 'string' && LEI_RE.test(v));
        const hc = this.latestHeadcount(claims.P1128 ?? []);
        employee_count = hc.count; employee_count_asof = hc.asof;
        // Resolve referenced items (industry P452, HQ P159, country P17) to labels in one more call.
        const indId = claims.P452?.[0]?.mainsnak?.datavalue?.value?.id;
        const hqId = claims.P159?.[0]?.mainsnak?.datavalue?.value?.id;
        const countryId = claims.P17?.[0]?.mainsnak?.datavalue?.value?.id;
        const refIds = [indId, hqId, countryId].filter(Boolean) as string[];
        if (refIds.length) {
          const refs = await this.wdEntities(refIds);
          industry = (indId && refs[indId]?.labels?.en?.value) || null;
          headquarters = (hqId && refs[hqId]?.labels?.en?.value) || null;
          country = (countryId && alpha2FromCountryItem(refs[countryId])) || null;
        }
      }
    } catch { /* knowledge-graph lookup is best-effort */ }

    // --- Registered legal identity from the Global LEI Index ---
    // Resolution order, strongest first: a user-supplied LEI; the authoritative LEI(s) the knowledge
    // graph records for the resolved company (P1278); and only as a last resort a ranked name search.
    // The name search never returns the first fuzzy hit — it scores the whole candidate pool against
    // the query and the company's country and rejects a weak or wrong-country match outright, so a
    // namesake in another country (the "Citigroup Congo" / South-African "Siemens" failure) is never
    // reported as the registered identity.
    let attrs: Record<string, any> | null = null;
    let matchKind: 'lei' | 'name' | 'none' = 'none';
    try {
      if (leiHit) {
        attrs = await this.gleifByLei(leiHit);
        if (attrs) matchKind = 'lei';
      }
      if (!attrs && wdLeis.length) {
        const records = (await Promise.all(wdLeis.slice(0, 3).map((l) => this.gleifByLei(l).catch(() => null)))).filter(
          (a): a is Record<string, any> => Boolean(a),
        );
        const chosen = this.bestRegistryRecord(records, country);
        if (chosen) { attrs = chosen; matchKind = 'lei'; }
      }
      if (!attrs) {
        const targets = [wdLegalName, subject, company].filter((v): v is string => Boolean(v));
        const queries = [...new Set([subject, company, wdLegalName].filter((v): v is string => Boolean(v)))].slice(0, 2);
        const pool: Record<string, any>[] = [];
        const seen = new Set<string>();
        for (const q of queries) {
          for (const c of await this.gleifCandidates(q).catch(() => [])) {
            const lei = c?.lei;
            if (typeof lei === 'string' && !seen.has(lei)) { seen.add(lei); pool.push(c); }
          }
        }
        let best: Record<string, any> | null = null;
        let bestScore = 0;
        for (const c of pool) {
          const s = scoreGleif(c, targets, country);
          if (s > bestScore) { bestScore = s; best = c; }
        }
        // Accept only a confident match: an exact or near-exact in-country name. Below that, report
        // no registry identity rather than a guess.
        if (best && bestScore >= 0.8) { attrs = best; matchKind = 'name'; }
      }
    } catch { /* registry lookup is best-effort */ }

    // Australian register fallback: GLEIF and the knowledge graph miss most AU companies (a small ASX
    // explorer rarely has an LEI or a Wikidata item). When neither resolved a registered identity, consult
    // the authoritative ASIC register — a strict exact-name match, so a wrong-country namesake is never
    // substituted (what Gold Rush flagged: 0/6 Australian mine holders resolved).
    let asic: AsicCompany | null = null;
    if (!attrs && !wdMatched && subject && !looksIndividual(subject)) {
      asic = await this.asic.lookup(subject).catch(() => null);
    }

    const ent = attrs?.entity ?? {};
    let legal_name: string | null = ent?.legalName?.name ?? wdLegalName ?? null;
    const lei: string | null = attrs?.lei ?? (leiHit || null);
    let jurisdiction: string | null = ent?.jurisdiction ?? null;
    let status: string | null = ent?.status ?? null;
    const legal_form: string | null = ent?.legalForm?.id ?? null;
    let acn: string | null = null, abn: string | null = null, asicMatched = false;
    if (asic && !legal_name) {
      asicMatched = true;
      legal_name = asic.legal_name;
      jurisdiction = jurisdiction ?? asic.jurisdiction;
      status = status ?? asic.status;
      acn = asic.acn; abn = asic.abn;
    }
    if (!headquarters) {
      const city = ent?.headquartersAddress?.city, country = ent?.headquartersAddress?.country;
      headquarters = city ? [city, country].filter(Boolean).join(', ') : country ?? null;
    }
    if (!company) company = legal_name;

    // For a company that files with the SEC, EDGAR's industry classification and business-address
    // headquarters are the authoritative, regulatory-grade values, so they take precedence over the
    // knowledge-graph labels; it also anchors the company so an unrelated same-name register entry
    // cannot be mistaken for it.
    const sec = await secPromise.catch(() => null);
    if (sec) {
      if (sec.industry) industry = sec.industry;
      if (sec.headquarters) headquarters = sec.headquarters;
      if (!company) company = sec.name;
    }

    // Match-quality gate. An exact LEI is trusted, and a knowledge-graph hit is trusted because it
    // resolves aliases and renames (e.g. Facebook to Meta Platforms). A name found only by the
    // registry's fuzzy text search, with no knowledge-graph corroboration, must actually correspond to
    // the query: most of its significant words must appear in the resolved legal name, or it is
    // rejected instead of returned as a weak guess (this is what let a surname match an unrelated
    // charity). Ticker lookups are exempt, since a company name need not contain its ticker.
    const subjectIsTicker = !direct && !question && Boolean(ticker);
    // An ASIC hit is an exact register match by construction, so it is trusted like an LEI/graph resolution.
    if (subject && !subjectIsTicker && matchKind !== 'lei' && !wdMatched && !asicMatched) {
      // Measure coverage against every name the register entry carries, not just its legal name, so a
      // company matched through its English alternative-language name (its legalName being non-Latin)
      // is not rejected for a zero word-overlap against a script the query was never written in.
      const candidateNames = [legal_name ?? '', company ?? '', ...entityNames(ent)];
      const cov = Math.max(...candidateNames.map((n) => nameCoverage(subject, n)));
      if (cov < 0.6) {
        return notFound(subject, 'no registered entity whose legal name matches the query');
      }
    }

    const found = wdMatched || Boolean(sec) || asicMatched || Boolean(legal_name || lei);
    // 0.95 an authoritative read (exact LEI, or an SEC filer corroborated by graph/register);
    // 0.9 graph and register agree, or an exact ASIC register match; 0.8 a single source.
    const confidence = matchKind === 'lei' ? 0.95 : sec && (attrs || wdMatched) ? 0.95 : (wdMatched && attrs) || asicMatched ? 0.9 : found ? 0.8 : 0.4;

    const source =
      [
        attrs?.lei || (lei && matchKind === 'lei') ? 'the Global LEI Index for the registered legal identity' : null,
        asicMatched ? `the ASIC Australian company register for the registered identity (ACN${acn ? ' ' + acn : ''})` : null,
        wdMatched ? 'the open knowledge graph for the company profile and reported headcount' : null,
        sec ? 'SEC EDGAR for the industry classification and headquarters of US-filing companies' : null,
      ].filter(Boolean).join('; ') || 'the open knowledge graph and the Global LEI Index';

    const summary = buildSummary({ company, legal_name, lei, acn, abn, domain, industry, headquarters, jurisdiction, status, employee_count, employee_count_asof, query, found });
    return {
      query, company, legal_name, lei, acn, abn, domain, industry, headquarters, jurisdiction, status, legal_form,
      employee_count, employee_count_asof, found, confidence,
      source,
      summary, answer: summary,
    };
  }

  private latestHeadcount(claims: any[]): { count: number | null; asof: string | null } {
    let best: { count: number; asof: string | null } | null = null;
    for (const c of claims) {
      const amount = c?.mainsnak?.datavalue?.value?.amount;
      if (amount === undefined) continue;
      const n = Math.round(Math.abs(Number(amount)));
      if (!Number.isFinite(n)) continue;
      const t: string | undefined = c?.qualifiers?.P585?.[0]?.datavalue?.value?.time;
      const asof = t ? t.replace(/^\+/, '').slice(0, 10) : null;
      if (!best || (asof ?? '') > (best.asof ?? '')) best = { count: n, asof };
    }
    return best ? { count: best.count, asof: best.asof } : { count: null, asof: null };
  }
}

function buildSummary(f: {
  company: string | null; legal_name: string | null; lei: string | null; acn: string | null; abn: string | null; domain: string | null;
  industry: string | null; headquarters: string | null; jurisdiction: string | null; status: string | null;
  employee_count: number | null; employee_count_asof: string | null; query: string; found: boolean;
}): string {
  if (!f.found) {
    return `No confident business-identity match was found for "${f.query}". Searched the open knowledge graph and the Global LEI Index; the name may be ambiguous or the entity unregistered.`;
  }
  const head = f.company ?? f.legal_name ?? f.query;
  const parts: string[] = [];
  const idbits = [
    f.industry ? `operates in ${f.industry.toLowerCase()}` : null,
    f.headquarters ? `headquartered in ${f.headquarters}` : null,
    f.domain ? `at ${f.domain}` : null,
  ].filter(Boolean);
  parts.push(idbits.length ? `${head} ${idbits.join(', ')}.` : `${head}.`);
  if (f.employee_count !== null) {
    const asof = f.employee_count_asof ? ` as of ${f.employee_count_asof.slice(0, 4)}` : '';
    parts.push(`Reported headcount about ${f.employee_count.toLocaleString('en-US')}${asof}.`);
  }
  const regInner = [
    f.lei ? `LEI ${f.lei}` : null,
    f.acn ? `ACN ${f.acn}` : null,
    f.abn ? `ABN ${f.abn}` : null,
    f.jurisdiction ? `jurisdiction ${f.jurisdiction}` : null,
    f.status ? `status ${f.status}` : null,
  ].filter(Boolean);
  if (regInner.length) {
    const as = f.legal_name && f.legal_name !== head ? `Registered as ${f.legal_name}` : 'Registered';
    parts.push(`${as} (${regInner.join(', ')}).`);
  }
  return parts.join(' ');
}

async function defaultFetchJson(url: string): Promise<unknown> {
  let lastErr: unknown;
  // Retry with backoff: resolving an entity chains several knowledge-graph and registry calls, and a
  // single slow or rate-limited upstream response must not drop a field or misresolve the entity by
  // falling back to a weaker candidate. Three attempts with a short, growing pause absorb a transient
  // timeout or HTTP 429 without changing which entity is returned.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'Counterproof business-identity enrichment' },
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) throw new Error(`upstream returned HTTP ${response.status}`);
      return await response.json();
    } catch (err) {
      lastErr = err;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('upstream request failed');
}
