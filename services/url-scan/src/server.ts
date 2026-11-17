import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { UrlScanner, UrlInputError, type FetchLike } from './scan.ts';

const MINER_YAML = (() => { try { return readFileSync(new URL('../telegraph.yaml', import.meta.url)); } catch { return null; } })();

const defaultFetch: FetchLike = (url, init = {}) =>
  fetch(url, { ...(init as RequestInit), signal: AbortSignal.timeout(12_000) }) as unknown as Promise<ReturnType<FetchLike> extends Promise<infer R> ? R : never>;

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

export function createHandler(scanner: UrlScanner) {
  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let url: URL;
    try { url = new URL(req.url ?? '/', 'http://localhost'); } catch { send(res, 400, { error: { code: 'BAD_REQUEST_TARGET', message: 'the request path could not be read' } }); return; }
    if (req.method !== 'GET') { send(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'use GET' } }); return; }
    if (url.pathname === '/healthz') { send(res, 200, { ok: true }); return; }
    if (url.pathname === '/telegraph.yaml' && MINER_YAML) {
      res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
      res.end(MINER_YAML); return;
    }
    if (url.pathname === '/url-scan' || url.pathname === '/scan') {
      try { send(res, 200, await scanner.verify(Object.fromEntries(url.searchParams))); }
      catch (error) {
        if (error instanceof UrlInputError) { send(res, 400, { error: { code: error.code, message: error.message } }); return; }
        send(res, 502, { error: { code: 'UPSTREAM', message: 'a threat source could not be read; retry shortly' } });
      }
      return;
    }
    send(res, 404, { error: { code: 'NOT_FOUND', message: 'Use GET /url-scan?url=https://… or GET /healthz' } });
  };
}

const handler = createHandler(new UrlScanner(defaultFetch));
const port = Number(process.env.PORT ?? 8099);
createServer((req, res) => { void handler(req, res); }).listen(port, () => console.log(`url-scan listening on :${port}`));
