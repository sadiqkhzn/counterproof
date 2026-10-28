// Saved counterparties, re-screened whenever a sanctions list publishes a new version. Entries belong to an owner
// identified only by the SHA-256 of a random key the client holds, so the store never learns who is watching what.

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Label, ScreenQuery, ScreenResult, ScreenerClient } from './screener.ts';

export type WatchEntry = {
  id: string;
  owner: string; // sha256 of the client's key
  query: ScreenQuery;
  added_at: string;
  label: Label | null;
  summary: string | null;
  lists_key: string | null; // the list versions the current label was computed against
  checked_at: string | null;
  // label changes only, newest last, so a quiet entry stays small
  history: { at: string; from: Label | null; to: Label; lists_key: string }[];
};

export class WatchlistError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const MAX_ENTRIES_PER_OWNER = 200;
// Anyone can make up a new browser key, so the store as a whole is capped too.
export const MAX_ENTRIES_TOTAL = 20_000;

// Same query whatever order its fields arrived in.
export const queryKey = (q: ScreenQuery) => JSON.stringify([q.q, q.type ?? null, q.dob ?? null, q.nationality ?? null]);
export const MAX_HISTORY = 50;

export const ownerOf = (key: string) => createHash('sha256').update(key).digest('hex');
export const listsKey = (lists: ScreenResult['lists']) => lists.map((l) => `${l.regime}:${l.sha256}`).sort().join(',');

// What the app needs from a watchlist, whichever store keeps it: this file, or Redis when instances run in parallel.
export type Watchlist = Pick<WatchlistStore, 'list' | 'add' | 'remove' | 'rescreen'>;

export class WatchlistStore {
  private readonly file: string;
  private entries: WatchEntry[] | null = null;
  private loading: Promise<WatchEntry[]> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private rescreening: Promise<WatchEntry[]> | null = null;

  private readonly maxTotal: number;

  constructor(file: string, options: { maxTotal?: number } = {}) {
    this.file = file;
    this.maxTotal = options.maxTotal ?? MAX_ENTRIES_TOTAL;
  }

  // The first load is shared: two requests arriving together on a fresh start must work on the same array.
  private load(): Promise<WatchEntry[]> {
    this.loading ??= readFile(this.file, 'utf8').then(
      (text) => (this.entries = JSON.parse(text) as WatchEntry[]),
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
          this.loading = null;
          throw error;
        }
        return (this.entries = []);
      },
    );
    return this.loading;
  }

  // Writes go through a temp file and a rename, one at a time, so a crash never leaves half a file. A failed write
  // does not block the ones after it.
  private save(): Promise<void> {
    const run = this.writing.catch(() => undefined).then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.tmp`;
      await writeFile(temp, JSON.stringify(this.entries, null, 1), { mode: 0o600 });
      await rename(temp, this.file);
    });
    this.writing = run.catch(() => undefined);
    return run;
  }

  async list(owner: string): Promise<WatchEntry[]> {
    return (await this.load()).filter((e) => e.owner === owner);
  }

  async add(owner: string, query: ScreenQuery, result: ScreenResult, now = new Date()): Promise<WatchEntry> {
    const entries = await this.load();
    const mine = entries.filter((e) => e.owner === owner);
    const same = mine.find((e) => queryKey(e.query) === queryKey(query));
    if (same) return same;
    if (mine.length >= MAX_ENTRIES_PER_OWNER) throw new WatchlistError('WATCHLIST_FULL', `a watchlist holds at most ${MAX_ENTRIES_PER_OWNER} entries`);
    if (entries.length >= this.maxTotal) throw new WatchlistError('STORE_FULL', 'the watchlist service is full; try again later');
    const entry: WatchEntry = {
      id: randomUUID(),
      owner,
      query,
      added_at: now.toISOString(),
      label: result.label,
      summary: result.summary,
      lists_key: listsKey(result.lists),
      checked_at: now.toISOString(),
      history: [],
    };
    entries.push(entry);
    try {
      await this.save();
    } catch (error) {
      entries.splice(entries.indexOf(entry), 1); // not saved, so not kept
      throw error;
    }
    return entry;
  }

  async remove(owner: string, id: string): Promise<boolean> {
    const entries = await this.load();
    const index = entries.findIndex((e) => e.id === id && e.owner === owner);
    if (index < 0) return false;
    const [removed] = entries.splice(index, 1);
    try {
      await this.save();
    } catch (error) {
      entries.splice(index, 0, removed!); // not saved, so not removed
      throw error;
    }
    return true;
  }

  // Re-screens every entry not yet checked against the current list versions. Returns the entries whose label changed.
  // One pass at a time: a pass still running when the next is due is joined, not duplicated.
  rescreen(screener: Pick<ScreenerClient, 'screen'>, currentListsKey: string, now = new Date()): Promise<WatchEntry[]> {
    this.rescreening ??= this.rescreenPass(screener, currentListsKey, now).finally(() => {
      this.rescreening = null;
    });
    return this.rescreening;
  }

  private async rescreenPass(screener: Pick<ScreenerClient, 'screen'>, currentListsKey: string, now: Date): Promise<WatchEntry[]> {
    const entries = await this.load();
    const changed: WatchEntry[] = [];
    let touched = false;
    for (const entry of entries.filter((e) => e.lists_key !== currentListsKey)) {
      let result: ScreenResult;
      try {
        result = await screener.screen(entry.query);
      } catch {
        continue; // try again on the next pass; the old label stays, with its old list versions
      }
      const key = listsKey(result.lists);
      if (result.label !== entry.label) {
        entry.history = [...entry.history, { at: now.toISOString(), from: entry.label, to: result.label, lists_key: key }].slice(-MAX_HISTORY);
        changed.push(entry);
      }
      entry.label = result.label;
      entry.summary = result.summary;
      entry.lists_key = key;
      entry.checked_at = now.toISOString();
      touched = true;
    }
    if (touched) await this.save();
    return changed;
  }
}
