import { detectInput } from '../src/detect.ts';
import type { ScreeningIndex } from '../src/index.ts';
import { foldAscii } from '../src/normalize.ts';

export type BenchCase = {
  id: string;
  category: string;
  truth: 'listed' | 'not-listed' | 'homonym';
  confirm?: boolean;
  query: { q: string; type?: string; dob?: string; nationality?: string };
};

export type Label = 'CLEAR' | 'REVIEW' | 'BLOCK';
export type Outcome = { id: string; label: Label; baseline: boolean; ms: number };

export type Rate = { hit: number; total: number };
export type Report = {
  detection: Rate;
  baselineDetection: Rate;
  autoConfirm: Rate;
  falsePositives: Rate;
  homonymsReviewed: Rate;
  baselineFalsePositives: Rate;
  byCategory: { category: string; truth: BenchCase['truth']; screener: Rate; baseline: Rate }[];
  misses: string[];
  falsePositiveIds: string[];
  latencyMs: { p50: number; p95: number; max: number };
};

const exactKey = (value: string) => foldAscii(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// The naive screen many teams start with: the query must equal a listed name or identifier, ignoring case and punctuation.
export function exactMatchBaseline(index: ScreeningIndex, q: string): boolean {
  const detected = detectInput(q);
  if (detected.kind === 'identifier') return index.byId(detected.type, detected.value).length > 0;
  const key = exactKey(q);
  return key !== '' && index.names.some((n) => exactKey(n.name) === key);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

export function scoreRun(cases: BenchCase[], outcomes: Outcome[]): Report {
  const byId = new Map(outcomes.map((o) => [o.id, o]));
  const flagged = (c: BenchCase) => byId.get(c.id)!.label !== 'CLEAR';
  const rate = (list: BenchCase[], test: (c: BenchCase) => boolean): Rate => ({ hit: list.filter(test).length, total: list.length });

  const listed = cases.filter((c) => c.truth === 'listed');
  const unlisted = cases.filter((c) => c.truth === 'not-listed');
  const homonyms = cases.filter((c) => c.truth === 'homonym');
  const categories = [...new Set(cases.map((c) => c.category))];
  const times = outcomes.map((o) => o.ms).sort((a, b) => a - b);

  return {
    detection: rate(listed, flagged),
    baselineDetection: rate(listed, (c) => byId.get(c.id)!.baseline),
    autoConfirm: rate(listed.filter((c) => c.confirm), (c) => byId.get(c.id)!.label === 'BLOCK'),
    falsePositives: rate(unlisted, flagged),
    baselineFalsePositives: rate(unlisted, (c) => byId.get(c.id)!.baseline),
    homonymsReviewed: rate(homonyms, (c) => byId.get(c.id)!.label === 'REVIEW'),
    byCategory: categories.map((category) => {
      const inCategory = cases.filter((c) => c.category === category);
      const truth = inCategory[0]!.truth;
      // Listed: correct when flagged. Not listed: correct when CLEAR. Homonym: correct only as REVIEW, which the
      // yes/no baseline cannot express, so a baseline flag counts as correct there.
      const correct = (wasFlagged: boolean, label: Label | null) =>
        truth === 'listed' ? wasFlagged : truth === 'not-listed' ? !wasFlagged : label === null ? wasFlagged : label === 'REVIEW';
      return {
        category,
        truth,
        screener: rate(inCategory, (c) => correct(flagged(c), byId.get(c.id)!.label)),
        baseline: rate(inCategory, (c) => correct(byId.get(c.id)!.baseline, null)),
      };
    }),
    misses: listed.filter((c) => !flagged(c)).map((c) => c.id),
    falsePositiveIds: unlisted.filter(flagged).map((c) => `${c.id} (${byId.get(c.id)!.label})`),
    latencyMs: { p50: percentile(times, 50), p95: percentile(times, 95), max: times[times.length - 1] ?? 0 },
  };
}

export const pct = (r: Rate) => (r.total === 0 ? 'n/a' : `${((100 * r.hit) / r.total).toFixed(1)} % (${r.hit}/${r.total})`);
