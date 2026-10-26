// @counterproof/sdk: a dependency-free client for the Counterproof API, and a seal check that runs on your side.
// Works in Node 22+, browsers, Deno and Bun (uses fetch and WebCrypto only).

export type Label = 'CLEAR' | 'REVIEW' | 'BLOCK';
export type Regime = 'US' | 'UN' | 'EU' | 'UK';
export type SubjectType = 'individual' | 'entity' | 'vessel' | 'aircraft';

export type Candidate = {
  key: string;
  regime: Regime;
  source_id?: string;
  subject_type?: SubjectType;
  matched_name: string | null;
  matched_on: string;
  score: number;
  verdict: Label;
  reasons: string[];
  programmes: string[];
  listed_on?: string | null;
  notice: string | null;
};

export type ListVersion = { regime: Regime; published_at: string | null; fetched_at: string; sha256: string; entries: number; stale: boolean };

export type Coverage = { part: 'sanctions' | 'ownership' | 'exposure' | 'second opinion'; status: 'checked' | 'not applicable' | 'failed'; note: string };

// The sealed audit pack. Sections the SDK does not interpret are typed loosely so newer packs still parse.
export type Pack = {
  version: number;
  created_at: string;
  subject: { input: string; type: string | null };
  verdict: { label: Label; reasons: string[] };
  screening: {
    input: { value: string; detected_as: string };
    label: Label;
    confidence: number;
    summary: string;
    regimes: Record<Regime, 'match' | 'possible' | 'clear' | 'unavailable'>;
    candidates: Candidate[];
    near_misses: Candidate[];
    screened_at: string;
  };
  lists: ListVersion[];
  ownership: { label: Label; summary: string; nodes: unknown[]; chainEnd: unknown } | null;
  exposure: { label: Label; summary: string; flagged: unknown[]; coverage: unknown } | null;
  coverage: Coverage[];
  purchases: {
    purpose: string;
    miner_id: string;
    miner_name: string;
    intent: string | null;
    signal_hash: string | null;
    receipt_hash: string | null;
    tx_hash: string | null;
    cost_usd: number;
    result: unknown;
  }[];
  digest: string;
};

export type CheckResult = { pack: Pack; coverage: Coverage[]; company: { lei: string; legalName: string; ambiguous: boolean } | null };
export type VerifyResult = { ok: boolean; checks: { name: string; ok: boolean | null; detail: string }[] };
export type CheckRequest = { input: string; type?: SubjectType; dob?: string; nationality?: string };

export class CounterproofError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'CounterproofError';
    this.status = status;
    this.code = code;
  }
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class CounterproofClient {
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: { baseUrl: string; fetch?: FetchLike; timeoutMs?: number }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  private async call<T>(path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new CounterproofError(0, 'UNREACHABLE', `Counterproof unreachable: ${(error as Error).message}`);
    }
    const data = (await response.json().catch(() => null)) as (T & { error?: { code: string; message: string } }) | null;
    if (!response.ok || !data) {
      throw new CounterproofError(response.status, data?.error?.code ?? `HTTP_${response.status}`, data?.error?.message ?? `Counterproof answered HTTP ${response.status}`);
    }
    return data;
  }

  /** Screen a company, person, vessel IMO, LEI or wallet; companies also get ownership, EVM wallets exposure. */
  check(request: CheckRequest): Promise<CheckResult> {
    if (!request.input?.trim()) return Promise.reject(new CounterproofError(400, 'MISSING_INPUT', 'input is required'));
    return this.call<CheckResult>('/api/check', request);
  }

  /** Server-side verification: the seal, the list versions and each Telegraph purchase against the network's record. */
  verify(pack: Pack): Promise<VerifyResult> {
    return this.call<VerifyResult>('/api/verify', { pack });
  }

  status(): Promise<unknown> {
    return this.call<unknown>('/api/status');
  }
}

// Keys sorted at every level, no whitespace: identical to the server's sealing, so the digest can be recomputed here.
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** Recomputes a pack's seal locally, with no network call and no trust in the server that issued it. */
export async function checkSeal(pack: Pack): Promise<{ ok: boolean; expected: string; actual: string }> {
  const { digest, ...content } = pack;
  const bytes = new TextEncoder().encode(canonicalJson(content));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const actual = `sha256:${[...hash].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  return { ok: actual === digest, expected: digest, actual };
}
