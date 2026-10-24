import { ListStore } from '../src/sources.ts';

// Downloads all four lists now, regardless of cache age, and prints what was stored.
const dataDir = process.env.DATA_DIR ?? 'data';
const started = Date.now();
const { loaded, failures } = await new ListStore({ dataDir, maxAgeMs: 0 }).loadAll();

for (const { status } of loaded) {
  const flag = status.stale ? '  STALE (kept the previous copy)' : '';
  console.log(`${status.regime.padEnd(3)} ${String(status.entryCount).padStart(6)} entries  published ${status.publishedAt ?? 'unknown'}  sha256 ${status.sha256.slice(0, 16)}…${flag}`);
}
for (const failure of failures) console.error(`${failure.regime.padEnd(3)} FAILED  ${failure.error}`);
console.log(`Saved to ${dataDir}/ in ${((Date.now() - started) / 1000).toFixed(1)} s`);

process.exitCode = failures.length > 0 || loaded.some((l) => l.status.stale) ? 1 : 0;
