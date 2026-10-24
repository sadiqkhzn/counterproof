// Client for the Counterproof sanctions screener's HTTP API (GET /screen), the same API the miner serves on Telegraph.

import type { FetchFn } from './gleif.ts';

export type Regime = 'US' | 'UN' | 'EU' | 'UK';
export type Label = 'CLEAR' | 'REVIEW' | 'BLOCK';

export type ScreenCandidate = {
  key: string;
  regime: Regime;
  matched_name: string | null;
  matched_on: string;
  score: number;
  verdict: Label;
  reasons: string[];
  programmes: string[];
  notice: string | null;
};

export type ScreenResult = {
  input: { value: string; detected_as: string };
  label: Label;
  is_match: boolean;
  confidence: number;
  summary: string;
  regimes: Record<Regime, 'match' | 'possible' | 'clear' | 'unavailable'>;
  candidates: ScreenCandidate[];
  near_misses: ScreenCandidate[];
  screened_at: string;
  lists: { regime: Regime; published_at: string | null; fetched_at: string; sha256: string; entries: number; stale: boolean }[];
};

export type ScreenQuery = { q: string; type?: 'individual' | 'entity' | 'vessel' | 'aircraft'; dob?: string; nationality?: string };

export class ScreenerError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const TIMEOUT_MS = 15_000;

export class ScreenerClient {
  private readonly baseUrl: string;
  private readonly fetchFn: FetchFn;

  constructor(options: { baseUrl: string; fetchFn?: FetchFn }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async screen(query: ScreenQuery): Promise<ScreenResult> {
    const params = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== '') as [string, string][]);
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}/screen?${params}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      throw new ScreenerError('UNREACHABLE', `screener unreachable: ${(error as Error).message}`);
    }
    const body = (await response.json().catch(() => null)) as (ScreenResult & { error?: { code: string; message: string } }) | null;
    if (!response.ok || !body || body.error) {
      throw new ScreenerError(body?.error?.code ?? `HTTP_${response.status}`, body?.error?.message ?? `screener answered HTTP ${response.status}`);
    }
    return body;
  }
}
