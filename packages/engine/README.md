# @counterproof/engine

The evidence engine behind the Counterproof app, SDK and MCP server: everything beyond the sanctions-list match itself.

| Module | What it does | Source |
|---|---|---|
| `gleif` | Company records by LEI, name search across legal and alternative names, direct and ultimate parents, and the reason GLEIF gives when no parent is reported | GLEIF API (CC0, no key) |

Requires Node.js 22.18 or newer; Node runs the TypeScript directly.

```bash
npm install
npm test            # recorded GLEIF responses, no network
npm run typecheck
```
