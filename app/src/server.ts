import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { BlockscoutClient } from '../../packages/engine/src/exposure.ts';
import { GleifClient } from '../../packages/engine/src/gleif.ts';
import { ScreenerClient } from '../../packages/engine/src/screener.ts';
import { RedisSpendStore, UpstashRedis } from '../../packages/engine/src/redis.ts';
import { FileSpendStore, PaymentGuard, SpendLimiter, TelegraphClient } from '../../packages/engine/src/telegraph.ts';
import { payingFetchFromKey } from '../../packages/engine/src/wallet.ts';
import { RedisWatchlist } from '../../packages/engine/src/watchlist-redis.ts';
import { WatchlistStore } from '../../packages/engine/src/watchlist.ts';
import { ApiError, clientKey, cronAuthorized, handleCheck, handleVerify, refuseCrossSite, requestPath, SECURITY_HEADERS, send, type AppDeps } from './api.ts';
import { loadConfig } from './config.ts';
import { localLimit, RedisLimit, type Limit } from './limits.ts';
import { rescreenPass, type ListsStatus, type RescreenOutcome } from './rescreen.ts';
import { addWatch, listWatch, removeWatch, type WatchDeps } from './watchlist-api.ts';

const config = loadConfig();
const PUBLIC_DIR = new URL('../public/', import.meta.url).pathname;
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

// The day's spend must survive restarts and be shared by every running instance: in Redis when it is configured
// (Vercel runs several instances), otherwise on disk (one process locally or in Docker).
const redis = UpstashRedis.fromEnv();
const spendStore = redis ? new RedisSpendStore(redis) : new FileSpendStore(config.spendFile);
const limiter = new SpendLimiter({ perCallUusdc: config.perCallUusdc, dailyUusdc: config.dailyUusdc, store: spendStore });
const guard = new PaymentGuard(limiter);
const wallet = config.walletKey ? payingFetchFromKey(config.walletKey, guard) : null;
const telegraph = new TelegraphClient({ nodeUrl: config.telegraphNode, payingFetch: wallet?.fetch ?? null, guard, limiter });
const screener = new ScreenerClient({ baseUrl: config.screenerUrl });

const deps: AppDeps = {
  screener,
  gleif: new GleifClient(),
  explorer: new BlockscoutClient(),
  telegraph: wallet ? telegraph : undefined,
  signals: telegraph,
  onSecondOpinionFailed: (reason) => console.error(JSON.stringify({ at: new Date().toISOString(), second_opinion_failed: reason })),
  status: async () => {
    const lists = await fetch(`${config.screenerUrl}/lists`, { signal: AbortSignal.timeout(5_000) })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    const spent = await limiter.spent().catch(() => null);
    return {
      lists,
      telegraph: { node: config.telegraphNode, wallet: wallet?.address ?? null, spent_today_usd: spent === null ? null : spent / 1e6, caps_usd: { per_call: config.perCallUusdc / 1e6, per_day: config.dailyUusdc / 1e6 } },
    };
  },
};

const limit = (name: string, perMinute: number): Limit => (redis ? new RedisLimit(redis, name, perMinute) : localLimit(perMinute));
const checks = limit('checks', config.checksPerMinute);
const checksTotal = limit('checks-total', config.checksPerMinuteTotal);
const verifies = limit('verifies', config.verifiesPerMinute);

async function limitChecks(req: IncomingMessage): Promise<void> {
  if (!(await checks.allow(clientKey(req, config.clientIpHeader)))) throw new ApiError(429, 'TOO_MANY_CHECKS', `at most ${config.checksPerMinute} checks a minute`);
  if (!(await checksTotal.allow('all'))) throw new ApiError(429, 'BUSY', 'the service is at its check limit for this minute; try again shortly');
}
// Shared by every instance in Redis when configured; otherwise one file for this process.
const watch: WatchDeps = { store: redis ? new RedisWatchlist(redis) : new WatchlistStore(config.watchlistFile), screener };

async function serveStatic(res: ServerResponse, pathname: string): Promise<boolean> {
  const file = normalize(join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC_DIR)) return false;
  try {
    const body = await readFile(file);
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const pathname = requestPath(req.url);
  if (pathname === null) throw new ApiError(400, 'BAD_REQUEST_TARGET', 'the request path could not be read');
  if (req.method !== 'GET' && req.method !== 'HEAD') refuseCrossSite(req);
  if (req.method === 'POST' && pathname === '/api/check') {
    await limitChecks(req);
    send(res, 200, await handleCheck(deps, req));
    return;
  }
  if (req.method === 'POST' && pathname === '/api/verify') {
    if (!(await verifies.allow(clientKey(req, config.clientIpHeader)))) throw new ApiError(429, 'TOO_MANY_VERIFICATIONS', `at most ${config.verifiesPerMinute} verifications a minute`);
    send(res, 200, await handleVerify(deps, req));
    return;
  }
  if (pathname === '/api/watchlist' && req.method === 'GET') {
    send(res, 200, await listWatch(watch, req));
    return;
  }
  if (pathname === '/api/watchlist' && req.method === 'POST') {
    await limitChecks(req);
    send(res, 200, await addWatch(watch, req));
    return;
  }
  const watchItem = /^\/api\/watchlist\/([0-9a-f-]{36})$/.exec(pathname);
  if (watchItem && req.method === 'DELETE') {
    send(res, 200, await removeWatch(watch, req, watchItem[1]!));
    return;
  }
  if (req.method === 'GET' && pathname === '/api/status') {
    send(res, 200, await deps.status());
    return;
  }
  // Vercel's daily cron (vercel.json), after the screener's list refresh. Elsewhere a timer does the same.
  if (req.method === 'GET' && pathname === '/cron/rescreen') {
    if (!cronAuthorized(req.headers.authorization, process.env.CRON_SECRET)) throw new ApiError(401, 'UNAUTHORIZED', 'cron requests need the CRON_SECRET bearer token');
    const outcome = await rescreenTick();
    // Always logged for a cron run (counts only, never names), so a quiet day still shows the job ran.
    console.log(JSON.stringify({ at: new Date().toISOString(), cron: 'rescreen', ...outcome }));
    send(res, 200, outcome);
    return;
  }
  if (req.method === 'GET' && pathname === '/healthz') {
    send(res, 200, { ok: true });
    return;
  }
  if (req.method === 'GET' && (await serveStatic(res, pathname))) return;
  throw new ApiError(404, 'NOT_FOUND', 'not found');
}

createServer((req, res) => {
  const started = Date.now();
  // Only the path is logged (API and cron requests): what people screen is not ours to keep.
  res.on('finish', () => {
    const path = requestPath(req.url) ?? '(unreadable path)';
    if (path.startsWith('/api/') || path.startsWith('/cron/')) console.log(JSON.stringify({ at: new Date(started).toISOString(), method: req.method, path, status: res.statusCode, ms: Date.now() - started }));
  });
  route(req, res).catch((error: unknown) => {
    if (error instanceof ApiError) {
      send(res, error.status, { error: { code: error.code, message: error.message } });
      return;
    }
    console.error('Unhandled request error', error);
    if (!res.headersSent) send(res, 500, { error: { code: 'INTERNAL', message: 'Unexpected error' } });
    else res.end();
  });
}).listen(config.port, () => {
  console.log(`Counterproof app on :${config.port} (screener ${config.screenerUrl}; Telegraph wallet ${wallet ? wallet.address : 'not configured'}; spend record in ${redis ? 'Redis' : config.spendFile})`);
});

// Watchlist entries are re-screened when a list publishes a new version. Only counts are logged, never names.
const fetchLists = async (): Promise<ListsStatus | null> => {
  const response = await fetch(`${config.screenerUrl}/lists`, { signal: AbortSignal.timeout(5_000) });
  return response.ok ? ((await response.json()) as ListsStatus) : null;
};
async function rescreenTick(): Promise<RescreenOutcome> {
  const outcome = await rescreenPass(watch.store, screener, fetchLists);
  if (outcome.changed > 0 || !outcome.ran) console.log(JSON.stringify({ at: new Date().toISOString(), rescreen: outcome }));
  return outcome;
}
// No timer runs between requests on Vercel; the cron route above takes its place.
if (config.rescreenMinutes > 0 && process.env.VERCEL !== '1') {
  setInterval(() => void rescreenTick().catch((error: unknown) => console.error('Watchlist re-screen failed', error)), config.rescreenMinutes * 60_000).unref();
}
