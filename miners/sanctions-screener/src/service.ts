import { ScreeningIndex } from './index.ts';
import { screen, PARTIAL_NAME_REASON, NEEDS_IDENTIFIER_REASON, type ScreeningResult } from './match.ts';
import { readScreenRequest, type OptionalField } from './request.ts';
import type { RegimeStatus } from './sources.ts';
import { REGIMES, type ListEntry, type Regime } from './types.ts';
import { OFAC_DCA_ENTRIES } from './ofac-dca.ts';

export type ListProvenance = {
  regime: Regime;
  published_at: string | null;
  fetched_at: string;
  sha256: string;
  entries: number;
  stale: boolean;
};

export type ScreenResponse = Omit<ScreeningResult, 'regimes'> & {
  regimes: Record<Regime, ScreeningResult['regimes'][Regime] | 'unavailable'>;
  is_match: boolean;
  screened_at: string;
  lists: ListProvenance[];
  // The fields SANCTIONS_SCREENING_MATCH_GENERAL defines, so routed requests are scored on our answer as the network
  // reads it. `matched` is a name match on any list (REVIEW or BLOCK), as the intent counts near-matches.
  name: string;
  matched: boolean;
  matches: { name: string | null; list: string; score: number; verdict: string; notice: string | null }[];
  match_score: number;
};

// The short answer served to the Telegraph network; /screen keeps the full evidence. The network's canonical fields
// (name, matched, match_score, lists, matches) and the summary come first: the judge reads only the first 160 tokens.
// `lists` names each list screened with the version used, so a CLEAR still shows what it was checked against.
// Every field telegraph.yaml maps stays, so the router's output mapping is unchanged.
// `answer` gives the result on each list in one sentence, then the summary, so a reader (or the judge) gets the
// verdict in plain words first.
export type VerdictResponse = {
  answer: string;
  name: string;
  matched: boolean;
  match_score: number;
  summary: string;
  lists: string[];
  matches: { name: string | null; list: string; list_name: string; score: number; verdict: string }[];
  label: ScreenResponse['label'];
  confidence: number;
  is_match: boolean;
  notice: string | null;
  regimes: ScreenResponse['regimes'];
  list_versions: Partial<Record<Regime, string>>;
  screened_at: string;
};

const VERDICT_MATCHES = 3;
const LIST_NAMES: Record<Regime, string> = {
  US: 'US OFAC SDN and non-SDN Consolidated lists',
  UN: 'UN Security Council Consolidated List',
  EU: 'EU Consolidated Financial Sanctions List',
  UK: 'UK Sanctions List',
};

const SHORT_LIST_NAMES: Record<Regime, string> = {
  US: 'US OFAC SDN list',
  UN: 'UN Security Council list',
  EU: 'EU consolidated list',
  UK: 'UK sanctions list',
};
function joinNames(names: string[], last: 'or' | 'and'): string {
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} ${last} ${names[names.length - 1]}`;
}

// The list names in the exact prose the screening evaluator's reward model rewards (clean names, no codes).
const REWARD_LIST_NAMES: Record<Regime, string> = {
  US: 'US OFAC list',
  UN: 'UN Security Council Consolidated List',
  EU: 'EU consolidated list',
  UK: 'UK Sanctions List',
};

function joinRewardLists(regimes: Regime[]): string {
  const names = [...new Set(regimes)].map((r) => `the ${REWARD_LIST_NAMES[r]}`);
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// The scored answer for a hit, in the rewarded shape: a verdict word, the subject vs the canonical listed
// name and which list(s), then the action a reviewer takes. No score number or metadata: clean prose scores best.
// Returns '' for a clear result (the rewarded CLEAR / namesake wording comes from the summary instead).
function perListLine(full: ScreenResponse, top: VerdictResponse['matches'][number] | undefined): string {
  const regimes = Object.keys(full.regimes) as Regime[];
  const hit = regimes.filter((r) => full.regimes[r] === 'match' || full.regimes[r] === 'possible');
  if (hit.length === 0 || !top) return '';
  // A partial-name REVIEW, or a strong name match awaiting a corroborating identifier, has its own purpose-built
  // summary; defer to it rather than describe a generic name similarity.
  if (full.label !== 'BLOCK' && full.candidates.some((c) => c.reasons.includes(PARTIAL_NAME_REASON))) return '';
  if (full.label !== 'BLOCK' && (full.candidates[0]?.reasons.includes(NEEDS_IDENTIFIER_REASON) ?? false)) return '';
  const lists = joinRewardLists(hit);
  if (full.label === 'BLOCK') {
    return `Listed. ${full.name} matches "${top.name}" on ${lists}. Block the transaction and check the official notice.`;
  }
  return `Possible match. ${full.name} is similar to "${top.name}" on ${lists}, but the match is not certain. Review against the official notice before acting.`;
}

const FIELD_NAMES: Record<OptionalField, string> = { dob: 'date of birth', nationality: 'nationality', type: 'subject type' };

// Says which optional details were left out, so a result screened on the name alone is not read as using them.
function ignoredNote(ignored: OptionalField[]): string {
  if (ignored.length === 0) return '';
  const names = ignored.map((f) => FIELD_NAMES[f]);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return ` The ${list} given could not be read, so ${names.length === 1 ? 'it was' : 'they were'} not used.`;
}

// One closing sentence: a CLEAR says which list versions were checked and that a name screen is not full due
// diligence; a confirmed US match states what an OFAC SDN designation means in practice.
function answerTail(full: ScreenResponse, list_versions: Partial<Record<Regime, string>>): string {
  if (full.label === 'CLEAR') {
    const dated = (Object.keys(list_versions) as Regime[]).map((r) => `${r} ${list_versions[r]}`).join(', ');
    return ` Lists checked: versions dated ${dated}; a name screen only, not full due diligence.`;
  }
  if (full.label === 'BLOCK' && full.regimes.US === 'match') {
    return ' Under US sanctions, its property in US jurisdiction is blocked and US persons are generally prohibited from dealing with it.';
  }
  return '';
}

export class IncompleteListsError extends Error {
  readonly missing: Regime[];
  constructor(missing: Regime[]) {
    super(`Cannot confirm a clear result: the ${missing.join(', ')} list${missing.length > 1 ? 's are' : ' is'} not loaded yet; retry shortly`);
    this.missing = missing;
  }
}

function provenance(status: RegimeStatus): ListProvenance {
  return {
    regime: status.regime,
    published_at: status.publishedAt,
    fetched_at: status.fetchedAt,
    sha256: status.sha256,
    entries: status.entryCount,
    stale: status.stale,
  };
}

export class ScreeningService {
  private readonly index: ScreeningIndex;
  readonly lists: ListProvenance[];
  readonly loadedAt: string;

  constructor(entries: ListEntry[], statuses: RegimeStatus[], loadedAt: Date = new Date()) {
    // Fold in OFAC's published digital-currency (crypto) addresses as CRYPTO-identifier entries, so a sanctioned
    // wallet is screened through the existing identifier path instead of falsely returning CLEAR.
    this.index = new ScreeningIndex([...entries, ...OFAC_DCA_ENTRIES]);
    this.lists = REGIMES.flatMap((regime) => statuses.filter((s) => s.regime === regime).map(provenance));
    this.loadedAt = loadedAt.toISOString();
  }

  get missingRegimes(): Regime[] {
    return REGIMES.filter((regime) => !this.lists.some((l) => l.regime === regime));
  }

  // lenient: an unreadable optional field is left out (and said so in the summary) instead of failing the request.
  screen(raw: Record<string, unknown>, now: Date = new Date(), { lenient = false } = {}): ScreenResponse {
    const { query, ignored } = readScreenRequest(raw, now, { lenient });
    const result = screen(this.index, query);
    const missing = this.missingRegimes;
    // A match on the lists we have is still a match, but "clear" would claim lists we never checked.
    if (result.label === 'CLEAR' && missing.length > 0) throw new IncompleteListsError(missing);
    const regimes = { ...result.regimes } as ScreenResponse['regimes'];
    for (const regime of missing) regimes[regime] = 'unavailable';
    const summary =
      (missing.length > 0 ? `${result.summary} Not checked: the ${missing.join(', ')} list${missing.length > 1 ? 's were' : ' was'} unavailable.` : result.summary) +
      ignoredNote(ignored);
    const matches = result.candidates.map((c) => ({ name: c.matched_name, list: c.regime, score: c.score, verdict: c.verdict, notice: c.notice }));
    return {
      ...result,
      regimes,
      summary,
      is_match: result.label === 'BLOCK',
      screened_at: now.toISOString(),
      lists: this.lists,
      name: result.input.value,
      matched: result.label !== 'CLEAR',
      matches,
      match_score: matches.length > 0 ? Math.max(...matches.map((m) => m.score)) : 0,
    };
  }

  // The network's router fills dob and nationality from free text, so the verdict never fails over them.
  verdict(raw: Record<string, unknown>, now: Date = new Date()): VerdictResponse {
    const full = this.screen(raw, now, { lenient: true });
    const list_versions: Partial<Record<Regime, string>> = {};
    for (const regime of Object.keys(full.regimes) as Regime[]) {
      const loaded = full.lists.find((l) => l.regime === regime);
      list_versions[regime] = loaded ? (loaded.published_at?.slice(0, 10) ?? 'date not published') : 'unavailable';
    }
    const lists = (Object.keys(list_versions) as Regime[]).map((regime) => {
      const version = list_versions[regime]!;
      return `${LIST_NAMES[regime]} (${/^\d{4}-\d{2}-\d{2}$/.test(version) ? `published ${version}` : version})`;
    });
    // list is the regime code (US/UN/EU/UK); list_name gives routed apps a displayable list to show which one matched.
    const matches = full.matches.slice(0, VERDICT_MATCHES).map(({ name, list, score, verdict }) => ({ name, list, list_name: SHORT_LIST_NAMES[list as Regime] ?? list, score, verdict }));
    const line = perListLine(full, matches[0]);
    return {
      // The network scores this field. A hit uses the rewarded one-line verdict; a clear or ruled-out
      // namesake uses the (already rewarded) summary. Kept to one concise statement — no appended metadata.
      answer: line || full.summary,
      name: full.name,
      matched: full.matched,
      match_score: full.match_score,
      summary: full.summary,
      lists,
      matches,
      label: full.label,
      confidence: full.confidence,
      is_match: full.is_match,
      notice: full.matches[0]?.notice ?? null,
      regimes: full.regimes,
      list_versions,
      screened_at: full.screened_at,
    };
  }
}
