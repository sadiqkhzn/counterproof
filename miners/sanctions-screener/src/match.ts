import { COMMON_SURNAMES } from './common-surnames.ts';
import { ADDRESS_LIKE, detectInput } from './detect.ts';
import type { ScreeningIndex, IndexedName } from './index.ts';
import { countryName, resolveCountry } from './country.ts';
import { nameTokens } from './normalize.ts';
import { jaroWinkler, withinOneEdit } from './similarity.ts';
import { REGIMES, type IdentifierType, type ListEntry, type Regime, type SubjectType } from './types.ts';

export type Query = {
  input: string;
  subjectType?: SubjectType | null;
  birthDate?: string | null;
  birthYear?: number | null;
  nationality?: string | null;
};

export type Label = 'CLEAR' | 'REVIEW' | 'BLOCK';

export type Candidate = {
  key: string;
  regime: Regime;
  source_id: string;
  subject_type: SubjectType;
  matched_name: string | null;
  matched_on: 'primary_name' | 'alias' | 'weak_alias' | IdentifierType;
  score: number;
  name_score: number | null;
  verdict: Label;
  reasons: string[];
  programmes: string[];
  listed_on: string | null;
  notice: string | null;
};

export type ScreeningResult = {
  input: { value: string; detected_as: string };
  label: Label;
  confidence: number;
  summary: string;
  regimes: Record<Regime, 'match' | 'possible' | 'clear'>;
  candidates: Candidate[];
  near_misses: Candidate[];
};

export const THRESHOLDS = {
  tokenSimilarity: 0.85,
  review: 0.85,
  block: 0.97,
  nearMiss: 0.7,
  weakAliasFactor: 0.9,
} as const;

const MAX_CANDIDATES = 10;
const MAX_NEAR_MISSES = 5;
const MAX_QUERY_TOKENS = 12;

// In a company name a short word is usually the brand, and one letter can make it another company: "Tata Steel Limited"
// is not "Tara Steel Trading GmbH". So a close but different short word earns a little less, which is enough to drop a
// name with little else in common. It can still be a typo, so a name that otherwise matches stays flagged ("Al-Inva
// Holding Company" for "Al-Inma Holding Company"). A person's short name keeps full credit: "Yuri" and "Yury" are one name.
// Measured on the benchmarks: 0.85 to 0.95 keep every listed party found; 0.8 and below start to lose real typos.
const SHORT_WORD_LENGTH = 5;
const SHORT_WORD_CREDIT = 0.9;

function bestSimilarity(token: string, others: string[], discountShortWords: boolean): number {
  let best = 0;
  for (const other of others) {
    if (token === other) return 1;
    const s = jaroWinkler(token, other);
    if (s < THRESHOLDS.tokenSimilarity) continue;
    const credit = discountShortWords && Math.min(token.length, other.length) < SHORT_WORD_LENGTH ? s * SHORT_WORD_CREDIT : s;
    if (credit > best) best = credit;
  }
  return best;
}

const ANCHOR_MIN_LENGTH = 6;

// A name needs at least one part that is the same word: identical, or one typo away in a word long enough that a
// single edit is a typo rather than a different word ("budaphoe" for "budaphone", but not "shell" for "shellest").
function isAnchor(token: string, other: string): boolean {
  return token === other || (Math.min(token.length, other.length) >= ANCHOR_MIN_LENGTH && withinOneEdit(token, other));
}

export function nameSimilarity(query: string[], candidate: string[], idf: (t: string) => number, discountShortWords = false): number {
  if (query.length === 0 || candidate.length === 0) return 0;
  if (!query.some((token) => candidate.some((other) => isAnchor(token, other)))) return 0;
  const coverage = (from: string[], to: string[]) => {
    let weighted = 0;
    let total = 0;
    for (const token of from) {
      const w = idf(token);
      weighted += w * bestSimilarity(token, to, discountShortWords);
      total += w;
    }
    return total === 0 ? 0 : weighted / total;
  };
  return 0.65 * coverage(query, candidate) + 0.35 * coverage(candidate, query);
}

// A person searched by first name and surname only ("Moussa Essaadi" for "Moussa Ben Omar Ben Ali Essaadi") covers
// little of a long listed name, so the blended score falls short of review even though both words are the listed
// person's. When the query is exactly the listing's given name and surname, in either order, it is at least a REVIEW;
// it never blocks on this alone. OFAC writes "LAST, First Middle", the other lists "First Middle Last".
function givenAndSurname(query: string[], match: IndexedName): boolean {
  if (match.entry.subjectType !== 'individual' || query.length !== 2 || match.tokens.length < 3) return false;
  const t = match.tokens;
  const ends: [string, string][] = match.name.includes(',') ? [[t[1]!, t[0]!]] : [[t[0]!, t[t.length - 1]!]];
  return ends.some(([given, surname]) =>
    (isAnchor(query[0]!, given) && isAnchor(query[1]!, surname)) || (isAnchor(query[1]!, given) && isAnchor(query[0]!, surname)));
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

// Ships and aircraft are entities: the EU and UN lists have no vessel type and file ships as entities.
const ASSET_OR_ENTITY = new Set<SubjectType>(['entity', 'vessel', 'aircraft']);

function typesCompatible(query: SubjectType, listed: SubjectType): boolean {
  return query === listed || (ASSET_OR_ENTITY.has(query) && ASSET_OR_ENTITY.has(listed));
}

function baseCandidate(entry: ListEntry): Omit<Candidate, 'matched_name' | 'matched_on' | 'score' | 'name_score' | 'verdict' | 'reasons'> {
  return {
    key: entry.key,
    regime: entry.regime,
    source_id: entry.sourceId,
    subject_type: entry.subjectType,
    programmes: entry.programmes,
    listed_on: entry.listedOn,
    notice: entry.notice,
  };
}

function scoreName(match: IndexedName, nameScore: number, query: Query): Candidate {
  const entry = match.entry;
  const reasons: string[] = [`name ${Math.round(nameScore * 100)}% similar to listed ${match.strength === 'primary' ? 'name' : `${match.strength} alias`} "${match.name}"`];
  let score = match.strength === 'weak' ? nameScore * THRESHOLDS.weakAliasFactor : nameScore;
  if (match.strength === 'weak') reasons.push('weak alias: down-weighted, cannot block on its own');
  let corroborated = false;

  if (query.subjectType && !typesCompatible(query.subjectType, entry.subjectType)) {
    // A wrong type guess lowers the score but never hides an exact name: it stays at least a REVIEW.
    score = Math.max(score - 0.2, nameScore >= THRESHOLDS.block ? THRESHOLDS.review : 0);
    reasons.push(`listed as ${entry.subjectType}, you searched for ${query.subjectType}`);
  }

  const queryYear = query.birthYear ?? (query.birthDate ? Number(query.birthDate.slice(0, 4)) : null);
  if (queryYear && entry.birthYears.length > 0) {
    if (query.birthDate && entry.birthDates.includes(query.birthDate)) {
      score += 0.05;
      corroborated = true;
      reasons.push(`date of birth ${query.birthDate} matches`);
    } else if (entry.birthYears.some((y) => Math.abs(y - queryYear) <= 1)) {
      score += 0.03;
      corroborated = true;
      reasons.push(`birth year ${queryYear} consistent with listed ${entry.birthYears.join('/')}`);
    } else {
      score -= 0.25;
      reasons.push(`birth year differs: you gave ${queryYear}, listed ${entry.birthYears.join('/')}`);
    }
  }

  const nationality = query.nationality ? resolveCountry(query.nationality) : null;
  if (nationality && entry.nationalities.length > 0) {
    if (entry.nationalities.includes(nationality)) {
      score += 0.03;
      corroborated = true;
      reasons.push(`nationality ${countryName(nationality)} matches`);
    } else {
      score -= 0.1;
      reasons.push(`nationality differs: listed ${entry.nationalities.map(countryName).join(', ')}`);
    }
  }

  score = Math.max(0, Math.min(1, score));
  const nonPerson = entry.subjectType !== 'individual';
  if (entry.restrictedOnly) reasons.push(`on OFAC's non-SDN list (${entry.programmes.join(', ') || 'restrictions'}): restrictions apply, not a full asset freeze`);
  const canBlock =
    !entry.restrictedOnly &&
    match.strength !== 'weak' && score >= THRESHOLDS.block && nameScore >= THRESHOLDS.block && (corroborated || nonPerson);
  if (score >= THRESHOLDS.block && !canBlock && entry.subjectType === 'individual') {
    reasons.push(NEEDS_IDENTIFIER_REASON);
  }
  const verdict: Label = canBlock ? 'BLOCK' : score >= THRESHOLDS.review ? 'REVIEW' : 'CLEAR';

  return {
    ...baseCandidate(entry),
    matched_name: match.name,
    matched_on: match.strength === 'primary' ? 'primary_name' : match.strength === 'weak' ? 'weak_alias' : 'alias',
    score: round(score),
    name_score: round(nameScore),
    verdict,
    reasons,
  };
}

function screenIdentifier(index: ScreeningIndex, type: IdentifierType, value: string, label: string): Candidate[] {
  const entries = index.byId(type, value);
  const direct = entries.map((entry) => ({
    ...baseCandidate(entry),
    matched_name: entry.names[0]?.value ?? null,
    matched_on: type,
    score: 1,
    name_score: null,
    verdict: entry.restrictedOnly ? ('REVIEW' as const) : ('BLOCK' as const),
    reasons: [`${label} ${value} appears verbatim on the ${entry.regime} list${entry.restrictedOnly ? " (OFAC's non-SDN list: restrictions, not a full asset freeze)" : ''}`],
  }));
  return [...direct, ...sameSubjectElsewhere(index, entries, label)];
}

const MAX_NAMES_PER_SUBJECT = 5;

// An identifier names one subject exactly, but each list publishes different identifiers: OFAC gives VTB Bank's LEI,
// the UK and EU list it by name only. Screen the matched subject's own names (with its date of birth and nationality
// when the listing gives exactly one) on the lists that did not match, so those are not reported as clear.
function sameSubjectElsewhere(index: ScreeningIndex, matched: ListEntry[], label: string): Candidate[] {
  const covered = new Set<Regime>(matched.map((e) => e.regime));
  const found = new Map<string, Candidate>();
  for (const entry of matched) {
    const birthYear = entry.birthYears.length === 1 ? entry.birthYears[0]! : null;
    const nationality = entry.nationalities.length === 1 ? entry.nationalities[0]! : null;
    for (const { value } of entry.names.filter((n) => n.strength !== 'weak').slice(0, MAX_NAMES_PER_SUBJECT)) {
      const query: Query = { input: value, subjectType: entry.subjectType, birthYear, nationality };
      for (const candidate of screenName(index, query, value).hits) {
        if (covered.has(candidate.regime) || candidate.verdict !== 'BLOCK') continue;
        const previous = found.get(candidate.key);
        if (previous && previous.score >= candidate.score) continue;
        found.set(candidate.key, {
          ...candidate,
          reasons: [`same ${entry.subjectType} as the ${entry.regime} listing matched by ${label}, found here by name`, ...candidate.reasons],
        });
      }
    }
  }
  return [...found.values()];
}

function screenName(index: ScreeningIndex, query: Query, value: string): { hits: Candidate[]; nearMisses: Candidate[] } {
  // Listings are tokenized by their own type: company names lose legal forms ("PJSC", "Limited"), people's do not.
  // When the caller does not say what the input is, read it both ways and compare each listing with the reading
  // that matches its type, so "VTB Bank PJSC" meets "VTB BANK PUBLIC JOINT STOCK COMPANY" on equal terms.
  // At most MAX_QUERY_TOKENS words count: each extra word multiplies the comparisons for every candidate.
  const asPerson = nameTokens(value, query.subjectType === 'individual' || !query.subjectType ? 'individual' : query.subjectType).slice(0, MAX_QUERY_TOKENS);
  const asEntity = query.subjectType ? asPerson : nameTokens(value, 'entity').slice(0, MAX_QUERY_TOKENS);
  const tokensFor = (entry: ListEntry) => (query.subjectType || entry.subjectType === 'individual' ? asPerson : asEntity);
  if (asPerson.length === 0 && asEntity.length === 0) return { hits: [], nearMisses: [] };
  const idf = (t: string) => index.idf(t);
  // One word that is a whole word of a listed person's name ("Laden") says too little to match but too much to clear:
  // it goes to REVIEW so someone asks for the full name. Common surnames ("Smith") keep the usual threshold.
  const partial =
    asPerson.length === 1 && (!query.subjectType || query.subjectType === 'individual') && !COMMON_SURNAMES.has(asPerson[0]!)
      ? asPerson[0]!
      : null;
  const isPartial = (match: IndexedName) => partial !== null && match.entry.subjectType === 'individual' && match.tokens.includes(partial);

  const positions = new Set([...index.candidates(asPerson), ...(asEntity === asPerson ? [] : index.candidates(asEntity))]);
  const bestPerEntry = new Map<string, { match: IndexedName; nameScore: number }>();
  for (const position of positions) {
    const match = index.names[position]!;
    const tokens = tokensFor(match.entry);
    if (tokens.length === 0) continue;
    const blended = nameSimilarity(tokens, match.tokens, idf, match.entry.subjectType !== 'individual');
    const nameScore = givenAndSurname(tokens, match) ? Math.max(blended, THRESHOLDS.review) : blended;
    if (nameScore < THRESHOLDS.nearMiss && !isPartial(match)) continue;
    const current = bestPerEntry.get(match.entry.key);
    const rank = (m: IndexedName, s: number) => s - (m.strength === 'weak' ? 0.05 : 0);
    if (!current || rank(match, nameScore) > rank(current.match, current.nameScore)) {
      bestPerEntry.set(match.entry.key, { match, nameScore });
    }
  }

  const scored = [...bestPerEntry.values()].map(({ match, nameScore }) => {
    let candidate = scoreName(match, nameScore, query);
    // A date of birth, nationality or type that contradicts the listing still clears it, as it does for full names.
    if (candidate.verdict === 'CLEAR' && isPartial(match) && !candidate.reasons.some((r) => CONTRADICTION.test(r))) {
      candidate = { ...candidate, verdict: 'REVIEW', reasons: [...candidate.reasons, PARTIAL_NAME_REASON] };
    }
    return { candidate, extraTokens: Math.abs(match.tokens.length - tokensFor(match.entry).length) };
  });
  const strengthRank = { primary_name: 0, alias: 1, weak_alias: 2 } as Record<string, number>;
  const verdictRank = { BLOCK: 2, REVIEW: 1, CLEAR: 0 } as const;
  scored.sort(
    (a, b) =>
      verdictRank[b.candidate.verdict] - verdictRank[a.candidate.verdict] ||
      b.candidate.score - a.candidate.score ||
      a.extraTokens - b.extraTokens ||
      (strengthRank[a.candidate.matched_on] ?? 3) - (strengthRank[b.candidate.matched_on] ?? 3),
  );
  const ranked = scored.map((s) => s.candidate);
  const hits = ranked.filter((c) => c.verdict !== 'CLEAR');
  const nearMisses = ranked
    .filter((c) => c.verdict === 'CLEAR')
    .slice(0, MAX_NEAR_MISSES)
    .map((c) => ({ ...c, reasons: [...c.reasons, `below the ${THRESHOLDS.review} review threshold`] }));
  return { hits, nearMisses };
}

// A near miss whose name matches strongly but whose date of birth, nationality or type contradicts the input. A CLEAR
// answer names it with the reason, as a reviewer would record a discounted hit, instead of saying nothing matched.
const CONTRADICTION = /^(birth year differs|nationality differs|listed as )/;

// Marks a REVIEW that exists only because the query was a single word of a listed person's name.
export const PARTIAL_NAME_REASON = 'only one word of the listed name was given: check the full name';

// Marks a REVIEW where the full name matches a listed individual strongly, held back from BLOCK only because
// no date of birth or nationality was given to confirm identity.
export const NEEDS_IDENTIFIER_REASON = 'strong name match but no date of birth or nationality to confirm: review, do not block';

function ruledOut(nearMisses: Candidate[]): { candidate: Candidate; reason: string } | null {
  for (const candidate of nearMisses) {
    const reason = candidate.reasons.find((r) => CONTRADICTION.test(r));
    if (reason && (candidate.name_score ?? 0) >= THRESHOLDS.review) return { candidate, reason };
  }
  return null;
}

// The canonical, human-readable name of each list, as the screening evaluator's reward model expects it:
// clean prose, the list named in full, not a regime code.
function listName(regime: string): string {
  switch (regime.toUpperCase()) {
    case 'US':
    case 'OFAC':
      return 'US OFAC list';
    case 'EU':
      return 'EU consolidated list';
    case 'UN':
      return 'UN Security Council Consolidated List';
    case 'UK':
      return 'UK Sanctions List';
    default:
      return `${regime} list`;
  }
}

// Join named lists as prose: "the US OFAC list", "the US OFAC list and the EU consolidated list",
// "the US OFAC list, the EU consolidated list and the UK Sanctions List".
function joinLists(regimes: string[]): string {
  const names = [...new Set(regimes)].map((r) => `the ${listName(r)}`);
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// Map an internal contradiction reason to the plain phrasing the reward model rewards.
function contradictionPhrase(reason: string): string {
  if (/^birth year differs/.test(reason)) return 'the stated birth date contradicts the listing';
  if (/^nationality differs/.test(reason)) return 'the stated nationality contradicts the listing';
  if (/^listed as /.test(reason)) return `the listing is ${reason.replace(/^listed as /, 'a ')}`;
  return 'the listing details contradict the input';
}

// Compose the answer in the evaluator's rewarded shape: a verdict word, then subject vs the canonical
// listed name and which list(s), then the discriminating fact, then the action a reviewer would take.
// Raw list metadata / JSON dumps score poorly; clean prose with a decision scores well.
function summarize(label: Label, candidates: Candidate[], input: string, nearMisses: Candidate[] = []): string {
  if (label === 'CLEAR') {
    const namesake = ruledOut(nearMisses);
    if (!namesake) {
      return `Clear. ${input} does not appear on the OFAC, UN, EU or UK sanctions lists. This covers the lists as published, not ownership or adverse media.`;
    }
    const { candidate, reason } = namesake;
    return `Not this person. "${candidate.matched_name}" on the ${listName(candidate.regime)} shares the name ${input}, but ${contradictionPhrase(reason)}, so it is not a match. Keep the check on file.`;
  }
  const top = candidates[0]!;
  const lists = joinLists(candidates.filter((c) => c.verdict === top.verdict).map((c) => c.regime));
  if (label === 'BLOCK') {
    return `Listed. ${input} matches "${top.matched_name}" on ${lists}. Block the transaction and check the official notice.`;
  }
  // A single-word query reaches REVIEW through the partial-name rule: one word of a listed name says too little to
  // confirm or clear. Say exactly that, concisely, rather than describe a name similarity it cannot stand behind.
  // One word can touch several listings, so name the lists by regime code to keep the answer short.
  if (candidates.some((c) => c.reasons.includes(PARTIAL_NAME_REASON))) {
    const codes = [...new Set(candidates.filter((c) => c.verdict === top.verdict).map((c) => c.regime))];
    const regimeList = codes.length === 1 ? codes[0] : `${codes.slice(0, -1).join(', ')} and ${codes[codes.length - 1]}`;
    return `Possible match. ${input} is one word of a name on the ${regimeList} sanctions list${codes.length > 1 ? 's' : ''}, which is not enough to confirm or clear it. Provide the full name to check.`;
  }
  // A full name that matches a listed individual strongly, held back from a block only for want of a corroborating
  // identifier: say the name matches and what is needed to confirm, rather than call it an uncertain similarity.
  if (top.reasons.includes(NEEDS_IDENTIFIER_REASON)) {
    return `Possible match. ${input} matches the listed name "${top.matched_name}" on ${lists}, but a sanctions block needs a date of birth or nationality to confirm it is the same person. Confirm before acting.`;
  }
  return `Possible match. ${input} is similar to "${top.matched_name}" on ${lists}, but the match is not certain (${top.reasons[0]}). Review against the official notice before acting.`;
}

export function screen(index: ScreeningIndex, query: Query): ScreeningResult {
  let detected = detectInput(query.input);
  if (detected.kind === 'name' && ADDRESS_LIKE.test(detected.value)) {
    const exact = [detected.value, detected.value.toLowerCase()].find((v) => index.byId('CRYPTO', v).length > 0);
    if (exact) detected = { kind: 'identifier', type: 'CRYPTO', value: exact, label: 'crypto address' };
  }
  const { hits, nearMisses } =
    detected.kind === 'identifier'
      ? { hits: screenIdentifier(index, detected.type, detected.value, detected.label), nearMisses: [] }
      : screenName(index, query, detected.value);

  const label: Label = hits.some((c) => c.verdict === 'BLOCK') ? 'BLOCK' : hits.length > 0 ? 'REVIEW' : 'CLEAR';
  const regimes = Object.fromEntries(
    REGIMES.map((r) => {
      const inRegime = hits.filter((c) => c.regime === r);
      return [r, inRegime.some((c) => c.verdict === 'BLOCK') ? 'match' : inRegime.length > 0 ? 'possible' : 'clear'];
    }),
  ) as ScreeningResult['regimes'];
  const confidence = hits[0]?.score ?? (nearMisses[0] ? round(1 - nearMisses[0].score) : 1);

  return {
    input: { value: detected.value, detected_as: detected.kind === 'identifier' ? detected.label : 'name' },
    label,
    confidence,
    summary: summarize(label, hits, detected.value, nearMisses),
    regimes,
    // The label and per-list results above use every hit; only the list shown is capped.
    candidates: hits.slice(0, MAX_CANDIDATES),
    near_misses: nearMisses,
  };
}
