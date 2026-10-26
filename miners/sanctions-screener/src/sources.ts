import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { join } from 'node:path';
import { loadEu } from './loaders/eu.ts';
import { loadOfac } from './loaders/ofac.ts';
import { loadUk } from './loaders/uk.ts';
import { loadUn } from './loaders/un.ts';
import { REGIMES, type ListEntry, type Regime } from './types.ts';

// Node gives each resolved address 250 ms before trying the next. The OFAC host often needs longer over IPv4, and
// where IPv6 is unroutable (Docker's default) the next address fails at once, so the whole download failed with
// ETIMEDOUT after ~300 ms. Every process that downloads lists imports this module.
const CONNECT_ATTEMPT_TIMEOUT_MS = 5_000;
setDefaultAutoSelectFamilyAttemptTimeout(CONNECT_ATTEMPT_TIMEOUT_MS);

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

type SourceFile = { name: string; url: string; encoding: 'latin1' | 'utf8' };

export const SOURCES: Record<Regime, SourceFile[]> = {
  // OFAC's Sanctions List Service, where www.treasury.gov/ofac/downloads/* redirects; skipping that hop avoids
  // a CDN edge that can stall for minutes on IPv4.
  US: [
    { name: 'sdn.csv', url: 'https://sanctionslistservice.ofac.treas.gov/api/publicationpreview/exports/sdn.csv', encoding: 'latin1' },
    { name: 'alt.csv', url: 'https://sanctionslistservice.ofac.treas.gov/api/publicationpreview/exports/alt.csv', encoding: 'latin1' },
    { name: 'sdn_comments.csv', url: 'https://sanctionslistservice.ofac.treas.gov/api/publicationpreview/exports/sdn_comments.csv', encoding: 'latin1' },
  ],
  UN: [{ name: 'consolidated.xml', url: 'https://scsanctions.un.org/resources/xml/en/consolidated.xml', encoding: 'utf8' }],
  EU: [{ name: 'fsf.csv', url: 'https://webgate.ec.europa.eu/fsd/fsf/public/files/csvFullSanctionsList_1_1/content?token=dG9rZW4tMjAxNw', encoding: 'utf8' }],
  UK: [{ name: 'uk-sanctions-list.csv', url: 'https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.csv', encoding: 'utf8' }],
};

export type SnapshotMeta = {
  regime: Regime;
  fetchedAt: string;
  publishedAt: string | null;
  sha256: string;
  sourceUrls: string[];
  entryCount: number;
};

export type RegimeStatus = SnapshotMeta & { stale: boolean };

const DOWNLOAD_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// Roughly a quarter of each list's size in October 2026 (US 19 471, UN 1 007, EU 6 269, UK 6 423).
export const MIN_ENTRIES: Record<Regime, number> = { US: 4_000, UN: 250, EU: 1_500, UK: 1_500 };
// Lists change by a few entries at a time; losing a quarter in one update means the download is broken.
const MIN_RETAINED = 0.75;

export class SourceError extends Error {}

function parseRegime(regime: Regime, texts: Record<string, string>): { entries: ListEntry[]; publishedAt: string | null } {
  switch (regime) {
    case 'US':
      return { entries: loadOfac({ sdn: texts['sdn.csv']!, alt: texts['alt.csv']!, comments: texts['sdn_comments.csv']! }), publishedAt: null };
    case 'UN':
      return loadUn(texts['consolidated.xml']!);
    case 'EU':
      return loadEu(texts['fsf.csv']!);
    case 'UK':
      return loadUk(texts['uk-sanctions-list.csv']!);
  }
}

function lastModifiedDate(header: string | null): string | null {
  if (!header) return null;
  const date = new Date(header);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const DOWNLOAD_ATTEMPTS = 3;

class RetryableError extends SourceError {}

async function downloadOnce(file: SourceFile, fetchFn: FetchFn): Promise<{ bytes: Buffer; lastModified: string | null }> {
  try {
    const response = await fetchFn(file.url, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      headers: { 'User-Agent': 'counterproof-sanctions-screener/0.1' },
      redirect: 'follow',
    });
    if (!response.ok) {
      const message = `${file.url}: HTTP ${response.status}`;
      throw response.status === 429 || response.status >= 500 ? new RetryableError(message) : new SourceError(message);
    }
    // Reading the body is inside the try: large lists can be cut off mid-stream.
    return { bytes: Buffer.from(await response.arrayBuffer()), lastModified: lastModifiedDate(response.headers.get('last-modified')) };
  } catch (error) {
    if (error instanceof SourceError) throw error;
    const cause = (error as Error & { cause?: { code?: string } }).cause?.code;
    throw new RetryableError(`${file.url}: ${(error as Error).message}${cause ? ` (${cause})` : ''}`);
  }
}

async function download(file: SourceFile, fetchFn: FetchFn, retryDelayMs: number): Promise<{ bytes: Buffer; lastModified: string | null }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await downloadOnce(file, fetchFn);
    } catch (error) {
      if (!(error instanceof RetryableError) || attempt >= DOWNLOAD_ATTEMPTS) throw error;
      console.error(`Retrying ${file.name} (attempt ${attempt + 1} of ${DOWNLOAD_ATTEMPTS}): ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
    }
  }
}

export type LoadedRegime = { status: RegimeStatus; entries: ListEntry[] };

export class ListStore {
  private readonly dataDir: string;
  private readonly fetchFn: FetchFn;
  private readonly maxAgeMs: number;
  private readonly retryDelayMs: number;
  private readonly minEntries: Record<Regime, number>;

  constructor(options: { dataDir: string; fetchFn?: FetchFn; maxAgeMs?: number; retryDelayMs?: number; minEntries?: Record<Regime, number> }) {
    this.dataDir = options.dataDir;
    this.fetchFn = options.fetchFn ?? fetch;
    this.maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    this.retryDelayMs = options.retryDelayMs ?? 5_000;
    this.minEntries = options.minEntries ?? MIN_ENTRIES;
  }

  private dir(regime: Regime): string {
    return join(this.dataDir, regime);
  }

  private async readCached(regime: Regime): Promise<{ meta: SnapshotMeta; texts: Record<string, string> } | null> {
    try {
      const meta = JSON.parse(await readFile(join(this.dir(regime), 'meta.json'), 'utf8')) as SnapshotMeta;
      const texts: Record<string, string> = {};
      for (const file of SOURCES[regime]) texts[file.name] = await readFile(join(this.dir(regime), file.name), file.encoding);
      return { meta, texts };
    } catch {
      return null;
    }
  }

  private async fetchFresh(regime: Regime, now: Date, previousCount: number | null): Promise<{ meta: SnapshotMeta; texts: Record<string, string>; entries: ListEntry[] }> {
    const hash = createHash('sha256');
    const texts: Record<string, string> = {};
    const raw: Record<string, Buffer> = {};
    let lastModified: string | null = null;
    for (const file of SOURCES[regime]) {
      const { bytes, lastModified: lm } = await download(file, this.fetchFn, this.retryDelayMs);
      hash.update(bytes);
      raw[file.name] = bytes;
      texts[file.name] = bytes.toString(file.encoding);
      lastModified ??= lm;
    }
    const { entries, publishedAt } = parseRegime(regime, texts);
    if (entries.length === 0) throw new SourceError(`${regime}: downloaded list parsed to zero entries`);
    // An error page or a truncated file can still parse into a few rows. Accepting it would replace the good copy
    // and turn most screenings CLEAR, so a download that is far smaller than expected is refused.
    if (entries.length < this.minEntries[regime]) {
      throw new SourceError(`${regime}: downloaded list has only ${entries.length} entries (expected at least ${this.minEntries[regime]})`);
    }
    if (previousCount !== null && entries.length < previousCount * MIN_RETAINED) {
      throw new SourceError(`${regime}: downloaded list shrank from ${previousCount} to ${entries.length} entries; keeping the previous copy`);
    }

    const meta: SnapshotMeta = {
      regime,
      fetchedAt: now.toISOString(),
      publishedAt: publishedAt ?? lastModified,
      sha256: hash.digest('hex'),
      sourceUrls: SOURCES[regime].map((f) => f.url),
      entryCount: entries.length,
    };
    await mkdir(this.dir(regime), { recursive: true });
    for (const file of SOURCES[regime]) await writeFile(join(this.dir(regime), file.name), raw[file.name]!);
    await writeFile(join(this.dir(regime), 'meta.json'), JSON.stringify(meta, null, 2));
    return { meta, texts, entries };
  }

  async load(regime: Regime, now: Date = new Date()): Promise<LoadedRegime> {
    const cached = await this.readCached(regime);
    const fresh = cached && now.getTime() - new Date(cached.meta.fetchedAt).getTime() < this.maxAgeMs;
    if (cached && fresh) {
      return { status: { ...cached.meta, stale: false }, entries: parseRegime(regime, cached.texts).entries };
    }
    try {
      const { meta, entries } = await this.fetchFresh(regime, now, cached?.meta.entryCount ?? null);
      return { status: { ...meta, stale: false }, entries };
    } catch (error) {
      if (!cached) throw error;
      console.error(`Using last good ${regime} list; refresh failed:`, (error as Error).message);
      return { status: { ...cached.meta, stale: true }, entries: parseRegime(regime, cached.texts).entries };
    }
  }

  async loadAll(now: Date = new Date()): Promise<{ loaded: LoadedRegime[]; failures: { regime: Regime; error: string }[] }> {
    const loaded: LoadedRegime[] = [];
    const failures: { regime: Regime; error: string }[] = [];
    for (const regime of REGIMES) {
      try {
        loaded.push(await this.load(regime, now));
      } catch (error) {
        failures.push({ regime, error: (error as Error).message });
      }
    }
    return { loaded, failures };
  }
}
