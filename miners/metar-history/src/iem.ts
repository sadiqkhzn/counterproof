export type RawReport = { validUtc: string; metar: string };

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

const IEM_URL = 'https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py';
const TIMEOUT_MS = 15_000;
const CACHE_MAX_ENTRIES = 500;
const CACHE_TTL_PAST_MS = 6 * 60 * 60 * 1000;
const CACHE_TTL_RECENT_MS = 5 * 60 * 1000;
const RECENT_WINDOW_MS = 3 * 60 * 60 * 1000;

type CacheEntry = { expiresAt: number; reports: RawReport[] };
const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<RawReport[]>>();

export class UpstreamError extends Error {}

export function buildIemUrl(station: string, start: Date, end: Date): string {
  const params = new URLSearchParams({
    station,
    data: 'metar',
    sts: start.toISOString().slice(0, 16) + 'Z',
    ets: end.toISOString().slice(0, 16) + 'Z',
    tz: 'Etc/UTC',
    format: 'onlycomma',
    latlon: 'no',
    missing: 'M',
  });
  params.append('report_type', '3');
  params.append('report_type', '4');
  return `${IEM_URL}?${params.toString()}`;
}

export function parseIemCsv(csv: string): RawReport[] {
  const lines = csv.trim().split(/\r?\n/);
  if (lines.length === 0 || !lines[0]!.startsWith('station,valid,metar')) {
    throw new UpstreamError('Unexpected archive response format');
  }
  return lines.slice(1).flatMap((line) => {
    const first = line.indexOf(',');
    const second = line.indexOf(',', first + 1);
    if (first < 0 || second < 0) return [];
    const valid = line.slice(first + 1, second).trim();
    const metar = line.slice(second + 1).trim();
    if (!metar || metar === 'M') return [];
    return [{ validUtc: `${valid.replace(' ', 'T')}:00Z`, metar }];
  });
}

export async function fetchReports(
  station: string,
  start: Date,
  end: Date,
  fetchFn: FetchFn = fetch,
  now: number = Date.now(),
): Promise<{ reports: RawReport[]; sourceUrl: string }> {
  const sourceUrl = buildIemUrl(station, start, end);
  const cached = cache.get(sourceUrl);
  if (cached && cached.expiresAt > now) return { reports: cached.reports, sourceUrl };

  const pending = inFlight.get(sourceUrl);
  if (pending) return { reports: await pending, sourceUrl };

  const request = download(sourceUrl, fetchFn).finally(() => inFlight.delete(sourceUrl));
  inFlight.set(sourceUrl, request);
  const reports = await request;

  const ttl = now - end.getTime() < RECENT_WINDOW_MS ? CACHE_TTL_RECENT_MS : CACHE_TTL_PAST_MS;
  if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  cache.set(sourceUrl, { expiresAt: now + ttl, reports });
  return { reports, sourceUrl };
}

async function download(sourceUrl: string, fetchFn: FetchFn): Promise<RawReport[]> {
  let response: Response;
  try {
    response = await fetchFn(sourceUrl, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'User-Agent': 'delayproof-metar-history/0.1 (Telegraph miner)' },
    });
  } catch (error) {
    throw new UpstreamError(`Archive request failed: ${(error as Error).message}`);
  }
  if (!response.ok) throw new UpstreamError(`Archive returned HTTP ${response.status}`);
  return parseIemCsv(await response.text());
}

export function clearCache(): void {
  cache.clear();
}
