import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SECURITY_HEADERS } from '../src/api.ts';

// On Vercel the page's files are served by Vercel, not by our server, so vercel.json has to send the same headers.
test('vercel.json sends the same security headers as the server, on every path', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as {
    framework: string;
    headers: { source: string; headers: { key: string; value: string }[] }[];
  };
  assert.equal(config.framework, 'node');
  const everyPath = config.headers.find((h) => h.source === '/(.*)');
  assert.ok(everyPath, 'a rule for every path');
  assert.deepEqual(Object.fromEntries(everyPath.headers.map((h) => [h.key, h.value])), SECURITY_HEADERS);
});
