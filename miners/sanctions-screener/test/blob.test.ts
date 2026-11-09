import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { del, list } from '@vercel/blob';
import { BlobListFiles } from '../src/blob.ts';

test('Blob storage is used only with credentials', () => {
  assert.equal(BlobListFiles.configured({}), false);
  assert.equal(BlobListFiles.configured({ BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_x' }), true);
  assert.equal(BlobListFiles.configured({ BLOB_STORE_ID: 'store_x' }), false, 'a store id alone cannot authenticate');
  assert.equal(BlobListFiles.configured({ BLOB_STORE_ID: 'store_x', VERCEL_OIDC_TOKEN: 'oidc' }), true);
});

// Runs only against a real store (BLOB_LIVE_TEST=1 with BLOB_READ_WRITE_TOKEN), in a throwaway folder it deletes.
const live = process.env.BLOB_LIVE_TEST === '1' && BlobListFiles.configured();
test('live Blob: write, read back, missing file, and an overwrite is read back at once', { skip: live ? false : 'set BLOB_LIVE_TEST=1 with BLOB_READ_WRITE_TOKEN' }, async () => {
  const prefix = `test/${randomUUID()}/`;
  const files = new BlobListFiles(prefix);
  try {
    assert.equal(await files.read('UN/meta.json'), null);
    await files.write('UN/meta.json', '{"sha256":"first"}');
    assert.equal((await files.read('UN/meta.json'))?.toString(), '{"sha256":"first"}');
    await files.write('UN/meta.json', '{"sha256":"second"}');
    assert.equal((await files.read('UN/meta.json'))?.toString(), '{"sha256":"second"}', 'not a cached older copy');
    const binary = Buffer.from([0x1f, 0x8b, 0x00, 0xff]);
    await files.write('UN/entries.json.gz', binary);
    assert.deepEqual(await files.read('UN/entries.json.gz'), binary);
  } finally {
    const { blobs } = await list({ prefix });
    if (blobs.length) await del(blobs.map((b) => b.url));
  }
});

const found = (body: string) => ({ statusCode: 200, stream: new Response(body).body! }) as unknown as Awaited<ReturnType<typeof import('@vercel/blob').get>>;
// AbortSignal.timeout does not keep a process alive; the running server does, and this interval stands in for it.
const hang = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    const alive = setInterval(() => {}, 1_000);
    signal.addEventListener('abort', () => {
      clearInterval(alive);
      reject(signal.reason);
    });
  });

test('a read that hangs is abandoned and tried again', async () => {
  let calls = 0;
  const files = new BlobListFiles('lists/', { timeoutMs: 20, getBlob: async (path, signal) => (++calls === 1 ? hang(signal) : found(path)) });
  assert.equal((await files.read('UN/meta.json'))?.toString(), 'lists/UN/meta.json');
  assert.equal(calls, 2);
});

test('a read that keeps hanging fails after the last attempt, and other errors are not retried', async () => {
  let calls = 0;
  const hanging = new BlobListFiles('lists/', { timeoutMs: 10, attempts: 3, getBlob: async (_path, signal) => (calls++, hang(signal)) });
  await assert.rejects(hanging.read('UN/meta.json'));
  assert.equal(calls, 3);
  let failures = 0;
  const broken = new BlobListFiles('lists/', { getBlob: async () => (failures++, Promise.reject(new Error('forbidden'))) });
  await assert.rejects(broken.read('UN/meta.json'), /forbidden/);
  assert.equal(failures, 1);
});
