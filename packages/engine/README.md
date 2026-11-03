# @counterproof/engine

The evidence engine behind the Counterproof app, SDK and MCP server: everything beyond the sanctions-list match itself.

| Module | What it does | Source |
|---|---|---|
| `gleif` | Company records by LEI, name search across legal and alternative names, fuzzy name completion, direct and ultimate parents, and the reason GLEIF gives when no parent is reported | GLEIF API (CC0, no key) |
| `ownership` | Picks the company a user means (ranks candidates by name agreement and legal form, demotes branches, funds and retired records, refuses to guess) and walks its direct parents to the top, recording why the chain stops and whether GLEIF's ultimate parent lies outside it | GLEIF |
| `screener` | Client for the Counterproof screener's `GET /screen` (the miner's own API), surfacing its error codes | Counterproof miner |
| `ownership` → `screenOwnership` | Screens every company in the chain by LEI and by each published name; a sanctioned parent makes the subject REVIEW (consolidation indicates control; GLEIF gives no ownership share), a withheld parent makes it REVIEW, a listed subject stays BLOCK | GLEIF + screener |
| `exposure` | One-hop wallet exposure: the wallet's recent coin and token transfers (Blockscout, Ethereum mainnet), each counterparty screened by address, with direction (sent to vs received from) and coverage stated | Blockscout + screener |
| `telegraph` | Buys intelligence from Telegraph: miner discovery, routed and direct asks, a free 402 quote checked against per-call and daily caps **before** anything is signed, one payment at a time, retry of rejected settlements, decoded receipts, and `checkPurchase`, which anyone can run to confirm a purchase against the node's public signal record | Telegraph node |
| `wallet` | The paying fetch: x402 exact test-USDC payments on Ethereum Sepolia or Base Sepolia from a burner key read from the environment | x402 |
| `pack` | The audit pack: verdict (most severe finding first), screening, list versions and hashes, ownership, exposure, coverage and Telegraph purchases, sealed with a SHA-256 digest over canonical JSON; `verifyPack` re-checks the digest and each purchase against Telegraph | — |
| `check` | `runCheck`: one counterparty check end to end; sanctions always, ownership for companies and LEIs, exposure for EVM wallets; a part that cannot run is sealed into the pack as not checked, never dropped | all of the above |
| `names` | Company-name comparison that ignores legal forms, and canonical legal forms (AG = Aktiengesellschaft) | — |

Requires Node.js 22.18 or newer; Node runs the TypeScript directly.

```bash
npm install
npm test            # recorded GLEIF, Blockscout and Telegraph responses, no network
npm run typecheck
```

Testnet only: payments are test USDC on Ethereum Sepolia (where the Telegraph devnode asks for it since November 2026) or Base Sepolia; a challenge on any other network is refused. `EVM_PRIVATE_KEY` must be a burner key; it is read from the environment and never logged or stored.

`checkPurchase` confirms that the node publishes a record under the purchase's signal hash, that the node's own hash check passes, and that the recorded answer and miner equal what was received. It does not recompute the keccak256 commitment itself: the node does not document the exact bytes it hashes, and plain, key-sorted and Go-style JSON encodings of the published payload do not reproduce it.
