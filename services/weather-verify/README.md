# Weather verify

Recorded weather for a place on a past date, from the Open-Meteo archive (ERA5 reanalysis, no key).

```
GET /verify?location=Lisbon, Portugal&date=2026-03-10
→ {"location":"Lisbon, …","date":"2026-03-10","temp_max_c":15.2,"temp_min_c":8.9,"precipitation_mm":0.7,"condition":"light drizzle","source":"Open-Meteo archive (ERA5 reanalysis)","answer":"…"}
```

`telegraph.yaml` registers it as a miner for `WEATHER_FORECAST_VERIFY_GENERAL` (graded field: `answer`).

```
npm test
```
