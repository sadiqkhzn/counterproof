// GAS_PRICE_GENERAL miner — current recommended gas on a named EVM chain from keyless public RPC.
// Answer-first envelope (A1-Preflight/hy_miner winning shape): answer sentence, then fields, then checked_at + source.
export type GasAnswer = {
  answer: string;
  chain: string;
  gas_price_gwei: number;
  gas_price_wei: string;
  base_fee_gwei: number | null;
  next_base_fee_gwei: number | null;
  priority_fee_gwei: { p50: number | null; p90: number | null };
  checked_at: string;
  source: string;
};

const RPC: Record<string, string> = {
  ethereum: 'https://ethereum-rpc.publicnode.com',
  base: 'https://base-rpc.publicnode.com',
  arbitrum: 'https://arbitrum-one-rpc.publicnode.com',
  optimism: 'https://optimism-rpc.publicnode.com',
  polygon: 'https://polygon-bor-rpc.publicnode.com',
  sepolia: 'https://ethereum-sepolia-rpc.publicnode.com',
  'base-sepolia': 'https://base-sepolia-rpc.publicnode.com',
};
const ALIASES: Record<string, string> = { eth: 'ethereum', mainnet: 'ethereum', matic: 'polygon', op: 'optimism', arb: 'arbitrum', 'base sepolia': 'base-sepolia' };

export class GasInputError extends Error {
  code: string;
  constructor(code: string, m: string) { super(m); this.code = code; }
}

export function normChain(v: unknown): string {
  const s = String(v ?? '').trim().toLowerCase();
  const c = ALIASES[s] ?? s;
  if (!RPC[c]) throw new GasInputError('BAD_CHAIN', `chain must be one of: ${Object.keys(RPC).join(', ')}`);
  return c;
}

type Fetch = (url: string, body: unknown) => Promise<any>;
const round2 = (n: number) => Math.round(n * 100) / 100;
const weiToGwei = (hex: string): number => round2(Number(BigInt(hex)) / 1e9);

export class GasPricer {
  private rpc: Fetch; private now: () => Date;
  constructor(rpc: Fetch = defaultRpc, now: () => Date = () => new Date()) { this.rpc = rpc; this.now = now; }

  async price(chainRaw: unknown): Promise<GasAnswer> {
    const chain = normChain(chainRaw);
    const url = RPC[chain];
    const [gp, fh] = await Promise.all([
      this.rpc(url, { jsonrpc: '2.0', id: 1, method: 'eth_gasPrice', params: [] }),
      this.rpc(url, { jsonrpc: '2.0', id: 2, method: 'eth_feeHistory', params: ['0x5', 'latest', [50, 90]] }).catch(() => null),
    ]);
    if (!gp?.result) throw new GasInputError('RPC_FAIL', `no gas price from ${chain} RPC`);
    const gweiP = weiToGwei(gp.result);
    let base: number | null = null, nextBase: number | null = null, p50: number | null = null, p90: number | null = null;
    if (fh?.result?.baseFeePerGas?.length) {
      const bf = fh.result.baseFeePerGas as string[];
      base = weiToGwei(bf[bf.length - 2] ?? bf[bf.length - 1]);
      nextBase = weiToGwei(bf[bf.length - 1]);
      const rew = (fh.result.reward as string[][] | undefined) ?? [];
      const col = (i: number) => { const v = rew.map((r) => (r?.[i] ? Number(BigInt(r[i])) / 1e9 : null)).filter((x): x is number => x !== null); return v.length ? round2(v.reduce((a, b) => a + b, 0) / v.length) : null; };
      p50 = col(0); p90 = col(1);
    }
    const name = chain.charAt(0).toUpperCase() + chain.slice(1);
    const answer = `${name} gas price is ${gweiP} gwei${base !== null ? ` (base fee ${base} gwei, next-block ${nextBase} gwei)` : ''}${p50 !== null ? `; median priority fee ${p50} gwei (p90 ${p90})` : ''}, per on-chain RPC.`;
    return { answer, chain, gas_price_gwei: gweiP, gas_price_wei: BigInt(gp.result).toString(), base_fee_gwei: base, next_base_fee_gwei: nextBase, priority_fee_gwei: { p50, p90 }, checked_at: this.now().toISOString(), source: `${chain} public JSON-RPC (publicnode.com) eth_gasPrice + eth_feeHistory` };
  }
}

async function defaultRpc(url: string, body: unknown): Promise<any> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'User-Agent': 'Counterproof gas miner' }, body: JSON.stringify(body), signal: AbortSignal.timeout(12_000) });
  if (!r.ok) throw new Error(`RPC HTTP ${r.status}`);
  return r.json();
}
