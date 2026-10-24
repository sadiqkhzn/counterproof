import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadEu } from './loaders/eu.ts';
import { loadOfac } from './loaders/ofac.ts';
import { loadUk } from './loaders/uk.ts';
import { loadUn } from './loaders/un.ts';
import { REGIMES, type ListEntry, type Regime } from './types.ts';

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

type SourceFile = { name: string; url: string; encoding: 'latin1' | 'utf8' };

export const SOURCES: Record<Regime, SourceFile[]> = {
  US: [
    { name: 'sdn.csv', url: 'https://www.treasury.gov/ofac/downloads/sdn.csv', encoding: 'latin1' },
    { name: 'alt.csv', url: 'https://www.treasury.gov/ofac/downloads/alt.csv', encoding: 'latin1' },
    { name: 'sdn_comments.csv', url: 'https://www.treasury.gov/ofac/downloads/sdn_comments.csv', encoding: 'latin1' },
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

async function download(file: SourceFile, fetchFn: FetchFn): Promise<{ bytes: Buffer; lastModified: string | null }> {
  let response: Response;
  try {
    response = await fetchFn(file.url, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      headers: { 'User-Agent': 'counterproof-sanctions-screener/0.1' },
      redirect: 'follow',
    });
  } catch (error) {
    throw new SourceError(`${file.url}: ${(error as Error).message}`);
  }
  if (!response.ok) throw new SourceError(`${file.url}: HTTP ${response.status}`);
  return { bytes: Buffer.from(await response.arrayBuffer()), lastModified: lastModifiedDate(response.headers.get('last-modified')) };
}

export type LoadedRegime = { status: RegimeStatus; entries: ListEntry[] };

export class ListStore {
  private readonly dataDir: string;
  private readonly fetchFn: FetchFn;
  private readonly maxAgeMs: number;

  constructor(options: { dataDir: string; fetchFn?: FetchFn; maxAgeMs?: number }) {
    this.dataDir = options.dataDir;
    this.fetchFn = options.fetchFn ?? fetch;
    this.maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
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

  private async fetchFresh(regime: Regime, now: Date): Promise<{ meta: SnapshotMeta; texts: Record<string, string>; entries: ListEntry[] }> {
    const hash = createHash('sha256');
    const texts: Record<string, string> = {};
    const raw: Record<string, Buffer> = {};
    let lastModified: string | null = null;
    for (const file of SOURCES[regime]) {
      const { bytes, lastModified: lm } = await download(file, this.fetchFn);
      hash.update(bytes);
      raw[file.name] = bytes;
      texts[file.name] = bytes.toString(file.encoding);
      lastModified ??= lm;
    }
    const { entries, publishedAt } = parseRegime(regime, texts);
    if (entries.length === 0) throw new SourceError(`${regime}: downloaded list parsed to zero entries`);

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
      const { meta, entries } = await this.fetchFresh(regime, now);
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
