// The audit pack: one screening, its evidence and its verdict in a single sealed JSON file that anyone can verify
// later without trusting Counterproof: the digest shows the file is unchanged, the list hashes name the exact list
// versions used, and each Telegraph purchase can be checked against the node's public signal record.

import { createHash } from 'node:crypto';
import type { ExposureFinding } from './exposure.ts';
import type { OwnershipFinding } from './ownership.ts';
import type { Label, ScreenResult } from './screener.ts';
import { checkPurchase, type Purchase, type TelegraphClient } from './telegraph.ts';

export const PACK_VERSION = 1;

export type PackPurchase = {
  purpose: string;
  miner_id: string;
  miner_name: string;
  intent: string | null;
  signal_hash: string | null;
  receipt_hash: string | null;
  tx_hash: string | null;
  cost_usd: number;
  result: unknown;
};

export type Pack = {
  version: number;
  created_at: string;
  subject: { input: string; type: string | null };
  verdict: { label: Label; reasons: string[] };
  screening: Pick<ScreenResult, 'input' | 'label' | 'confidence' | 'summary' | 'regimes' | 'candidates' | 'near_misses' | 'screened_at'>;
  lists: ScreenResult['lists'];
  ownership: OwnershipFinding | null;
  exposure: ExposureFinding | null;
  // which parts ran; a part that failed is named in the verdict, and if it was the owners or counterparties the result cannot be CLEAR
  coverage: PackCoverage[];
  purchases: PackPurchase[];
  digest: string;
};

export type PackCoverage = { part: 'sanctions' | 'ownership' | 'exposure' | 'second opinion'; status: 'checked' | 'not applicable' | 'failed'; note: string };

// Keys sorted at every level, no whitespace: the same content always gives the same bytes.
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function packDigest(pack: Omit<Pack, 'digest'> | Pack): string {
  const { digest: _ignored, ...content } = pack as Pack;
  return `sha256:${createHash('sha256').update(canonicalJson(content)).digest('hex')}`;
}

const rank: Record<Label, number> = { CLEAR: 0, REVIEW: 1, BLOCK: 2 };

// The parts a CLEAR result depends on, as the verdict names them.
const REQUIRED_PARTS: Record<string, string> = { ownership: "the company's owners", exposure: "the wallet's counterparties" };

export function buildPack(input: {
  subject: { input: string; type?: string | null };
  screening: ScreenResult;
  ownership?: OwnershipFinding | null;
  exposure?: ExposureFinding | null;
  purchases?: (Purchase & { purpose: string })[];
  coverage?: PackCoverage[];
  now?: Date;
}): Pack {
  const parts: { label: Label; reason: string }[] = [{ label: input.screening.label, reason: `Sanctions lists: ${input.screening.summary}` }];
  if (input.ownership) parts.push({ label: input.ownership.label, reason: `Ownership: ${input.ownership.summary}` });
  if (input.exposure) parts.push({ label: input.exposure.label, reason: `Wallet exposure: ${input.exposure.summary}` });
  const worst = parts.reduce<Label>((found, p) => (rank[p.label] > rank[found] ? p.label : found), 'CLEAR');
  // CLEAR says the owners and counterparties were checked. If they could not be, a person has to look.
  // A failed second opinion does not count: it is an extra check, and the official lists have already answered.
  const unchecked = (input.coverage ?? []).filter((c) => c.status === 'failed').flatMap((c) => REQUIRED_PARTS[c.part] ?? []);
  const incomplete = worst === 'CLEAR' && unchecked.length > 0;
  const label: Label = incomplete ? 'REVIEW' : worst;

  const { input: screenedInput, confidence, summary, regimes, candidates, near_misses, screened_at } = input.screening;
  const content: Omit<Pack, 'digest'> = {
    version: PACK_VERSION,
    created_at: (input.now ?? new Date()).toISOString(),
    subject: { input: input.subject.input, type: input.subject.type ?? null },
    // The deciding findings first, so the pack reads top-down.
    verdict: {
      label,
      reasons: [
        ...(incomplete ? [`Incomplete check: ${unchecked.join(' and ')} could not be checked, so this cannot be called clear.`] : []),
        ...[...parts].sort((a, b) => rank[b.label] - rank[a.label]).map((p) => p.reason),
        ...(input.coverage ?? []).filter((c) => c.status === 'failed').map((c) => `Not checked (${c.part}): ${c.note}`),
      ],
    },
    screening: { input: screenedInput, label: input.screening.label, confidence, summary, regimes, candidates, near_misses, screened_at },
    lists: input.screening.lists,
    ownership: input.ownership ?? null,
    exposure: input.exposure ?? null,
    coverage: input.coverage ?? [],
    purchases: (input.purchases ?? []).map((p) => ({
      purpose: p.purpose,
      miner_id: p.minerId,
      miner_name: p.minerName,
      intent: p.intent,
      signal_hash: p.signalHash,
      receipt_hash: p.receipt?.receipt_hash ?? null,
      tx_hash: p.receipt?.tx_hash ?? null,
      cost_usd: p.costUsd,
      result: p.result,
    })),
  };
  return { ...content, digest: packDigest(content) };
}

export type PackCheck = { name: string; ok: boolean | null; detail: string };

// ok: true passed, false failed, null could not be checked (no record, or nothing to check).
export async function verifyPack(pack: Pack, telegraph?: Pick<TelegraphClient, 'signal'>): Promise<{ ok: boolean; checks: PackCheck[] }> {
  const checks: PackCheck[] = [];
  const recomputed = packDigest(pack);
  checks.push({
    name: 'digest',
    ok: recomputed === pack.digest,
    detail: recomputed === pack.digest ? 'the pack is exactly as it was sealed' : `the pack was changed after sealing (expected ${pack.digest}, got ${recomputed})`,
  });
  checks.push({
    name: 'lists',
    ok: pack.lists.length > 0 ? true : null,
    detail: pack.lists.length > 0
      ? `screened against ${pack.lists.map((l) => `${l.regime} published ${l.published_at ?? 'unknown'} (sha256 ${l.sha256.slice(0, 12)}…)`).join(', ')}`
      : 'no list versions recorded',
  });
  for (const purchase of pack.purchases) {
    const name = `purchase: ${purchase.purpose}`;
    if (!telegraph || !purchase.signal_hash) {
      checks.push({ name, ok: null, detail: purchase.signal_hash ? 'not checked: no Telegraph node given' : 'no signal hash recorded' });
      continue;
    }
    try {
      const c = await checkPurchase(telegraph, { signalHash: purchase.signal_hash, result: purchase.result, minerId: purchase.miner_id });
      const ok = c.published && c.nodeVerified !== false && c.sameAnswer !== false && c.sameMiner !== false;
      checks.push({
        name,
        ok,
        detail: !c.published
          ? `no public record for ${purchase.signal_hash}`
          : `${purchase.signal_hash.slice(0, 14)}… is published by Telegraph${c.nodeVerified ? ', its hash checks out on the node' : ''}${c.sameAnswer === false ? ', but the recorded answer differs from the pack' : c.sameAnswer ? ', and the recorded answer matches the pack' : ''}`,
      });
    } catch (error) {
      checks.push({ name, ok: null, detail: `not checked: ${(error as Error).message}` });
    }
  }
  return { ok: checks.every((c) => c.ok !== false), checks };
}
