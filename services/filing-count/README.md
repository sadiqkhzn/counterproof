# Filing count

Counts a company's SEC EDGAR filings of one form type in a period, from the SEC's public submissions API (no key).

```
GET /filings?entity=Tesla, Inc. (CIK 1318605)&form=10-Q&period=calendar 2023
→ {"filing_count": 3, "filings": [...], "urls": [...], ...}
```

- `entity`: company name, ticker or CIK (it may also carry the form and period, or send the whole question as `query`).
- `form`: e.g. `10-K`, `10-Q`, `8-K`, `10-Q/A`. Amendments count only when asked for.
- `period`: `calendar 2023`, `Q3 2023`, `2023-07`, `2023-01-01 to 2023-06-30`, `last 12 months` (by filing date).

`truth-source.yaml` describes the endpoint as a truth source for `REGULATORY_FILING_MONITOR_GENERAL`.

```
npm test
```
