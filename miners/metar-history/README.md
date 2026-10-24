# DelayProof METAR History — Telegraph miner

Serves the `WEATHER_FORECAST_VERIFY` intent: **what did an airport weather station actually record** at a past hour, or across a past window.

Existing Telegraph miners for this intent return wind only, or serve only the last few days. This one returns the **full METAR**: wind, gusts, visibility, runway visual range, present weather, clouds and temperature. Data comes from the Iowa Environmental Mesonet archive, which covers any ICAO station back to 1990, with fixed significant-weather flags.

## Run

Requires Node.js 22.18 or newer. Node runs the TypeScript directly, and there are no runtime dependencies.

```bash
npm start            # listens on :8080 (PORT to change)
npm test             # unit tests (real METAR strings, mocked archive)
npm run typecheck    # needs `npm install` for dev dependencies
npm run check:yaml   # checks telegraph.yaml against the documented schema rules + live canonical intents
```

## API

`GET /observations?site=EGSS&when=2026-10-01T06:00`: reports from one hour before to one hour after `when`.
`GET /observations?site=KJFK&start=2026-09-20T03:00&end=2026-09-20T09:00`: a window of at most 48 hours.
`GET /healthz` returns `{"ok":true}`.

Key response fields:

| Field | Meaning |
|---|---|
| `wind_kmh_milli` | 10 m wind of the report nearest `when`, km/h × 1000 (null for window queries) |
| `significant_weather` / `summary` | Whether any report met a threshold, in plain English |
| `coverage` | `complete`, `partial` (a gap over 90 min) or `none` |
| `reports[]` | Every report: raw text, decoded fields, and the threshold rules it met |
| `source` | Archive name, the exact upstream URL, fetch time |

Errors: `400` with `{error:{code,message}}` for bad input (`INVALID_SITE`, `MISSING_TIME`, `INVALID_TIME`, `INVALID_WINDOW`, `WINDOW_TOO_LONG`, `TOO_EARLY`, `IN_FUTURE`). `502` when the archive is unavailable.

## Significant-weather thresholds (fixed, published)

| Rule | Condition |
|---|---|
| THUNDERSTORM | any `TS` group, including `VCTS` |
| FREEZING_PRECIPITATION | `FZ` with RA, DZ or FG |
| HEAVY_SNOW_OR_ICE | `+SN`, `PL`, `GR` |
| SEVERE_PHENOMENON | `VA`, `DS`, `SS`, `SQ`, `FC` |
| LOW_VISIBILITY | visibility < 800 m, or any RVR < 550 m |
| LOW_CEILING | BKN/OVC/VV below 200 ft |
| STRONG_WIND | sustained ≥ 35 kt or gust ≥ 45 kt |

These describe what the station recorded. They are not a judgement on any airline decision.

## Telegraph registration (from 1 Nov 2026)

1. Deploy (the `Dockerfile` works on Fly.io or any container host) and set `base_url` in `telegraph.yaml`.
2. `npm run check:yaml`, then validate in the developer console at <https://integrate.telegraphprotocol.com>. The documented `POST /api/validate` returned 404 on 23 Oct 2026, so use the web console.
3. Register with the burner wallet. Watch the logs during the 7-day grace period to learn the exact ranking-question format, then decide whether to upload a station-based truth source to the evaluation pool.

Data: Iowa Environmental Mesonet (mesonet.agron.iastate.edu), with METAR data originating from national weather services.
