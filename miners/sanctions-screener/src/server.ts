import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { BlobListFiles } from './blob.ts';
import { cronAuthorized, listsChanged, ReloadSchedule } from './cron.ts';
import { createHandler, errorCode, requestPath, responseDigest, send } from './http.ts';
import { ServiceHolder } from './refresh.ts';
import { describeRequest, redisWriter, RequestLog } from './requestlog.ts';
import { EmbeddedListFiles, ListStore } from './sources.ts';

const PORT = Number(process.env.PORT ?? 8080);
// Resolve relative to this module (like telegraph.yaml), not cwd: on Vercel the function's cwd is not the
// project root, so a cwd-relative 'data' is ENOENT. src/ -> ../data is the bundled snapshot dir.
const DATA_DIR = process.env.DATA_DIR ?? fileURLToPath(new URL('../data', import.meta.url));

// The snapshot reads in sources.ts build their paths at runtime, so Vercel's file tracer cannot see them and
// would not bundle the data/ files (includeFiles alone proved unreliable here). These static new URL() references
// are what the tracer follows — they force the 8 parsed-snapshot files into the function bundle. Runtime no-op.
void [
  new URL('../data/US/meta.json', import.meta.url), new URL('../data/US/entries.json.gz', import.meta.url),
  new URL('../data/EU/meta.json', import.meta.url), new URL('../data/EU/entries.json.gz', import.meta.url),
  new URL('../data/UN/meta.json', import.meta.url), new URL('../data/UN/entries.json.gz', import.meta.url),
  new URL('../data/UK/meta.json', import.meta.url), new URL('../data/UK/entries.json.gz', import.meta.url),
];
const REFRESH_HOURS = Number(process.env.REFRESH_HOURS ?? 6);
const RETRY_MINUTES = Number(process.env.RETRY_MINUTES ?? 10);
const RELOAD_CHECK_MINUTES = Number(process.env.RELOAD_CHECK_MINUTES ?? 10);

// On Vercel there is no disk that outlives a request and no timer runs between requests: the lists live in Blob,
// requests only read the saved copies, and a daily cron request (vercel.json) downloads new ones.
const ON_VERCEL = process.env.VERCEL === '1';
// Blob is opt-in: its quota locked out (Nov 2026), so by default serve the parsed snapshots bundled in data/
// (loaded by LocalListFiles). Set SCREENER_USE_BLOB=1 to restore Blob once the quota resets.
// On Vercel, serve the snapshots embedded in the bundle (reliable — imported code is always shipped; dynamically
// read data/ files are not). Blob is opt-in (quota locked out). Locally, undefined -> LocalListFiles reads data/.
const files = process.env.SCREENER_USE_BLOB === '1' && BlobListFiles.configured()
  ? new BlobListFiles()
  : ON_VERCEL
    ? new EmbeddedListFiles()
    : undefined;

// Snapshots older than the refresh interval are re-downloaded; the lists publish at most a few times a day.
const store = new ListStore({ dataDir: DATA_DIR, files, maxAgeMs: ON_VERCEL ? Number.POSITIVE_INFINITY : REFRESH_HOURS * 60 * 60 * 1000 });
const downloader = new ListStore({ dataDir: DATA_DIR, files, maxAgeMs: 0 });
const holder = new ServiceHolder(store);
const handle = createHandler(() => holder.current);
const reloads = new ReloadSchedule(RELOAD_CHECK_MINUTES * 60 * 1000);

async function refresh(): Promise<void> {
  const { updated, failures } = await holder.refresh();
  for (const failure of failures) console.error(`Could not load the ${failure.regime} list:`, failure.error);
  const lists = holder.current?.lists ?? [];
  if (updated) console.log(`Screening against ${lists.map((l) => `${l.regime} (${l.entries}${l.stale ? ', stale' : ''})`).join(', ')}`);
  else console.error('Refresh did not produce a complete set of lists; keeping the previous one');
}

// A running instance picks up the cron's new copies, or retries after a failed start, without delaying the request.
function keepCurrent(): void {
  if (!ON_VERCEL || !reloads.due()) return;
  void (async () => {
    if (!holder.current || (await listsChanged(store, holder.current.lists))) await refresh();
  })().catch((error: unknown) => console.error('List reload failed', error));
}

async function runCron(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!cronAuthorized(req.headers.authorization, process.env.CRON_SECRET)) {
    send(res, 401, { error: { code: 'UNAUTHORIZED', message: 'cron requests need the CRON_SECRET bearer token' } });
    return;
  }
  const { loaded, failures } = await downloader.loadAll();
  await refresh();
  const lists = loaded.map((l) => ({ regime: l.status.regime, entries: l.status.entryCount, fetched_at: l.status.fetchedAt, stale: l.status.stale }));
  // A list that could not be downloaded keeps its previous copy (stale): report it so the failed run is visible.
  const ok = failures.length === 0 && lists.every((l) => !l.stale);
  send(res, ok ? 200 : 500, { ok, lists, failures });
}

// Kept in Redis on Vercel, where runtime logs outlast a scoring round only on paid plans. The daily cron and the
// keep-warm ping to /healthz (every few minutes, so a scoring request finds a running instance) are not recorded.
const UNLOGGED = new Set(['/cron/refresh', '/healthz']);
const logWriter = ON_VERCEL ? redisWriter() : null;
const requestLog = logWriter ? new RequestLog(logWriter) : null;

const server = createServer((req, res) => {
  const started = Date.now();
  const path = requestPath(req.url);
  const cold = requestLog?.takeCold() ?? false;
  // Only the path is logged: screening queries are names of people and must not end up in logs.
  res.on('finish', () => {
    const entry = { at: new Date(started).toISOString(), method: req.method ?? '', path: path ?? '(unreadable path)', status: res.statusCode, ms: Date.now() - started };
    console.log(JSON.stringify(entry));
    if (requestLog && !UNLOGGED.has(path ?? '')) requestLog.record({ ...entry, cold, ...(cold && { boot: holder.lastTimings }), error_code: errorCode(res), response: responseDigest(res), ...describeRequest(req) });
  });
  const work = req.method === 'GET' && path === '/cron/refresh' ? runCron(req, res) : (keepCurrent(), handle(req, res));
  work.catch((error: unknown) => {
    console.error('Unhandled request error', error);
    if (!res.headersSent) send(res, 500, { error: { code: 'INTERNAL', message: 'Unexpected error' } });
    else res.end();
  });
});

if (ON_VERCEL) {
  // Load before listening, so a cold start answers its first request with the lists in place.
  await refresh().catch((error: unknown) => console.error('Initial list load failed', error));
  console.log(JSON.stringify({ boot: holder.lastTimings, request_log: requestLog ? 'redis' : 'off' }));
  server.listen(PORT);
} else {
  server.listen(PORT, () => {
    console.log(`sanctions-screener miner listening on :${PORT}`);
  });
  await refresh().catch((error: unknown) => console.error('Initial list load failed', error));
  if (!holder.current) {
    console.error('No sanctions list could be loaded; exiting');
    process.exit(1);
  }
  // Refresh every REFRESH_HOURS, or every RETRY_MINUTES while a list is missing or stale.
  const scheduleNext = (): void => {
    const delayMs = holder.incomplete ? RETRY_MINUTES * 60 * 1000 : REFRESH_HOURS * 60 * 60 * 1000;
    if (holder.incomplete) console.error(`Some lists are missing or stale; retrying in ${RETRY_MINUTES} min`);
    setTimeout(() => {
      refresh()
        .catch((error: unknown) => console.error('List refresh failed', error))
        .finally(scheduleNext);
    }, delayMs).unref();
  };
  scheduleNext();
}
