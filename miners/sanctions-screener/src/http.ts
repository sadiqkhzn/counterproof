import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { InputError } from './request.ts';
import { IncompleteListsError, type ScreeningService } from './service.ts';

const MAX_BODY_BYTES = 10_000;

// Node accepts request targets that new URL() rejects ("//[", "//x:99999"). Parsing them must never throw:
// an exception in the access logger would take the whole process down.
export function requestPath(rawUrl: string | undefined): string | null {
  try {
    return new URL(rawUrl ?? '/', 'http://localhost').pathname;
  } catch {
    return null;
  }
}

// The error code of each failed response, for the request log; the message can quote the caller's input, the code cannot.
const errorCodes = new WeakMap<ServerResponse, string>();

export function errorCode(res: ServerResponse): string | null {
  return errorCodes.get(res) ?? null;
}

// The size and sha256 of each JSON response, for the request log: what the network received can be matched later to
// an answer re-created from the same request, without keeping the answer (it names the screened party).
const digests = new WeakMap<ServerResponse, { bytes: number; sha256: string }>();

export function responseDigest(res: ServerResponse): { bytes: number; sha256: string } | null {
  return digests.get(res) ?? null;
}

export function send(res: ServerResponse, status: number, body: unknown): void {
  const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
  if (typeof code === 'string') errorCodes.set(res, code);
  const text = JSON.stringify(body);
  digests.set(res, { bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') });
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(text);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if ((req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase() !== 'application/json') {
    throw new InputError('UNSUPPORTED_MEDIA_TYPE', 'POST /screen expects Content-Type: application/json');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new InputError('BODY_TOO_LARGE', `request body is limited to ${MAX_BODY_BYTES} bytes`);
    chunks.push(chunk as Buffer);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new InputError('INVALID_JSON', 'request body is not valid JSON');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new InputError('INVALID_JSON', 'request body must be a JSON object');
  return body as Record<string, unknown>;
}

// The miner's own Telegraph config, served so the registry can read it from a public URL (the repository is private).
const MINER_YAML = (() => {
  try {
    return readFileSync(new URL('../telegraph.yaml', import.meta.url));
  } catch {
    return null;
  }
})();

export function createHandler(getService: () => ScreeningService | null) {
  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = requestPath(req.url);
    if (path === null) {
      send(res, 400, { error: { code: 'BAD_REQUEST_TARGET', message: 'the request path could not be read' } });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');

    if (req.method === 'GET' && url.pathname === '/telegraph.yaml' && MINER_YAML) {
      res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' });
      res.end(MINER_YAML);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/healthz') {
      // Not ready until the lists are loaded, so callers are not routed to a miner that can only answer 503.
      const ready = getService() !== null;
      send(res, ready ? 200 : 503, { ok: ready });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/lists') {
      const service = getService();
      if (!service) {
        send(res, 503, { error: { code: 'LISTS_LOADING', message: 'Sanctions lists are still loading; retry shortly' } });
        return;
      }
      send(res, 200, { loaded_at: service.loadedAt, lists: service.lists, unavailable: service.missingRegimes });
      return;
    }

    // /screen gives the full evidence; /verdict the short form the Telegraph network scores (see VerdictResponse).
    if ((url.pathname === '/screen' || url.pathname === '/verdict') && (req.method === 'GET' || req.method === 'POST')) {
      const service = getService();
      if (!service) {
        send(res, 503, { error: { code: 'LISTS_LOADING', message: 'Sanctions lists are still loading; retry shortly' } });
        return;
      }
      try {
        const raw = req.method === 'GET' ? Object.fromEntries(url.searchParams) : await readJson(req);
        send(res, 200, url.pathname === '/verdict' ? service.verdict(raw) : service.screen(raw));
      } catch (error) {
        if (error instanceof IncompleteListsError) {
          send(res, 503, { error: { code: 'LISTS_INCOMPLETE', message: error.message, missing: error.missing } });
          return;
        }
        if (!(error instanceof InputError)) throw error;
        const status = error.code === 'BODY_TOO_LARGE' ? 413 : error.code === 'UNSUPPORTED_MEDIA_TYPE' ? 415 : 400;
        send(res, status, { error: { code: error.code, message: error.message } });
      }
      return;
    }

    send(res, 404, { error: { code: 'NOT_FOUND', message: 'Use GET or POST /screen or /verdict, GET /lists or GET /healthz' } });
  };
}
