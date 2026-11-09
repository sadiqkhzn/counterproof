// Prints the saved request records for one UTC day (default today), oldest first, with a count by path and status.
// One Redis command per day. Needs KV_REST_API_URL and KV_REST_API_TOKEN (vercel env pull):
//   node --env-file=.env scripts/requests.ts [YYYY-MM-DD]
// Records from 8-9 Nov 2026 are still in Blob under requests/<day>/; reading them costs one Blob operation each.

import { REQUEST_LOG_PREFIX, type RequestRecord } from '../src/requestlog.ts';

const day = process.argv[2] ?? new Date().toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`expected a date such as 2026-11-08, got "${day}"`);

const { KV_REST_API_URL: url, KV_REST_API_TOKEN: token } = process.env;
if (!url || !token) throw new Error('set KV_REST_API_URL and KV_REST_API_TOKEN (vercel env pull)');
const response = await fetch(`${url}/lrange/${REQUEST_LOG_PREFIX}${day}/0/-1`, { headers: { Authorization: `Bearer ${token}` } });
if (!response.ok) throw new Error(`redis: status ${response.status}`);
const records = ((await response.json()) as { result: string[] }).result.map((r) => JSON.parse(r) as RequestRecord);
records.sort((a, b) => a.at.localeCompare(b.at));

for (const r of records) {
  const params = r.params === null ? 'POST body' : r.params.join(',') || '-';
  console.log(`${r.at.slice(11, 19)}  ${r.method.padEnd(4)} ${r.path.padEnd(16)} ${r.status}  ${String(r.ms).padStart(5)} ms${r.cold ? ' cold' : '     '}${r.boot ? ` (boot: lists ${r.boot.load_ms} ms, index ${r.boot.build_ms} ms)` : ''}${r.error_code ? ` ${r.error_code}` : ''}${r.response ? ` ${r.response.bytes}B ${r.response.sha256.slice(0, 12)}` : ''}  params=${params} name_len=${r.name_length ?? '-'}${r.origin ? `  from=${r.origin}` : ''}  ${r.user_agent ?? ''}`);
}
const counts = new Map<string, number>();
for (const r of records) counts.set(`${r.path} ${r.status}`, (counts.get(`${r.path} ${r.status}`) ?? 0) + 1);
console.log(`\n${records.length} requests on ${day}:`, Object.fromEntries(counts));
