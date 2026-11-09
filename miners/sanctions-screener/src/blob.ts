// The screener's list files in a private Vercel Blob store, for deployments with no disk that outlives a request.
// Reads skip the CDN cache: the daily refresh overwrites the same paths, and a cached copy would be the old list.

import { get, put } from '@vercel/blob';
import type { ListFiles } from './sources.ts';

type Get = (path: string, signal: AbortSignal) => ReturnType<typeof get>;

// A read normally takes well under 2 s, but one in a while hangs for 20 s or more; a cold start waits on these reads
// before it can answer, so a slow one is abandoned and tried again.
const READ_TIMEOUT_MS = 4_000;
const READ_ATTEMPTS = 3;

export class BlobListFiles implements ListFiles {
  private readonly prefix: string;
  private readonly getBlob: Get;
  private readonly timeoutMs: number;
  private readonly attempts: number;

  constructor(prefix = 'lists/', { getBlob, timeoutMs = READ_TIMEOUT_MS, attempts = READ_ATTEMPTS }: { getBlob?: Get; timeoutMs?: number; attempts?: number } = {}) {
    this.prefix = prefix;
    this.getBlob = getBlob ?? ((path, abortSignal) => get(path, { access: 'private', useCache: false, abortSignal }));
    this.timeoutMs = timeoutMs;
    this.attempts = attempts;
  }

  // A read-write token, or the store id with Vercel's per-deployment OIDC token.
  static configured(env: Record<string, string | undefined> = process.env): boolean {
    return Boolean(env.BLOB_READ_WRITE_TOKEN || (env.BLOB_STORE_ID && env.VERCEL_OIDC_TOKEN));
  }

  async read(path: string): Promise<Buffer | null> {
    for (let attempt = 1; ; attempt++) {
      const signal = AbortSignal.timeout(this.timeoutMs);
      try {
        const result = await this.getBlob(`${this.prefix}${path}`, signal);
        if (!result) return null;
        if (result.statusCode !== 200) throw new Error(`blob ${path}: unexpected status ${result.statusCode}`);
        return Buffer.from(await new Response(result.stream).arrayBuffer());
      } catch (error) {
        if (!signal.aborted || attempt >= this.attempts) throw error;
        console.error(`blob ${path}: no answer in ${this.timeoutMs} ms, retrying`);
      }
    }
  }

  async write(path: string, data: Buffer | string): Promise<void> {
    await put(`${this.prefix}${path}`, data, {
      access: 'private',
      allowOverwrite: true,
      addRandomSuffix: false,
      contentType: 'application/octet-stream',
      cacheControlMaxAge: 60,
    });
  }
}
