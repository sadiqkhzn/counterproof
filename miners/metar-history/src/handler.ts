import { fetchReports, type FetchFn } from './iem.ts';
import { knotsToKmh, parseMetar, type Metar } from './metar.ts';
import { evaluate, THRESHOLDS, type RuleHit } from './rules.ts';

export class InputError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export type ObservationQuery = { site?: string; when?: string; start?: string; end?: string };

type Report = {
  observed_at: string;
  raw: string;
  wind_direction_deg: number | null;
  wind_speed_kt: number | null;
  wind_gust_kt: number | null;
  wind_kmh_milli: number | null;
  visibility_m: number | null;
  weather: string[];
  recent_weather: string[];
  clouds: string[];
  temperature_c: number | null;
  significant: RuleHit[];
};

const SITE_RE = /^[A-Za-z0-9]{3,4}$/;
const MAX_WINDOW_MS = 48 * 60 * 60 * 1000;
const WHEN_HALF_WINDOW_MS = 60 * 60 * 1000;
const EARLIEST = Date.UTC(1990, 0, 1);
const GAP_LIMIT_MIN = 90;
const FUTURE_TOLERANCE_MS = 10 * 60 * 1000;

function parseTime(value: string, field: string): Date {
  const trimmed = value.trim().replace(/T(\d{2})$/, 'T$1:00');
  const normalised = /([zZ]|[+-]\d{2}:\d{2})$/.test(trimmed) ? trimmed : `${trimmed}Z`;
  const date = new Date(normalised);
  if (Number.isNaN(date.getTime())) {
    throw new InputError('INVALID_TIME', `${field} must be an ISO 8601 UTC time, e.g. 2026-09-20T06:00`);
  }
  return date;
}

export function resolveWindow(query: ObservationQuery, now: number): { site: string; start: Date; end: Date; target: Date | null } {
  const site = (query.site ?? '').trim().toUpperCase();
  if (!SITE_RE.test(site)) {
    throw new InputError('INVALID_SITE', 'site must be an ICAO airport code (e.g. EGSS, KJFK) or a 3-letter US station id');
  }

  let start: Date;
  let end: Date;
  let target: Date | null = null;
  if (query.when) {
    target = parseTime(query.when, 'when');
    start = new Date(target.getTime() - WHEN_HALF_WINDOW_MS);
    end = new Date(target.getTime() + WHEN_HALF_WINDOW_MS);
  } else if (query.start && query.end) {
    start = parseTime(query.start, 'start');
    end = parseTime(query.end, 'end');
  } else {
    throw new InputError('MISSING_TIME', 'provide either when, or both start and end');
  }

  if (end <= start) throw new InputError('INVALID_WINDOW', 'end must be after start');
  if (end.getTime() - start.getTime() > MAX_WINDOW_MS) throw new InputError('WINDOW_TOO_LONG', 'window is limited to 48 hours');
  if (start.getTime() < EARLIEST) throw new InputError('TOO_EARLY', 'records start in 1990');
  const inFuture = start.getTime() > now || (target !== null && target.getTime() > now + FUTURE_TOLERANCE_MS);
  if (inFuture) throw new InputError('IN_FUTURE', 'this miner reports observed weather only; the requested time is in the future');
  return { site, start, end, target };
}

function toReport(observedAt: string, metar: Metar): Report {
  const wind = metar.wind;
  return {
    observed_at: observedAt,
    raw: metar.raw,
    wind_direction_deg: wind?.directionDeg ?? null,
    wind_speed_kt: wind?.speedKt ?? null,
    wind_gust_kt: wind?.gustKt ?? null,
    wind_kmh_milli: wind ? Math.round(knotsToKmh(wind.speedKt) * 1000) : null,
    visibility_m: metar.visibilityM,
    weather: metar.weather.map((w) => w.raw),
    recent_weather: metar.recentWeather,
    clouds: metar.clouds.map((c) => `${c.cover}${c.baseFt === null ? '///' : c.baseFt}${c.convective ?? ''}`),
    temperature_c: metar.temperatureC,
    significant: evaluate(metar),
  };
}

function largestGapMinutes(times: number[], start: number, end: number): number {
  const points = [start, ...times, end];
  let gap = 0;
  for (let i = 1; i < points.length; i++) gap = Math.max(gap, points[i]! - points[i - 1]!);
  return Math.round(gap / 60_000);
}

export async function getObservations(query: ObservationQuery, fetchFn?: FetchFn, now: number = Date.now()) {
  const { site, start, end, target } = resolveWindow(query, now);
  const { reports: raw, sourceUrl } = await fetchReports(site, start, end, fetchFn, now);

  const reports = raw.map((r) => toReport(r.validUtc, parseMetar(r.metar)));
  const times = reports.map((r) => new Date(r.observed_at).getTime());
  const nearest = target
    ? reports.reduce<Report | null>((best, r) => {
        if (!best) return r;
        const d = Math.abs(new Date(r.observed_at).getTime() - target.getTime());
        return d < Math.abs(new Date(best.observed_at).getTime() - target.getTime()) ? r : best;
      }, null)
    : null;

  const significantReports = reports.filter((r) => r.significant.length > 0);
  const gapMinutes = largestGapMinutes(times, start.getTime(), end.getTime());
  const coverage = reports.length === 0 ? 'none' : gapMinutes > GAP_LIMIT_MIN ? 'partial' : 'complete';

  const summary =
    reports.length === 0
      ? `No METAR reports archived for ${site} between ${start.toISOString()} and ${end.toISOString()}.`
      : significantReports.length > 0
        ? `${significantReports.length} of ${reports.length} reports at ${site} met a significant-weather threshold (${[...new Set(significantReports.flatMap((r) => r.significant.map((h) => h.rule)))].join(', ')}).`
        : `None of ${reports.length} reports at ${site} met a significant-weather threshold; coverage ${coverage}.`;

  return {
    site,
    window: { start: start.toISOString(), end: end.toISOString() },
    when: target?.toISOString() ?? null,
    wind_kmh_milli: nearest?.wind_kmh_milli ?? null,
    nearest_report: nearest,
    report_count: reports.length,
    coverage,
    largest_gap_minutes: gapMinutes,
    significant_weather: significantReports.length > 0,
    summary,
    thresholds: THRESHOLDS,
    reports,
    source: {
      name: 'Iowa Environmental Mesonet ASOS/METAR archive',
      url: sourceUrl,
      fetched_at: new Date(now).toISOString(),
    },
  };
}
