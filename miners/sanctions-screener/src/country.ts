import { foldAscii } from './normalize.ts';

// Every list spells countries differently ("Burma"/"Myanmar", "Türkiye"/"Turkey", "St Kitts & Nevis"), and the EU file
// gives only ISO codes. All of them, and the caller's input, are resolved to ISO 3166-1 alpha-2 codes so they compare.

const DISPLAY = new Intl.DisplayNames(['en'], { type: 'region' });
// Region codes Intl knows that are not current countries: groupings, pseudo-locales, and withdrawn codes whose
// names would otherwise shadow the current ones (UK over GB, SU over RU, ZR over CD).
const NOT_COUNTRIES = new Set([
  'EU', 'EZ', 'UN', 'QO', 'ZZ', 'XA', 'XB',
  'AN', 'BU', 'CS', 'DD', 'DY', 'FX', 'HV', 'NH', 'RH', 'SU', 'TP', 'UK', 'VD', 'YD', 'YU', 'ZR',
]);

function isCountryCode(code: string): boolean {
  const name = DISPLAY.of(code);
  return !!name && name !== code && !NOT_COUNTRIES.has(code);
}

function key(raw: string): string {
  return foldAscii(raw)
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z]+/g, ' ')
    .replace(/\bst\b/g, 'saint')
    .replace(/\s+/g, ' ')
    .trim();
}

// Official long forms and older names that the English display names do not cover.
const ALIASES: Record<string, string> = {
  'democratic peoples republic of korea': 'KP',
  'korea democratic peoples republic of': 'KP',
  'korea north': 'KP',
  dprk: 'KP',
  'republic of korea': 'KR',
  'korea republic of': 'KR',
  'korea south': 'KR',
  'russian federation': 'RU',
  'iran islamic republic of': 'IR',
  'islamic republic of iran': 'IR',
  'syrian arab republic': 'SY',
  'democratic republic of the congo': 'CD',
  'congo democratic republic of the': 'CD',
  'congo democratic republic': 'CD',
  drc: 'CD',
  congo: 'CG',
  'republic of the congo': 'CG',
  'congo republic of the': 'CG',
  burma: 'MM',
  turkey: 'TR',
  'republic of turkiye': 'TR',
  palestinian: 'PS',
  'state of palestine': 'PS',
  'occupied palestinian territory': 'PS',
  gaza: 'PS',
  'region gaza': 'PS',
  'west bank': 'PS',
  'united states of america': 'US',
  usa: 'US',
  'united kingdom of great britain and northern ireland': 'GB',
  'great britain': 'GB',
  uk: 'GB',
  'venezuela bolivarian republic of': 'VE',
  'bolivarian republic of venezuela': 'VE',
  'bolivia plurinational state of': 'BO',
  'lao peoples democratic republic': 'LA',
  'viet nam': 'VN',
  'united republic of tanzania': 'TZ',
  'tanzania united republic of': 'TZ',
  'czech republic': 'CZ',
  'cape verde': 'CV',
  'cabo verde': 'CV',
  'north macedonia the republic of': 'MK',
  'republic of north macedonia': 'MK',
  macedonia: 'MK',
  'republic of palau': 'PW',
  'the gambia': 'GM',
  'republic of moldova': 'MD',
  'moldova republic of': 'MD',
  swaziland: 'SZ',
  'ivory coast': 'CI',
  'cote divoire': 'CI',
  'saint vincent and grenadines': 'VC',
  'man isle of': 'IM',
  'virgin islands british': 'VG',
  'hong kong': 'HK',
  macau: 'MO',
  'east timor': 'TL',
  'holy see': 'VA',
};

const BY_NAME = new Map<string, string>();
for (let a = 65; a <= 90; a++) {
  for (let b = 65; b <= 90; b++) {
    const code = String.fromCharCode(a, b);
    if (!isCountryCode(code)) continue;
    const name = DISPLAY.of(code)!;
    BY_NAME.set(key(name), code);
    // "Myanmar (Burma)" also answers to "Myanmar" and "Burma"; "Hong Kong SAR China" to "Hong Kong".
    const paren = /^(.*?)\s*\((.*)\)$/.exec(name);
    if (paren) {
      BY_NAME.set(key(paren[1]!), code);
      BY_NAME.set(key(paren[2]!), code);
    }
  }
}
for (const [alias, code] of Object.entries(ALIASES)) BY_NAME.set(alias, code);

// A request written in prose gives nationality as an adjective ("an Iranian national"), which the network's router
// passes on as "Iranian". Ambiguous ones ("Congolese", "Korean", "Dominican") are left out.
const DEMONYMS: Record<string, string> = {
  afghan: 'AF', albanian: 'AL', algerian: 'DZ', american: 'US', angolan: 'AO', argentine: 'AR', argentinian: 'AR',
  armenian: 'AM', australian: 'AU', austrian: 'AT', azerbaijani: 'AZ', bahraini: 'BH', bangladeshi: 'BD',
  belarusian: 'BY', belarussian: 'BY', byelorussian: 'BY', belgian: 'BE', bosnian: 'BA', brazilian: 'BR', british: 'GB',
  bulgarian: 'BG', burmese: 'MM', burundian: 'BI', cambodian: 'KH', cameroonian: 'CM', canadian: 'CA',
  'central african': 'CF', chadian: 'TD', chilean: 'CL', chinese: 'CN', colombian: 'CO', croatian: 'HR', cuban: 'CU',
  cypriot: 'CY', czech: 'CZ', danish: 'DK', dutch: 'NL', ecuadorian: 'EC', egyptian: 'EG', emirati: 'AE', uae: 'AE',
  eritrean: 'ER', estonian: 'EE', ethiopian: 'ET', filipino: 'PH', finnish: 'FI', french: 'FR', georgian: 'GE',
  german: 'DE', ghanaian: 'GH', greek: 'GR', guatemalan: 'GT', guinean: 'GN', haitian: 'HT', honduran: 'HN',
  hungarian: 'HU', indian: 'IN', indonesian: 'ID', iranian: 'IR', iraqi: 'IQ', irish: 'IE', israeli: 'IL',
  italian: 'IT', ivorian: 'CI', jamaican: 'JM', japanese: 'JP', jordanian: 'JO', kazakh: 'KZ', kazakhstani: 'KZ',
  kenyan: 'KE', 'north korean': 'KP', 'south korean': 'KR', kuwaiti: 'KW', kyrgyz: 'KG', lao: 'LA', laotian: 'LA',
  latvian: 'LV', lebanese: 'LB', liberian: 'LR', libyan: 'LY', lithuanian: 'LT', macedonian: 'MK', malaysian: 'MY',
  maldivian: 'MV', malian: 'ML', mexican: 'MX', moldovan: 'MD', mongolian: 'MN', montenegrin: 'ME', moroccan: 'MA',
  mozambican: 'MZ', nepalese: 'NP', nepali: 'NP', 'new zealander': 'NZ', nicaraguan: 'NI', nigerian: 'NG',
  nigerien: 'NE', norwegian: 'NO', omani: 'OM', pakistani: 'PK', panamanian: 'PA', peruvian: 'PE', polish: 'PL',
  portuguese: 'PT', qatari: 'QA', romanian: 'RO', russian: 'RU', rwandan: 'RW', salvadoran: 'SV', saudi: 'SA',
  'saudi arabian': 'SA', senegalese: 'SN', serbian: 'RS', 'sierra leonean': 'SL', singaporean: 'SG', slovak: 'SK',
  slovenian: 'SI', somali: 'SO', 'south african': 'ZA', 'south sudanese': 'SS', spanish: 'ES', 'sri lankan': 'LK',
  sudanese: 'SD', swedish: 'SE', swiss: 'CH', syrian: 'SY', taiwanese: 'TW', tajik: 'TJ', tanzanian: 'TZ',
  thai: 'TH', tunisian: 'TN', turkish: 'TR', turkmen: 'TM', ugandan: 'UG', ukrainian: 'UA', uruguayan: 'UY',
  uzbek: 'UZ', venezuelan: 'VE', vietnamese: 'VN', yemeni: 'YE', zambian: 'ZM', zimbabwean: 'ZW',
};
for (const [demonym, code] of Object.entries(DEMONYMS)) BY_NAME.set(demonym, code);

// Words around the country in a request's own phrasing: "Iranian national", "citizen of Iraq".
const CALLER_NOISE = /^(?:a|an|the|citizen of|national of|nationality|passport) | (?:national|citizen|citizenship|nationality|passport holder)$/;

// OFAC remarks sometimes carry qualifiers around the country ("Nationality of Registration Russia", "possibly Palestinian").
const NOISE = /^(?:of registration|possibly|probably|alt|the) |(?: false| true)$/;

export function countryFromName(raw: string): string | null {
  let k = key(raw);
  while (NOISE.test(k)) k = k.replace(NOISE, '').trim();
  return BY_NAME.get(k) ?? null;
}

export function countryFromIso(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) && isCountryCode(code) ? code : null;
}

// Caller input: a country name or adjective ("Iraq", "Iranian national", "UK"), or failing that a two-letter ISO code
// ("IQ").
export function resolveCountry(raw: string): string | null {
  let k = key(raw);
  while (CALLER_NOISE.test(k)) k = k.replace(CALLER_NOISE, '').trim();
  return countryFromName(raw) ?? countryFromName(k) ?? (raw.trim().length === 2 ? countryFromIso(raw) : null);
}

export function countryName(code: string): string {
  return DISPLAY.of(code) ?? code;
}
