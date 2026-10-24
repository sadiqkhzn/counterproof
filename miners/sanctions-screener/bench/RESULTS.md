# Screening benchmark

123 labelled cases (`bench/cases.json`) run through `ScreeningService`, the same code path as `GET /screen`. Baseline: exact match on any listed name or identifier, ignoring case and punctuation.

| List | Published | Entries | SHA-256 |
|---|---|---|---|
| US | 2026-10-21T16:35:23.000Z | 19471 | `15e15ad188062594…` |
| UN | 2026-10-23T23:00:02.379Z | 1010 | `4db1d47ec66de183…` |
| EU | 2026-10-23 | 6269 | `22b52ee658d4935b…` |
| UK | 2026-10-16 | 6408 | `0d87329971a70ccd…` |

| Metric | Screener | Exact-match baseline |
|---|---|---|
| Listed parties flagged (REVIEW or BLOCK) | 100.0 % (85/85) | 48.2 % (41/85) |
| Unlisted parties flagged (false positives) | 11.4 % (4/35) | 8.6 % (3/35) |
| Full name + date of birth, or identifier, reaching BLOCK | 100.0 % (27/27) | n/a |
| Same name as a listed person, nothing else known: REVIEW (not CLEAR, not BLOCK) | 100.0 % (3/3) | n/a |

| Category | Truth | Screener correct | Baseline correct |
|---|---|---|---|
| exact-with-dob | listed | 100.0 % (14/14) | 57.1 % (8/14) |
| name-only | listed | 100.0 % (4/4) | 75.0 % (3/4) |
| word-order | listed | 100.0 % (3/3) | 100.0 % (3/3) |
| transliteration | listed | 100.0 % (12/12) | 16.7 % (2/12) |
| typo | listed | 100.0 % (7/7) | 0.0 % (0/7) |
| partial-name | listed | 100.0 % (8/8) | 0.0 % (0/8) |
| diacritics-case | listed | 100.0 % (3/3) | 0.0 % (0/3) |
| alias | listed | 100.0 % (4/4) | 50.0 % (2/4) |
| well-known-person | listed | 100.0 % (5/5) | 60.0 % (3/5) |
| entity-exact | listed | 100.0 % (5/5) | 100.0 % (5/5) |
| entity-variant | listed | 100.0 % (12/12) | 58.3 % (7/12) |
| identifier | listed | 100.0 % (8/8) | 100.0 % (8/8) |
| unlisted-company | not-listed | 80.0 % (12/15) | 100.0 % (15/15) |
| unlisted-person | not-listed | 91.7 % (11/12) | 100.0 % (12/12) |
| homonym-no-dob | homonym | 100.0 % (3/3) | 0.0 % (0/3) |
| namesake-contradicted | not-listed | 100.0 % (4/4) | 25.0 % (1/4) |
| unlisted-identifier | not-listed | 100.0 % (4/4) | 100.0 % (4/4) |

Missed listed parties: none.

False positives: `neg-shell (REVIEW)`, `neg-tata-steel (REVIEW)`, `neg-infosys (REVIEW)`, `neg-ivan-petrov (REVIEW)`.

Latency per screening (in process, 33158 entries): p50 4.1 ms, p95 33.0 ms, max 73.9 ms.
