import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkPurchase, FileSpendStore, PaymentGuard, quoteFromChallenge, SpendLimiter, TelegraphClient, TelegraphError, type PaymentTerms, type Receipt, type SpendStore } from '../src/telegraph.ts';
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

// The terms the real challenge asks to sign, as the x402 library would hand them to the guard.
const TERMS: PaymentTerms = (() => {
  const option = JSON.parse(Buffer.from(CHALLENGE, 'base64').toString('utf8')).accepts[0];
  return { scheme: option.scheme, network: option.network, amount: option.amount, payTo: option.payTo, asset: option.asset };
})();

// A stand-in for the x402 signer: it asks the guard before "signing", like wallet.ts wires the real one.
function signer(guard: PaymentGuard, reply: () => Response, terms: () => PaymentTerms = () => TERMS) {
  return async () => {
    const reason = await guard.authorize(terms());
    if (reason) throw new Error(`payment aborted: ${reason}`);
    return reply();
  };
}

function client(options: { paying?: (() => Response)[]; limiter?: SpendLimiter; terms?: () => PaymentTerms; signal?: () => Response } = {}) {
  const paidCalls: string[] = [];
  const replies = options.paying ?? [paid];
  const limiter = options.limiter ?? new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 5_000_000 });
  const guard = new PaymentGuard(limiter);
  const sign = signer(guard, () => replies[Math.min(paidCalls.length - 1, replies.length - 1)]!(), options.terms);
  const instance = new TelegraphClient({
    limiter,
    guard,
    fetchFn: async (url) => (options.signal && String(url).includes('/engine/v1/signal/') ? options.signal() : challenge402()),
    payingFetch: async (url) => (paidCalls.push(url), sign()),
    sleep: async () => undefined,
  });
  return { instance, paidCalls, limiter };
}

test('the pack keeps the full answer the node recorded, not the shortened copy in the paid reply', async () => {
  const full = { name: 'X', matched: false, matches: [], confidence: 0.95, limits: ['Name similarity is not identity confirmation.'] };
  const record = { signal_hash: '0xsig', payload: { subnet_id: '731002', response: full } };
  const { instance } = client({ paying: [() => paid({ name: 'X', matched: false, matches: null })], signal: () => new Response(JSON.stringify(record)) });
  const purchase = await instance.ask('x');
  assert.deepEqual(purchase.result, full);
  const check = await checkPurchase(instance, purchase);
  assert.equal(check.sameAnswer, true);
});

test('without a node record yet, the paid reply\'s answer is kept', async () => {
  const { instance } = client({ signal: () => new Response('not found', { status: 404 }) });
  assert.deepEqual((await instance.ask('x')).result, { label: 'BLOCK' });
});

test('reads the price and pay-to address from a real 402 challenge', () => {
  assert.deepEqual(quoteFromChallenge(CHALLENGE), {
    amountUusdc: 10000, payTo: '0x5a2324aA18613FAD4e44bDF0d6c73Ec1f6D87ff8', network: 'eip155:84532', asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  });
  assert.equal(quoteFromChallenge(null), null);
  assert.equal(quoteFromChallenge('not base64 json'), null);
});

// The devnode's challenge since November 2026: exact payment on Ethereum Sepolia, and an escrow option that is ignored.
const ETHEREUM_CHALLENGE = Buffer.from(fixtureText('ask-402-ethereum-sepolia.json')).toString('base64');

test('reads the Ethereum Sepolia exact option and ignores the escrow one', () => {
  assert.deepEqual(quoteFromChallenge(ETHEREUM_CHALLENGE), {
    amountUusdc: 10000, payTo: '0x3624EB012B5E998BB57B6bE6C9Cfc9c4bc5eb99b', network: 'eip155:11155111', asset: '0xcc194e1a843B658526D0D5C431f670028582Ae17',
  });
});

test('a challenge for any token but the test USDC is never quoted', () => {
  const header = Buffer.from(JSON.stringify({ accepts: [{ scheme: 'exact', network: 'eip155:11155111', amount: '10000', payTo: '0x1', asset: '0x000000000000000000000000000000000000dEaD' }] })).toString('base64');
  assert.equal(quoteFromChallenge(header), null);
});

test('challenges on a mainnet are never quoted', () => {
  for (const network of ['eip155:1', 'eip155:8453']) {
    const header = Buffer.from(JSON.stringify({ accepts: [{ scheme: 'exact', network, amount: '10000', payTo: '0x1', asset: '0x2' }] })).toString('base64');
    assert.equal(quoteFromChallenge(header), null, network);
  }
});

test('the wallet signs the devnode\'s Ethereum Sepolia challenge for Telegraph\'s test USDC', async () => {
  const limiter = new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 100_000 });
  const guard = new PaymentGuard(limiter);
  guard.expect(quoteFromChallenge(ETHEREUM_CHALLENGE)!);
  const sent: Headers[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
    sent.push(headers);
    if (sent.length === 1) return new Response('{}', { status: 402, headers: { 'payment-required': ETHEREUM_CHALLENGE } });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    // Hardhat/Anvil's first public development key: well known, holds nothing of value. Nothing leaves this process.
    const wallet = payingFetchFromKey('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', guard);
    const response = await wallet.fetch('https://node.invalid/engine/v1/ask', { method: 'POST', body: '{}' });
    assert.equal(response.status, 200);
  } finally {
    globalThis.fetch = realFetch;
  }
  const signature = sent[1]?.get('payment-signature') ?? sent[1]?.get('x-payment');
  assert.ok(signature, 'the retry carries a signed payment');
  const payload = JSON.parse(Buffer.from(signature!, 'base64').toString('utf8'));
  assert.equal(payload.accepted.network, 'eip155:11155111');
  assert.equal(payload.accepted.asset, '0xcc194e1a843B658526D0D5C431f670028582Ae17');
  assert.equal(await limiter.spent(), 10_000);
});

test('a payment on the other test network than the quoted one is refused', async () => {
  const limiter = new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 100_000 });
  const guard = new PaymentGuard(limiter);
  const quote = quoteFromChallenge(ETHEREUM_CHALLENGE)!;
  guard.expect(quote);
  const terms = { scheme: 'exact', network: 'eip155:84532', amount: '10000', payTo: quote.payTo, asset: quote.asset } as PaymentTerms;
  assert.equal(await guard.authorize(terms), 'network differs from the quote');
  assert.equal(await limiter.spent(), 0);
  assert.equal(await guard.authorize({ ...terms, network: 'eip155:11155111' }), null);
  assert.equal(await limiter.spent(), 10_000);
});

test('a purchase returns the answer, cost, signal hash and decoded receipt, and counts against the budget', async () => {
  const limiter = new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 5_000_000 });
  const { instance } = client({ limiter });
  const purchase = await instance.askMiner('731002', 'GET', '/screen', { q: 'VTB Bank' });
  assert.equal(purchase.minerName, 'counterproof-sanctions-screener');
  assert.deepEqual(purchase.result, { label: 'BLOCK' });
  assert.equal(purchase.signalHash, '0xsig');
  assert.equal(purchase.receipt?.receipt_hash, '0xabc');
  assert.equal(await limiter.spent(), 10000);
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

test('the daily budget resets on a new UTC day', async () => {
  let now = new Date('2026-10-24T23:59:00Z');
  const limiter = new SpendLimiter({ perCallUusdc: 10_000, dailyUusdc: 10_000, now: () => now });
  await limiter.reserve(10_000);
  await assert.rejects(limiter.check(1), /daily cap/);
  await assert.rejects(limiter.reserve(1), /daily cap/);
  now = new Date('2026-10-25T00:01:00Z');
  await limiter.check(10_000);
  await limiter.reserve(10_000);
});

test('retries a bare 402 after signing, then gives up', async () => {
  const flaky = client({ paying: [challenge402, paid] });
  assert.equal((await flaky.instance.ask('x')).signalHash, '0xsig');
  assert.equal(flaky.paidCalls.length, 2);

  const broken = client({ paying: [challenge402] });
  await assert.rejects(broken.instance.ask('x'), (e: unknown) => e instanceof TelegraphError && e.code === 'PAYMENT_NOT_ACCEPTED');
  assert.equal(broken.paidCalls.length, 3);
});

test('a predicted failure (422) is returned to the caller, not resent, and its signed payment is still counted', async () => {
  const body = JSON.stringify({ error: 'request is predicted to fail', warnings: ['rate limit'], proceed_anyway: { field: 'acknowledge_warnings', value: true } });
  const limiter = new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 1_000_000 });
  const { instance, paidCalls } = client({ paying: [() => new Response(body, { status: 422 })], limiter });
  await assert.rejects(instance.askMiner('1', 'GET', '/x', {}), (e: unknown) => e instanceof TelegraphError && e.code === 'PREDICTED_TO_FAIL');
  assert.equal(paidCalls.length, 1);
  // The node charges nothing for a 422, but the authorisation was signed: the cap counts it, erring on the safe side.
  assert.equal(await limiter.spent(), 10_000);
});

test('pays one call at a time from the wallet', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const limiter = new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 1_000_000 });
  const guard = new PaymentGuard(limiter);
  const instance = new TelegraphClient({
    limiter,
    guard,
    fetchFn: async () => challenge402(),
    payingFetch: async () => {
      assert.equal(await guard.authorize(TERMS), null);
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
  const guard = new PaymentGuard(new SpendLimiter({ perCallUusdc: 1, dailyUusdc: 1 }));
  assert.throws(() => payingFetchFromKey(undefined, guard), /EVM_PRIVATE_KEY is not set/);
  assert.throws(() => payingFetchFromKey('0x1234', guard), /64 hex characters/);
  // Hardhat/Anvil's first public development key: well known, holds nothing of value.
  const wallet = payingFetchFromKey('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', guard);
  assert.equal(wallet.address, '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
  assert.equal(typeof wallet.fetch, 'function');
});

test('nothing is signed that differs from the quote: amount, payee or network', async () => {
  for (const changed of [{ amount: '20000' }, { payTo: '0x000000000000000000000000000000000000dEaD' }, { network: 'eip155:8453' }, { amount: 'NaN' }]) {
    const { instance, limiter } = client({ terms: () => ({ ...TERMS, ...changed }) });
    await assert.rejects(instance.ask('x'), (e: unknown) => e instanceof TelegraphError && e.code === 'PAYMENT_FAILED', JSON.stringify(changed));
    assert.equal(await limiter.spent(), 0, JSON.stringify(changed));
  }
});

test('every signed attempt counts, even when the paid call then fails', async () => {
  const { instance, limiter } = client({ paying: [challenge402, challenge402, () => new Response('upstream error', { status: 504 })] });
  await assert.rejects(instance.ask('x'));
  assert.equal(await limiter.spent(), 30_000, 'three signed attempts of 10 000');
});

test('retries stop at the daily cap, because each signature is checked again', async () => {
  const { instance, limiter } = client({ paying: [challenge402], limiter: new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 20_000 }) });
  await assert.rejects(instance.ask('x'), (e: unknown) => e instanceof TelegraphError && e.code === 'PAYMENT_FAILED' && /daily cap/.test(e.message));
  assert.equal(await limiter.spent(), 20_000, 'two attempts fit, the third is refused');
});

test('amounts must be whole, non-negative numbers', async () => {
  const limiter = new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 100_000 });
  for (const bad of [Number.NaN, -1, 1.5, Infinity]) {
    await assert.rejects(limiter.check(bad), /non-numeric or negative/);
    await assert.rejects(limiter.reserve(bad), /non-numeric or negative/);
  }
  assert.equal(await limiter.spent(), 0);
  const weird = Buffer.from(JSON.stringify({ accepts: [{ scheme: 'exact', network: 'eip155:84532', amount: 'lots', payTo: '0x1', asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e' }] })).toString('base64');
  assert.equal(quoteFromChallenge(weird), null);
});

test('the day’s spend survives a restart when a file is given', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-spend-'));
  try {
    const store = () => new FileSpendStore(join(dir, 'spend.json'));
    const now = () => new Date('2026-11-03T10:00:00Z');
    await new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 100_000, now, store: store() }).reserve(40_000);
    const restarted = new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 80_000, now, store: store() });
    assert.equal(await restarted.spent(), 40_000);
    await assert.rejects(restarted.check(50_000), /daily cap/, '40 000 already spent today survives the restart');
    await assert.rejects(restarted.reserve(50_000), /daily cap/);
    const nextDay = new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 100_000, now: () => new Date('2026-11-04T00:01:00Z'), store: store() });
    assert.equal(await nextDay.spent(), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a paying fetch without its guard is refused at construction', () => {
  assert.throws(() => new TelegraphClient({ limiter: new SpendLimiter({ perCallUusdc: 1, dailyUusdc: 1 }), payingFetch: async () => new Response('') }), /needs the PaymentGuard/);
});

test('the real x402 signer asks the guard: a matching quote is signed and counted, a changed amount is not signed', async () => {
  // Offline: a stand-in node answers with the real recorded challenge; the library signs locally with a public test key.
  const KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
  const run = async (challenge: string) => {
    const limiter = new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 1_000_000 });
    const guard = new PaymentGuard(limiter);
    const wallet = null;
    const seen: string[] = [];
    const node = async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
      seen.push(headers.get('payment-signature') ? 'signed' : 'unsigned');
      return headers.get('payment-signature') ? paid() : new Response('{}', { status: 402, headers: { 'payment-required': challenge } });
    };
    void wallet;
    // The wallet wraps the global fetch when it is built, so build it while the stand-in node is in place.
    const original = globalThis.fetch;
    globalThis.fetch = node as typeof fetch;
    try {
      const fresh = payingFetchFromKey(KEY, guard);
      guard.expect(quoteFromChallenge(CHALLENGE)!);
      const outcome = await fresh.fetch('https://node.test/engine/v1/ask', { method: 'POST', body: '{}' }).then((r) => r.status, (e: Error) => e.message);
      return { outcome, spent: await limiter.spent(), seen };
    } finally {
      globalThis.fetch = original;
      guard.clear();
    }
  };
  const ok = await run(CHALLENGE);
  assert.equal(ok.outcome, 200);
  assert.equal(ok.spent, 10_000);
  assert.deepEqual(ok.seen, ['unsigned', 'signed']);

  const raised = JSON.parse(Buffer.from(CHALLENGE, 'base64').toString('utf8'));
  raised.accepts[0].amount = '990000';
  const refused = await run(Buffer.from(JSON.stringify(raised)).toString('base64'));
  assert.notEqual(refused.outcome, 200);
  assert.equal(refused.spent, 0);
  assert.deepEqual(refused.seen, ['unsigned'], 'nothing signed was ever sent');
});

test('reservations made at the same moment never pass the daily cap together', async () => {
  const limiter = new SpendLimiter({ perCallUusdc: 10_000, dailyUusdc: 50_000 });
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => limiter.reserve(10_000)));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 5);
  assert.equal(await limiter.spent(), 50_000);
});

test('when the spending record cannot be reached, nothing is paid', async () => {
  const down: SpendStore = { reserve: async () => { throw new Error('connection refused'); }, spent: async () => { throw new Error('connection refused'); } };
  const limiter = new SpendLimiter({ perCallUusdc: 50_000, dailyUusdc: 1_000_000, store: down });
  await assert.rejects(limiter.check(10_000), (e: unknown) => e instanceof TelegraphError && e.code === 'SPEND_RECORD_UNAVAILABLE');
  const guard = new PaymentGuard(limiter);
  guard.expect(quoteFromChallenge(CHALLENGE)!);
  assert.match((await guard.authorize(TERMS)) ?? '', /could not be reached/);

  const { instance, paidCalls } = client({ limiter });
  await assert.rejects(instance.ask('x'), (e: unknown) => e instanceof TelegraphError && e.code === 'SPEND_RECORD_UNAVAILABLE');
  assert.equal(paidCalls.length, 0, 'refused before any paid request');
});
