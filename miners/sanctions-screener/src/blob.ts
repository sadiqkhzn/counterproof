// The screener's list files in a private Vercel Blob store, for deployments with no disk that outlives a request.
// Reads skip the CDN cache: the daily refresh overwrites the same paths, and a cached copy would be the old list.

import { get, put } from '@vercel/blob';
import type { ListFiles } from './sources.ts';

export class BlobListFiles implements ListFiles {
  private readonly prefix: string;

  constructor(prefix = 'lists/') {
    this.prefix = prefix;
  }

  // A read-write token, or the store id with Vercel's per-deployment OIDC token.
  static configured(env: Record<string, string | undefined> = process.env): boolean {
    return Boolean(env.BLOB_READ_WRITE_TOKEN || (env.BLOB_STORE_ID && env.VERCEL_OIDC_TOKEN));
  }

  async read(path: string): Promise<Buffer | null> {
    const result = await get(`${this.prefix}${path}`, { access: 'private', useCache: false });
    if (!result) return null;
    if (result.statusCode !== 200) throw new Error(`blob ${path}: unexpected status ${result.statusCode}`);
    return Buffer.from(await new Response(result.stream).arrayBuffer());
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
