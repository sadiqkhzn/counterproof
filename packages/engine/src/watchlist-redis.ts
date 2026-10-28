// The watchlist in Redis, for app instances that run in parallel (Vercel). Same behaviour as the file store: an
// owner is only the hash of a key the client holds, entries are capped per owner and in total, and a re-screen
// updates entries without bringing back one that was removed meanwhile.

import { createHash, randomUUID } from 'node:crypto';
import type { UpstashRedis } from './redis.ts';
import type { ScreenQuery, ScreenResult, ScreenerClient } from './screener.ts';
import { listsKey, MAX_ENTRIES_PER_OWNER, MAX_ENTRIES_TOTAL, MAX_HISTORY, queryKey, WatchlistError, type Watchlist, type WatchEntry } from './watchlist.ts';

// Duplicate check, both caps and the three writes in one step, so parallel adds cannot pass a cap together or
// save the same query twice. KEYS: entries hash, owner's id set, dedupe key. ARGV: id, entry, per-owner cap, total cap.
const ADD = `local existing = redis.call('GET', KEYS[3])
if existing then return {'EXISTS', existing} end
if redis.call('SCARD', KEYS[2]) >= tonumber(ARGV[3]) then return {'OWNER_FULL'} end
if redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[4]) then return {'STORE_FULL'} end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
redis.call('SADD', KEYS[2], ARGV[1])
redis.call('SET', KEYS[3], ARGV[1])
return {'ADDED', ARGV[1]}`;

const REMOVE = `if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 0 then return 0 end
redis.call('HDEL', KEYS[1], ARGV[1])
redis.call('SREM', KEYS[2], ARGV[1])
redis.call('DEL', KEYS[3])
return 1`;

// Only an entry that still exists is updated.
const UPDATE = `if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0 then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
return 1`;

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

export class RedisWatchlist implements Watchlist {
  private readonly redis: Pick<UpstashRedis, 'command'>;
  private readonly tag: string;
  private readonly maxTotal: number;
  private readonly budgetMs: number;
  private rescreening: Promise<WatchEntry[]> | null = null;

  // All keys share one hash tag, so the multi-key scripts work on clustered Redis too. A pass stops after budgetMs
  // (a cron request has a time limit) and the next pass continues where it stopped.
  constructor(redis: Pick<UpstashRedis, 'command'>, options: { namespace?: string; maxTotal?: number; budgetMs?: number } = {}) {
    this.redis = redis;
    this.tag = `{${options.namespace ?? 'counterproof:watchlist'}}`;
    this.maxTotal = options.maxTotal ?? MAX_ENTRIES_TOTAL;
    this.budgetMs = options.budgetMs ?? 240_000;
  }

  private get entriesKey(): string {
    return `${this.tag}:entries`;
  }

  private ownerKey(owner: string): string {
    return `${this.tag}:owner:${owner}`;
  }

  private dedupeKey(owner: string, query: ScreenQuery): string {
    return `${this.tag}:dedupe:${owner}:${sha(queryKey(query)).slice(0, 32)}`;
  }

  private async get(id: string): Promise<WatchEntry | null> {
    const raw = await this.redis.command<string | null>(['HGET', this.entriesKey, id]);
    return raw ? (JSON.parse(raw) as WatchEntry) : null;
  }

  async list(owner: string): Promise<WatchEntry[]> {
    const ids = await this.redis.command<string[]>(['SMEMBERS', this.ownerKey(owner)]);
    if (ids.length === 0) return [];
    const raw = await this.redis.command<(string | null)[]>(['HMGET', this.entriesKey, ...ids]);
    return raw
      .filter((r): r is string => r !== null)
      .map((r) => JSON.parse(r) as WatchEntry)
      .filter((e) => e.owner === owner)
      .sort((a, b) => a.added_at.localeCompare(b.added_at));
  }

  async add(owner: string, query: ScreenQuery, result: ScreenResult, now = new Date()): Promise<WatchEntry> {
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
    const keys = [this.entriesKey, this.ownerKey(owner), this.dedupeKey(owner, query)];
    const [outcome, id] = await this.redis.command<string[]>(['EVAL', ADD, keys.length, ...keys, entry.id, JSON.stringify(entry), MAX_ENTRIES_PER_OWNER, this.maxTotal]);
    if (outcome === 'OWNER_FULL') throw new WatchlistError('WATCHLIST_FULL', `a watchlist holds at most ${MAX_ENTRIES_PER_OWNER} entries`);
    if (outcome === 'STORE_FULL') throw new WatchlistError('STORE_FULL', 'the watchlist service is full; try again later');
    if (outcome === 'EXISTS') {
      const existing = await this.get(id!);
      if (existing) return existing;
    }
    return entry;
  }

  async remove(owner: string, id: string): Promise<boolean> {
    const entry = await this.get(id);
    if (!entry || entry.owner !== owner) return false;
    const keys = [this.entriesKey, this.ownerKey(owner), this.dedupeKey(owner, entry.query)];
    return (await this.redis.command<number>(['EVAL', REMOVE, keys.length, ...keys, id])) === 1;
  }

  rescreen(screener: Pick<ScreenerClient, 'screen'>, currentListsKey: string, now = new Date()): Promise<WatchEntry[]> {
    this.rescreening ??= this.rescreenPass(screener, currentListsKey, now).finally(() => {
      this.rescreening = null;
    });
    return this.rescreening;
  }

  private async rescreenPass(screener: Pick<ScreenerClient, 'screen'>, currentListsKey: string, now: Date): Promise<WatchEntry[]> {
    const deadline = Date.now() + this.budgetMs;
    const changed: WatchEntry[] = [];
    let cursor = '0';
    do {
      const [next, flat] = await this.redis.command<[string, string[]]>(['HSCAN', this.entriesKey, cursor, 'COUNT', 200]);
      cursor = next;
      for (let i = 1; i < flat.length; i += 2) {
        if (Date.now() > deadline) return changed;
        const entry = JSON.parse(flat[i]!) as WatchEntry;
        if (entry.lists_key === currentListsKey) continue;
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
        await this.redis.command(['EVAL', UPDATE, 1, this.entriesKey, entry.id, JSON.stringify(entry)]);
      }
    } while (cursor !== '0');
    return changed;
  }
}
