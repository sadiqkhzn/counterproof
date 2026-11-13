// Deterministic generators for the held-out check: the same seed always produces the same sample and variants.

export type Rng = () => number;

export function seededRng(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const pick = <T>(rng: Rng, items: readonly T[]): T => items[Math.floor(rng() * items.length)]!;

const words = (name: string) => name.replace(/,/g, ' ').split(/\s+/).filter(Boolean);
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

// One keyboard-style slip (drop, swap, replace or add a letter) inside the first word of six or more letters.
// The first two letters are left alone, as people rarely mistype the start of a name.
export function typo(rng: Rng, name: string): string | null {
  const parts = words(name);
  const i = parts.findIndex((w) => w.length >= 6);
  if (i < 0) return null;
  const w = parts[i]!;
  const at = 2 + Math.floor(rng() * (w.length - 3));
  const kind = Math.floor(rng() * 4);
  const letter = pick(rng, LETTERS.split('')).toUpperCase();
  parts[i] =
    kind === 0 ? w.slice(0, at) + w.slice(at + 1)
    : kind === 1 ? w.slice(0, at) + w[at + 1] + w[at] + w.slice(at + 2)
    : kind === 2 ? w.slice(0, at) + letter + w.slice(at + 1)
    : w.slice(0, at) + letter + w.slice(at);
  return parts.join(' ');
}

// The name without its last word, as when a middle name or patronymic is left out. Needs three or more words.
export function dropLastWord(name: string): string | null {
  const parts = words(name);
  return parts.length >= 3 ? parts.slice(0, -1).join(' ') : null;
}

export function reverseWords(name: string): string {
  return words(name).reverse().join(' ');
}

// A person's first and last name only, middle names and patronymics left out, as a payer usually types it.
// OFAC writes "LAST, First Middle"; the other lists write "First Middle Last". Needs three or more words.
export function firstAndLast(name: string): string | null {
  if (name.includes(',')) {
    const [last, rest] = name.split(',', 2) as [string, string];
    const given = words(rest);
    return given.length >= 2 && words(last).length === 1 ? `${given[0]} ${last.trim()}` : null;
  }
  const parts = words(name);
  return parts.length >= 3 ? `${parts[0]} ${parts[parts.length - 1]}` : null;
}
