export type Wind = {
  directionDeg: number | null;
  variable: boolean;
  speedKt: number;
  gustKt: number | null;
};

export type CloudLayer = {
  cover: 'FEW' | 'SCT' | 'BKN' | 'OVC' | 'VV';
  baseFt: number | null;
  convective: 'CB' | 'TCU' | null;
};

export type Rvr = { runway: string; metres: number };

export type WeatherGroup = {
  raw: string;
  intensity: 'light' | 'moderate' | 'heavy' | 'vicinity';
  descriptor: string | null;
  phenomena: string[];
};

export type Metar = {
  raw: string;
  station: string | null;
  auto: boolean;
  wind: Wind | null;
  visibilityM: number | null;
  cavok: boolean;
  rvr: Rvr[];
  weather: WeatherGroup[];
  recentWeather: string[];
  clouds: CloudLayer[];
  temperatureC: number | null;
  dewpointC: number | null;
};

const KT_TO_KMH = 1.852;
const MPS_TO_KT = 1.943844;
const KMH_TO_KT = 0.539957;
const STATUTE_MILE_M = 1609.344;
const FT_PER_M = 3.28084;

const WIND_RE = /^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS|KMH)$/;
const VIS_METRES_RE = /^(\d{4})(NDV)?$/;
const VIS_SM_RE = /^(P|M)?(\d+)?(?:(\d)\/(\d{1,2}))?SM$/;
const RVR_RE = /^R(\d{2}[LCR]?)\/(P|M)?(\d{4})(?:V(?:P|M)?\d{4})?(FT)?[UDN]?$/;
const CLOUD_RE = /^(FEW|SCT|BKN|OVC|VV)(\d{3}|\/\/\/)(CB|TCU|\/\/\/)?$/;
const TEMP_RE = /^(M?\d{2})\/(M?\d{2})?$/;
const WX_RE = /^(\+|-|VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?((?:DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)*)$/;
const TREND_MARKERS = new Set(['TEMPO', 'BECMG', 'RMK']);

function parseTemp(value: string): number {
  return value.startsWith('M') ? -Number(value.slice(1)) : Number(value);
}

function toKnots(speed: number, unit: string): number {
  if (unit === 'MPS') return speed * MPS_TO_KT;
  if (unit === 'KMH') return speed * KMH_TO_KT;
  return speed;
}

export function knotsToKmh(kt: number): number {
  return kt * KT_TO_KMH;
}

function parseWind(token: string): Wind | null {
  const m = WIND_RE.exec(token);
  if (!m) return null;
  const [, dir, speed, gust, unit] = m;
  return {
    directionDeg: dir === 'VRB' ? null : Number(dir),
    variable: dir === 'VRB',
    speedKt: Math.round(toKnots(Number(speed), unit!)),
    gustKt: gust ? Math.round(toKnots(Number(gust), unit!)) : null,
  };
}

function parseStatuteVisibility(token: string, previous: string | undefined): number | null {
  const m = VIS_SM_RE.exec(token);
  if (!m) return null;
  const [, prefix, whole, num, den] = m;
  let miles = whole ? Number(whole) : 0;
  if (num && den) miles += Number(num) / Number(den);
  if (!whole && previous && /^\d$/.test(previous)) miles += Number(previous);
  if (prefix === 'M' && miles === 0) miles = 0.25;
  return Math.round(miles * STATUTE_MILE_M);
}

function parseWeather(token: string): WeatherGroup | null {
  if (token.length < 2) return null;
  const m = WX_RE.exec(token);
  if (!m) return null;
  const [, prefix, descriptor, phenomenaStr] = m;
  const phenomena = (phenomenaStr ?? '').match(/.{2}/g) ?? [];
  if (!descriptor && phenomena.length === 0) return null;
  const intensity =
    prefix === '+' ? 'heavy' : prefix === '-' ? 'light' : prefix === 'VC' ? 'vicinity' : 'moderate';
  return { raw: token, intensity, descriptor: descriptor ?? null, phenomena };
}

function parseRvr(token: string): Rvr | null {
  const m = RVR_RE.exec(token);
  if (!m) return null;
  const [, runway, , value, feet] = m;
  const metres = feet ? Math.round(Number(value) / FT_PER_M) : Number(value);
  return { runway: runway!, metres };
}

function parseCloud(token: string): CloudLayer | null {
  const m = CLOUD_RE.exec(token);
  if (!m) return null;
  const [, cover, height, convective] = m;
  return {
    cover: cover as CloudLayer['cover'],
    baseFt: height === '///' ? null : Number(height) * 100,
    convective: convective === 'CB' || convective === 'TCU' ? convective : null,
  };
}

export function parseMetar(raw: string): Metar {
  const result: Metar = {
    raw: raw.trim(),
    station: null,
    auto: false,
    wind: null,
    visibilityM: null,
    cavok: false,
    rvr: [],
    weather: [],
    recentWeather: [],
    clouds: [],
    temperatureC: null,
    dewpointC: null,
  };

  const tokens = result.raw.split(/\s+/);
  let i = 0;
  if (tokens[i] === 'METAR' || tokens[i] === 'SPECI') i++;
  if (tokens[i] && /^[A-Z][A-Z0-9]{3}$/.test(tokens[i]!)) result.station = tokens[i++]!;
  if (tokens[i] && /^\d{6}Z$/.test(tokens[i]!)) i++;

  for (; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (TREND_MARKERS.has(token)) break;
    if (token === 'AUTO') { result.auto = true; continue; }
    if (token === 'COR' || token === 'NOSIG') continue;
    if (token === 'CAVOK') { result.cavok = true; result.visibilityM = 10000; continue; }

    const wind = result.wind ? null : parseWind(token);
    if (wind) { result.wind = wind; continue; }
    if (/^\d{3}V\d{3}$/.test(token)) continue;

    const visM = VIS_METRES_RE.exec(token);
    if (visM && result.visibilityM === null) {
      result.visibilityM = Number(visM[1]) >= 9999 ? 10000 : Number(visM[1]);
      continue;
    }
    const visSm = parseStatuteVisibility(token, tokens[i - 1]);
    if (visSm !== null) { result.visibilityM = visSm; continue; }

    const rvr = parseRvr(token);
    if (rvr) { result.rvr.push(rvr); continue; }

    const cloud = parseCloud(token);
    if (cloud) { result.clouds.push(cloud); continue; }

    const temp = TEMP_RE.exec(token);
    if (temp) {
      result.temperatureC = parseTemp(temp[1]!);
      result.dewpointC = temp[2] ? parseTemp(temp[2]) : null;
      continue;
    }

    if (token.startsWith('RE') && token.length > 2) {
      result.recentWeather.push(token.slice(2));
      continue;
    }

    const wx = parseWeather(token);
    if (wx) result.weather.push(wx);
  }

  return result;
}
