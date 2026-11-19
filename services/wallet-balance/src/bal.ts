// WALLET_BALANCE_CHECK_GENERAL miner — native-token balance of an address on a named EVM chain, keyless RPC.
export type BalAnswer = { answer: string; chain: string; address: string; balance_wei: string; balance_native: number; block_number: number | null; checked_at: string; source: string; };
const RPC: Record<string, string> = { ethereum: 'https://ethereum-rpc.publicnode.com', base: 'https://base-rpc.publicnode.com', arbitrum: 'https://arbitrum-one-rpc.publicnode.com', optimism: 'https://optimism-rpc.publicnode.com', polygon: 'https://polygon-bor-rpc.publicnode.com', sepolia: 'https://ethereum-sepolia-rpc.publicnode.com', 'base-sepolia': 'https://base-sepolia-rpc.publicnode.com' };
const ALIASES: Record<string, string> = { eth: 'ethereum', mainnet: 'ethereum', matic: 'polygon', op: 'optimism', arb: 'arbitrum', 'base sepolia': 'base-sepolia' };
const SYM: Record<string, string> = { ethereum: 'ETH', base: 'ETH', arbitrum: 'ETH', optimism: 'ETH', polygon: 'POL', sepolia: 'ETH', 'base-sepolia': 'ETH' };
export class BalInputError extends Error { code: string; constructor(code: string, m: string) { super(m); this.code = code; } }
function normChain(v: unknown): string { const s = String(v ?? 'ethereum').trim().toLowerCase(); const c = ALIASES[s] ?? s; if (!RPC[c]) throw new BalInputError('BAD_CHAIN', `chain must be one of: ${Object.keys(RPC).join(', ')}`); return c; }
function normAddr(v: unknown): string { const s = String(v ?? '').trim(); if (!/^0x[0-9a-fA-F]{40}$/.test(s)) throw new BalInputError('BAD_ADDRESS', 'address must be a 0x + 40-hex EVM address'); return s; }
type Fetch = (url: string, body: unknown) => Promise<any>;
export class BalanceReader {
  private rpc: Fetch; private now: () => Date;
  constructor(rpc: Fetch = defaultRpc, now: () => Date = () => new Date()) { this.rpc = rpc; this.now = now; }
  async balance(addrRaw: unknown, chainRaw: unknown): Promise<BalAnswer> {
    const chain = normChain(chainRaw); const address = normAddr(addrRaw); const url = RPC[chain];
    const [bal, bn] = await Promise.all([
      this.rpc(url, { jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [address, 'latest'] }),
      this.rpc(url, { jsonrpc: '2.0', id: 2, method: 'eth_blockNumber', params: [] }).catch(() => null),
    ]);
    if (!bal?.result) throw new BalInputError('RPC_FAIL', `no balance from ${chain} RPC`);
    const wei = BigInt(bal.result); const native = Math.round((Number(wei) / 1e18) * 1e6) / 1e6;
    const sym = SYM[chain]; const name = chain.charAt(0).toUpperCase() + chain.slice(1);
    const block = bn?.result ? Number(BigInt(bn.result)) : null;
    const answer = `${address} holds ${native} ${sym} on ${name}${block !== null ? ` (as of block ${block})` : ''}, per on-chain RPC.`;
    return { answer, chain, address, balance_wei: wei.toString(), balance_native: native, block_number: block, checked_at: this.now().toISOString(), source: `${chain} public JSON-RPC (publicnode.com) eth_getBalance` };
  }
}
async function defaultRpc(url: string, body: unknown): Promise<any> { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'User-Agent': 'Counterproof balance miner' }, body: JSON.stringify(body), signal: AbortSignal.timeout(12_000) }); if (!r.ok) throw new Error(`RPC HTTP ${r.status}`); return r.json(); }
