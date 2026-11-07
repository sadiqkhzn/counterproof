import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { checkSeal, type CheckResult, type Pack, type VerifyResult } from '../../sdk/src/index.ts';

export type McpDeps = {
  check: (request: { input: string; type?: 'individual' | 'entity' | 'vessel' | 'aircraft'; dob?: string; nationality?: string }) => Promise<CheckResult>;
  verify: (pack: Pack) => Promise<VerifyResult>;
  // The screener's GET /screen, for a fast list-only answer. Optional: without it the tool is not offered.
  screen?: (query: { q: string; type?: string; dob?: string; nationality?: string }) => Promise<ScreenAnswer>;
};

type ScreenAnswer = {
  label: string;
  summary: string;
  regimes: Record<string, string>;
  candidates: { regime: string; matched_name: string | null; score: number; verdict: string; reasons: string[]; programmes: string[]; notice: string | null }[];
  lists: { regime: string; published_at: string | null; sha256: string }[];
};

const subject = {
  type: z.enum(['individual', 'entity', 'vessel', 'aircraft']).optional().describe('What the input is, if known. Use "entity" for companies so their owners are followed.'),
  dob: z.string().regex(/^\d{4}(-\d{2}-\d{2})?$/).optional().describe('Date of birth (YYYY-MM-DD) or year (YYYY), for a person. Confirms or rules out a match.'),
  nationality: z.string().max(60).optional().describe('Country name or ISO code, e.g. "Iraq", "North Korea", "IQ".'),
};

const text = (value: string) => ({ type: 'text' as const, text: value });

function matchLines(candidates: ScreenAnswer['candidates']): string[] {
  return candidates.slice(0, 5).map((c) => `- ${c.verdict} ${c.regime}: ${c.matched_name ?? '?'} (score ${c.score}; ${c.programmes.join(', ') || 'no programme'})${c.reasons[0] ? ` because ${c.reasons[0]}` : ''}${c.notice ? ` ${c.notice}` : ''}`);
}

export function describeCheck(result: CheckResult): string {
  const { pack } = result;
  return [
    `Verdict: ${pack.verdict.label} for "${pack.subject.input}"`,
    ...pack.verdict.reasons.map((r) => `- ${r}`),
    `Lists: ${Object.entries(pack.screening.regimes).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    ...(pack.screening.candidates.length ? ['Matches:', ...matchLines(pack.screening.candidates)] : []),
    result.company ? `Company resolved in GLEIF: ${result.company.legalName} (${result.company.lei})${result.company.ambiguous ? ', other companies have similar names' : ''}` : '',
    `Checked: ${result.coverage.map((c) => `${c.part} ${c.status}`).join('; ')}`,
    `List versions: ${pack.lists.map((l) => `${l.regime} published ${l.published_at ?? 'unknown'}`).join(', ')}`,
    `Audit pack seal: ${pack.digest}. Results are information for a compliance decision, not legal clearance.`,
  ].filter(Boolean).join('\n');
}

export function createServer(deps: McpDeps): McpServer {
  const server = new McpServer({ name: 'counterproof', version: '0.1.0' });

  server.registerTool(
    'counterproof_check',
    {
      title: 'Check a counterparty',
      description:
        'Check a company, person, vessel (IMO number), company LEI or EVM wallet before doing business with it. Screens the US OFAC, UN, EU and UK sanctions lists; for a company also follows its parent companies (GLEIF) and screens each; for a wallet also screens its recent Ethereum counterparties. Returns CLEAR, REVIEW or BLOCK with reasons, and a sealed audit pack (JSON) that can be verified later.',
      inputSchema: { input: z.string().min(1).max(200).describe('The name, IMO number, LEI or wallet address to check.'), ...subject },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => {
      try {
        const result = await deps.check(args);
        return { content: [text(describeCheck(result)), text(`AUDIT PACK (pass to counterproof_verify_pack to verify):\n${JSON.stringify(result.pack)}`)] };
      } catch (error) {
        return { isError: true, content: [text(`Check failed: ${(error as Error).message}`)] };
      }
    },
  );

  server.registerTool(
    'counterproof_verify_pack',
    {
      title: 'Verify an audit pack',
      description:
        'Verify a Counterproof audit pack: recomputes its SHA-256 seal locally (detects any edit), then asks Counterproof to confirm the list versions and each Telegraph purchase against the network\'s public signal record.',
      inputSchema: { pack: z.union([z.string().min(2), z.record(z.string(), z.unknown())]).describe('The audit pack, exactly as returned by counterproof_check or downloaded from the app: its JSON text, or the parsed object.') },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ pack: raw }) => {
      let pack: Pack;
      try {
        pack = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Pack;
      } catch {
        return { isError: true, content: [text('That is not valid JSON.')] };
      }
      if (!pack || typeof pack !== 'object' || typeof pack.digest !== 'string') return { isError: true, content: [text('That is not a Counterproof audit pack (no digest).')] };
      const seal = await checkSeal(pack);
      const lines = [`Local seal check: ${seal.ok ? 'PASS, the pack is exactly as sealed' : `FAIL, the pack was changed (expected ${seal.expected}, got ${seal.actual})`}`];
      try {
        const remote = await deps.verify(pack);
        lines.push(`Counterproof verification: ${remote.ok ? 'PASS' : 'FAIL'}`, ...remote.checks.map((c) => `- ${c.ok === true ? 'PASS' : c.ok === false ? 'FAIL' : 'N/A'} ${c.name}: ${c.detail}`));
      } catch (error) {
        lines.push(`Counterproof verification not run: ${(error as Error).message}`);
      }
      return { content: [text(lines.join('\n'))] };
    },
  );

  const screen = deps.screen;
  if (screen) {
    server.registerTool(
      'sanctions_screen',
      {
        title: 'Screen against sanctions lists',
        description:
          'Fast list-only check of a name, IMO number, LEI or crypto address against the US OFAC, UN, EU and UK sanctions lists, with transliteration and typo tolerance. Use counterproof_check instead when ownership or wallet exposure matters.',
        inputSchema: { q: z.string().min(1).max(200).describe('Name, IMO number, LEI or crypto address.'), ...subject },
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      async (args) => {
        try {
          const r = await screen(args);
          return {
            content: [text([
              `${r.label}: ${r.summary}`,
              `Lists: ${Object.entries(r.regimes).map(([k, v]) => `${k} ${v}`).join(', ')}`,
              ...matchLines(r.candidates),
              `List versions: ${r.lists.map((l) => `${l.regime} ${l.published_at ?? '?'} sha256 ${l.sha256.slice(0, 12)}`).join(', ')}`,
            ].join('\n'))],
          };
        } catch (error) {
          return { isError: true, content: [text(`Screening failed: ${(error as Error).message}`)] };
        }
      },
    );
  }

  return server;
}
