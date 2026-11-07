# counterproof-mcp

An MCP server that lets any AI agent check a counterparty before doing business with it.

| Tool | What it does |
|---|---|
| `counterproof_check` | Screens a company, person, vessel IMO, LEI or EVM wallet against the US OFAC, UN, EU and UK lists. For a company it also follows its parent companies (GLEIF) and screens each one. For a wallet it also screens its recent Ethereum counterparties. Returns CLEAR, REVIEW or BLOCK with reasons and a sealed audit pack |
| `counterproof_verify_pack` | Recomputes a pack's SHA-256 seal locally, then confirms its list versions and Telegraph purchases |
| `sanctions_screen` | Fast list-only screen of a name, IMO, LEI or crypto address |

## Use it from an MCP client

Add this to your client's MCP server configuration (Cursor, or any client that runs stdio servers):

```json
{
  "mcpServers": {
    "counterproof": {
      "command": "npx",
      "args": ["-y", "counterproof-mcp"]
    }
  }
}
```

It works with no setup: by default it uses the public Counterproof deployment, which runs on **testnet**. Results are information for a compliance decision, not legal clearance. Requires Node.js 22.18 or newer.

| Variable | Default | Meaning |
|---|---|---|
| `COUNTERPROOF_URL` | `https://counterproof-app.vercel.app` | The Counterproof app to use, if you run your own |
| `COUNTERPROOF_SCREENER_URL` | `https://counterproof-screener.vercel.app` | The list-only screener; set it to an empty string to turn `sanctions_screen` off |

The public deployment allows 20 checks a minute per client. Each `counterproof_check` may buy a $0.01 test-USDC second opinion through Telegraph, paid by the deployment's own wallet within its daily cap; you pay nothing.

The server speaks MCP over stdio, so it writes diagnostics to stderr only. It never handles a wallet key: any Telegraph purchases are made by the Counterproof app, within that app's spending caps.
