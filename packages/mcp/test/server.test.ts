import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer, type McpDeps } from '../src/server.ts';
import type { CheckResult, Pack } from '../../sdk/src/index.ts';
// Test-only: a pack sealed by the real engine.
import { buildPack } from '../../engine/src/pack.ts';

const screening = {
  input: { value: 'VTB Bank', detected_as: 'name' }, label: 'BLOCK' as const, is_match: true, confidence: 1, summary: 'Match: "VTB BANK" on the US list',
  regimes: { US: 'match', UN: 'clear', EU: 'match', UK: 'match' } as const,
  candidates: [{ key: 'US:17013', regime: 'US' as const, matched_name: 'VTB BANK PUBLIC JOINT STOCK COMPANY', matched_on: 'primary_name', score: 1, verdict: 'BLOCK' as const, reasons: ['name 100% similar'], programmes: ['RUSSIA-EO14024'], notice: 'https://sanctionssearch.ofac.treas.gov/Details.aspx?id=17013' }],
  near_misses: [], screened_at: '2026-10-26T10:00:00Z',
  lists: [{ regime: 'US' as const, published_at: '2026-10-21', fetched_at: '', sha256: 'abc', entries: 1, stale: false }],
};
const pack = buildPack({ subject: { input: 'VTB Bank', type: 'entity' }, screening, now: new Date('2026-10-26T10:00:00Z') }) as unknown as Pack;
const checkResult: CheckResult = { pack, coverage: [{ part: 'sanctions', status: 'checked', note: 'four lists' }], company: { lei: '253400V1H6ART1UQ0N98', legalName: 'Банк ВТБ (ПАО)', ambiguous: false } };

async function connect(deps: Partial<McpDeps>) {
  const server = createServer({
    check: async () => checkResult,
    verify: async () => ({ ok: true, checks: [{ name: 'digest', ok: true, detail: 'the pack is exactly as it was sealed' }] }),
    ...deps,
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

const textOf = (result: Awaited<ReturnType<Client['callTool']>>) => (result.content as { type: string; text: string }[]).map((c) => c.text).join('\n');

test('lists the tools, with the list-only screen only when a screener is configured', async () => {
  const without = await connect({});
  assert.deepEqual((await without.listTools()).tools.map((t) => t.name).sort(), ['counterproof_check', 'counterproof_verify_pack']);
  const withScreen = await connect({ screen: async () => ({ ...screening, lists: [] }) });
  const tools = (await withScreen.listTools()).tools;
  assert.deepEqual(tools.map((t) => t.name).sort(), ['counterproof_check', 'counterproof_verify_pack', 'sanctions_screen']);
  assert.equal(tools.find((t) => t.name === 'counterproof_check')?.annotations?.readOnlyHint, true);
});

test('a check returns a readable verdict and the pack', async () => {
  const seen: unknown[] = [];
  const client = await connect({ check: async (req) => (seen.push(req), checkResult) });
  const result = await client.callTool({ name: 'counterproof_check', arguments: { input: 'VTB Bank', type: 'entity' } });
  const out = textOf(result);
  assert.deepEqual(seen, [{ input: 'VTB Bank', type: 'entity' }]);
  assert.match(out, /^Verdict: BLOCK for "VTB Bank"/);
  assert.match(out, /- BLOCK US: VTB BANK PUBLIC JOINT STOCK COMPANY \(score 1; RUSSIA-EO14024\)/);
  assert.match(out, /Company resolved in GLEIF: Банк ВТБ \(ПАО\) \(253400V1H6ART1UQ0N98\)/);
  assert.match(out, /AUDIT PACK \(pass to counterproof_verify_pack to verify\):\n\{/);
});

test('bad arguments are rejected by the schema before anything runs', async () => {
  let called = false;
  const client = await connect({ check: async () => ((called = true), checkResult) });
  const result = await client.callTool({ name: 'counterproof_check', arguments: { input: 'x', dob: '28/04/1978' } });
  assert.equal(result.isError, true);
  assert.equal(called, false);
});

test('a failing check is reported as a tool error, not a crash', async () => {
  const client = await connect({ check: async () => { throw new Error('Cannot confirm a clear result: the US list is not loaded yet'); } });
  const result = await client.callTool({ name: 'counterproof_check', arguments: { input: 'x' } });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /US list is not loaded/);
});

test('verify recomputes the seal locally and catches an edited pack', async () => {
  const client = await connect({});
  const ok = textOf(await client.callTool({ name: 'counterproof_verify_pack', arguments: { pack: JSON.stringify(pack) } }));
  assert.match(ok, /Local seal check: PASS/);
  assert.match(ok, /Counterproof verification: PASS/);

  const forged = { ...pack, verdict: { ...pack.verdict, label: 'CLEAR' } };
  const bad = textOf(await client.callTool({ name: 'counterproof_verify_pack', arguments: { pack: JSON.stringify(forged) } }));
  assert.match(bad, /Local seal check: FAIL, the pack was changed/);

  const junk = await client.callTool({ name: 'counterproof_verify_pack', arguments: { pack: '{"hello":1}' } });
  assert.equal(junk.isError, true);
});

test('verify also takes the pack as a JSON object, as some agents send it', async () => {
  const client = await connect({});
  const ok = textOf(await client.callTool({ name: 'counterproof_verify_pack', arguments: { pack } }));
  assert.match(ok, /Local seal check: PASS/);
  const forged = textOf(await client.callTool({ name: 'counterproof_verify_pack', arguments: { pack: { ...pack, verdict: { ...pack.verdict, label: 'CLEAR' } } } }));
  assert.match(forged, /Local seal check: FAIL, the pack was changed/);
  const junk = await client.callTool({ name: 'counterproof_verify_pack', arguments: { pack: { hello: 1 } } });
  assert.equal(junk.isError, true);
});
