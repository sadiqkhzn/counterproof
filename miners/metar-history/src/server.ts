import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { getObservations, InputError } from './handler.ts';
import { UpstreamError } from './iem.ts';

const PORT = Number(process.env.PORT ?? 8080);

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');

  if (req.method === 'GET' && url.pathname === '/healthz') {
    send(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/observations') {
    const query = Object.fromEntries(url.searchParams);
    try {
      send(res, 200, await getObservations(query));
    } catch (error) {
      if (error instanceof InputError) {
        send(res, 400, { error: { code: error.code, message: error.message } });
      } else if (error instanceof UpstreamError) {
        send(res, 502, { error: { code: 'UPSTREAM_UNAVAILABLE', message: error.message } });
      } else {
        console.error('Unexpected error', error);
        send(res, 500, { error: { code: 'INTERNAL', message: 'Unexpected error' } });
      }
    }
    return;
  }

  send(res, 404, { error: { code: 'NOT_FOUND', message: 'Use GET /observations or GET /healthz' } });
}

createServer((req, res) => {
  const started = Date.now();
  // Query strings carry only airport codes and times; logging them is how we learn the ranking-question format.
  res.on('finish', () => {
    console.log(JSON.stringify({ at: new Date(started).toISOString(), method: req.method, url: req.url, status: res.statusCode, ms: Date.now() - started }));
  });
  handle(req, res).catch((error: unknown) => {
    console.error('Unhandled request error', error);
    if (!res.headersSent) send(res, 500, { error: { code: 'INTERNAL', message: 'Unexpected error' } });
    else res.end();
  });
}).listen(PORT, () => {
  console.log(`metar-history miner listening on :${PORT}`);
});
