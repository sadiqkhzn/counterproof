// Settings come from the environment. The wallet key is optional: without it the app screens, follows owners and
// checks wallets, but buys nothing from Telegraph.

export type Config = {
  port: number;
  screenerUrl: string;
  telegraphNode: string;
  walletKey: string | undefined;
  perCallUusdc: number;
  dailyUusdc: number;
  checksPerMinute: number;
  watchlistFile: string;
  rescreenMinutes: number;
  spendFile: string;
  checksPerMinuteTotal: number;
  verifiesPerMinute: number;
  clientIpHeader: string | null;
};

function number(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a non-negative number`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: number(env.PORT, 3000, 'PORT'),
    screenerUrl: env.SCREENER_URL ?? 'http://localhost:8080',
    telegraphNode: env.TELEGRAPH_NODE_URL ?? 'https://devnode.telegraphprotocol.com',
    walletKey: env.EVM_PRIVATE_KEY || undefined,
    // Test USDC in micro-units: $0.05 per call, $5 per day.
    perCallUusdc: number(env.MAX_PER_CALL_UUSDC, 50_000, 'MAX_PER_CALL_UUSDC'),
    dailyUusdc: number(env.MAX_PER_DAY_UUSDC, 5_000_000, 'MAX_PER_DAY_UUSDC'),
    checksPerMinute: number(env.CHECKS_PER_MINUTE, 20, 'CHECKS_PER_MINUTE'),
    watchlistFile: env.WATCHLIST_FILE ?? 'data/watchlist.json',
    rescreenMinutes: number(env.RESCREEN_MINUTES, 15, 'RESCREEN_MINUTES'),
    spendFile: env.SPEND_FILE ?? 'data/spend.json',
    // A ceiling across all clients, whatever addresses they use: each check can buy from Telegraph.
    checksPerMinuteTotal: number(env.CHECKS_PER_MINUTE_TOTAL, 60, 'CHECKS_PER_MINUTE_TOTAL'),
    verifiesPerMinute: number(env.VERIFIES_PER_MINUTE, 30, 'VERIFIES_PER_MINUTE'),
    // Set only behind a proxy that always sets this header; otherwise it could be forged. On Vercel every request
    // comes through its proxy, which sets x-vercel-forwarded-for and does not pass on a value sent by the client.
    clientIpHeader: env.CLIENT_IP_HEADER || (env.VERCEL === '1' ? 'x-vercel-forwarded-for' : null),
  };
}
