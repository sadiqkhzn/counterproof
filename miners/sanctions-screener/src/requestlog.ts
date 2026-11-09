// A lasting record of each request, so how the miner answered during a Telegraph scoring round can be checked
// afterwards: Vercel's Hobby plan keeps runtime logs for about an hour, and a round covers several.
// Screening queries are names of people, so a record keeps which parameters were sent and the name's length, never
// the name itself.

import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { put } from '@vercel/blob';
import { waitUntil } from '@vercel/functions';

export const REQUEST_LOG_PREFIX = 'requests/';
// Each record is one Blob write. A cap per instance and day keeps a flood of requests from using up the store's
// monthly operations; the miner normally serves a few dozen requests a day.
const DAILY_LIMIT = 500;

export type RequestRecord = {
  at: string;
  method: string;
  path: string;
  status: number;
  ms: number;
  // The first request an instance served: it may have waited for the lists to load.
  cold: boolean;
  // For a cold request on Vercel: how long the instance spent loading the lists before it could answer.
  boot?: { load_ms: number; build_ms: number } | null;
  // The error code of a failed request (INVALID_DOB, LISTS_LOADING ...), never its message.
  error_code?: string | null;
  // Size and sha256 of the JSON answer sent back (never the answer itself).
  response?: { bytes: number; sha256: string } | null;
  // Query parameter names, or null for a POST body (not read twice).
  params: string[] | null;
  name_length: number | null;
  user_agent: string | null;
  // Where the caller is, from Vercel's headers: its country and the edge location it reached ("AU syd1"), never its IP.
  origin?: string | null;
};

const header = (req: IncomingMessage, name: string): string | undefined => {
  const value = req.headers[name];
  return (Array.isArray(value) ? value[0] : value)?.slice(0, 40);
};

// x-vercel-id starts with the edge location the request entered, e.g. "syd1::iad1::...".
function origin(req: IncomingMessage): string | null {
  const parts = [header(req, 'x-vercel-ip-country'), header(req, 'x-vercel-id')?.split('::')[0]].filter(Boolean);
  return parts.length ? parts.join(' ') : null;
}

export function describeRequest(req: IncomingMessage): Pick<RequestRecord, 'params' | 'name_length' | 'user_agent' | 'origin'> {
  const userAgent = req.headers['user-agent']?.slice(0, 200) ?? null;
  const from = origin(req);
  if (req.method !== 'GET') return { params: null, name_length: null, user_agent: userAgent, origin: from };
  let query: URLSearchParams;
  try {
    query = new URL(req.url ?? '/', 'http://localhost').searchParams;
  } catch {
    return { params: null, name_length: null, user_agent: userAgent, origin: from };
  }
  const name = query.get('name') ?? query.get('q');
  return { params: [...new Set(query.keys())].sort(), name_length: name === null ? null : name.length, user_agent: userAgent, origin: from };
}

export class RequestLog {
  private readonly write: (path: string, body: string) => Promise<unknown>;
  private day = '';
  private written = 0;
  private served = 0;

  constructor(write: (path: string, body: string) => Promise<unknown> = (path, body) =>
    put(path, body, { access: 'private', addRandomSuffix: false, contentType: 'application/json' })) {
    this.write = write;
  }

  // True once per instance: for the first request it serves.
  takeCold(): boolean {
    return this.served++ === 0;
  }

  // Saves the record without delaying the response; on Vercel the instance is kept alive until the write ends.
  record(record: RequestRecord): void {
    const day = record.at.slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.written = 0;
    }
    if (this.written >= DAILY_LIMIT) return;
    this.written++;
    const path = `${REQUEST_LOG_PREFIX}${day}/${record.at}-${randomUUID().slice(0, 8)}.json`;
    waitUntil(this.write(path, JSON.stringify(record)).catch((error: unknown) => console.error('Could not save the request record:', (error as Error).message)));
  }
}
