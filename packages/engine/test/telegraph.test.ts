import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkPurchase, quoteFromChallenge, SpendLimiter, TelegraphClient, TelegraphError, type Receipt } from '../src/telegraph.ts';
import { payingFetchFromKey } from '../src/wallet.ts';

// Recorded from devnode.telegraphprotocol.com on 24 Oct 2026: an unpaid POST /engine/v1/ask and a signal lookup.
const fixtureText = (name: string) => readFileSync(new URL(`./fixtures/telegraph/${name}`, import.meta.url), 'utf8');
const CHALLENGE = fixtureText('ask-402-headers.txt').split(/\r?\n/).find((l) => /^payment-required:/i.test(l))!.split(': ')[1]!.trim();
const SIGNAL = JSON.parse(fixtureText('signal.json'));

const receipt: Receipt = {
  receipt_hash: '0xabc', rail: 'x402', payer: '0xme', miner: '731002', intent: 'SANCTIONS_SCREENING_MATCH', amount_uusdc: '10000',
  epoch_id: 314, settlement: 'onchain', chain: 'eip155:84532', tx_hash: '0xtx', timestamp: 1789466181,
};
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
const challenge402 = () => new Response('{"error":"payment required"}', { status: 402, headers: { 'payment-required': CHALLENGE } });
const paid = (result: unknown = { label: 'BLOCK' }) =>
  new Response(JSON.stringify({ miner_id: '731002', miner_name: 'counterproof-sanctions-screener', result, cost_usd: 0.01, duration_ms: 12, intent: 'SANCTIONS_SCREENING_MATCH', signal_hash: '0xsig' }), {
    status: 200, headers: { 'x-telegraph-receipt': b64(receipt) },
  });

function client(options: { paying?: (() => Response)[]; limiter?: SpendLimiter } = {}) {
  const paidCalls: string[] = [];
  const replies = options.paying ?? [paid];
  const instance = new TelegraphClient({
    limiter: options.limiter ?? new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 5_000_000 }),
    fetchFn: async () => challenge402(),
    payingFetch: async (url) => (paidCalls.push(url), replies[Math.min(paidCalls.length - 1, replies.length - 1)]!()),
    sleep: async () => undefined,
  });
  return { instance, paidCalls };
}

test('reads the price and pay-to address from a real 402 challenge', () => {
  assert.deepEqual(quoteFromChallenge(CHALLENGE), {
    amountUusdc: 10000, payTo: '0x5a2324aA18613FAD4e44bDF0d6c73Ec1f6D87ff8', network: 'eip155:84532', asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  });
  assert.equal(quoteFromChallenge(null), null);
  assert.equal(quoteFromChallenge('not base64 json'), null);
});

test('a purchase returns the answer, cost, signal hash and decoded receipt, and counts against the budget', async () => {
  const limiter = new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 5_000_000 });
  const { instance } = client({ limiter });
  const purchase = await instance.askMiner('731002', 'GET', '/screen', { q: 'VTB Bank' });
  assert.equal(purchase.minerName, 'counterproof-sanctions-screener');
  assert.deepEqual(purchase.result, { label: 'BLOCK' });
  assert.equal(purchase.signalHash, '0xsig');
  assert.equal(purchase.receipt?.receipt_hash, '0xabc');
  assert.equal(limiter.spent, 10000);
});

test('refuses to pay above the per-call or daily cap, before signing anything', async () => {
  const tight = client({ limiter: new SpendLimiter({ perCallUusdc: 5_000, dailyUusdc: 1_000_000 }) });
  await assert.rejects(tight.instance.ask('x'), (e: unknown) => e instanceof TelegraphError && e.code === 'OVER_PER_CALL_CAP');
  assert.equal(tight.paidCalls.length, 0);

  const daily = client({ limiter: new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 15_000 }) });
  await daily.instance.ask('first');
  await assert.rejects(daily.instance.ask('second'), (e: unknown) => e instanceof TelegraphError && e.code === 'OVER_DAILY_CAP');
  assert.equal(daily.paidCalls.length, 1);
});

test('the daily budget resets on a new UTC day', () => {
  let now = new Date('2026-10-24T23:59:00Z');
  const limiter = new SpendLimiter({ perCallUusdc: 10_000, dailyUusdc: 10_000, now: () => now });
  limiter.record(10_000);
  assert.throws(() => limiter.check(1), /daily cap/);
  now = new Date('2026-10-25T00:01:00Z');
  assert.doesNotThrow(() => limiter.check(10_000));
});

test('retries a bare 402 after signing, then gives up', async () => {
  const flaky = client({ paying: [challenge402, paid] });
  assert.equal((await flaky.instance.ask('x')).signalHash, '0xsig');
  assert.equal(flaky.paidCalls.length, 2);

  const broken = client({ paying: [challenge402] });
  await assert.rejects(broken.instance.ask('x'), (e: unknown) => e instanceof TelegraphError && e.code === 'PAYMENT_NOT_ACCEPTED');
  assert.equal(broken.paidCalls.length, 3);
});

test('a predicted failure (422) is returned to the caller, not resent, and costs nothing', async () => {
  const body = JSON.stringify({ error: 'request is predicted to fail', warnings: ['rate limit'], proceed_anyway: { field: 'acknowledge_warnings', value: true } });
  const limiter = new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 1_000_000 });
  const { instance, paidCalls } = client({ paying: [() => new Response(body, { status: 422 })], limiter });
  await assert.rejects(instance.askMiner('1', 'GET', '/x', {}), (e: unknown) => e instanceof TelegraphError && e.code === 'PREDICTED_TO_FAIL');
  assert.equal(paidCalls.length, 1);
  assert.equal(limiter.spent, 0);
});

test('pays one call at a time from the wallet', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const instance = new TelegraphClient({
    limiter: new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 1_000_000 }),
    fetchFn: async () => challenge402(),
    payingFetch: async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return paid();
    },
  });
  await Promise.all([instance.ask('a'), instance.ask('b'), instance.ask('c')]);
  assert.equal(maxInFlight, 1);
});

test('without a wallet, nothing is bought', async () => {
  const instance = new TelegraphClient({ limiter: new SpendLimiter({ perCallUusdc: 1, dailyUusdc: 1 }), fetchFn: async () => challenge402() });
  await assert.rejects(instance.ask('x'), (e: unknown) => e instanceof TelegraphError && e.code === 'NO_WALLET');
});

test('checks a purchase against the public signal record', async () => {
  const lookup = { signal: async (hash: string) => (hash === SIGNAL.signal_hash ? SIGNAL : null) };
  const ok = await checkPurchase(lookup, { signalHash: SIGNAL.signal_hash, result: SIGNAL.payload.response, minerId: SIGNAL.payload.subnet_id });
  assert.deepEqual([ok.published, ok.nodeVerified, ok.sameAnswer, ok.sameMiner], [true, true, true, true]);

  const tampered = await checkPurchase(lookup, { signalHash: SIGNAL.signal_hash, result: { answer: 'something else' }, minerId: '1' });
  assert.deepEqual([tampered.sameAnswer, tampered.sameMiner], [false, false]);

  const unknown = await checkPurchase(lookup, { signalHash: '0xnope', result: {}, minerId: '1' });
  assert.equal(unknown.published, false);
});

test('the wallet key is validated and only its address is exposed', () => {
  assert.throws(() => payingFetchFromKey(undefined), /EVM_PRIVATE_KEY is not set/);
  assert.throws(() => payingFetchFromKey('0x1234'), /64 hex characters/);
  // Hardhat/Anvil's first public development key: well known, holds nothing of value.
  const wallet = payingFetchFromKey('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
  assert.equal(wallet.address, '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
  assert.equal(typeof wallet.fetch, 'function');
});
