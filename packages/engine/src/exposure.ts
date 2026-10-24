// One-hop wallet exposure: who a wallet has transacted with recently, and whether any of them is sanctioned.
// Transfers come from a Blockscout explorer (Ethereum mainnet by default); each counterparty is screened by address.

import type { FetchFn } from './gleif.ts';
import type { Label, ScreenCandidate, ScreenerClient } from './screener.ts';

export type Transfer = { hash: string; timestamp: string; from: string; to: string | null; asset: string; value: string };

export class ExposureError extends Error {}

// Public instances that answer API calls from a server (several others sit behind a browser challenge, checked 24 Oct 2026).
export const BLOCKSCOUT = { ethereum: 'https://eth.blockscout.com' } as const;

const TIMEOUT_MS = 20_000;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

type Page<T> = { items: T[]; next_page_params: Record<string, string | number> | null };
type TxJson = { hash: string; timestamp: string; from: { hash: string }; to: { hash: string } | null; value: string };
type TokenJson = { transaction_hash: string; timestamp: string; from: { hash: string }; to: { hash: string } | null; token: { symbol: string | null }; total: { value?: string } | null };

export class BlockscoutClient {
  private readonly baseUrl: string;
  private readonly fetchFn: FetchFn;

  constructor(options: { baseUrl?: string; fetchFn?: FetchFn } = {}) {
    this.baseUrl = (options.baseUrl ?? BLOCKSCOUT.ethereum).replace(/\/+$/, '');
    this.fetchFn = options.fetchFn ?? fetch;
  }

  private async pages<T>(path: string, maxPages: number): Promise<T[]> {
    const items: T[] = [];
    let next: Record<string, string | number> | null = {};
    for (let page = 0; page < maxPages && next; page++) {
      const query = new URLSearchParams(Object.entries(next).map(([k, v]) => [k, String(v)]));
      const url = `${this.baseUrl}${path}${query.size ? `?${query}` : ''}`;
      let response: Response;
      try {
        response = await this.fetchFn(url, { headers: { 'User-Agent': 'counterproof-engine/0.1' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch (error) {
        throw new ExposureError(`explorer unreachable: ${(error as Error).message}`);
      }
      if (!response.ok) throw new ExposureError(`explorer answered HTTP ${response.status} for ${path}`);
      const body = (await response.json()) as Page<T>;
      items.push(...body.items);
      next = body.next_page_params;
    }
    return items;
  }

  async transfers(address: string, maxPages = 2): Promise<Transfer[]> {
    const [txs, tokens] = await Promise.all([
      this.pages<TxJson>(`/api/v2/addresses/${address}/transactions`, maxPages),
      this.pages<TokenJson>(`/api/v2/addresses/${address}/token-transfers`, maxPages),
    ]);
    return [
      ...txs.map((t) => ({ hash: t.hash, timestamp: t.timestamp, from: t.from.hash, to: t.to?.hash ?? null, asset: 'ETH', value: t.value })),
      ...tokens.map((t) => ({ hash: t.transaction_hash, timestamp: t.timestamp, from: t.from.hash, to: t.to?.hash ?? null, asset: t.token.symbol ?? 'token', value: t.total?.value ?? '0' })),
    ];
  }
}

export type Counterparty = {
  address: string;
  sentTo: number; // transfers from the screened wallet to this address
  receivedFrom: number; // transfers from this address to the screened wallet
  firstSeen: string;
  lastSeen: string;
  label: Label;
  matches: ScreenCandidate[];
};

export type ExposureFinding = {
  address: string;
  label: Label;
  summary: string;
  subject: { label: Label; matches: ScreenCandidate[] };
  coverage: { transfers: number; counterparties: number; screened: number; since: string | null };
  flagged: Counterparty[];
};

export async function walletExposure(
  explorer: Pick<BlockscoutClient, 'transfers'>,
  screener: Pick<ScreenerClient, 'screen'>,
  address: string,
  options: { maxPages?: number; maxCounterparties?: number; concurrency?: number } = {},
): Promise<ExposureFinding> {
  if (!EVM_ADDRESS.test(address)) throw new ExposureError('exposure needs an EVM address (0x followed by 40 hex characters)');
  const self = address.toLowerCase();
  const [subject, transfers] = await Promise.all([screener.screen({ q: self }), explorer.transfers(self, options.maxPages ?? 2)]);

  const byAddress = new Map<string, Omit<Counterparty, 'label' | 'matches'>>();
  for (const t of transfers) {
    const from = t.from.toLowerCase();
    const to = t.to?.toLowerCase() ?? null;
    const other = from === self ? to : to === self ? from : null;
    if (!other || other === self) continue;
    const entry = byAddress.get(other) ?? { address: other, sentTo: 0, receivedFrom: 0, firstSeen: t.timestamp, lastSeen: t.timestamp };
    if (from === self) entry.sentTo += 1;
    else entry.receivedFrom += 1;
    if (t.timestamp < entry.firstSeen) entry.firstSeen = t.timestamp;
    if (t.timestamp > entry.lastSeen) entry.lastSeen = t.timestamp;
    byAddress.set(other, entry);
  }

  // Busiest counterparties first, so a cap drops the occasional ones.
  const ranked = [...byAddress.values()].sort((a, b) => b.sentTo + b.receivedFrom - (a.sentTo + a.receivedFrom));
  const toScreen = ranked.slice(0, options.maxCounterparties ?? 100);
  const screened: Counterparty[] = [];
  const concurrency = options.concurrency ?? 8;
  for (let i = 0; i < toScreen.length; i += concurrency) {
    const batch = await Promise.all(
      toScreen.slice(i, i + concurrency).map(async (c) => {
        const result = await screener.screen({ q: c.address });
        return { ...c, label: result.label, matches: result.candidates };
      }),
    );
    screened.push(...batch);
  }

  const flagged = screened.filter((c) => c.label !== 'CLEAR');
  const since = transfers.reduce<string | null>((min, t) => (min === null || t.timestamp < min ? t.timestamp : min), null);
  const sent = flagged.filter((c) => c.sentTo > 0);
  let label: Label = subject.label === 'BLOCK' ? 'BLOCK' : flagged.length > 0 ? 'REVIEW' : 'CLEAR';
  if (subject.label === 'REVIEW' && label === 'CLEAR') label = 'REVIEW';

  const scope = `${toScreen.length} of ${byAddress.size} counterparties from the latest ${transfers.length} transfers${since ? ` (since ${since.slice(0, 10)})` : ''}`;
  const parts: string[] = [];
  if (subject.label === 'BLOCK') parts.push('This wallet is itself on a sanctions list.');
  if (flagged.length === 0) parts.push(`No sanctioned counterparty among ${scope}.`);
  else {
    parts.push(`${flagged.length} sanctioned counterpart${flagged.length === 1 ? 'y' : 'ies'} among ${scope}.`);
    parts.push(sent.length > 0 ? `The wallet sent funds to ${sent.length} of them.` : 'All of it was received, not sent: unsolicited transfers ("dusting") are common, so check whether the wallet acted on them.');
  }
  return {
    address: self,
    label,
    summary: parts.join(' '),
    subject: { label: subject.label, matches: subject.candidates },
    coverage: { transfers: transfers.length, counterparties: byAddress.size, screened: toScreen.length, since },
    flagged,
  };
}
