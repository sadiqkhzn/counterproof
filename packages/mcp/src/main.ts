#!/usr/bin/env node
// stdio entry point. COUNTERPROOF_URL is the app; COUNTERPROOF_SCREENER_URL (optional) adds the list-only tool.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CounterproofClient, CounterproofError } from '../../sdk/src/index.ts';
import { createServer } from './server.ts';

const appUrl = process.env.COUNTERPROOF_URL ?? 'http://localhost:3000';
const screenerUrl = process.env.COUNTERPROOF_SCREENER_URL;
const client = new CounterproofClient({ baseUrl: appUrl });

const server = createServer({
  check: (request) => client.check(request),
  verify: (pack) => client.verify(pack),
  screen: screenerUrl
    ? async (query) => {
        const params = new URLSearchParams(Object.entries(query).filter(([, v]) => v) as [string, string][]);
        const response = await fetch(`${screenerUrl.replace(/\/+$/, '')}/screen?${params}`, { signal: AbortSignal.timeout(15_000) });
        const body = await response.json();
        if (!response.ok) throw new CounterproofError(response.status, body?.error?.code ?? 'ERROR', body?.error?.message ?? `HTTP ${response.status}`);
        return body;
      }
    : undefined,
});

await server.connect(new StdioServerTransport());
// stdout carries the protocol, so diagnostics go to stderr.
console.error(`counterproof MCP server ready (app ${appUrl}${screenerUrl ? `, screener ${screenerUrl}` : ''})`);
