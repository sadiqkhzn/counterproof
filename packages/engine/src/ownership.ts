import type { GleifClient, LeiRecord, ParentLink } from './gleif.ts';
import { companyTokens, legalForm, nameAgreement } from './names.ts';
import type { ScreenCandidate, ScreenerClient } from './screener.ts';

type Gleif = Pick<GleifClient, 'record' | 'search' | 'fuzzyNames' | 'parent'>;

// ISO 17442 check digits (ISO 7064 MOD 97-10).
export function isValidLei(value: string): boolean {
  if (!/^[A-Z0-9]{18}\d{2}$/.test(value)) return false;
  let remainder = 0;
  for (const ch of value) {
    for (const d of /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch) remainder = (remainder * 10 + Number(d)) % 97;
  }
  return remainder === 1;
}

// formMatch breaks ties between equally named companies: 1 when the typed legal form matches ("AG" and
// AKTIENGESELLSCHAFT), -1 when it differs (A.Ş., AS), 0 when either has none.
export type RankedCandidate = { record: LeiRecord; score: number; matchedName: string; formMatch: number; notes: string[] };
export type Resolution = { chosen: LeiRecord | null; ambiguous: boolean; candidates: RankedCandidate[] };

const CHOOSE_AT = 0.75;
const TIE_MARGIN = 0.05;
const MAX_FUZZY_LOOKUPS = 6;
const SIDE_ENTITY_WORDS = new Set(['fund', 'fonds', 'stiftung', 'foundation', 'trust', 'programme', 'program', 'plan', 'sicav', 'serie', 'series', 'branch', 'filiale']);
const RETIRED = new Set(['RETIRED', 'DUPLICATE', 'ANNULLED', 'MERGED', 'TRANSFERRED']);

export function rankCandidate(query: string, record: LeiRecord): RankedCandidate {
  const names = [record.legalName, ...record.otherNames.map((n) => n.name)];
  let best = { name: record.legalName, agreement: 0 };
  for (const name of names) {
    const agreement = nameAgreement(query, name);
    if (agreement > best.agreement) best = { name, agreement };
  }
  let score = best.agreement;
  const notes: string[] = [];
  const queryWords = new Set(companyTokens(query));
  if (record.category === 'BRANCH' || record.category === 'FUND') {
    score -= 0.3;
    notes.push(`a ${record.category.toLowerCase()}, not a separate company`);
  } else if (companyTokens(best.name).some((w) => SIDE_ENTITY_WORDS.has(w) && !queryWords.has(w))) {
    score -= 0.3;
    notes.push('a fund, foundation or branch of the named company');
  }
  if (record.entityStatus !== 'ACTIVE') {
    score -= 0.2;
    notes.push(`entity status ${record.entityStatus}`);
  }
  if (RETIRED.has(record.registrationStatus)) {
    score -= 0.2;
    notes.push(`LEI ${record.registrationStatus.toLowerCase()}`);
  }
  const typedForm = legalForm(query);
  const recordForm = legalForm(best.name);
  const formMatch = typedForm && recordForm ? (typedForm === recordForm ? 1 : -1) : 0;
  return { record, score: Math.round(Math.max(0, score) * 1000) / 1000, matchedName: best.name, formMatch, notes };
}

// Turns what the user typed (an LEI or a company name) into one GLEIF record, or says it cannot pick one.
export async function resolveCompany(gleif: Gleif, input: string): Promise<Resolution> {
  const trimmed = input.trim();
  const asLei = trimmed.toUpperCase();
  if (isValidLei(asLei)) {
    const record = await gleif.record(asLei);
    return { chosen: record, ambiguous: false, candidates: record ? [{ record, score: 1, matchedName: record.legalName, formMatch: 0, notes: [] }] : [] };
  }

  const [found, fuzzy] = await Promise.all([gleif.search(trimmed), gleif.fuzzyNames(trimmed)]);
  const byLei = new Map(found.map((r) => [r.lei, r]));
  // Completions carry the name, so rank them before fetching full records: GLEIF may list the main company tenth.
  const typedForm = legalForm(trimmed);
  const preRank = (name: string) => nameAgreement(trimmed, name) + (typedForm && legalForm(name) === typedForm ? 0.01 : 0);
  const missing = [...new Map(fuzzy.filter((f) => !byLei.has(f.lei)).map((f) => [f.lei, f])).values()]
    .sort((a, b) => preRank(b.name) - preRank(a.name))
    .slice(0, MAX_FUZZY_LOOKUPS)
    .map((f) => f.lei);
  for (const record of await Promise.all(missing.map((lei) => gleif.record(lei)))) if (record) byLei.set(record.lei, record);

  const candidates = [...byLei.values()].map((r) => rankCandidate(trimmed, r)).sort((a, b) => b.score - a.score || b.formMatch - a.formMatch);
  const [top, second] = candidates;
  const chosen = top && top.score >= CHOOSE_AT ? top.record : null;
  const ambiguous = !!chosen && !!second && second.score >= top!.score - TIE_MARGIN && second.formMatch >= top!.formMatch;
  return { chosen, ambiguous, candidates: candidates.slice(0, 5) };
}

export type ChainEnd =
  | { kind: 'exception'; reason: string }
  | { kind: 'unreported' }
  | { kind: 'cycle'; lei: string }
  | { kind: 'depth-limit' };

export type OwnershipChain = {
  // subject first, then each direct parent in turn
  chain: LeiRecord[];
  end: ChainEnd;
  // GLEIF's own ultimate-parent answer for the subject; it can name a parent the direct links do not reach.
  ultimate: ParentLink;
  ultimateInChain: boolean;
};

const MAX_DEPTH = 8;

export async function ownershipChain(gleif: Gleif, subject: LeiRecord, maxDepth = MAX_DEPTH): Promise<OwnershipChain> {
  const ultimatePromise = gleif.parent(subject.lei, 'ultimate');
  const chain = [subject];
  const seen = new Set([subject.lei]);
  let end: ChainEnd = { kind: 'depth-limit' };
  for (let depth = 0; depth < maxDepth; depth++) {
    const link = await gleif.parent(chain[chain.length - 1]!.lei, 'direct');
    if (link.kind === 'exception') {
      end = { kind: 'exception', reason: link.reason };
      break;
    }
    if (link.kind === 'unreported') {
      end = { kind: 'unreported' };
      break;
    }
    if (seen.has(link.record.lei)) {
      end = { kind: 'cycle', lei: link.record.lei };
      break;
    }
    seen.add(link.record.lei);
    chain.push(link.record);
  }
  const ultimate = await ultimatePromise;
  return { chain, end, ultimate, ultimateInChain: ultimate.kind !== 'parent' || seen.has(ultimate.record.lei) };
}

// --- Screening the chain -------------------------------------------------------------------------------------------

export type NodeScreening = {
  record: LeiRecord;
  role: 'subject' | 'parent' | 'ultimate parent';
  label: 'CLEAR' | 'REVIEW' | 'BLOCK';
  // each check made, so the audit pack can show exactly what was screened
  checks: { query: string; via: 'LEI' | 'name'; label: 'CLEAR' | 'REVIEW' | 'BLOCK'; summary: string; matches: ScreenCandidate[] }[];
};

export type OwnershipFinding = {
  label: 'CLEAR' | 'REVIEW' | 'BLOCK';
  summary: string;
  nodes: NodeScreening[];
  chainEnd: ChainEnd;
};

const MAX_NAMES_PER_NODE = 6;
const rank = { CLEAR: 0, REVIEW: 1, BLOCK: 2 } as const;
const worst = (labels: ('CLEAR' | 'REVIEW' | 'BLOCK')[]) => labels.reduce((a, b) => (rank[b] > rank[a] ? b : a), 'CLEAR' as const);

export const END_REASONS: Record<string, string> = {
  NO_KNOWN_PERSON: 'GLEIF records that no entity consolidates it',
  NATURAL_PERSONS: 'owned by natural persons, whom GLEIF does not record',
  NON_CONSOLIDATING: 'its owners do not consolidate it in accounts',
  NON_PUBLIC: 'the parent is withheld as non-public',
  NO_LEI: 'the parent has no LEI',
  BINDING_LEGAL_COMMITMENTS: 'disclosure of the parent is barred by legal commitments',
  LEGAL_OBSTACLES: 'disclosure of the parent is barred by legal obstacles',
  DISCLOSURE_DETRIMENTAL: 'disclosure of the parent would be detrimental',
  DETRIMENT_NOT_EXCLUDED: 'disclosure of the parent may be detrimental',
  CONSENT_NOT_OBTAINED: 'the parent did not consent to disclosure',
};

export function describeEnd(end: ChainEnd): string {
  if (end.kind === 'exception') return END_REASONS[end.reason] ?? `GLEIF reporting exception ${end.reason}`;
  if (end.kind === 'unreported') return 'no parent and no reason reported to GLEIF';
  if (end.kind === 'cycle') return 'the reported parents loop back on themselves';
  return 'the chain is longer than the lookup limit';
}

// Withheld or missing parents leave the owner unknown; for a screening that is something to look into, not a clear.
const OPAQUE = new Set(['NON_PUBLIC', 'NO_LEI', 'BINDING_LEGAL_COMMITMENTS', 'LEGAL_OBSTACLES', 'DISCLOSURE_DETRIMENTAL', 'DETRIMENT_NOT_EXCLUDED', 'CONSENT_NOT_OBTAINED']);

async function screenNode(screener: Pick<ScreenerClient, 'screen'>, record: LeiRecord, role: NodeScreening['role']): Promise<NodeScreening> {
  const names = [...new Set([record.legalName, ...record.otherNames.map((n) => n.name)])].slice(0, MAX_NAMES_PER_NODE);
  const queries: { query: string; via: 'LEI' | 'name' }[] = [{ query: record.lei, via: 'LEI' }, ...names.map((query) => ({ query, via: 'name' as const }))];
  const checks = await Promise.all(
    queries.map(async ({ query, via }) => {
      const result = await screener.screen({ q: query, ...(via === 'name' ? { type: 'entity' as const } : {}) });
      return { query, via, label: result.label, summary: result.summary, matches: result.candidates };
    }),
  );
  return { record, role, label: worst(checks.map((c) => c.label)), checks };
}

export async function screenOwnership(screener: Pick<ScreenerClient, 'screen'>, ownership: OwnershipChain): Promise<OwnershipFinding> {
  const targets: [LeiRecord, NodeScreening['role']][] = ownership.chain.map((record, i) => [record, i === 0 ? 'subject' : 'parent']);
  if (ownership.ultimate.kind === 'parent' && !ownership.ultimateInChain) targets.push([ownership.ultimate.record, 'ultimate parent']);
  const nodes = await Promise.all(targets.map(([record, role]) => screenNode(screener, record, role)));

  const subject = nodes[0]!;
  const owners = nodes.slice(1);
  const sanctionedOwner = owners.find((n) => n.label === 'BLOCK');
  const possibleOwner = owners.find((n) => n.label === 'REVIEW');
  const end = describeEnd(ownership.end);

  let label = subject.label;
  let summary: string;
  if (sanctionedOwner) {
    label = worst([label, 'REVIEW']);
    summary = `${sanctionedOwner.role === 'ultimate parent' ? 'Ultimately' : 'Directly or indirectly'} consolidated by ${sanctionedOwner.record.legalName}, which is on a sanctions list. Consolidation indicates control, which brings in the US 50 % rule and the EU and UK ownership-and-control rules; GLEIF does not publish the ownership share, so confirm it.`;
  } else if (possibleOwner) {
    label = worst([label, 'REVIEW']);
    summary = `A parent, ${possibleOwner.record.legalName}, is a possible sanctions match; review it.`;
  } else if (ownership.end.kind === 'exception' && OPAQUE.has(ownership.end.reason)) {
    label = worst([label, 'REVIEW']);
    summary = `No sanctioned owner found among ${owners.length} reported parent${owners.length === 1 ? '' : 's'}, but the chain stops because ${end}, so the owner above it is unknown.`;
  } else {
    summary = owners.length
      ? `No sanctioned owner found among ${owners.length} reported parent${owners.length === 1 ? '' : 's'}; the chain ends because ${end}.`
      : `No parent to screen: ${end}.`;
  }
  const own =
    subject.label === 'BLOCK' ? `${subject.record.legalName} is itself on a sanctions list. `
    : subject.label === 'REVIEW' ? `${subject.record.legalName} is itself a possible sanctions match. `
    : '';
  return { label, summary: own + summary, nodes, chainEnd: ownership.end };
}
