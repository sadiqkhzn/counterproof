import { createServer } from 'node:http';
import { createHandler, send } from './http.ts';
import { ScreeningService } from './service.ts';
import { ListStore } from './sources.ts';

const PORT = Number(process.env.PORT ?? 8080);
const DATA_DIR = process.env.DATA_DIR ?? 'data';

let service: ScreeningService | null = null;
const handle = createHandler(() => service);

createServer((req, res) => {
  const started = Date.now();
  // Only the path is logged: screening queries are names of people and must not end up in logs.
  res.on('finish', () => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    console.log(JSON.stringify({ at: new Date(started).toISOString(), method: req.method, path, status: res.statusCode, ms: Date.now() - started }));
  });
  handle(req, res).catch((error: unknown) => {
    console.error('Unhandled request error', error);
    if (!res.headersSent) send(res, 500, { error: { code: 'INTERNAL', message: 'Unexpected error' } });
    else res.end();
  });
}).listen(PORT, () => {
  console.log(`sanctions-screener miner listening on :${PORT}`);
});

const { loaded, failures } = await new ListStore({ dataDir: DATA_DIR }).loadAll();
for (const failure of failures) console.error(`Could not load the ${failure.regime} list:`, failure.error);
if (loaded.length === 0) {
  console.error('No sanctions list could be loaded; exiting');
  process.exit(1);
}
service = new ScreeningService(
  loaded.flatMap((l) => l.entries),
  loaded.map((l) => l.status),
);
console.log(`Screening against ${loaded.map((l) => `${l.status.regime} (${l.status.entryCount})`).join(', ')}`);
