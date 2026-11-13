# Counterproof: Season II submission

**Know who you're dealing with, with proof.** Counterproof checks a company, person, wallet, vessel or LEI against the official US, UN, EU and UK sanctions lists, follows company owners and wallet counterparties, buys a second opinion through Telegraph, and seals the result in an audit pack anyone can verify.

| | |
|---|---|
| Tracks | Apps & Agents; Miners; Evaluators (adapter and evaluation material). Each has its own section and evidence below |
| Missions | 01 Exchange, 04 Legal, 08 Commodities |
| Live app | <https://counterproof-app.vercel.app> |
| Live miner | <https://counterproof-screener.vercel.app> (Telegraph registration 5138, id 731002; first registered on 3 Nov as 4967) |
| Demo video | <https://youtu.be/D4FTeCjQ6Us> (about 4 minutes) |
| Network | Testnet: Telegraph test USDC on Ethereum Sepolia (`eip155:11155111`). No real money moves |

Results are information for a compliance decision, not legal clearance.

## Commercial summary

**Who is it for?** Exchanges and OTC desks onboarding token issuers and wallets, law firms onboarding clients, commodity traders checking a vessel and counterparty, and AI agents that must check a party before transacting.

**What does it improve?** A name-only list check misses a company that isn't listed itself but is owned by a listed bank, and it leaves no record that holds up later. Counterproof follows the owners and explains why each result was reached. It records the exact list versions used, in a sealed file that anyone can re-check without trusting us.

**What does it do today?**
- Screens against all four official lists, refreshed daily, with spelling and transliteration tolerance. IMO numbers, LEIs and wallet addresses must match exactly.
- Follows company parents through GLEIF, and a wallet's recent Ethereum counterparties, and screens each one.
- Buys a second opinion on `SANCTIONS_SCREENING_MATCH_GENERAL` through Telegraph on its own, with spending caps.
- Seals everything in a SHA-256 audit pack, and verifies packs in the browser or on the server.
- Re-screens a watchlist when a list publishes a new version.
- Serves AI agents through an MCP server and a TypeScript SDK.
- Runs a registered Telegraph miner covering the US, UN, EU and UK lists in one call.

**What does a check cost?** One Telegraph purchase: $0.01 in test USDC for the second opinion. The sanctions lists, GLEIF and Blockscout are free public data. Spending is capped at $0.05 a check and $5 a day, and past the cap a check still runs without the second opinion.

**Why would someone adopt it?** It gives a clear verdict with its reasons, shows what could not be checked, and refuses to say CLEAR when the owners or counterparties could not be checked. The audit pack is evidence that can be handed to an auditor or counterparty.

**How can someone try it?** Open the live app and press one of the "Try a hard case" examples. No sign-up is needed. Developers can `npm install counterproof-sdk`, and AI agents can add the MCP server with `npx -y counterproof-mcp`; both use the public deployment with no setup.

**How does it make money on mainnet?** Three income streams, one per track:
- **Per-check fees:** the app charges per check. Its main variable cost is the Telegraph purchase ($0.01 on testnet), and the list data is free public data.
- **Miner earnings:** the miner earns on every `SANCTIONS_SCREENING_MATCH_GENERAL` request Telegraph routes to it. Routing favours the top-ranked miner, and ours has been ranked #1 (see the Miner track).
- **Adapter rewards:** our evaluation adapter is the network's canonical scorer for sanctions screening, and canonical adapters earn ongoing rewards under the protocol rules.

**Why not the alternatives?**
- **Commercial screening services:** these are usually sold on annual contracts with minimums, which doesn't fit an agent that needs one check before one payment.
- **Running your own pipeline:** downloading the four official lists means parsing four formats, refreshing them daily, matching names across spellings and scripts, and keeping evidence of which version was used. Counterproof does that once, for a cent a check, with an audit pack that proves it.

**First customers:** agents and apps that move money or onboard counterparties on Telegraph. Procurement and vendor-onboarding flows are the closest fit: they already verify vendors through Telegraph but don't sanctions-screen them.

No outside customers or users are claimed. The activity listed below is our own testing.

## How each mission uses it

| Mission | Workflow | Try |
|---|---|---|
| 01 Exchange | Screen a listing applicant's company and treasury wallets | `0x098B716B8Aaf21512996dC57EB0615e2383E2f96` |
| 04 Legal | Client onboarding: sanctions, ownership and a pack for the file | `SBERBANK CIB (UK) LIMITED` |
| 08 Commodities | Check a vessel by IMO and see which regimes list it | `IMO 9562233` |

## How to run it

**Prerequisites:** Node.js 22.18 or newer, and internet access. The first start downloads the four lists, about 45 seconds in our clean-copy test. You need no wallet or account to run a check. Without a wallet, the second opinion is reported as "not applicable".

The repository is private; judges get access on request.

```bash
# Terminal 1: the sanctions screener
cd miners/sanctions-screener
npm ci
PORT=8080 npm start        # ready when http://localhost:8080/healthz returns {"ok":true}

# Terminal 2: the app, which also needs the engine's dependencies
cd packages/engine && npm ci
cd ../../app && npm ci
PORT=3000 SCREENER_URL=http://localhost:8080 npm start
```

Open <http://localhost:3000>, or send a sample request:

```bash
curl -s -X POST http://localhost:3000/api/check \
  -H 'Content-Type: application/json' -d '{"input":"VTB Bank"}'
```

**Expected result:** JSON whose `pack.verdict.label` is `BLOCK`, with `coverage` listing what was checked. Without a wallet, `second opinion` is `not applicable`.

**To buy second opinions**, add a burner wallet in `app/.env` as `EVM_PRIVATE_KEY`, holding test USDC at `0xcc194e1a843B658526D0D5C431f670028582Ae17` on Ethereum Sepolia. It comes from <https://anjoman.ai/dashboard/faucet>. Never use a wallet that holds real funds.

**Costs and limits:** each second opinion costs $0.01 in test USDC. Caps are enforced before signing: $0.05 a call and $5 a day, and the daily total is shared across instances. Past the cap, checks still run without the second opinion. The live app allows 20 checks a minute per client and 60 in total.

All configuration is listed in [`app/README.md`](../app/README.md) and [`miners/sanctions-screener/README.md`](../miners/sanctions-screener/README.md).

## Acceptance steps

These were run against the live app on 3 Nov 2026. Checks took 25 to 35 seconds, mostly waiting for the paid second opinion.

**Run it.** In the app, enter `SBERBANK CIB (UK) LIMITED`.

**Check it.** The verdict is **Review**. The company is on no list itself, but GLEIF reports Sberbank of Russia as its ultimate parent, and that parent is on the US, EU and UK lists. The page shows that chain and explains that consolidation indicates control. `IMO 9562233` gives **Block**, listed by the UK only. Wallet `0x098B716B8Aaf21512996dC57EB0615e2383E2f96` gives **Block** as Lazarus Group.

**Inspect it.** Open section 03 Second opinion for the Telegraph miner, intent, cost, signal hash and receipt hash. Press **Check with the server** to confirm the seal, list versions and purchase. Or verify the sample pack in this repository:

```bash
curl -s -X POST https://counterproof-app.vercel.app/api/verify \
  -H 'Content-Type: application/json' --data-binary @docs/evidence/vtb-bank-pack.json
```

Expected: `"ok":true`, with `digest`, `lists` and `purchase` all passing.

**Break it.**

| Try | Result |
|---|---|
| Change one value in a downloaded pack, then verify | `ok: false`: "the pack was changed after sealing" |
| Submit an empty input | HTTP 400 `MISSING_INPUT` |
| Submit `dob` as `not-a-date` | HTTP 400 `INVALID_DOB` |
| Call `/cron/rescreen` without the secret | HTTP 401 |
| Second opinion fails (no funds, cap reached, node down) | The rest of the check completes and a plain note says what failed; a failed second opinion alone does not change the verdict. If the miner fails after payment, Telegraph credits the payment back to the wallet, and the note says so |
| Company register or block explorer fails | A result that would be CLEAR becomes REVIEW, saying what could not be checked |

**Reproduce it.** Follow [How to run it](#how-to-run-it). We ran those steps from a clean copy with no wallet, and `VTB Bank` returned `BLOCK`. To reproduce the accuracy numbers in one command each (after the screener's `npm ci`; the lists are downloaded on first run):

```bash
cd miners/sanctions-screener
npm run bench            # 155 labelled cases, against an exact-match baseline
npm run bench:heldout    # random held-out sample: typos, dropped words, synthetic unlisted people
```

To run the tests:

```bash
cd packages/engine && npm ci && npm test
cd ../../app && npm ci && npm test
cd ../miners/sanctions-screener && npm ci && npm test
```

## Miner track: `counterproof-sanctions-screener`

A Telegraph miner for `SANCTIONS_SCREENING_MATCH_GENERAL`: one call screens a name, IMO number, LEI or wallet against
the US (OFAC SDN and non-SDN), UN, EU and UK lists, refreshed daily, and answers in the intent's canonical fields.

| | |
|---|---|
| Registration | 5138 (id 731002) on Ethereum Sepolia. Status: <https://devnode.telegraphprotocol.com/api/miners/5138> |
| Endpoint | <https://counterproof-screener.vercel.app/verdict?name=Germain%20Katanga&dob=1978> (free to try) |
| Price | $0.01 per request (`min_price_usdc: 0.01`) |

**Rank on the network's own leaderboard** (`/leaderboard/miners/epoch/<n>?intent=SANCTIONS_SCREENING_MATCH_GENERAL`):

| Round | Rank | Score |
|---|---|---|
| 2052 | #1 of 18 | 0.9996 |
| 2054 | #1 of 18 | 1.0 |
| 2056 | #1 of 18 | 1.0 |
| 2058 | #1 of 18 | 1.0 |
| 2060 | #1 of 18 | 1.0 |
| 2062 | #1 of 18 | 1.0 |
| 2064 | #1 of 18 | 1.0 |
| 2065 | #4 of 19 | 1.0 (five miners tied at 1.0) |
| 2067 | #1 of 19 | 1.0 |
| 2068 | #2 of 19 | 1.0 (seven miners tied at 1.0) |
| 2070 | #4 of 19 | 1.0 (ten miners tied at 1.0) |
| 2072 | #2 of 20 | 1.0 (fourteen miners tied at 1.0) |
| 2074 | #2 of 20 | 1.0 (ten miners tied at 1.0) |
| 2076 | #3 of 20 | 1.0 (eighteen miners tied at 1.0) |
| 2078 | #3 of 20 | 1.0 (eleven miners tied at 1.0) |
| 2080 | #3 of 20 | 1.0 (ten miners tied at 1.0) |

That is every round in which sanctions screening was scored since 2052 (16 rounds, to 13 Nov): #1 in 8, and a top
score of 1.0 in the other eight, where the order among tied miners is not published.

**Independent buyers.** tgp-guard, a pre-flight guard for autonomous agents built by another team, buys our miner
directly as the sanctions second opinion in its checks (`/engine/v1/ask/731002`). Its public log records 7 paid
purchases from our miner on 11 Nov and an eighth on 12 Nov, each with its Telegraph signal hash:
[`evidence/screen-log.jsonl`](https://github.com/georgeonweb3/tgp-guard/blob/main/evidence/screen-log.jsonl).
The 12 Nov check was its first live test of a name listed only by the EU and UK ("Roman Abramovich"): our miner
answered REVIEW, and tgp-guard held the action for human review, as designed
([`evidence/counterproof-hold-2026-11-12.md`](https://github.com/georgeonweb3/tgp-guard/blob/main/evidence/counterproof-hold-2026-11-12.md)).
Leaderlight, another team's listings desk, bought a screening of "MaaHin Digital Labs Ltd" from our miner on 11 Nov
with browser signing (CLEAR; Telegraph signal `0xf5dee2c3100e8c75ea195c8ebe119a7f62dc869c6bbe39810a7eb767a8af3cb6`).
Telegraph's own delivery stats count 47 paid deliveries by our miner in the last 30 days (to 12 Nov); that total also
includes purchases made by our own app and tests.

**Quality checks, reproducible from the repository:**
- 155 labelled screening cases in `miners/sanctions-screener/bench/` (our own cases), covering transliteration, typos,
  aliases, identifiers, namesakes and unlisted parties: 155/155 correct.
- 123 automated tests (122 pass, 1 skipped), including a 600-combination input fuzz test that every request must pass with a screening
  rather than an error.

## Evaluator track: sanctions evaluation adapter and evaluation material

**The family's first canonical adapter.** Our evaluation adapter for the `SANCTIONS_SCREENING_MATCH` family was the
network's scorer for sanctions screening from 9 to 12 Nov 2026:
- Promoted on 9 Nov 2026, 18:16 UTC, as the first Canonical for the family, at **72.41% on 29 hidden
  evaluation-pool pairs** (floor 70%).
- Replaced on 12 Nov, 23:56 UTC, by another team's adapter, which scored 78.57% on the hidden pairs against our
  64.29% at that check. A challenger needs a 2-point margin to take the slot back.
- WASM registration 279, tx [`0x8314221d…`](https://sepolia.etherscan.io/tx/0x8314221dfff152714fef2a648827fc377428dc7ffc1f9435f854baaa36dfc266).
- Status: <https://devnode.telegraphprotocol.com/api/wasm>, under `SANCTIONS_SCREENING_MATCH`.
- Package and hashes: <https://github.com/sadiqkhzn/counterproof-sanctions-adapter>. Anyone can verify the file
  against the registered keccak256 and load it with Telegraph's adapter kit.
- Detailed evaluation evidence (training data design, measurements on the validators' runtime, known limits) is
  available to the judges privately.

**Evaluation material.** 178 attested question pairs for `SANCTIONS_SCREENING_MATCH_GENERAL`, every one sourced to an
official list:
- 66 on 3 Nov ([bounty #78](https://github.com/telegraphprotocol/bounties/issues/78)) and 112 on 8 Nov.
- Signed by the miner wallet `0x8d1a7ca01fC8Fa84000A7c7A1cF9e01f644A84B7`.
- State: `GET /api/evalpool/submissions/mine?submitter=0x8d1a7ca01fc8fa84000a7c7a1cf9e01f644a84b7&intent_id=SANCTIONS_SCREENING_MATCH_GENERAL`.

**Weather evaluation material.** 60 attested question pairs for `WEATHER_FORECAST_VERIFY_GENERAL` on 12 Nov, each
sourced to a NOAA GHCN-Daily station record and signed by the same wallet:
- All 60 eligible. They made us the pool's fifth eligible contributor, which is the minimum for the family's hidden
  evaluation set, so it was published that day (corpus `9df6e7a7…`, active from round 2075).
- State: `GET /api/evalpool/status?intent_id=WEATHER_FORECAST_VERIFY_GENERAL`.

## Evidence

All transactions are on Ethereum Sepolia.

| What | Reference |
|---|---|
| Autonomous purchase with a verifying pack (`VTB Bank`) | [`0x80b83c7b…`](https://sepolia.etherscan.io/tx/0x80b83c7bd4b17ca7e23bad346dd093fe21d4b6b4bdccb33c2d368610c977e5b5), sample pack [`vtb-bank-pack.json`](evidence/vtb-bank-pack.json) |
| First autonomous purchase | [`0x1529dc22…`](https://sepolia.etherscan.io/tx/0x1529dc22811db41f6f36de197aac952f3e83746be864191dce4a1c587621186e) |
| Miner registration (3 Nov) | [`0x9c6d37c7…`](https://sepolia.etherscan.io/tx/0x9c6d37c7a99715d087888a8592f493eea40e90ba40fa5bcf52f9c55d8341316f), registration 4967 |
| Miner update (8 Nov, after the fix below) | [`0xfde5a471…`](https://sepolia.etherscan.io/tx/0xfde5a471f555c682684ff79f12c3379960c8f04781179e6ab6e95b77b57031ba), registration 5136 |
| Miner update (8 Nov, short answers that fit the scoring model) | [`0x38d1d98c…`](https://sepolia.etherscan.io/tx/0x38d1d98c6b2a71af6d7a026f003221a7fd0b50cfe6fa11ac6e2b440b35faaec3), registration 5138, status at <https://devnode.telegraphprotocol.com/api/miners/5138> |
| Paid call to our miner naming the intent, after the fix: VTB Bank, BLOCK, `matched: true` (our test) | [`0xfb7d7fec…`](https://sepolia.etherscan.io/tx/0xfb7d7fec3d7ad57c3aa65b3912cf98f389c0afe355d3e24aa8447a4aa7b26f96), signal `0xa29f008f7d96a9199185627ae489e2b30a568edb6b223a381164b7d7809f9ec5` |
| Paid call to our own miner through Telegraph (our test, not independent demand) | [`0xc23dbe05…`](https://sepolia.etherscan.io/tx/0xc23dbe05fd38ef614beeb82e0ed96aff90ccff24841d739547ad1c06ceebe54d), signal `0x0ce6edaf21d812a43cf1f80726fcdf57d34c8410b890003bed3a960a56e4e454` |
| Paid call to our miner after the short-answer update: VTB Bank, BLOCK, 724-character answer (our test) | [`0x0d3727c1…`](https://sepolia.etherscan.io/tx/0x0d3727c13af06a3945d967bcbb0f6ba01975ddefd6da5cc6a90c6d4528a1f413), signal `0xecd31a14dbf15099e82e4beb214a6855edb74d6413730723638a9e5e1a1fcce3` |
| Paying wallet and miner owner | `0x8d1a7ca01fC8Fa84000A7c7A1cF9e01f644A84B7` |
| Evaluation material | 178 question pairs for `SANCTIONS_SCREENING_MATCH_GENERAL`, signed by the wallet above and uploaded to the node's evaluation pool: 66 on 3 Nov ([bounty #78](https://github.com/telegraphprotocol/bounties/issues/78)) and 112 on 8 Nov, all attested to an official list source. Rows and their state: `GET /api/evalpool/submissions/mine?submitter=0x8d1a7ca01fc8fa84000a7c7a1cf9e01f644a84b7&intent_id=SANCTIONS_SCREENING_MATCH_GENERAL` |
| Accuracy | [`bench/RESULTS.md`](../miners/sanctions-screener/bench/RESULTS.md), [`bench/HELDOUT.md`](../miners/sanctions-screener/bench/HELDOUT.md) |

**Accuracy on our own benchmarks:** of 155 labelled cases, all 102 listed parties were flagged, against 53 for an exact-match baseline, and 0 of 50 unlisted parties were flagged. On a separate random sample the labelled cases never saw, 89.0% of one-typo variants (325/365) and 88.6% of last-word-dropped variants (273/308) were found, and 1.0% of synthetic unlisted people (3/300) were flagged. We wrote these benchmarks ourselves, and the rule behind the 0 of 50 was adjusted using a false positive from that same set, so they are not an independent audit.

## Public updates

| Date (UTC) | Update | Link |
|---|---|---|
| 3 Nov 2026 | Introduction in the showcase channel, with the first autonomous purchase | [Discord](https://discord.com/channels/1438396125609463881/1567285145457655828/1567285145457655828) |
| 7 Nov 2026 | Demo video: the ownership case, the Telegraph purchase, the tamper check and the live miner | [Discord](https://discord.com/channels/1438396125609463881/1567285145457655828/1568687997166166026), [X](https://x.com/sadiqkhzn/status/2119129643517432188), [YouTube](https://youtu.be/D4FTeCjQ6Us) |
| 7 Nov 2026 | `counterproof-mcp` and `counterproof-sdk` on npm, so any agent can use it with one line | [Discord](https://discord.com/channels/1438396125609463881/1567285145457655828/1568715684362457252), [npm](https://www.npmjs.com/package/counterproof-mcp) |
| 8 Nov 2026 | Findings from training a sanctions evaluator adapter, shared on the bounty | [GitHub](https://github.com/telegraphprotocol/bounties/issues/78#issuecomment-6714122192) |
| 8 Nov 2026 | 112 more evaluation pairs in the pool, aimed at answers that never address the question but still score above 0.99 | [Discord](https://discord.com/channels/1438396125609463881/1567285145457655828/1568998940391641131) |
| 10 Nov 2026 | Sanctions miner #1 of 18 in round 2052; our sanctions evaluation adapter is canonical for SANCTIONS_SCREENING_MATCH (registration 279) | [Discord](https://discord.com/channels/1438396125609463881/1567285145457655828/1569483616684081152), [X](https://x.com/sadiqkhzn/status/2119926098427621637) |
| 11 Nov 2026 | Technical feedback to two other builders who buy from Telegraph: adding sanctions screening to a token-diligence agent and to a procurement vendor check | [Discord](https://discord.com/channels/1438396125609463881/1569617432480317450/1569864279329472525), [Discord](https://discord.com/channels/1438396125609463881/1569379402360553692/1569864123838234655)  The token-diligence builder replied publicly the same day that sanctions will now always be checked by two miners, with any disagreement sent to human review. |
| 11 Nov 2026 | Another team's agent guard (tgp-guard) adds our miner as its sanctions second opinion and logs 7 paid purchases | [GitHub](https://github.com/georgeonweb3/tgp-guard) |
| 12 Nov 2026 | tgp-guard live-tests its HOLD path on an EU/UK-only listed name: our miner answers REVIEW and the guard holds for human review | [GitHub](https://github.com/georgeonweb3/tgp-guard/blob/main/evidence/counterproof-hold-2026-11-12.md) |
| 12 Nov 2026 | Tutorial: screen a counterparty for sanctions through Telegraph in 5 minutes (direct HTTP, a paid Telegraph purchase with x402, and the SDK) | [Gist](https://gist.github.com/sadiqkhzn/7cff75f07f9f5dc579f3d44963f5e422) |

Contributions to Telegraph: 178 evaluation question pairs in the node's evaluation pool (the first 66 on [bounty #78](https://github.com/telegraphprotocol/bounties/issues/78)), a fix for two adapter-kit bugs ([telegraph-wasm-baseline#9](https://github.com/telegraphprotocol/telegraph-wasm-baseline/pull/9)) and a docs link fix ([bounties#172](https://github.com/telegraphprotocol/bounties/pull/172)).

## Known limitations

- **Testnet only.** It is not a production compliance system and has no legal standing.
- **Missed names.** About 11% of one-typo variants are not found.
- **Ownership.** Only parents reported to GLEIF are followed. GLEIF does not publish ownership percentages, so a flagged parent means "confirm the share", and many small companies have no LEI. A company GLEIF cannot find comes back REVIEW, because its owners could not be checked.
- **Name-only input.** A name with no legal form and no chosen type is not treated as a company, so its owners are not followed. `VTB Bank` is an example; choose **Company** or use the LEI.
- **Wallets.** Only recent Ethereum counterparties, one hop away. Other chains are matched against listed addresses only.
- **Not covered.** Politically exposed persons, adverse media and litigation.
- **Second opinion quality.** The app names the sanctions intent, so the request always reaches a sanctions miner, but it sends only the name (the intent takes no date of birth). The Telegraph node chooses the miner, and the choice varies. It has picked miners that are only dataset indexes, whose answer may not be a real screening, and it may pick our own miner, in which case the pack says so. The second opinion is recorded as evidence and does not change the verdict.
- **Miner ranking.** Sanctions miners are ranked every other 3-hour round, but each round scores one question from the evaluation pool, so ranks move a lot: the miner was #1 of 18 in round 2040 (score 1.0) and #8 in round 2042 (0.9857), with the top 11 within 0.023 of each other. Miners that only return a dataset index file also score above 0.99, so a rank says little about screening quality. Since 8 Nov the miner keeps a record of every request (no names) so a round can be checked afterwards. Most calls it has served were our own tests.
- **A bug we found and fixed.** Until 8 Nov, a buyer that named the intent sent `name`, which the miner did not read, and the request reached the miner's list-status endpoint instead of a screening. The miner now accepts `name`, declares only `/screen`, and answers in the intent's own fields. The fix needed a registration update, so the registration id changed from 4967 to 5136.
- **Answers were too long for the scoring model.** The network scores answers with a model that reads at most 512 tokens, and the miner's answers ran 521 to 2,603 tokens, with `matched` at the end. Since 8 Nov the network gets a short answer (147 to 267 tokens on the same queries) that fits in full, so `matched` is always read; Telegraph stores the fields in alphabetical order, so the size, not the order, is what matters. This changed the registration id again, to 5138.
- **Registration route.** The miner was registered directly on the contract because the older registration site returned a server error, so it belongs to the wallet above and does not appear under an email account.
- **Evaluation material.** It was written by a script from labelled cases built from the official lists, and takes list names from our own miner's output. Every subject in the 8 Nov batch was re-screened against that day's lists, and "not listed" subjects that are a real listed name with one word inserted were left out, since a reviewer would flag them. 44 of its 112 worse answers are dataset metadata that never addresses the subject, the kind of answer some miners on this intent return, including miners we compete with. We also run a miner on this intent, and this is disclosed on the bounty.
