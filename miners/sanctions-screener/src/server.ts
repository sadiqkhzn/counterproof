import { createServer } from 'node:http';
import { createHandler, requestPath, send } from './http.ts';
import { ServiceHolder } from './refresh.ts';
import { ListStore } from './sources.ts';

const PORT = Number(process.env.PORT ?? 8080);
const DATA_DIR = process.env.DATA_DIR ?? 'data';
const REFRESH_HOURS = Number(process.env.REFRESH_HOURS ?? 6);
const RETRY_MINUTES = Number(process.env.RETRY_MINUTES ?? 10);

// Snapshots older than the refresh interval are re-downloaded; the lists publish at most a few times a day.
const holder = new ServiceHolder(new ListStore({ dataDir: DATA_DIR, maxAgeMs: REFRESH_HOURS * 60 * 60 * 1000 }));
const handle = createHandler(() => holder.current);

createServer((req, res) => {
  const started = Date.now();
  // Only the path is logged: screening queries are names of people and must not end up in logs.
  res.on('finish', () => {
    const path = requestPath(req.url) ?? '(unreadable path)';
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

async function refresh(): Promise<void> {
  const { updated, failures } = await holder.refresh();
  for (const failure of failures) console.error(`Could not load the ${failure.regime} list:`, failure.error);
  const lists = holder.current?.lists ?? [];
  if (updated) console.log(`Screening against ${lists.map((l) => `${l.regime} (${l.entries}${l.stale ? ', stale' : ''})`).join(', ')}`);
  else console.error('Refresh did not produce a complete set of lists; keeping the previous one');
}

await refresh().catch((error: unknown) => console.error('Initial list load failed', error));
if (!holder.current) {
  console.error('No sanctions list could be loaded; exiting');
  process.exit(1);
}
// Refresh every REFRESH_HOURS, or every RETRY_MINUTES while a list is missing or stale.
function scheduleNext(): void {
  const delayMs = holder.incomplete ? RETRY_MINUTES * 60 * 1000 : REFRESH_HOURS * 60 * 60 * 1000;
  if (holder.incomplete) console.error(`Some lists are missing or stale; retrying in ${RETRY_MINUTES} min`);
  setTimeout(() => {
    refresh()
      .catch((error: unknown) => console.error('List refresh failed', error))
      .finally(scheduleNext);
  }, delayMs).unref();
}
scheduleNext();
