import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { FilingCounter, FilingInputError } from './filings.ts';

const TRUTH_SOURCE_YAML = (() => {
  try { return readFileSync(new URL('../truth-source.yaml', import.meta.url)); } catch { return null; }
})();
const MINER_YAML = (() => {
  try { return readFileSync(new URL('../telegraph.yaml', import.meta.url)); } catch { return null; }
})();

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

export function createHandler(counter: FilingCounter) {
  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let url: URL;
    try { url = new URL(req.url ?? '/', 'http://localhost'); } catch { send(res, 400, { error: { code: 'BAD_REQUEST_TARGET', message: 'the request path could not be read' } }); return; }
    if (req.method !== 'GET') { send(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'use GET' } }); return; }
    if (url.pathname === '/healthz') { send(res, 200, { ok: true }); return; }
    if (url.pathname === '/truth-source.yaml' && TRUTH_SOURCE_YAML) {
      res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
      res.end(TRUTH_SOURCE_YAML);
      return;
    }
    if (url.pathname === '/telegraph.yaml' && MINER_YAML) {
      res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
      res.end(MINER_YAML);
      return;
    }
    if (url.pathname === '/filings') {
      try {
        send(res, 200, await counter.count(Object.fromEntries(url.searchParams)));
      } catch (error) {
        if (error instanceof FilingInputError) { send(res, 400, { error: { code: error.code, message: error.message } }); return; }
        send(res, 502, { error: { code: 'UPSTREAM', message: 'SEC EDGAR could not be read; retry shortly' } });
      }
      return;
    }
    send(res, 404, { error: { code: 'NOT_FOUND', message: 'Use GET /filings?entity=…&form=…&period=… or GET /healthz' } });
  };
}

const handler = createHandler(new FilingCounter());
const port = Number(process.env.PORT ?? 8099);
createServer((req, res) => { void handler(req, res); }).listen(port, () => console.log(`filing-count listening on :${port}`));
