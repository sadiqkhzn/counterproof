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
const MAX_VERIFY_BODY = 512_000;

// Node accepts request targets that new URL() rejects ("//[", "//x:99999"). Parsing them must never throw:
// an exception in the access logger would take the whole process down.
export function requestPath(rawUrl: string | undefined): string | null {
  try {
    return new URL(rawUrl ?? '/', 'http://localhost').pathname;
  } catch {
    return null;
  }
}

export function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

export async function readJson(req: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  if (!(req.headers['content-type'] ?? '').includes('application/json')) throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'send JSON');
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
      const status = error.code === 'LISTS_LOADING' || error.code === 'LISTS_INCOMPLETE' || error.code === 'UNREACHABLE' ? 503 : 400;
      throw new ApiError(status, error.code, error.message);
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
  return verifyPack(pack, deps.signals);
}

// A small per-client budget: each check can buy from Telegraph, so one client cannot drain the daily cap.
export class RateLimiter {
  private readonly perMinute: number;
  private readonly hits = new Map<string, number[]>();
  constructor(perMinute: number) {
    this.perMinute = perMinute;
  }

  allow(client: string, now = Date.now()): boolean {
    if (this.hits.size > 10_000) {
      for (const [key, times] of this.hits) if (times.every((t) => now - t >= 60_000)) this.hits.delete(key);
    }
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
