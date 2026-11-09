// Prints the saved request records for one UTC day (default today), oldest first, with a count by path and status.
// Needs BLOB_READ_WRITE_TOKEN: node --env-file=.env scripts/requests.ts [YYYY-MM-DD]

import { get, list } from '@vercel/blob';
import { REQUEST_LOG_PREFIX, type RequestRecord } from '../src/requestlog.ts';

const day = process.argv[2] ?? new Date().toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`expected a date such as 2026-11-08, got "${day}"`);

const paths: string[] = [];
let cursor: string | undefined;
do {
  const page = await list({ prefix: `${REQUEST_LOG_PREFIX}${day}/`, cursor });
  paths.push(...page.blobs.map((b) => b.pathname));
  cursor = page.hasMore ? page.cursor : undefined;
} while (cursor);

const records: RequestRecord[] = [];
for (const path of paths) {
  const result = await get(path, { access: 'private', useCache: false });
  if (result?.statusCode === 200) records.push(JSON.parse(await new Response(result.stream).text()) as RequestRecord);
}
records.sort((a, b) => a.at.localeCompare(b.at));

for (const r of records) {
  const params = r.params === null ? 'POST body' : r.params.join(',') || '-';
  console.log(`${r.at.slice(11, 19)}  ${r.method.padEnd(4)} ${r.path.padEnd(16)} ${r.status}  ${String(r.ms).padStart(5)} ms${r.cold ? ' cold' : '     '}${r.boot ? ` (boot: lists ${r.boot.load_ms} ms, index ${r.boot.build_ms} ms)` : ''}${r.error_code ? ` ${r.error_code}` : ''}${r.response ? ` ${r.response.bytes}B ${r.response.sha256.slice(0, 12)}` : ''}  params=${params} name_len=${r.name_length ?? '-'}${r.origin ? `  from=${r.origin}` : ''}  ${r.user_agent ?? ''}`);
}
const counts = new Map<string, number>();
for (const r of records) counts.set(`${r.path} ${r.status}`, (counts.get(`${r.path} ${r.status}`) ?? 0) + 1);
console.log(`\n${records.length} requests on ${day}:`, Object.fromEntries(counts));
