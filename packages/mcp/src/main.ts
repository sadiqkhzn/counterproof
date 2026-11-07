#!/usr/bin/env node
// stdio entry point. COUNTERPROOF_URL is the app and COUNTERPROOF_SCREENER_URL the list-only screener; both default to the
// public testnet deployment, and setting COUNTERPROOF_SCREENER_URL to an empty string turns the list-only tool off.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CounterproofClient, CounterproofError } from '../../sdk/src/index.ts';
import { createServer } from './server.ts';

const appUrl = process.env.COUNTERPROOF_URL ?? 'https://counterproof-app.vercel.app';
const screenerUrl = process.env.COUNTERPROOF_SCREENER_URL ?? 'https://counterproof-screener.vercel.app';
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
