// ONCHAIN_TX_LOOKUP_GENERAL miner — read a transaction by hash on a named EVM chain from keyless public RPC.
export type XferAnswer = {
  answer: string; chain: string; hash: string;
  status: 'success' | 'failed' | 'pending'; from: string; to: string | null;
  value_wei: string; value_eth: number; block_number: number | null;
  gas_used: string | null; effective_gas_price_gwei: number | null; nonce: number | null;
  checked_at: string; source: string;
};
const RPC: Record<string, string> = {
  ethereum: 'https://ethereum-rpc.publicnode.com', base: 'https://base-rpc.publicnode.com',
  arbitrum: 'https://arbitrum-one-rpc.publicnode.com', optimism: 'https://optimism-rpc.publicnode.com',
  polygon: 'https://polygon-bor-rpc.publicnode.com', sepolia: 'https://ethereum-sepolia-rpc.publicnode.com',
  'base-sepolia': 'https://base-sepolia-rpc.publicnode.com',
};
const ALIASES: Record<string, string> = { eth: 'ethereum', mainnet: 'ethereum', matic: 'polygon', op: 'optimism', arb: 'arbitrum', 'base sepolia': 'base-sepolia' };
export class XferInputError extends Error { code: string; constructor(code: string, m: string) { super(m); this.code = code; } }
function normChain(v: unknown): string { const s = String(v ?? 'ethereum').trim().toLowerCase(); const c = ALIASES[s] ?? s; if (!RPC[c]) throw new XferInputError('BAD_CHAIN', `chain must be one of: ${Object.keys(RPC).join(', ')}`); return c; }
function normHash(v: unknown): string { const s = String(v ?? '').trim().toLowerCase(); if (!/^0x[0-9a-f]{64}$/.test(s)) throw new XferInputError('BAD_HASH', 'hash must be a 0x + 64-hex transaction hash'); return s; }
const round4 = (n: number) => Math.round(n * 1e4) / 1e4;
type Fetch = (url: string, body: unknown) => Promise<any>;
export class XferVerifier {
  private rpc: Fetch; private now: () => Date;
  constructor(rpc: Fetch = defaultRpc, now: () => Date = () => new Date()) { this.rpc = rpc; this.now = now; }
  async verify(hashRaw: unknown, chainRaw: unknown): Promise<XferAnswer> {
    const chain = normChain(chainRaw); const hash = normHash(hashRaw); const url = RPC[chain];
    const [tx, rc] = await Promise.all([
      this.rpc(url, { jsonrpc: '2.0', id: 1, method: 'eth_getTransactionByHash', params: [hash] }),
      this.rpc(url, { jsonrpc: '2.0', id: 2, method: 'eth_getTransactionReceipt', params: [hash] }),
    ]);
    const t = tx?.result; if (!t) throw new XferInputError('NOT_FOUND', `no transaction ${hash} on ${chain}`);
    const r = rc?.result;
    const valueWei = BigInt(t.value ?? '0x0');
    const status: XferAnswer['status'] = r ? (BigInt(r.status ?? '0x1') === 1n ? 'success' : 'failed') : 'pending';
    const blockNumber = t.blockNumber ? Number(BigInt(t.blockNumber)) : null;
    const gasUsed = r?.gasUsed ? BigInt(r.gasUsed).toString() : null;
    const egp = r?.effectiveGasPrice ? round4(Number(BigInt(r.effectiveGasPrice)) / 1e9) : null;
    const name = chain.charAt(0).toUpperCase() + chain.slice(1);
    const valueEth = round4(Number(valueWei) / 1e18);
    const vv = status === 'success' ? 'Verified' : status === 'failed' ? 'Found but reverted' : 'Pending'; const answer = `${vv}: transaction ${hash} on ${name} is ${status}${blockNumber !== null ? `, included in block ${blockNumber}` : ' (not yet mined)'}. ` +
      `${valueEth} native from ${t.from}${t.to ? ` to ${t.to}` : ' (contract creation)'}${gasUsed ? `, gas used ${gasUsed}` : ''}. Source: on-chain RPC.`;
    return { answer, chain, hash, status, from: t.from, to: t.to ?? null, value_wei: valueWei.toString(), value_eth: valueEth,
      block_number: blockNumber, gas_used: gasUsed, effective_gas_price_gwei: egp, nonce: t.nonce ? Number(BigInt(t.nonce)) : null,
      checked_at: this.now().toISOString(), source: `${chain} public JSON-RPC (publicnode.com) eth_getTransactionByHash + Receipt` };
  }
}
async function defaultRpc(url: string, body: unknown): Promise<any> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'User-Agent': 'Counterproof tx miner' }, body: JSON.stringify(body), signal: AbortSignal.timeout(12_000) });
  if (!r.ok) throw new Error(`RPC HTTP ${r.status}`); return r.json();
}
