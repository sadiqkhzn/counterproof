import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SECURITY_HEADERS } from '../src/api.ts';

// On Vercel the page's files are served by Vercel, not by our server, so vercel.json has to send the same headers.
test('vercel.json sends the same security headers as the server, on every path', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as {
    framework: string;
    installCommand: string;
    headers: { source: string; headers: { key: string; value: string }[] }[];
  };
  assert.equal(config.framework, 'node');
  const everyPath = config.headers.find((h) => h.source === '/(.*)');
  assert.ok(everyPath, 'a rule for every path');
  assert.deepEqual(Object.fromEntries(everyPath.headers.map((h) => [h.key, h.value])), SECURITY_HEADERS);
});

// Vercel installs only the Root Directory's packages; the engine's (viem, @x402/*) would be missing and the payment
// code would not load.
test('the Vercel install also installs the engine package, from its lockfile', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as { installCommand: string };
  assert.match(config.installCommand, /npm ci --prefix \.\.\/packages\/engine/);
});

test('the watchlist re-screen runs daily, after the screener’s 06:00 list refresh', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as { crons: { path: string; schedule: string }[] };
  assert.deepEqual(config.crons, [{ path: '/cron/rescreen', schedule: '30 6 * * *' }]);
});
