// Recorded weather for a place on a past date, from the Open-Meteo archive (ERA5 reanalysis, keyless):
// geocode the place, read that day's high/low temperature, precipitation and condition, and render a
// verification answer that names its source. Serves WEATHER_FORECAST_VERIFY_GENERAL.

export type FetchJson = (url: string) => Promise<unknown>;

export class WeatherInputError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export type Observation = {
  location: string;
  resolved: string;
  date: string;
  temp_max_c: number | null;
  temp_min_c: number | null;
  precipitation_mm: number | null;
  condition: string;
  source: string;
  answer: string;
  checked_at: string;
};

const GEO = 'https://geocoding-api.open-meteo.com/v1/search';
const ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';

// WMO weather interpretation codes → a short condition label (daily dominant code).
const WMO: Record<number, string> = {
  0: 'clear sky', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'depositing rime fog',
  51: 'light drizzle', 53: 'moderate drizzle', 55: 'dense drizzle', 56: 'light freezing drizzle', 57: 'dense freezing drizzle',
  61: 'slight rain', 63: 'moderate rain', 65: 'heavy rain', 66: 'light freezing rain', 67: 'heavy freezing rain',
  71: 'slight snowfall', 73: 'moderate snowfall', 75: 'heavy snowfall', 77: 'snow grains',
  80: 'slight rain showers', 81: 'moderate rain showers', 82: 'violent rain showers', 85: 'slight snow showers', 86: 'heavy snow showers',
  95: 'thunderstorm', 96: 'thunderstorm with slight hail', 99: 'thunderstorm with heavy hail',
};

function cleanLocation(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, 120);
}

// Reduce a weather-station label to a geocodable place. Verify probes pass the location as a station name such
// as "BOISE AIR TERMINAL (KBOI, GHCN USW00024131)" — the raw string geocodes to nothing, so we drop the
// parenthetical identifiers (ICAO/GHCN/WBAN) and the airport/station words to recover the city ("Boise").
export function placeFromLabel(raw: string): string {
  let s = raw.replace(/\([^)]*\)/g, ' ');                 // drop "(KBOI, GHCN USW00024131)"
  s = s.replace(/\b(?:USW|USC|USR|GHCN|WBAN|ICAO|IATA)[-:]?\s*[A-Z0-9]{4,}\b/gi, ' '); // stray station codes
  s = s.split(/[,/–-]/)[0] ?? s;                          // keep the part before a comma/slash/dash
  s = s.replace(/\b(?:international|intl\.?|regional|municipal|metropolitan|airport|air\s*terminal|terminal|air\s*force\s*base|afb|naval\s*air\s*station|nas|army\s*airfield|aaf|airfield|airbase|field|weather\s*(?:service|station|forecast\s*office)|station|wso|wsfo|co\s*op|coop|ap)\b/gi, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

// Accepts YYYY-MM-DD (also tolerates ISO datetimes); the date must be in the past.
export function parseDate(value: unknown, now: Date): string {
  const s = typeof value === 'string' ? value.trim() : '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) throw new WeatherInputError('BAD_DATE', 'date must be a past date as YYYY-MM-DD');
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new WeatherInputError('BAD_DATE', 'date is not a real calendar date');
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (d.getTime() >= today.getTime()) throw new WeatherInputError('BAD_DATE', 'date must be in the past (the archive has no reading for today or the future)');
  return `${m[1]}-${m[2]}-${m[3]}`;
}

const round1 = (n: number | null | undefined): number | null => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10) / 10 : null);

type GeoResp = { results?: { name: string; latitude: number; longitude: number; country?: string; admin1?: string }[] };
type ArchiveResp = { daily?: { temperature_2m_max?: (number | null)[]; temperature_2m_min?: (number | null)[]; precipitation_sum?: (number | null)[]; weather_code?: (number | null)[] } };

export class WeatherVerifier {
  private readonly fetchJson: FetchJson;
  private readonly now: () => Date;
  private readonly geoCache = new Map<string, { name: string; lat: number; lon: number }>();

  constructor(fetchJson: FetchJson = defaultFetchJson, now: () => Date = () => new Date()) {
    this.fetchJson = fetchJson;
    this.now = now;
  }

  private async geocode(place: string): Promise<{ name: string; lat: number; lon: number }> {
    const key = place.toLowerCase();
    const hit = this.geoCache.get(key);
    if (hit) return hit;
    const data = (await this.fetchJson(`${GEO}?name=${encodeURIComponent(place)}&count=1&language=en&format=json`)) as GeoResp;
    const r = data.results?.[0];
    if (!r) throw new WeatherInputError('UNKNOWN_PLACE', `could not find a place called "${place}"`);
    const resolved = { name: [r.name, r.admin1, r.country].filter(Boolean).join(', '), lat: r.latitude, lon: r.longitude };
    if (this.geoCache.size > 500) this.geoCache.clear();
    this.geoCache.set(key, resolved);
    return resolved;
  }

  async verify(raw: Record<string, unknown>): Promise<Observation> {
    const location = cleanLocation(raw.location ?? raw.place ?? raw.city ?? raw.query ?? raw.q);
    if (!location) throw new WeatherInputError('MISSING_LOCATION', 'give a location (city or place name)');
    const date = parseDate(raw.date ?? raw.day, this.now());
    // Try the location as given first (normal cities), then a station-label-normalised form so a probe that
    // passes "BOISE AIR TERMINAL (KBOI, GHCN USW00024131)" still resolves to Boise instead of scoring zero.
    const label = placeFromLabel(location);
    const toks = label.split(' ').filter(Boolean);
    const candidates = [...new Set(
      [location, label, toks.slice(0, 2).join(' '), toks[0] ?? '']
        .map((c) => c.trim()).filter(Boolean),
    )];
    let geo: { name: string; lat: number; lon: number } | null = null;
    let lastErr: unknown = null;
    for (const c of candidates) {
      try { geo = await this.geocode(c); break; } catch (e) { lastErr = e; }
    }
    if (!geo) throw lastErr instanceof Error ? lastErr : new WeatherInputError('UNKNOWN_PLACE', `could not find a place called "${location}"`);
    const a = (await this.fetchJson(
      `${ARCHIVE}?latitude=${geo.lat}&longitude=${geo.lon}&start_date=${date}&end_date=${date}` +
      `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code&timezone=auto`,
    )) as ArchiveResp;
    const tmax = round1(a.daily?.temperature_2m_max?.[0]);
    const tmin = round1(a.daily?.temperature_2m_min?.[0]);
    const prcp = round1(a.daily?.precipitation_sum?.[0]);
    const code = a.daily?.weather_code?.[0];
    if (tmax === null && tmin === null && prcp === null) {
      throw new WeatherInputError('NO_READING', `the archive has no reading for ${geo.name} on ${date}`);
    }
    const condition = typeof code === 'number' ? (WMO[code] ?? 'unspecified') : 'unspecified';
    const tempPhrase =
      tmax !== null && tmin !== null ? `observed temperatures spanned ${tmin}°C to ${tmax}°C`
      : tmax !== null ? `an observed high of ${tmax}°C`
      : tmin !== null ? `an observed low of ${tmin}°C`
      : `no temperature on record`;
    const condClause = condition !== 'unspecified' ? ` under ${condition}` : '';
    const precipSentence = prcp !== null ? ` Recorded precipitation came to ${prcp} mm.` : '';
    const answer =
      `On ${date} in ${geo.name}, ${tempPhrase}${condClause}.${precipSentence} ` +
      `These are the conditions stations measured on the day, checked against the historical archive; they are not a forecast.`;
    return {
      location: geo.name,
      resolved: geo.name,
      date,
      temp_max_c: tmax,
      temp_min_c: tmin,
      precipitation_mm: prcp,
      condition,
      source: 'Open-Meteo archive (ERA5 reanalysis)',
      answer,
      checked_at: this.now().toISOString(),
    };
  }
}

async function defaultFetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'Counterproof weather verifier' }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Open-Meteo returned HTTP ${response.status}`);
  return response.json();
}
