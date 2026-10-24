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
};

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
    // A list we could not load was not checked, so it must never be reported as clear.
    const regimes = { ...result.regimes } as ScreenResponse['regimes'];
    for (const regime of missing) regimes[regime] = 'unavailable';
    const summary =
      missing.length > 0 ? `${result.summary} Not checked: the ${missing.join(', ')} list${missing.length > 1 ? 's were' : ' was'} unavailable.` : result.summary;
    return { ...result, regimes, summary, is_match: result.label === 'BLOCK', screened_at: now.toISOString(), lists: this.lists };
  }
}
