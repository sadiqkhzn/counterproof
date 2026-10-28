import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { runCheck, type CheckDeps } from '../../packages/engine/src/check.ts';
import { verifyPack, type Pack } from '../../packages/engine/src/pack.ts';
import { ScreenerError } from '../../packages/engine/src/screener.ts';
import type { TelegraphClient } from '../../packages/engine/src/telegraph.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type AppDeps = CheckDeps & {
  signals: Pick<TelegraphClient, 'signal'>;
  status: () => Promise<unknown>;
  now?: () => Date;
};

const TYPES = new Set(['individual', 'entity', 'vessel', 'aircraft']);
const MAX_CHECK_BODY = 4_000;
const MAX_VERIFY_BODY = 256_000;
// A pack holds one or two purchases; each one is looked up on the Telegraph node during verification.
const MAX_PACK_PURCHASES = 10;
const MAX_PACK_LISTS = 8;

// Node accepts request targets that new URL() rejects ("//[", "//x:99999"). Parsing them must never throw:
// an exception in the access logger would take the whole process down.
export function requestPath(rawUrl: string | undefined): string | null {
  try {
    return new URL(rawUrl ?? '/', 'http://localhost').pathname;
  } catch {
    return null;
  }
}

// Sent with every response. The page loads only its own files; inline style attributes are allowed because the
// page sets a few (score bars, animation order), inline scripts are not.
export const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};

// Vercel sends "Authorization: Bearer <CRON_SECRET>" with each cron request. Without a secret of reasonable length
// the cron routes stay closed.
export function cronAuthorized(header: string | undefined, secret: string | undefined): boolean {
  if (!secret || secret.length < 16 || !header) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// A page on another site can make a visitor's browser POST here without a CORS preflight (for example with
// Content-Type text/plain), and each /api/check may buy from Telegraph. Browsers mark such requests; API clients
// such as the SDK and the MCP server send neither header and are unaffected.
export function refuseCrossSite(req: IncomingMessage): void {
  if (req.headers['sec-fetch-site'] === 'cross-site') throw new ApiError(403, 'CROSS_SITE', 'requests from other websites are not accepted');
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    let host: string | null = null;
    try {
      host = new URL(origin).host;
    } catch {
      host = null;
    }
    if (host !== req.headers.host) throw new ApiError(403, 'CROSS_SITE', 'requests from other websites are not accepted');
  } else if (origin === 'null') {
    throw new ApiError(403, 'CROSS_SITE', 'requests from other websites are not accepted');
  }
}

export function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

export async function readJson(req: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  // Exactly application/json: "text/plain;charset=application/json" needs no preflight and must not pass.
  const mediaType = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (mediaType !== 'application/json') throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'send JSON with Content-Type: application/json');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new ApiError(413, 'BODY_TOO_LARGE', `request body is limited to ${limit} bytes`);
    chunks.push(chunk as Buffer);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new ApiError(400, 'INVALID_JSON', 'request body must be a JSON object');
}

export const text = (body: Record<string, unknown>, key: string, max: number): string | undefined => {
  const value = body[key];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > max) throw new ApiError(400, 'INVALID_INPUT', `${key} must be text of at most ${max} characters`);
  return value.trim() || undefined;
};

// The screener's own input errors are the user's to fix (400); lists still loading or the screener unreachable are
// temporary (503); anything else is the screener failing, not the user (502).
export function screenerStatus(code: string): number {
  if (code.startsWith('INVALID_') || code === 'MISSING_INPUT' || code === 'INPUT_TOO_LONG') return 400;
  if (code.startsWith('LISTS_') || code === 'UNREACHABLE') return 503;
  return 502;
}

export async function handleCheck(deps: AppDeps, req: IncomingMessage): Promise<unknown> {
  const body = await readJson(req, MAX_CHECK_BODY);
  const input = text(body, 'input', 200);
  if (!input) throw new ApiError(400, 'MISSING_INPUT', 'enter a company, person, vessel IMO number, LEI or wallet address');
  const type = text(body, 'type', 20);
  if (type && !TYPES.has(type)) throw new ApiError(400, 'INVALID_TYPE', 'type must be individual, entity, vessel or aircraft');
  try {
    return await runCheck(
      deps,
      { input, type: type as 'individual' | 'entity' | 'vessel' | 'aircraft' | undefined, dob: text(body, 'dob', 10), nationality: text(body, 'nationality', 60) },
      deps.now?.(),
    );
  } catch (error) {
    if (error instanceof ScreenerError) {
      // The screener's own input errors (bad date of birth, unknown country) are the user's to fix.
      throw new ApiError(screenerStatus(error.code), error.code, error.message);
    }
    throw error;
  }
}

export async function handleVerify(deps: AppDeps, req: IncomingMessage): Promise<unknown> {
  const body = await readJson(req, MAX_VERIFY_BODY);
  const pack = (body.pack ?? body) as Pack;
  if (typeof pack.digest !== 'string' || !Array.isArray(pack.lists) || !Array.isArray(pack.purchases)) {
    throw new ApiError(400, 'NOT_A_PACK', 'this is not a Counterproof audit pack');
  }
  if (pack.purchases.length > MAX_PACK_PURCHASES || pack.lists.length > MAX_PACK_LISTS) {
    throw new ApiError(400, 'PACK_TOO_LARGE', `a pack holds at most ${MAX_PACK_PURCHASES} purchases and ${MAX_PACK_LISTS} list versions`);
  }
  return verifyPack(pack, deps.signals);
}

// A sliding one-minute window per key. Memory is bounded: expired keys are pruned at most once a second, and past
// MAX_KEYS new keys are refused until room frees up, so rotating addresses cannot grow it without limit.
const MAX_KEYS = 50_000;

export class RateLimiter {
  private readonly perMinute: number;
  private readonly hits = new Map<string, number[]>();
  private lastPrune = 0;
  constructor(perMinute: number) {
    this.perMinute = perMinute;
  }

  allow(client: string, now = Date.now()): boolean {
    if (this.hits.size > 1_000 && now - this.lastPrune > 1_000) {
      this.lastPrune = now;
      for (const [key, times] of this.hits) if (times.every((t) => now - t >= 60_000)) this.hits.delete(key);
    }
    if (!this.hits.has(client) && this.hits.size >= MAX_KEYS) return false;
    const recent = (this.hits.get(client) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= this.perMinute) {
      this.hits.set(client, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(client, recent);
    return true;
  }
}

// Who a request is from, for rate limiting. Behind a hosting proxy every request arrives from the proxy, so the
// client address is read from the one header that proxy sets (configured by name, never trusted by default).
// IPv6 clients are grouped by /64, the block a single customer usually controls.
export function clientKey(req: IncomingMessage, trustedHeader: string | null): string {
  const fromHeader = trustedHeader ? req.headers[trustedHeader.toLowerCase()] : undefined;
  const raw = (typeof fromHeader === 'string' && fromHeader.trim() ? fromHeader.split(',')[0]!.trim() : req.socket.remoteAddress) ?? 'unknown';
  const address = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  if (!address.includes(':')) return address;
  const [head = '', tail = ''] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = address.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
