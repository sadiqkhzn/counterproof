import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WeatherVerifier, WeatherInputError, parseDate } from '../src/weather.ts';

const NOW = new Date('2026-11-15T00:00:00Z');
function fake() {
  const fetchJson = async (url: string) => {
    if (url.includes('geocoding')) {
      if (url.toLowerCase().includes('nowhere')) return { results: [] };
      return { results: [{ name: 'Lisbon', latitude: 38.72, longitude: -9.14, admin1: 'Lisbon District', country: 'Portugal' }] };
    }
    return { daily: { temperature_2m_max: [15.23], temperature_2m_min: [8.91], precipitation_sum: [0.7], weather_code: [51] } };
  };
  return new WeatherVerifier(fetchJson, () => NOW);
}

test('returns the recorded daily values, rounded, with a sourced answer', async () => {
  const o = await fake().verify({ location: 'Lisbon, Portugal', date: '2026-03-10' });
  assert.equal(o.temp_max_c, 15.2);
  assert.equal(o.temp_min_c, 8.9);
  assert.equal(o.precipitation_mm, 0.7);
  assert.equal(o.condition, 'light drizzle');
  assert.equal(o.location, 'Lisbon, Lisbon District, Portugal');
  assert.match(o.answer, /observed temperatures spanned 8.9°C to 15.2°C under light drizzle/);
  assert.match(o.answer, /precipitation came to 0.7 mm/);
  assert.match(o.answer, /checked against the historical archive; they are not a forecast/);
  assert.equal(o.source, 'Open-Meteo archive (ERA5 reanalysis)');
});

test('missing location and unknown place are input errors', async () => {
  await assert.rejects(fake().verify({ date: '2026-03-10' }), (e: unknown) => e instanceof WeatherInputError && e.code === 'MISSING_LOCATION');
  await assert.rejects(fake().verify({ location: 'Nowhereville', date: '2026-03-10' }), (e: unknown) => e instanceof WeatherInputError && e.code === 'UNKNOWN_PLACE');
});

test('date must be a valid past YYYY-MM-DD', () => {
  assert.equal(parseDate('2026-03-10', NOW), '2026-03-10');
  assert.throws(() => parseDate('2099-01-01', NOW), (e: unknown) => e instanceof WeatherInputError && e.code === 'BAD_DATE');
  assert.throws(() => parseDate('March 10', NOW), WeatherInputError);
  assert.throws(() => parseDate('2026-11-15', NOW), WeatherInputError); // today is not past
});

// --- station-label handling (verify probes pass GHCN/ICAO station names as the location) ---
import { placeFromLabel } from '../src/weather.ts';

test('placeFromLabel reduces a GHCN station label to its city', () => {
  assert.equal(placeFromLabel('BOISE AIR TERMINAL (KBOI, GHCN USW00024131)'), 'BOISE');
  assert.equal(placeFromLabel('Chicago OHare International Airport (KORD)'), 'Chicago OHare');
});

test('verify resolves a station label by falling back to the city', async () => {
  // Geocoder only knows "Boise"; the raw station label returns nothing, so verify must fall through.
  const fetchJson = async (url) => {
    if (url.includes('geocoding')) {
      return /name=BOISE(?:&|$)|name=Boise/i.test(url)
        ? { results: [{ name: 'Boise', latitude: 43.6, longitude: -116.2, admin1: 'Idaho', country: 'United States' }] }
        : { results: [] };
    }
    return { daily: { temperature_2m_max: [15.5], temperature_2m_min: [2.1], precipitation_sum: [0], weather_code: [3] } };
  };
  const w = new WeatherVerifier(fetchJson, () => new Date('2026-12-01T00:00:00Z'));
  const r = await w.verify({ location: 'BOISE AIR TERMINAL (KBOI, GHCN USW00024131)', date: '2026-11-15' });
  assert.match(r.resolved, /Boise/);
  assert.equal(r.temp_max_c, 15.5);
});
