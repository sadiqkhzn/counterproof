import { writeFileSync } from 'node:fs';
import { ScreeningIndex } from '../src/index.ts';
import { screen } from '../src/match.ts';
import { nameTokens } from '../src/normalize.ts';
import { ListStore } from '../src/sources.ts';
import type { ListEntry } from '../src/types.ts';
import { dropLastWord, firstAndLast, pick, reverseWords, seededRng, typo } from './variants.ts';

// A check the labelled cases never saw, to catch rule changes that fit the benchmark but lose real matches.
// Recall: a seeded random sample of listed people and companies, each screened as listed, with a typo, without its
// last word and in reverse order; a variant counts as found when the listed entry is among the candidates.
// Precision: synthetic people made from common first and last names, skipping any name that is actually listed.
// `--write` saves the report to bench/HELDOUT.md.
const SEED = 20261024;
const SAMPLE = 400;
const SYNTHETIC = 300;

const dataDir = process.env.DATA_DIR ?? 'data';
const { loaded, failures } = await new ListStore({ dataDir, maxAgeMs: Number.MAX_SAFE_INTEGER }).loadAll();
if (failures.length > 0) {
  console.error(`Missing lists in ${dataDir}/: ${failures.map((f) => f.regime).join(', ')}. Run npm run fetch-lists first.`);
  process.exit(1);
}
const entries = loaded.flatMap((l) => l.entries);
const index = new ScreeningIndex(entries);
const rng = seededRng(SEED);

const printable = (s: string) => /^[\x20-\x7e]+$/.test(s);
const pool = entries.filter(
  (e) => (e.subjectType === 'individual' || e.subjectType === 'entity') && printable(e.names[0]!.value) && e.names[0]!.value.split(/[\s,]+/).filter(Boolean).length >= 2,
);
const sample = new Set<ListEntry>();
while (sample.size < Math.min(SAMPLE, pool.length)) sample.add(pick(rng, pool));

const variants: [string, (name: string) => string | null][] = [
  ['listed name', (n) => n],
  ['one typo', (n) => typo(rng, n)],
  ['last word dropped', dropLastWord],
  ['words reversed', reverseWords],
];
// Scored apart from the variants above, so their numbers stay comparable with earlier runs: people only, no type given.
const people = [...sample].filter((e) => e.subjectType === 'individual');
const recall = variants.map(([label, make]) => {
  let found = 0;
  let total = 0;
  for (const entry of sample) {
    const query = make(entry.names[0]!.value);
    if (!query) continue;
    total += 1;
    if (screen(index, { input: query, subjectType: entry.subjectType }).candidates.some((c) => c.key === entry.key)) found += 1;
  }
  return { label, found, total };
});
{
  let found = 0;
  let total = 0;
  for (const entry of people) {
    const query = firstAndLast(entry.names[0]!.value);
    if (!query) continue;
    total += 1;
    const r = screen(index, { input: query });
    if (r.candidates.some((c) => c.key === entry.key && c.verdict !== 'CLEAR')) found += 1;
  }
  recall.push({ label: 'person: first and last only, flagged', found, total });
}

const FIRST = ['James', 'Mary', 'Wei', 'Li', 'Hiroshi', 'Yuki', 'Priya', 'Rahul', 'Olga', 'Dmitri', 'Fatima', 'Omar', 'Kwame', 'Amara', 'Sofia', 'Lucas', 'Ana', 'Pedro', 'Emma', 'Noah', 'Chen', 'Mei', 'Sanjay', 'Aisha', 'Ibrahim', 'Elena', 'Marco', 'Giulia', 'Jan', 'Eva', 'Tomas', 'Nadia', 'Yusuf', 'Leila', 'Kenji', 'Sakura', 'Arjun', 'Deepa', 'Carlos', 'Lucia'];
const LAST = ['Smith', 'Johnson', 'Wang', 'Zhang', 'Tanaka', 'Suzuki', 'Patel', 'Sharma', 'Ivanova', 'Smirnov', 'Mensah', 'Okafor', 'Silva', 'Santos', 'Garcia', 'Lopez', 'Muller', 'Schmidt', 'Rossi', 'Bianchi', 'Novak', 'Kowalski', 'Nguyen', 'Tran', 'Kim', 'Park', 'Haddad', 'Mansour', 'Dubois', 'Martin', 'Jensen', 'Larsen', 'Andersson', 'Nilsson', 'Cohen', 'Levi', 'Gupta', 'Reddy', 'Hernandez', 'Moreno'];
const listedKeys = new Set(entries.flatMap((e) => e.names.map((n) => nameTokens(n.value, e.subjectType).sort().join(' '))));
const seen = new Set<string>();
const flagged: string[] = [];
for (let attempt = 0; seen.size < SYNTHETIC && attempt < 20 * SYNTHETIC; attempt++) {
  const name = `${pick(rng, FIRST)} ${pick(rng, LAST)}`;
  if (seen.has(name) || listedKeys.has(nameTokens(name, 'individual').sort().join(' '))) continue;
  seen.add(name);
  const result = screen(index, { input: name, subjectType: 'individual' });
  if (result.label !== 'CLEAR') flagged.push(`${name} → ${result.candidates[0]!.matched_name} (${result.candidates[0]!.score})`);
}

const pct = (hit: number, total: number) => `${((100 * hit) / total).toFixed(1)} % (${hit}/${total})`;
const markdown = [
  '# Held-out check',
  '',
  `Seed ${SEED}. ${sample.size} listed people and companies sampled at random; ${seen.size} distinct synthetic unlisted people. Lists: ${loaded.map((l) => `${l.status.regime} ${l.status.sha256.slice(0, 12)}`).join(', ')}.`,
  '',
  '| Variant of a listed name | Listed entry found |',
  '|---|---|',
  ...recall.map((r) => `| ${r.label} | ${pct(r.found, r.total)} |`),
  '',
  `Synthetic unlisted people flagged: ${pct(flagged.length, seen.size)}.`,
  '',
  ...flagged.map((f) => `- ${f}`),
  '',
].join('\n');
console.log(markdown);
if (process.argv.includes('--write')) writeFileSync(new URL('./HELDOUT.md', import.meta.url), markdown);
