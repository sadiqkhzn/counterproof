import type { Metar } from './metar.ts';

export type RuleHit = { rule: RuleId; detail: string };

export type RuleId =
  | 'THUNDERSTORM'
  | 'FREEZING_PRECIPITATION'
  | 'HEAVY_SNOW_OR_ICE'
  | 'SEVERE_PHENOMENON'
  | 'LOW_VISIBILITY'
  | 'LOW_CEILING'
  | 'STRONG_WIND';

export const THRESHOLDS = {
  visibilityBelowM: 800,
  rvrBelowM: 550,
  ceilingBelowFt: 200,
  sustainedWindAtLeastKt: 35,
  gustAtLeastKt: 45,
} as const;

const SEVERE = new Set(['VA', 'DS', 'SS', 'SQ', 'FC']);
const ICE = new Set(['PL', 'GR']);

export function evaluate(metar: Metar): RuleHit[] {
  const hits: RuleHit[] = [];

  for (const wx of metar.weather) {
    if (wx.descriptor === 'TS') hits.push({ rule: 'THUNDERSTORM', detail: wx.raw });
    if (wx.descriptor === 'FZ' && wx.phenomena.some((p) => p === 'RA' || p === 'DZ' || p === 'FG')) {
      hits.push({ rule: 'FREEZING_PRECIPITATION', detail: wx.raw });
    }
    const heavySnow = wx.intensity === 'heavy' && wx.phenomena.includes('SN');
    if (heavySnow || wx.phenomena.some((p) => ICE.has(p))) {
      hits.push({ rule: 'HEAVY_SNOW_OR_ICE', detail: wx.raw });
    }
    const severe = wx.phenomena.find((p) => SEVERE.has(p));
    if (severe) hits.push({ rule: 'SEVERE_PHENOMENON', detail: wx.raw });
  }

  if (metar.visibilityM !== null && metar.visibilityM < THRESHOLDS.visibilityBelowM) {
    hits.push({ rule: 'LOW_VISIBILITY', detail: `visibility ${metar.visibilityM} m` });
  }
  const lowRvr = metar.rvr.find((r) => r.metres < THRESHOLDS.rvrBelowM);
  if (lowRvr) {
    hits.push({ rule: 'LOW_VISIBILITY', detail: `RVR runway ${lowRvr.runway} ${lowRvr.metres} m` });
  }

  const ceiling = metar.clouds.find(
    (c) => (c.cover === 'BKN' || c.cover === 'OVC' || c.cover === 'VV') && c.baseFt !== null && c.baseFt < THRESHOLDS.ceilingBelowFt,
  );
  if (ceiling) hits.push({ rule: 'LOW_CEILING', detail: `${ceiling.cover} at ${ceiling.baseFt} ft` });

  const wind = metar.wind;
  if (wind && (wind.speedKt >= THRESHOLDS.sustainedWindAtLeastKt || (wind.gustKt ?? 0) >= THRESHOLDS.gustAtLeastKt)) {
    hits.push({ rule: 'STRONG_WIND', detail: `${wind.speedKt} kt${wind.gustKt ? ` gusting ${wind.gustKt} kt` : ''}` });
  }

  return hits;
}
