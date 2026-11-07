import { ScreeningIndex } from './index.ts';
import { screen, type ScreeningResult } from './match.ts';
import { parseScreenRequest } from './request.ts';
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

  screen(raw: Record<string, unknown>, now: Date = new Date()): ScreenResponse {
    const result = screen(this.index, parseScreenRequest(raw, now));
    const missing = this.missingRegimes;
    // A match on the lists we have is still a match, but "clear" would claim lists we never checked.
    if (result.label === 'CLEAR' && missing.length > 0) throw new IncompleteListsError(missing);
    const regimes = { ...result.regimes } as ScreenResponse['regimes'];
    for (const regime of missing) regimes[regime] = 'unavailable';
    const summary =
      missing.length > 0 ? `${result.summary} Not checked: the ${missing.join(', ')} list${missing.length > 1 ? 's were' : ' was'} unavailable.` : result.summary;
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
}
