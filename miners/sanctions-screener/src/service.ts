import { ScreeningIndex } from './index.ts';
import { screen, type ScreeningResult } from './match.ts';
import { readScreenRequest, type OptionalField } from './request.ts';
import type { RegimeStatus } from './sources.ts';
import { REGIMES, type ListEntry, type Regime } from './types.ts';

export type ListProvenance = {
  regime: Regime;
  published_at: string | null;
  fetched_at: string;
  sha256: string;
  entries: number;
  stale: boolean;
};

export type ScreenResponse = Omit<ScreeningResult, 'regimes'> & {
  regimes: Record<Regime, ScreeningResult['regimes'][Regime] | 'unavailable'>;
  is_match: boolean;
  screened_at: string;
  lists: ListProvenance[];
  // The fields SANCTIONS_SCREENING_MATCH_GENERAL defines, so routed requests are scored on our answer as the network
  // reads it. `matched` is a name match on any list (REVIEW or BLOCK), as the intent counts near-matches.
  name: string;
  matched: boolean;
  matches: { name: string | null; list: string; score: number; verdict: string; notice: string | null }[];
  match_score: number;
};

// The short answer served to the Telegraph network. Its scoring model reads at most 512 tokens, so the detail is cut to
// the top matches and each list's published date and the whole answer fits (the node stores fields in alphabetical
// order, so their order here does not matter); /screen keeps the full evidence.
export type VerdictResponse = {
  name: string;
  matched: boolean;
  label: ScreenResponse['label'];
  summary: string;
  confidence: number;
  match_score: number;
  is_match: boolean;
  matches: { name: string | null; list: string; score: number; verdict: string }[];
  notice: string | null;
  regimes: ScreenResponse['regimes'];
  list_versions: Partial<Record<Regime, string>>;
  screened_at: string;
};

const VERDICT_MATCHES = 3;

const FIELD_NAMES: Record<OptionalField, string> = { dob: 'date of birth', nationality: 'nationality', type: 'subject type' };

// Says which optional details were left out, so a result screened on the name alone is not read as using them.
function ignoredNote(ignored: OptionalField[]): string {
  if (ignored.length === 0) return '';
  const names = ignored.map((f) => FIELD_NAMES[f]);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return ` The ${list} given could not be read, so ${names.length === 1 ? 'it was' : 'they were'} not used.`;
}

export class IncompleteListsError extends Error {
  readonly missing: Regime[];
  constructor(missing: Regime[]) {
    super(`Cannot confirm a clear result: the ${missing.join(', ')} list${missing.length > 1 ? 's are' : ' is'} not loaded yet; retry shortly`);
    this.missing = missing;
  }
}

function provenance(status: RegimeStatus): ListProvenance {
  return {
    regime: status.regime,
    published_at: status.publishedAt,
    fetched_at: status.fetchedAt,
    sha256: status.sha256,
    entries: status.entryCount,
    stale: status.stale,
  };
}

export class ScreeningService {
  private readonly index: ScreeningIndex;
  readonly lists: ListProvenance[];
  readonly loadedAt: string;

  constructor(entries: ListEntry[], statuses: RegimeStatus[], loadedAt: Date = new Date()) {
    this.index = new ScreeningIndex(entries);
    this.lists = REGIMES.flatMap((regime) => statuses.filter((s) => s.regime === regime).map(provenance));
    this.loadedAt = loadedAt.toISOString();
  }

  get missingRegimes(): Regime[] {
    return REGIMES.filter((regime) => !this.lists.some((l) => l.regime === regime));
  }

  // lenient: an unreadable optional field is left out (and said so in the summary) instead of failing the request.
  screen(raw: Record<string, unknown>, now: Date = new Date(), { lenient = false } = {}): ScreenResponse {
    const { query, ignored } = readScreenRequest(raw, now, { lenient });
    const result = screen(this.index, query);
    const missing = this.missingRegimes;
    // A match on the lists we have is still a match, but "clear" would claim lists we never checked.
    if (result.label === 'CLEAR' && missing.length > 0) throw new IncompleteListsError(missing);
    const regimes = { ...result.regimes } as ScreenResponse['regimes'];
    for (const regime of missing) regimes[regime] = 'unavailable';
    const summary =
      (missing.length > 0 ? `${result.summary} Not checked: the ${missing.join(', ')} list${missing.length > 1 ? 's were' : ' was'} unavailable.` : result.summary) +
      ignoredNote(ignored);
    const matches = result.candidates.map((c) => ({ name: c.matched_name, list: c.regime, score: c.score, verdict: c.verdict, notice: c.notice }));
    return {
      ...result,
      regimes,
      summary,
      is_match: result.label === 'BLOCK',
      screened_at: now.toISOString(),
      lists: this.lists,
      name: result.input.value,
      matched: result.label !== 'CLEAR',
      matches,
      match_score: matches.length > 0 ? Math.max(...matches.map((m) => m.score)) : 0,
    };
  }

  // The network's router fills dob and nationality from free text, so the verdict never fails over them.
  verdict(raw: Record<string, unknown>, now: Date = new Date()): VerdictResponse {
    const full = this.screen(raw, now, { lenient: true });
    const list_versions: Partial<Record<Regime, string>> = {};
    for (const regime of Object.keys(full.regimes) as Regime[]) {
      const loaded = full.lists.find((l) => l.regime === regime);
      list_versions[regime] = loaded ? (loaded.published_at?.slice(0, 10) ?? 'date not published') : 'unavailable';
    }
    return {
      name: full.name,
      matched: full.matched,
      label: full.label,
      summary: full.summary,
      confidence: full.confidence,
      match_score: full.match_score,
      is_match: full.is_match,
      matches: full.matches.slice(0, VERDICT_MATCHES).map(({ name, list, score, verdict }) => ({ name, list, score, verdict })),
      notice: full.matches[0]?.notice ?? null,
      regimes: full.regimes,
      list_versions,
      screened_at: full.screened_at,
    };
  }
}
