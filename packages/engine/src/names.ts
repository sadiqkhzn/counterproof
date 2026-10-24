// Company-name comparison for picking the right registry record: legal forms differ between what people type and
// what is registered ("Deutsche Bank AG" vs DEUTSCHE BANK AKTIENGESELLSCHAFT), so they are ignored.

const SPECIAL_LETTERS = new Map([
  ['ß', 'ss'], ['ø', 'o'], ['Ø', 'O'], ['ł', 'l'], ['Ł', 'L'], ['đ', 'd'], ['Đ', 'D'], ['æ', 'ae'], ['Æ', 'AE'], ['ı', 'i'],
]);

export function foldAscii(value: string): string {
  return [...value.normalize('NFKD').replace(/[̀-ͯ]/g, '')].map((ch) => SPECIAL_LETTERS.get(ch) ?? ch).join('');
}

const LEGAL_FORMS = new Set([
  'ag', 'aktiengesellschaft', 'gmbh', 'mbh', 'kg', 'kgaa', 'se', 'sa', 'spa', 'sas', 'sarl', 'srl', 'sl', 'nv', 'bv',
  'plc', 'ltd', 'limited', 'llc', 'llp', 'lp', 'inc', 'incorporated', 'corp', 'corporation', 'co', 'company',
  'jsc', 'pjsc', 'ojsc', 'cjsc', 'ooo', 'zao', 'oao', 'pao', 'ao', 'public', 'joint', 'stock', 'closed', 'open',
  'ab', 'as', 'asa', 'oy', 'oyj', 'aps', 'bhd', 'sdn', 'pte', 'pty', 'kk', 'kabushiki', 'kaisha', 'anonim', 'sirketi',
  'the', 'of', 'and', 'a', 's', 'p',
]);

export function companyTokens(name: string): string[] {
  const words = foldAscii(name).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const kept = words.filter((w) => !LEGAL_FORMS.has(w));
  return kept.length > 0 ? kept : words;
}

// 1 when the distinctive words are the same set, otherwise their overlap (Jaccard).
export function nameAgreement(a: string, b: string): number {
  const left = new Set(companyTokens(a));
  const right = new Set(companyTokens(b));
  if (left.size === 0 || right.size === 0) return 0;
  const shared = [...left].filter((t) => right.has(t)).length;
  return shared / (left.size + right.size - shared);
}

// Canonical legal form, read from the end of the name: "AKTIENGESELLSCHAFT" and "AG" are both "ag".
const LEGAL_FORM_PATTERNS: [RegExp, string][] = [
  [/\b(?:public joint stock company|pjsc|pao)$/, 'pjsc'],
  [/\b(?:joint stock company|jsc|ao)$/, 'jsc'],
  [/\b(?:aktiengesellschaft|ag)$/, 'ag'],
  [/\b(?:gesellschaft mit beschrankter haftung|gmbh)$/, 'gmbh'],
  [/\b(?:anonim sirketi|a s|as|asa)$/, 'as'],
  [/\b(?:societe anonyme|s a|sa)$/, 'sa'],
  [/\b(?:s p a|spa)$/, 'spa'],
  [/\b(?:public limited company|plc)$/, 'plc'],
  [/\b(?:limited|ltd)$/, 'ltd'],
  [/\b(?:limited liability company|llc|ooo)$/, 'llc'],
  [/\b(?:incorporated|inc)$/, 'inc'],
  [/\b(?:corporation|corp)$/, 'corp'],
  [/\b(?:naamloze vennootschap|nv)$/, 'nv'],
  [/\b(?:besloten vennootschap|bv)$/, 'bv'],
  [/\bse$/, 'se'],
  [/\b(?:aktiebolag|ab)$/, 'ab'],
  [/\b(?:kabushiki kaisha|kk)$/, 'kk'],
];

export function legalForm(name: string): string | null {
  const plain = foldAscii(name).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  for (const [pattern, form] of LEGAL_FORM_PATTERNS) if (pattern.test(plain)) return form;
  return null;
}
