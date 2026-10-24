import type { SubjectType } from './types.ts';

const SPECIAL_LETTERS: Record<string, string> = {
  ß: 'ss', ø: 'o', æ: 'ae', œ: 'oe', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i', ħ: 'h',
};

const ENTITY_SUFFIXES = new Set([
  'ltd', 'limited', 'llc', 'inc', 'incorporated', 'co', 'corp', 'corporation', 'company', 'gmbh', 'ag', 'sa',
  'sas', 'sarl', 'srl', 'spa', 'bv', 'nv', 'plc', 'llp', 'lp', 'pte', 'pty', 'ooo', 'oao', 'zao', 'pao', 'ao',
  'jsc', 'ojsc', 'cjsc', 'pjsc', 'fze', 'fzco', 'fzc', 'fzllc', 'dmcc', 'jv', 'kg', 'oy', 'ab', 'as', 'aps',
]);

const ENTITY_STOPWORDS = new Set(['the', 'and', 'of', 'for']);

const HONORIFICS = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'prof', 'sir', 'general', 'colonel', 'col', 'gen']);

const PARTICLES_DROPPED = new Set(['al', 'el', 'ul', 'ad', 'ar', 'as', 'at', 'az', 'ash', 'an']);

const PARTICLES_CANON = new Map<string, string>([['ibn', 'bin'], ['ben', 'bin'], ['bint', 'bin'], ['bin', 'bin']]);

// Each group lists common romanisations of one given name; the first item is the canonical form.
const VARIANT_GROUPS: string[][] = [
  ['muhammad', 'mohammad', 'mohammed', 'muhammed', 'mohamed', 'mohamad', 'muhamad', 'muhamed', 'mohd', 'mehmet', 'mohammod'],
  ['ahmad', 'ahmed', 'ahmet', 'akhmad', 'akhmed'],
  ['husayn', 'hussein', 'husain', 'hussain', 'husein', 'hosein', 'hossein', 'hüseyin', 'huseyin'],
  ['hasan', 'hassan', 'hasen'],
  ['usama', 'osama', 'oussama'],
  ['yusuf', 'yousef', 'youssef', 'yusef', 'yousif', 'yossef'],
  ['abdullah', 'abdallah', 'abdulla'],
  ['umar', 'omar', 'omer'],
  ['ibrahim', 'ebrahim', 'ibraheem'],
  ['khalid', 'khaled'],
  ['mahmud', 'mahmoud', 'mahmood'],
  ['mustafa', 'mostafa', 'moustafa', 'mustapha'],
  ['rahman', 'rehman', 'rahmaan'],
  ['ali', 'aly'],
  ['abu', 'abou', 'abo'],
  ['said', 'saeed', 'sayed', 'sayyid', 'saied'],
  ['jamal', 'gamal'],
  ['qasim', 'qassim', 'kasim', 'kassim', 'qasem', 'ghasem'],
  ['jafar', 'jaafar', 'jafaar'],
  ['aleksandr', 'alexander', 'aleksander', 'alexandr', 'oleksandr', 'alexandre'],
  ['sergey', 'sergei', 'serhiy', 'serhii', 'sergiy'],
  ['yuri', 'yury', 'yuriy', 'iouri', 'yurii'],
  ['dmitry', 'dmitri', 'dmitriy', 'dmytro'],
  ['andrey', 'andrei', 'andriy', 'andrii'],
  ['nikolay', 'nikolai', 'mykola'],
  ['alexey', 'aleksei', 'alexei', 'aleksey', 'oleksiy', 'oleksii'],
  ['yevgeny', 'evgeny', 'evgeniy', 'yevgeniy', 'evgenii'],
  ['vladimir', 'volodymyr'],
  ['viktor', 'victor'],
  ['konstantin', 'kostiantyn', 'constantin'],
  ['mikhail', 'mykhailo'],
  ['pyotr', 'petr', 'piotr'],
  ['grigory', 'grigoriy', 'hryhoriy'],
];

const VARIANT_CANON = new Map<string, string>(
  VARIANT_GROUPS.flatMap((group) => group.map((variant) => [variant, group[0]!] as [string, string])),
);

const ABD_PREFIXES = ['abdul', 'abdel', 'abdal', 'abdol'];

export function foldAscii(value: string): string {
  return [...value.normalize('NFKD')]
    .map((ch) => {
      const lower = ch.toLowerCase();
      if (!Object.hasOwn(SPECIAL_LETTERS, lower)) return ch;
      const replacement = SPECIAL_LETTERS[lower]!;
      return ch === lower ? replacement : replacement[0]!.toUpperCase() + replacement.slice(1);
    })
    .join('')
    .replace(/\p{M}+/gu, '');
}

function splitAbdCompound(token: string): string[] {
  if (token === 'abd') return ['abd'];
  for (const prefix of ABD_PREFIXES) {
    if (token === prefix) return ['abd'];
    if (token.startsWith(prefix) && token.length > prefix.length + 2) return ['abd', token.slice(prefix.length)];
  }
  return [token];
}

export function canonicalToken(token: string): string {
  return VARIANT_CANON.get(token) ?? PARTICLES_CANON.get(token) ?? token;
}

export function nameTokens(raw: string, subjectType: SubjectType | null = null): string[] {
  const folded = foldAscii(raw).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!folded) return [];
  const isEntity = subjectType === 'entity' || subjectType === 'vessel' || subjectType === 'aircraft';
  const out: string[] = [];
  for (const piece of folded.split(' ')) {
    for (const token of splitAbdCompound(piece)) {
      if (HONORIFICS.has(token) && !isEntity) continue;
      if (PARTICLES_DROPPED.has(token)) continue;
      if (isEntity && (ENTITY_SUFFIXES.has(token) || ENTITY_STOPWORDS.has(token))) continue;
      out.push(canonicalToken(token));
    }
  }
  return out;
}

// Consonant skeleton used only to find candidates; scoring always uses the full tokens.
export function skeleton(token: string): string {
  if (/^\d+$/.test(token)) return token;
  const consonants = token.replace(/[aeiouyhw]/g, '').replace(/(.)\1+/g, '$1');
  return consonants.length >= 2 ? consonants : token;
}

const COUNTRY_ALIAS_TABLE: Record<string, string> = {
  'russian federation': 'russia',
  'iran islamic republic of': 'iran',
  'islamic republic of iran': 'iran',
  'korea democratic peoples republic of': 'north korea',
  'democratic peoples republic of korea': 'north korea',
  dprk: 'north korea',
  'syrian arab republic': 'syria',
  'united states of america': 'united states',
  usa: 'united states',
  'united kingdom of great britain and northern ireland': 'united kingdom',
  uk: 'united kingdom',
  'venezuela bolivarian republic of': 'venezuela',
  'bolivarian republic of venezuela': 'venezuela',
  'turkiye': 'turkey',
  'republic of turkiye': 'turkey',
  'viet nam': 'vietnam',
  'lao peoples democratic republic': 'laos',
  'congo democratic republic of the': 'democratic republic of the congo',
  'congo democratic republic': 'democratic republic of the congo',
  'drc': 'democratic republic of the congo',
  'korea north': 'north korea',
  'korea south': 'south korea',
  'republic of korea': 'south korea',
};

const COUNTRY_ALIASES = new Map(Object.entries(COUNTRY_ALIAS_TABLE));

export function normalizeCountry(raw: string): string {
  const cleaned = foldAscii(raw).toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return COUNTRY_ALIASES.get(cleaned) ?? cleaned;
}

export function normalizeIdentifier(value: string): string {
  return value.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

export function normalizeCryptoAddress(value: string): string {
  const trimmed = value.trim();
  return /^0x[0-9a-fA-F]{40}$/.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}
