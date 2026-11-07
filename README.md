# Counterproof

**Know who you're dealing with, with proof.**

Paste a company, a person, a crypto wallet or a vessel. Counterproof screens it against the **US (OFAC), UN, EU and UK** sanctions lists, follows **ownership** and **on-chain exposure**, and returns **CLEAR / REVIEW / BLOCK** with an explanation of every match. Each answer comes with evidence anyone can verify: the exact list versions checked, plus [Telegraph](https://anjoman.ai/docs) receipts for every piece of intelligence bought.

Built for the Telegraph Hackathon Season II (Apps & Agents · Miners · Evaluators), covering three commercial missions:

| Mission | Workflow |
|---|---|
| 01 · Exchange | Screen a token-listing applicant: issuer, team, treasury wallets |
| 04 · Legal | Client-onboarding diligence pack: sanctions, ownership and a sealed record for the file |
| 08 · Commodities | Cargo deal check: vessel by IMO, owner, and where sanctions regimes disagree |

> Status: live on **testnet** (Telegraph test USDC on Ethereum Sepolia); no real money moves through this product. Try it at <https://counterproof-app.vercel.app>, or watch the [demo video](https://youtu.be/D4FTeCjQ6Us). Run instructions, evidence and known limitations are in [`docs/SUBMISSION.md`](docs/SUBMISSION.md).

## Repository layout

| Path | What it is | Status |
|---|---|---|
| [`miners/sanctions-screener`](miners/sanctions-screener) | Telegraph miner for `SANCTIONS_SCREENING_MATCH_GENERAL`, active as registration 4967: four official lists, explainable fuzzy matching, exact matching of vessel IMO numbers and crypto wallets | working, Docker image, [benchmarked](miners/sanctions-screener/bench/RESULTS.md) |
| [`miners/metar-history`](miners/metar-history) | Telegraph miner for `WEATHER_FORECAST_VERIFY`: full METAR history for any airport since 1990 | working, 23 tests |
| [`app`](app) | The Counterproof web app and JSON API: one box, verdict with reasons, ownership chain, wallet exposure, Telegraph second opinion, sealed audit pack and verifier | working |
| [`packages/engine`](packages/engine) | Evidence engine: GLEIF ownership, Ethereum exposure, Telegraph purchases with spending caps, audit packs | working |
| [`packages/sdk`](packages/sdk) | Dependency-free TypeScript client, with a local seal check for audit packs (`counterproof-sdk` on npm) | working |
| [`packages/mcp`](packages/mcp) | MCP server: `counterproof_check`, `counterproof_verify_pack`, `sanctions_screen` for any AI agent (`npx -y counterproof-mcp`) | working |

## Principles

- **Explainable, not magic.** Every match shows which name, alias or identifier matched and why. Near-misses we rejected are shown too.
- **Possible match, not accusation.** Results describe what the official lists contain. They are information, not legal clearance.
- **Verifiable.** List files are hashed at fetch time, and Telegraph calls carry signal hashes anyone can resolve.
- **Private by default.** Screened names are not stored unless the user saves them to a watchlist.

## Data sources

US Treasury OFAC SDN list (public domain) · UN Security Council Consolidated List · EU Financial Sanctions Files · UK Sanctions List (FCDO, Open Government Licence) · GLEIF LEI data (CC0) · Iowa Environmental Mesonet (METAR).
