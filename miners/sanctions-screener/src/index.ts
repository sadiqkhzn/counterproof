import { nameTokens, skeleton } from './normalize.ts';
import type { IdentifierType, ListEntry, NameStrength } from './types.ts';

export type IndexedName = {
  entry: ListEntry;
  name: string;
  strength: NameStrength;
  tokens: string[];
};

// Postings longer than this are generic words ("trading", "bank") and never used alone to find candidates.
const MAX_POSTING = 4000;
const PREFIX_LENGTH = 4;
const ALWAYS_LOOKED_UP = 2;
const CANDIDATE_BUDGET = 3_000;

function push(map: Map<string, number[]>, key: string, value: number): void {
  const list = map.get(key);
  if (!list) map.set(key, [value]);
  else if (list[list.length - 1] !== value) list.push(value);
}

export class ScreeningIndex {
  readonly names: IndexedName[] = [];
  private readonly bySkeleton = new Map<string, number[]>();
  private readonly byPrefix = new Map<string, number[]>();
  private readonly byIdentifier = new Map<string, ListEntry[]>();
  private readonly docFreq = new Map<string, number>();

  constructor(entries: ListEntry[]) {
    for (const entry of entries) {
      for (const { value, strength } of entry.names) {
        const tokens = nameTokens(value, entry.subjectType);
        if (tokens.length === 0) continue;
        const position = this.names.length;
        this.names.push({ entry, name: value, strength, tokens });
        for (const token of new Set(tokens)) {
          this.docFreq.set(token, (this.docFreq.get(token) ?? 0) + 1);
          push(this.bySkeleton, skeleton(token), position);
          if (token.length >= PREFIX_LENGTH + 1) push(this.byPrefix, token.slice(0, PREFIX_LENGTH), position);
        }
      }
      for (const id of entry.identifiers) {
        const key = `${id.type}:${id.value}`;
        const list = this.byIdentifier.get(key) ?? [];
        list.push(entry);
        this.byIdentifier.set(key, list);
      }
    }
  }

  idf(token: string): number {
    return Math.log(1 + this.names.length / (1 + (this.docFreq.get(token) ?? 0)));
  }

  candidates(tokens: string[]): number[] {
    const found = new Set<number>();
    const postingSize = (t: string) => this.bySkeleton.get(skeleton(t))?.length ?? 0;
    const usable = tokens.filter((t) => postingSize(t) <= MAX_POSTING);
    // Rarest words first: they decide whether a listing can score well at all. A query of many common words
    // ("muhammad ahmad ali hasan ... trading company bank group") would otherwise pull in a large part of the index,
    // so after the two rarest words, more words are only looked up while the candidate set is under budget.
    const lookup = (usable.length > 0 ? usable : tokens).slice().sort((a, b) => postingSize(a) - postingSize(b));
    lookup.forEach((token, i) => {
      if (i >= ALWAYS_LOOKED_UP && found.size >= CANDIDATE_BUDGET) return;
      for (const p of this.bySkeleton.get(skeleton(token)) ?? []) found.add(p);
      if (token.length >= PREFIX_LENGTH + 1) {
        const prefixed = this.byPrefix.get(token.slice(0, PREFIX_LENGTH)) ?? [];
        if (prefixed.length <= MAX_POSTING) for (const p of prefixed) found.add(p);
      }
    });
    return [...found];
  }

  byId(type: IdentifierType, value: string): ListEntry[] {
    return this.byIdentifier.get(`${type}:${value}`) ?? [];
  }

  get size(): { entries: number; names: number } {
    return { entries: new Set(this.names.map((n) => n.entry.key)).size, names: this.names.length };
  }
}
