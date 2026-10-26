import type { IncomingMessage } from 'node:http';
import type { ScreenQuery, ScreenerClient } from '../../packages/engine/src/screener.ts';
import { ScreenerError } from '../../packages/engine/src/screener.ts';
import { ownerOf, WatchlistError, type WatchEntry, type WatchlistStore } from '../../packages/engine/src/watchlist.ts';
import { ApiError, readJson, text } from './api.ts';

export type WatchDeps = { store: WatchlistStore; screener: Pick<ScreenerClient, 'screen'> };

const TYPES = new Set(['individual', 'entity', 'vessel', 'aircraft']);

// The browser makes up a random key and keeps it; the server only ever stores its hash.
export function ownerFrom(req: IncomingMessage): string {
  const key = req.headers['x-watchlist-key'];
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(key)) {
    throw new ApiError(401, 'NO_WATCHLIST_KEY', 'send a random X-Watchlist-Key of 32 to 128 letters, digits, - or _');
  }
  return ownerOf(key);
}

// What a client sees: never the owner hash.
const view = ({ owner: _owner, ...entry }: WatchEntry) => entry;

export async function listWatch(deps: WatchDeps, req: IncomingMessage): Promise<unknown> {
  return { entries: (await deps.store.list(ownerFrom(req))).map(view) };
}

export async function addWatch(deps: WatchDeps, req: IncomingMessage): Promise<unknown> {
  const owner = ownerFrom(req);
  const body = await readJson(req, 4_000);
  const input = text(body, 'input', 200);
  if (!input) throw new ApiError(400, 'MISSING_INPUT', 'enter what to watch');
  const type = text(body, 'type', 20);
  if (type && !TYPES.has(type)) throw new ApiError(400, 'INVALID_TYPE', 'type must be individual, entity, vessel or aircraft');
  const query: ScreenQuery = { q: input };
  if (type) query.type = type as ScreenQuery['type'];
  const dob = text(body, 'dob', 10);
  if (dob) query.dob = dob;
  const nationality = text(body, 'nationality', 60);
  if (nationality) query.nationality = nationality;
  try {
    // Screened once now, so the entry starts with a label and the list versions it was checked against.
    return { entry: view(await deps.store.add(owner, query, await deps.screener.screen(query))) };
  } catch (error) {
    if (error instanceof WatchlistError) throw new ApiError(409, error.code, error.message);
    if (error instanceof ScreenerError) throw new ApiError(error.code.startsWith('LISTS_') || error.code === 'UNREACHABLE' ? 503 : 400, error.code, error.message);
    throw error;
  }
}

export async function removeWatch(deps: WatchDeps, req: IncomingMessage, id: string): Promise<unknown> {
  if (!(await deps.store.remove(ownerFrom(req), id))) throw new ApiError(404, 'NOT_FOUND', 'no such watchlist entry');
  return { removed: id };
}
