// A lasting record of each request, so how the miner answered during a Telegraph scoring round can be checked
// afterwards: Vercel's Hobby plan keeps runtime logs for about an hour, and a round covers several.
// Records go to Redis, one list per UTC day. They used to be one Blob file each, but every upload is a Blob
// "advanced operation" and every read a "simple" one; Hobby allows 2,000 and 10,000 a month, and going over locks
// the store, which holds the sanctions lists, for 30 days.
// Screening queries are names of people, so a record keeps which parameters were sent and the name's length, never
// the name itself.

import type { IncomingMessage } from 'node:http';
import { waitUntil } from '@vercel/functions';

export const REQUEST_LOG_PREFIX = 'requests:';
// Records expire after 45 days, past the end of the hackathon.
const KEEP_SECONDS = 45 * 24 * 3600;
// A cap per instance and day keeps a flood of requests from using up the store's monthly commands; the miner
// normally serves a few dozen requests a day.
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

export type Write = (key: string, body: string) => Promise<unknown>;

type RedisEnv = { KV_REST_API_URL?: string; KV_REST_API_TOKEN?: string };

// Appends to a day's list over Upstash's REST API, or null when no Redis store is connected (then nothing is logged).
export function redisWriter(env: RedisEnv = process.env, fetchFn: typeof fetch = fetch): Write | null {
  const { KV_REST_API_URL: url, KV_REST_API_TOKEN: token } = env;
  if (!url || !token) return null;
  return async (key, body) => {
    const response = await fetchFn(`${url}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify([['RPUSH', key, body], ['EXPIRE', key, String(KEEP_SECONDS)]]),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`redis: status ${response.status}`);
  };
}

export class RequestLog {
  private readonly write: Write;
  private day = '';
  private written = 0;
  private served = 0;

  constructor(write: Write) {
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
    waitUntil(this.write(`${REQUEST_LOG_PREFIX}${day}`, JSON.stringify(record)).catch((error: unknown) => console.error('Could not save the request record:', (error as Error).message)));
  }
}
