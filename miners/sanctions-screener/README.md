# Counterproof Sanctions Screener — Telegraph miner

Serves the `SANCTIONS_SCREENING_MATCH_GENERAL` intent: **is this person, company, ship or crypto wallet on a government sanctions list?**

One request checks four official lists at once: **US OFAC SDN**, **UN Security Council consolidated**, **EU consolidated financial sanctions** and **UK FCDO**. A response gives:
- a `CLEAR` / `REVIEW` / `BLOCK` label;
- the result per list;
- the reasons behind every candidate;
- the near-misses it rejected and why;
- the published date and SHA-256 of each list version it checked, so any answer can be reproduced later.

## Run

Requires Node.js 22.18 or newer. Node runs the TypeScript directly.

```bash
npm install
npm run fetch-lists  # download all four lists into ./data and print their hashes (~1–2 min)
npm start            # listens on :8080 (PORT to change); downloads lists itself if ./data is empty
npm test             # unit and HTTP tests on small slices of the real list files
npm run typecheck
npm run check:yaml   # checks telegraph.yaml against the documented schema rules + live canonical intents
npm run requests     # the deployed miner's saved requests for a UTC day (needs BLOB_READ_WRITE_TOKEN in .env)
```

On Vercel each request is also saved to Blob (time, path, status, duration, whether the instance had just started, the parameter names and the name's length, never the name), so a Telegraph scoring round can be checked afterwards; Hobby runtime logs last about an hour.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | HTTP port |
| `DATA_DIR` | `data` | Where list snapshots are stored; keep it on a volume |
| `REFRESH_HOURS` | `6` | How often to check for new list versions |
| `RETRY_MINUTES` | `10` | Retry interval while any list is missing or stale |

Docker: `docker build -t sanctions-screener . && docker run -p 8080:8080 -v screener-data:/app/data sanctions-screener`.

## API

`GET /screen?q=Germain%20Katanga&dob=1978-04-28`, or `POST /screen` with `{"q": "...", "type": "...", "dob": "...", "nationality": "..."}`.

`/verdict` takes the same parameters and returns a short answer for the Telegraph network, whose scoring model reads at most 512 tokens. It holds the verdict (`name`, `matched`, `label`, `summary`, `confidence`), the top 3 matches, the official notice of the top match, the result per list and each list's published date: about 150 to 270 tokens, against 500 to 2,600 for `/screen`, so the whole answer fits. (Telegraph stores the fields in alphabetical order, so their order in the answer does not matter.) `/screen` keeps the full evidence (every candidate with its reasons, near-misses, list hashes) for the Counterproof app.

| Parameter | Required | Meaning |
|---|---|---|
| `q` (or `name`) | yes | A name (any script, transliterated to Latin), an IMO number (`IMO 9562233`), a company LEI, or a wallet address on any listed chain. At most 200 characters |
| `type` | no | `individual`, `entity`, `vessel` or `aircraft` |
| `dob` | no | `YYYY-MM-DD` or `YYYY`, for a person |
| `nationality` | no | Country name in English or ISO 3166 code, e.g. `Iraq`, `Russian Federation`, `North Korea`, `IQ`. Unrecognised values are rejected |

Key response fields:

| Field | Meaning |
|---|---|
| `label` | `BLOCK` (confirmed listing), `REVIEW` (possible match, needs a human), `CLEAR` |
| `is_match` | `true` only for `BLOCK` |
| `name`, `matched`, `matches`, `match_score` | The fields `SANCTIONS_SCREENING_MATCH_GENERAL` defines: the input, a name match on any list (`REVIEW` or `BLOCK`), the matching entries and the best score |
| `confidence` | Score of the top candidate; for `CLEAR`, 1 minus the closest near-miss |
| `regimes` | Per list: `match`, `possible`, `clear` or `unavailable` |
| `candidates[]` | Matched name or identifier, list, programmes, listing date, official notice link, score and `reasons[]` |
| `near_misses[]` | Up to five names that came close, with the reason each was rejected |
| `lists[]` | `published_at`, `fetched_at`, `sha256` and `entries` of every list version used |

`GET /lists` shows the loaded list versions and any `unavailable` list. `GET /healthz` returns `200 {"ok":true}` once lists are loaded, and `503` before that.

Errors use `{error:{code,message}}`:
- `400` for bad input: `MISSING_INPUT`, `INPUT_TOO_LONG`, `INVALID_INPUT`, `INVALID_TYPE`, `INVALID_DOB`, `INVALID_NATIONALITY`, `INVALID_JSON`.
- `413` and `415` for an oversized or non-JSON body.
- `503` `LISTS_LOADING` before the first load.
- `503` `LISTS_INCOMPLETE` when a result would be `CLEAR` but a list is not loaded. A clear answer is a claim about every list, so it is never given for a list that was not checked.

## How matching works (fixed, published)

**Identifiers.** A `q` that is a 7-digit IMO number or a 20-character LEI (ISO 17442, check digits verified; `IMO:`/`LEI-` style prefixes accepted), or a wallet address on any chain the lists publish (EVM, TRON, Bitcoin, Monero, Litecoin, Solana, XRP, Zcash, Dash, Dogecoin and others), is matched exactly against the identifiers published on the lists, including OFAC's remarks overflow file and LEIs found in EU and UK ID fields. An identifier match is `BLOCK`. Any other `q`, including a passport or registration number, is screened as a name.

**Names.**
1. **Normalise.**
   - Diacritics are folded.
   - Honorifics are dropped, as are legal suffixes and stopwords for companies (`LLC`, `ZAO`, `of`, `the`).
   - Arabic article particles are dropped (`al-`, `el`, `ul`, `ad`, `ar`…), and `ibn`/`ben`/`bint` read as `bin`. `Abdul…` splits into `abd` + the rest.
   - Transliteration variants share one form, e.g. Mohamed/Muhammad/Mohammed and Hussein/Husayn.
2. **Anchor.** At least one name part must be the same word as a listed name part: identical, or one typo (insert, delete, substitute or swap a letter) away in a word of six letters or more. Otherwise the listing is not a candidate, so near-spellings alone (`Shell` vs `SHELLEST`, `Infosys` vs `INFOROS`) are not matches.
3. **Similarity.** Tokens are compared with Jaro-Winkler, and a token counts only at 0.85 or above. The name score weights each token by how rare it is across all listed names (IDF), counting 65 % query-to-listing and 35 % listing-to-query.
4. **Adjust.**

   | Evidence | Effect |
   |---|---|
   | Exact date of birth matches | +0.05, confirms |
   | Birth year within one year | +0.03, confirms |
   | Nationality matches | +0.03, confirms |
   | Birth year contradicts | −0.25 |
   | Nationality contradicts | −0.10 |
   | Searched type differs from the listed type | −0.20 |
   | Weak alias (as flagged by the list itself) | ×0.9 |

5. **Decide.**
   - `REVIEW` at a score of 0.85.
   - `BLOCK` at 0.97, but only for a non-weak name. A **person** also needs a confirming date of birth or nationality, so a name alone is at most `REVIEW`.
   - Candidates between 0.70 and 0.85 are listed as near-misses.

Results describe what the official lists contain. They are information for a compliance decision, not legal clearance, and they do not cover politically exposed persons, adverse media or ownership by sanctioned parties.

## Telegraph registration (from 1 Nov 2026)

Deployed on Vercel at <https://counterproof-screener.vercel.app> (the `Dockerfile` with a volume at `/app/data` also works). It serves its own config at `/telegraph.yaml`, so the registry can read it although this repository is private.

1. `npm run check:yaml`, then validate it with Telegraph's [YAML guide](https://anjoman.ai/docs/miners/yaml-config). New miners register at <https://anjoman.ai/dashboard/earn> or directly on the contract.
2. Registered on 3 Nov 2026 as registration 4967 ([transaction](https://sepolia.etherscan.io/tx/0x9c6d37c7a99715d087888a8592f493eea40e90ba40fa5bcf52f9c55d8341316f)), and updated on 8 Nov 2026 with `updateMiner`, which issued registration 5136 ([transaction](https://sepolia.etherscan.io/tx/0xfde5a471f555c682684ff79f12c3379960c8f04781179e6ab6e95b77b57031ba)), then again for the short `/verdict` answer, which issued registration 5138 ([transaction](https://sepolia.etherscan.io/tx/0x38d1d98c6b2a71af6d7a026f003221a7fd0b50cfe6fa11ac6e2b440b35faaec3)); id 731002. The on-chain hash is the SHA-256 of `telegraph.yaml`, so changing that file needs another `updateMiner` with the new hash, and each update issues a new registration id.
3. The intent is `SANCTIONS_SCREENING_MATCH_GENERAL`. The config declares one endpoint, served by `/verdict`, and uses the intent's own parameter `name`. The `intent_mapping` block tells the router how to fill it and which fields to return.

## Data sources

| List | Publisher | Source |
|---|---|---|
| SDN, alternate names, remarks overflow | US Treasury OFAC (public domain) | `sanctionslistservice.ofac.treas.gov` |
| Consolidated List | UN Security Council | `scsanctions.un.org` |
| Consolidated financial sanctions (FSF) | European Commission | `webgate.ec.europa.eu/fsd/fsf` |
| UK Sanctions List | FCDO (Open Government Licence) | `sanctionslist.fcdo.gov.uk` |

## Accuracy

`npm run bench` runs 123 labelled cases built from the live lists, against an exact-match baseline; results are in [`bench/RESULTS.md`](bench/RESULTS.md). `npm run bench:heldout` checks recall and false positives on a random sample the labelled cases never saw; results are in [`bench/HELDOUT.md`](bench/HELDOUT.md). Any change to the matching rules should report both.
