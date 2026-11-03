# Counterproof app

One page and a small JSON API over [`@counterproof/engine`](../packages/engine): screen a company, person, wallet, vessel or LEI against the US, UN, EU and UK sanctions lists, follow a company's owners (GLEIF) and a wallet's counterparties (Ethereum), and download a sealed audit pack anyone can verify.

```bash
npm install
SCREENER_URL=http://localhost:8080 npm start   # the sanctions screener miner must be running; loads app/.env if present
npm test
```

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `SCREENER_URL` | `http://localhost:8080` | The sanctions screener (`miners/sanctions-screener`) |
| `TELEGRAPH_NODE_URL` | `https://devnode.telegraphprotocol.com` | Telegraph node for second opinions and signal checks |
| `EVM_PRIVATE_KEY` | unset | Burner wallet holding Telegraph **test** USDC on Ethereum Sepolia (Base Sepolia is still accepted). Without it nothing is bought |
| `MAX_PER_CALL_UUSDC` / `MAX_PER_DAY_UUSDC` | `50000` / `5000000` | Spending caps in micro-USDC ($0.05 a call, $5 a day), enforced before signing |
| `CHECKS_PER_MINUTE` | `20` | Checks per client per minute (IPv6 grouped by /64) |
| `CHECKS_PER_MINUTE_TOTAL` | `60` | Checks per minute across all clients, whatever their addresses |
| `VERIFIES_PER_MINUTE` | `30` | Pack verifications per client per minute |
| `CLIENT_IP_HEADER` | unset | Behind a proxy, the header it sets with the client address (e.g. `Fly-Client-IP`). Leave unset when exposed directly, or it could be forged |
| `WATCHLIST_FILE` | `data/watchlist.json` | Where watchlists are kept (gitignored) |
| `SPEND_FILE` | `data/spend.json` | Today's test-USDC spend, kept on disk so a restart cannot reset the daily cap |
| `RESCREEN_MINUTES` | `15` | How often to look for new list versions and re-screen watched entries; `0` turns it off |

API:
- `POST /api/check` `{input, type?, dob?, nationality?}` → `{pack, coverage, company}`
- `POST /api/verify` `{pack}` → `{ok, checks}`
- `GET`, `POST` and `DELETE /api/watchlist[/:id]`, with an `X-Watchlist-Key` header (a random 32–128 character key the browser keeps)
- `GET /api/status`
- `GET /healthz`

## Watchlist

Watched entries are screened again whenever a sanctions list publishes a new version (seen by its SHA-256). Every label change is recorded with the list versions behind it. Re-screening is list-only, so it never spends test USDC. A pass is skipped while any list is unavailable.

Each browser's watchlist is private to it. The server stores only the SHA-256 of the browser's key, never returns it, and logs only counts.

Put `EVM_PRIVATE_KEY` in `app/.env` (gitignored) rather than on the command line. The wallet only needs test USDC: payments are signed authorisations that the x402 facilitator submits, so it needs no ETH for gas.

Screened names are not stored or logged; logs record only the API path, status and timing.
