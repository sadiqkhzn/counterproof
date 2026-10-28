// On Vercel the screener runs as short-lived instances with no timers between requests. A daily cron request
// downloads fresh lists into the shared store, and running instances notice the new copies on later requests.

import { timingSafeEqual } from 'node:crypto';
import type { ListProvenance } from './service.ts';
import type { ListStore } from './sources.ts';

// Vercel sends "Authorization: Bearer <CRON_SECRET>" with each cron request. Without a secret of reasonable
// length the endpoint stays closed: anyone could otherwise make it download all four lists.
export function cronAuthorized(header: string | undefined, secret: string | undefined): boolean {
  if (!secret || secret.length < 16 || !header) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// True when the shared store holds a different copy of any loaded list than the one in memory.
export async function listsChanged(store: Pick<ListStore, 'meta'>, loaded: ListProvenance[]): Promise<boolean> {
  for (const list of loaded) {
    const saved = await store.meta(list.regime);
    if (saved && (saved.sha256 !== list.sha256 || saved.fetchedAt !== list.fetched_at)) return true;
  }
  return false;
}

// At most one check per interval, started by a request and never awaited by it.
export class ReloadSchedule {
  private readonly intervalMs: number;
  private readonly now: () => number;
  private last: number;

  constructor(intervalMs: number, now: () => number = Date.now) {
    this.intervalMs = intervalMs;
    this.now = now;
    this.last = now();
  }

  due(): boolean {
    if (this.now() - this.last < this.intervalMs) return false;
    this.last = this.now();
    return true;
  }
}
