# Screening benchmark

155 labelled cases (`bench/cases.json`) run through `ScreeningService`, the same code path as `GET /screen`. Baseline: exact match on any listed name or identifier, ignoring case and punctuation.

| List | Published | Entries | SHA-256 |
|---|---|---|---|
| US | 2026-10-21T16:35:23.000Z | 19471 | `15e15ad188062594…` |
| UN | 2026-10-24T23:00:07.335Z | 1007 | `3230350e4ffab2b2…` |
| EU | 2026-10-23 | 6269 | `22b52ee658d4935b…` |
| UK | 2026-10-26 | 6423 | `f4983c96861469a8…` |

| Metric | Screener | Exact-match baseline |
|---|---|---|
| Listed parties flagged (REVIEW or BLOCK) | 100.0 % (102/102) | 52.0 % (53/102) |
| Unlisted parties flagged (false positives) | 4.0 % (2/50) | 6.0 % (3/50) |
| Full name + date of birth, or identifier, reaching BLOCK | 100.0 % (32/32) | n/a |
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
| unlisted-company | not-listed | 93.3 % (14/15) | 100.0 % (15/15) |
| unlisted-person | not-listed | 100.0 % (12/12) | 100.0 % (12/12) |
| homonym-no-dob | homonym | 100.0 % (3/3) | 0.0 % (0/3) |
| namesake-contradicted | not-listed | 100.0 % (4/4) | 25.0 % (1/4) |
| unlisted-identifier | not-listed | 100.0 % (4/4) | 100.0 % (4/4) |
| entity-exact-auto | listed | 100.0 % (5/5) | 100.0 % (5/5) |
| entity-variant-auto | listed | 100.0 % (12/12) | 58.3 % (7/12) |
| unlisted-company-auto | not-listed | 93.3 % (14/15) | 100.0 % (15/15) |

Missed listed parties: none.

False positives: `neg-tata-steel (REVIEW)`, `neg-tata-steel-auto (REVIEW)`.

Latency per screening (in process, 33170 entries): p50 3.2 ms, p95 69.0 ms, max 164.0 ms.
