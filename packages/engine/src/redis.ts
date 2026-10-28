// Shared state for app instances that run in parallel (Vercel), through Upstash's REST API: what Vercel's Redis
// integration provides. One command per HTTPS POST; no client library needed.

import type { FetchFn } from './gleif.ts';
import type { SpendStore } from './telegraph.ts';

export class RedisError extends Error {}

const TIMEOUT_MS = 5_000;

export class UpstashRedis {
  private readonly url: string;
  private readonly token: string;
  private readonly fetchFn: FetchFn;

  constructor(options: { url: string; token: string; fetchFn?: FetchFn }) {
    this.url = options.url.replace(/\/+$/, '');
    this.token = options.token;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  // The names Vercel's Upstash integration sets; null when Redis is not configured.
  static fromEnv(env: Record<string, string | undefined> = process.env): UpstashRedis | null {
    const url = env.KV_REST_API_URL ?? env.UPSTASH_REDIS_REST_URL;
    const token = env.KV_REST_API_TOKEN ?? env.UPSTASH_REDIS_REST_TOKEN;
    if (!url || !token) return null;
    if (!/^https:\/\//.test(url)) throw new RedisError('the Redis REST URL must start with https://');
    return new UpstashRedis({ url, token });
  }

  // Errors name the command, never the token or the arguments.
  async command<T>(args: (string | number)[]): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchFn(this.url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(args.map(String)),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new RedisError(`Redis unreachable: ${(error as Error).message}`);
    }
    const body = (await response.json().catch(() => null)) as { result?: T; error?: string } | null;
    if (!response.ok || !body || body.error !== undefined) throw new RedisError(`Redis ${String(args[0])} failed: ${body?.error ?? `HTTP ${response.status}`}`);
    return body.result as T;
  }
}

// Check and add in one step inside Redis, so concurrent reservations from different instances cannot both pass.
const RESERVE = `local total = tonumber(redis.call('GET', KEYS[1]) or '0')
if total + tonumber(ARGV[1]) > tonumber(ARGV[2]) then return 0 end
redis.call('INCRBY', KEYS[1], ARGV[1])
redis.call('EXPIRE', KEYS[1], ARGV[3])
return 1`;

// A day's total is kept a little longer than the day, for /api/status and for checking afterwards.
const KEEP_SECONDS = 3 * 24 * 60 * 60;

export class RedisSpendStore implements SpendStore {
  private readonly redis: UpstashRedis;
  private readonly prefix: string;

  constructor(redis: UpstashRedis, prefix = 'counterproof:spend:') {
    this.redis = redis;
    this.prefix = prefix;
  }

  async reserve(day: string, amount: number, cap: number): Promise<boolean> {
    return (await this.redis.command<number>(['EVAL', RESERVE, 1, `${this.prefix}${day}`, amount, cap, KEEP_SECONDS])) === 1;
  }

  async spent(day: string): Promise<number> {
    const value = await this.redis.command<string | null>(['GET', `${this.prefix}${day}`]);
    return value === null ? 0 : Number(value);
  }
}
