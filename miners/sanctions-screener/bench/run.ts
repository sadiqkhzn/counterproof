import { readFileSync, writeFileSync } from 'node:fs';
import { ScreeningIndex } from '../src/index.ts';
import { ScreeningService } from '../src/service.ts';
import { ListStore } from '../src/sources.ts';
import { exactMatchBaseline, pct, scoreRun, type BenchCase, type Outcome } from './score.ts';

// Runs every labelled case through the same service the HTTP API uses, against the lists cached in DATA_DIR
// (run `npm run fetch-lists` first). `--write` saves the report to bench/RESULTS.md.
const dataDir = process.env.DATA_DIR ?? 'data';
const { cases } = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8')) as { cases: BenchCase[] };

const { loaded, failures } = await new ListStore({ dataDir, maxAgeMs: Number.MAX_SAFE_INTEGER }).loadAll();
if (failures.length > 0) {
  console.error(`Missing lists in ${dataDir}/: ${failures.map((f) => f.regime).join(', ')}. Run npm run fetch-lists first.`);
  process.exit(1);
}
const entries = loaded.flatMap((l) => l.entries);
const service = new ScreeningService(entries, loaded.map((l) => l.status));
const index = new ScreeningIndex(entries);

const outcomes: Outcome[] = cases.map((c) => {
  const started = performance.now();
  const result = service.screen(c.query);
  const ms = performance.now() - started;
  return { id: c.id, label: result.label, baseline: exactMatchBaseline(index, c.query.q), ms };
});
const report = scoreRun(cases, outcomes);

const lines = [
  '# Screening benchmark',
  '',
  `${cases.length} labelled cases (\`bench/cases.json\`) run through \`ScreeningService\`, the same code path as \`GET /screen\`. Baseline: exact match on any listed name or identifier, ignoring case and punctuation.`,
  '',
  '| List | Published | Entries | SHA-256 |',
  '|---|---|---|---|',
  ...service.lists.map((l) => `| ${l.regime} | ${l.published_at ?? 'unknown'} | ${l.entries} | \`${l.sha256.slice(0, 16)}…\` |`),
  '',
  '| Metric | Screener | Exact-match baseline |',
  '|---|---|---|',
  `| Listed parties flagged (REVIEW or BLOCK) | ${pct(report.detection)} | ${pct(report.baselineDetection)} |`,
  `| Unlisted parties flagged (false positives) | ${pct(report.falsePositives)} | ${pct(report.baselineFalsePositives)} |`,
  `| Full name + date of birth, or identifier, reaching BLOCK | ${pct(report.autoConfirm)} | n/a |`,
  `| Same name as a listed person, nothing else known: REVIEW (not CLEAR, not BLOCK) | ${pct(report.homonymsReviewed)} | n/a |`,
  '',
  '| Category | Truth | Screener correct | Baseline correct |',
  '|---|---|---|---|',
  ...report.byCategory.map((c) => `| ${c.category} | ${c.truth} | ${pct(c.screener)} | ${pct(c.baseline)} |`),
  '',
  `Missed listed parties: ${report.misses.length ? report.misses.map((id) => `\`${id}\``).join(', ') : 'none'}.`,
  '',
  `False positives: ${report.falsePositiveIds.length ? report.falsePositiveIds.map((id) => `\`${id}\``).join(', ') : 'none'}.`,
  '',
  `Latency per screening (in process, ${entries.length} entries): p50 ${report.latencyMs.p50.toFixed(1)} ms, p95 ${report.latencyMs.p95.toFixed(1)} ms, max ${report.latencyMs.max.toFixed(1)} ms.`,
];
const markdown = `${lines.join('\n')}\n`;
console.log(markdown);
if (process.argv.includes('--write')) writeFileSync(new URL('./RESULTS.md', import.meta.url), markdown);
