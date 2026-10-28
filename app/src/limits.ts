// Per-minute request limits shared by every running instance: in Redis when it is configured (Vercel runs several),
// otherwise in this process. If Redis cannot be reached, this instance's own limiter decides: limits loosen until
// it is back, but the service keeps working (paid calls are capped separately, and that cap fails closed).

import { createHash } from 'node:crypto';
import type { UpstashRedis } from '../../packages/engine/src/redis.ts';
import { RateLimiter } from './api.ts';

export type Limit = { allow(client: string): Promise<boolean> };

export function localLimit(perMinute: number): Limit {
  const limiter = new RateLimiter(perMinute);
  return { allow: async (client) => limiter.allow(client) };
}

// One counter per client per minute, created with an expiry in the same step.
const COUNT = `local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return n`;

export class RedisLimit implements Limit {
  private readonly redis: Pick<UpstashRedis, 'command'>;
  private readonly name: string;
  private readonly perMinute: number;
  private readonly fallback: RateLimiter;
  private readonly now: () => number;
  private warned = false;

  constructor(redis: Pick<UpstashRedis, 'command'>, name: string, perMinute: number, now: () => number = Date.now) {
    this.redis = redis;
    this.name = name;
    this.perMinute = perMinute;
    this.fallback = new RateLimiter(perMinute);
    this.now = now;
  }

  async allow(client: string): Promise<boolean> {
    const minute = Math.floor(this.now() / 60_000);
    // Addresses are not stored: only a short hash of them, for two minutes.
    const who = createHash('sha256').update(client).digest('hex').slice(0, 16);
    try {
      const count = await this.redis.command<number>(['EVAL', COUNT, 1, `counterproof:rate:${this.name}:${minute}:${who}`, 120]);
      this.warned = false;
      return count <= this.perMinute;
    } catch (error) {
      if (!this.warned) console.error(`Rate limit ${this.name}: Redis unavailable, using this instance's limit`, (error as Error).message);
      this.warned = true;
      return this.fallback.allow(client, this.now());
    }
  }
}
