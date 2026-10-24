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
| `EVM_PRIVATE_KEY` | unset | Burner wallet holding Base Sepolia **test** USDC. Without it nothing is bought |
| `MAX_PER_CALL_UUSDC` / `MAX_PER_DAY_UUSDC` | `50000` / `5000000` | Spending caps in micro-USDC ($0.05 a call, $5 a day), enforced before signing |
| `CHECKS_PER_MINUTE` | `20` | Checks per client IP per minute |

API: `POST /api/check` `{input, type?, dob?, nationality?}` → `{pack, coverage, company}` · `POST /api/verify` `{pack}` → `{ok, checks}` · `GET /api/status` · `GET /healthz`.

Put `EVM_PRIVATE_KEY` in `app/.env` (gitignored) rather than on the command line. The wallet only needs test USDC: payments are signed authorisations that the x402 facilitator submits, so it needs no ETH for gas.

Screened names are not stored or logged; logs record only the API path, status and timing.
