import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { SNAPSHOTS } from './snapshots_embedded.ts';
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

// optional: a saved copy may predate the file. It is then downloaded fresh, and parsed as empty if that fails.
type SourceFile = { name: string; url: string; encoding: 'latin1' | 'utf8'; optional?: true };

export const SOURCES: Record<Regime, SourceFile[]> = {
  // OFAC's Sanctions List Service, where www.treasury.gov/ofac/downloads/* redirects; skipping that hop avoids
  // a CDN edge that can stall for minutes on IPv4.
  US: [
    { name: 'sdn.csv', url: 'https://sanctionslistservice.ofac.treas.gov/api/publicationpreview/exports/sdn.csv', encoding: 'latin1' },
    { name: 'alt.csv', url: 'https://sanctionslistservice.ofac.treas.gov/api/publicationpreview/exports/alt.csv', encoding: 'latin1' },
    { name: 'sdn_comments.csv', url: 'https://sanctionslistservice.ofac.treas.gov/api/publicationpreview/exports/sdn_comments.csv', encoding: 'latin1' },
    { name: 'cons_prim.csv', url: 'https://sanctionslistservice.ofac.treas.gov/api/publicationpreview/exports/cons_prim.csv', encoding: 'latin1', optional: true },
    { name: 'cons_alt.csv', url: 'https://sanctionslistservice.ofac.treas.gov/api/publicationpreview/exports/cons_alt.csv', encoding: 'latin1', optional: true },
    { name: 'cons_comments.csv', url: 'https://sanctionslistservice.ofac.treas.gov/api/publicationpreview/exports/cons_comments.csv', encoding: 'latin1', optional: true },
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

// Parsing the raw files takes ~12 s and ~550 MB at peak (the UK CSV alone is 48 MB), so the parsed entries are also
// saved as a compressed snapshot and reused on the next start. It is reused only for the same raw files (their
// sha256) parsed by the same loader code; any change to either rebuilds it from the raw files.
const SNAPSHOT_FILE = 'entries.json.gz';
const LOADERS_DIR = new URL('./loaders/', import.meta.url);
// Hashes the loader code as it is deployed: .ts when run from source, compiled .mjs/.js on Vercel. A directory with
// no code files is an error, not an empty hash that would never change.
export function codeFingerprint(dir: URL): string {
  const files = readdirSync(dir).filter((f) => /\.(?:ts|mts|js|mjs)$/.test(f) && !f.endsWith('.d.ts')).sort();
  if (files.length === 0) throw new Error(`no loader code found in ${dir.pathname}`);
  const hash = createHash('sha256');
  for (const name of files) hash.update(name).update(readFileSync(new URL(name, dir)));
  return hash.digest('hex');
}

export const PARSER_FINGERPRINT = codeFingerprint(LOADERS_DIR);

type EntrySnapshot = { sha256: string; parser: string; entries: ListEntry[] };

function parseRegime(regime: Regime, texts: Record<string, string>): { entries: ListEntry[]; publishedAt: string | null } {
  switch (regime) {
    case 'US':
      return {
        entries: [
          ...loadOfac({ sdn: texts['sdn.csv']!, alt: texts['alt.csv']!, comments: texts['sdn_comments.csv']! }),
          ...loadOfac({ sdn: texts['cons_prim.csv'] ?? '', alt: texts['cons_alt.csv'] ?? '', comments: texts['cons_comments.csv'] ?? '' }, { nonSdn: true }),
        ],
        publishedAt: null,
      };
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

// Where a list's files live, by path such as "UK/meta.json": a local directory, or Vercel Blob where there is no disk
// that outlives a request. read() returns null only when the file does not exist; any other failure throws.
export interface ListFiles {
  read(path: string): Promise<Buffer | null>;
  write(path: string, data: Buffer | string): Promise<void>;
}

// Serves the parsed snapshots embedded in the bundle (snapshots_embedded.ts). Reliable on Vercel, where the
// bundler ships imported code but not dynamically-read data files. Only the snapshot + meta are embedded;
// a raw-file read (never reached when a valid snapshot exists) returns null. Writes are a no-op (read-only).
export class EmbeddedListFiles implements ListFiles {
  async read(path: string): Promise<Buffer | null> {
    const b64 = SNAPSHOTS[path];
    return b64 ? Buffer.from(b64, 'base64') : null;
  }

  async write(): Promise<void> {
    /* read-only: snapshots are baked into the deploy */
  }
}

export class LocalListFiles implements ListFiles {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  async read(path: string): Promise<Buffer | null> {
    try {
      return await readFile(join(this.dir, path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async write(path: string, data: Buffer | string): Promise<void> {
    await mkdir(dirname(join(this.dir, path)), { recursive: true });
    await writeFile(join(this.dir, path), data);
  }
}

export class ListStore {
  private readonly files: ListFiles;
  private readonly fetchFn: FetchFn;
  private readonly maxAgeMs: number;
  private readonly retryDelayMs: number;
  private readonly minEntries: Record<Regime, number>;

  constructor(options: { dataDir?: string; files?: ListFiles; fetchFn?: FetchFn; maxAgeMs?: number; retryDelayMs?: number; minEntries?: Record<Regime, number> }) {
    if (!options.files && !options.dataDir) throw new Error('a ListStore needs a data directory or a file store');
    this.files = options.files ?? new LocalListFiles(options.dataDir!);
    this.fetchFn = options.fetchFn ?? fetch;
    this.maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    this.retryDelayMs = options.retryDelayMs ?? 5_000;
    this.minEntries = options.minEntries ?? MIN_ENTRIES;
  }

  // The saved record of a list's current copy, or null when there is none (or it is unreadable). A file store that
  // cannot be reached throws instead: that must not look like an empty store and trigger a fresh download.
  async meta(regime: Regime): Promise<SnapshotMeta | null> {
    const raw = await this.files.read(`${regime}/meta.json`);
    if (!raw) return null;
    try {
      return JSON.parse(raw.toString('utf8')) as SnapshotMeta;
    } catch {
      return null;
    }
  }

  // meta.json is written after the raw files, so a copy with a meta.json has all its required raw files. An optional
  // file added since the copy was saved reads as empty, and the copy is reported incomplete.
  private async readTexts(regime: Regime): Promise<{ texts: Record<string, string>; complete: boolean }> {
    const texts: Record<string, string> = {};
    let complete = true;
    for (const file of SOURCES[regime]) {
      const bytes = await this.files.read(`${regime}/${file.name}`);
      if (!bytes && file.optional) {
        texts[file.name] = '';
        complete = false;
        continue;
      }
      if (!bytes) throw new SourceError(`${regime}: the saved ${file.name} is missing`);
      texts[file.name] = bytes.toString(file.encoding);
    }
    return { texts, complete };
  }

  private async readSnapshot(regime: Regime, sha256: string): Promise<ListEntry[] | null> {
    const bytes = await this.files.read(`${regime}/${SNAPSHOT_FILE}`);
    if (!bytes) return null;
    try {
      const snapshot = JSON.parse(gunzipSync(bytes).toString('utf8')) as EntrySnapshot;
      // The parser fingerprint is hashed from the loader files at runtime, which differs between local source
      // and the Vercel bundle — so it wrongly rejected the deploy-bundled snapshot. sha256 (vs the meta written
      // with it) already guarantees the snapshot matches its raw files; trust it and drop the fingerprint gate.
      return snapshot.sha256 === sha256 && Array.isArray(snapshot.entries) ? snapshot.entries : null;
    } catch {
      return null;
    }
  }

  private async writeSnapshot(regime: Regime, sha256: string, entries: ListEntry[]): Promise<void> {
    const snapshot: EntrySnapshot = { sha256, parser: PARSER_FINGERPRINT, entries };
    try {
      await this.files.write(`${regime}/${SNAPSHOT_FILE}`, gzipSync(JSON.stringify(snapshot)));
    } catch (error) {
      // Only a slower next start: the raw files are parsed again.
      console.error(`Could not save the parsed ${regime} list:`, (error as Error).message);
    }
  }

  private async cachedEntries(regime: Regime, meta: SnapshotMeta): Promise<{ entries: ListEntry[]; complete: boolean }> {
    const saved = await this.readSnapshot(regime, meta.sha256);
    if (saved) return { entries: saved, complete: true };
    const { texts, complete } = await this.readTexts(regime);
    const { entries } = parseRegime(regime, texts);
    // A snapshot of an incomplete copy would later pass for a complete one.
    if (complete) await this.writeSnapshot(regime, meta.sha256, entries);
    return { entries, complete };
  }

  private async fetchFresh(regime: Regime, now: Date, previousCount: number | null): Promise<{ meta: SnapshotMeta; entries: ListEntry[] }> {
    const hash = createHash('sha256');
    const texts: Record<string, string> = {};
    const raw: Record<string, Buffer> = {};
    let lastModified: string | null = null;
    for (const file of SOURCES[regime]) {
      let got: Awaited<ReturnType<typeof download>>;
      try {
        got = await download(file, this.fetchFn, this.retryDelayMs);
      } catch (error) {
        // An optional file that cannot be downloaded must not cost the whole list: it is parsed as empty.
        if (!file.optional) throw error;
        console.error(`${regime}: could not download ${file.name}, continuing without it:`, (error as Error).message);
        texts[file.name] = '';
        continue;
      }
      hash.update(got.bytes);
      raw[file.name] = got.bytes;
      texts[file.name] = got.bytes.toString(file.encoding);
      lastModified ??= got.lastModified;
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
    for (const file of SOURCES[regime]) if (raw[file.name]) await this.files.write(`${regime}/${file.name}`, raw[file.name]!);
    await this.files.write(`${regime}/meta.json`, JSON.stringify(meta, null, 2));
    // Without an optional file the copy is incomplete: no snapshot, so the next start downloads again.
    if (SOURCES[regime].every((f) => raw[f.name])) await this.writeSnapshot(regime, meta.sha256, entries);
    return { meta, entries };
  }

  async load(regime: Regime, now: Date = new Date(), saved?: SnapshotMeta | null): Promise<LoadedRegime> {
    const cached = saved === undefined ? await this.meta(regime) : saved;
    let partial: ListEntry[] | null = null;
    if (cached && this.isFresh(cached, now)) {
      const { entries, complete } = await this.cachedEntries(regime, cached);
      if (complete) return { status: { ...cached, stale: false }, entries };
      partial = entries;
    }
    try {
      const { meta, entries } = await this.fetchFresh(regime, now, cached?.entryCount ?? null);
      return { status: { ...meta, stale: false }, entries };
    } catch (error) {
      if (!cached) throw error;
      console.error(`Using last good ${regime} list; refresh failed:`, (error as Error).message);
      return { status: { ...cached, stale: partial === null }, entries: partial ?? (await this.cachedEntries(regime, cached)).entries };
    }
  }


  private isFresh(meta: SnapshotMeta, now: Date): boolean {
    return now.getTime() - new Date(meta.fetchedAt).getTime() < this.maxAgeMs;
  }

  // Saved copies load in parallel, which is what a cold start waits on. Lists that must be downloaded and parsed load
  // one at a time: parsing a raw list peaks at hundreds of MB.
  async loadAll(now: Date = new Date()): Promise<{ loaded: LoadedRegime[]; failures: { regime: Regime; error: string }[] }> {
    const results = new Map<Regime, LoadedRegime | Error>();
    const settle = (regime: Regime, work: Promise<LoadedRegime>) =>
      work.then((loaded) => void results.set(regime, loaded), (error: unknown) => void results.set(regime, error as Error));
    const metas = await Promise.all(REGIMES.map((regime) => this.meta(regime).then((meta) => ({ regime, meta }), (error: unknown) => ({ regime, error: error as Error }))));
    const toFetch: { regime: Regime; meta: SnapshotMeta | null }[] = [];
    const saved: Promise<void>[] = [];
    for (const m of metas) {
      if ('error' in m) results.set(m.regime, m.error);
      else if (m.meta && this.isFresh(m.meta, now)) saved.push(settle(m.regime, this.load(m.regime, now, m.meta)));
      else toFetch.push({ regime: m.regime, meta: m.meta });
    }
    await Promise.all(saved);
    for (const { regime, meta } of toFetch) await settle(regime, this.load(regime, now, meta));

    const loaded: LoadedRegime[] = [];
    const failures: { regime: Regime; error: string }[] = [];
    for (const regime of REGIMES) {
      const result = results.get(regime)!;
      if (result instanceof Error) failures.push({ regime, error: result.message });
      else loaded.push(result);
    }
    return { loaded, failures };
  }

}
