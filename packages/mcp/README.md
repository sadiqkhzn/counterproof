# @counterproof/mcp

An MCP server that lets any AI agent check a counterparty before doing business with it.

| Tool | What it does |
|---|---|
| `counterproof_check` | Screens a company, person, vessel IMO, LEI or EVM wallet against the US OFAC, UN, EU and UK lists. For a company it also follows its parent companies (GLEIF) and screens each one. For a wallet it also screens its recent Ethereum counterparties. Returns CLEAR, REVIEW or BLOCK with reasons and a sealed audit pack |
| `counterproof_verify_pack` | Recomputes a pack's SHA-256 seal locally, then confirms its list versions and Telegraph purchases |
| `sanctions_screen` | Fast list-only screen of a name, IMO, LEI or crypto address (offered when a screener URL is set) |

## Use it from an MCP client

Add this to your client's MCP server configuration:

```json
{
  "mcpServers": {
    "counterproof": {
      "command": "node",
      "args": ["/path/to/counterproof/packages/mcp/src/main.ts"],
      "env": {
        "COUNTERPROOF_URL": "https://your-counterproof-host",
        "COUNTERPROOF_SCREENER_URL": "https://your-screener-host"
      }
    }
  }
}
```

The server requires Node.js 22.18 or newer, which runs the TypeScript directly. `COUNTERPROOF_SCREENER_URL` is optional; without it, `sanctions_screen` is not offered.

```bash
npm install
npm test        # protocol tests with an in-memory MCP client
```

The server speaks MCP over stdio, so it writes diagnostics to stderr only. It never handles a wallet key: any Telegraph purchases are made by the Counterproof app, within that app's spending caps.
