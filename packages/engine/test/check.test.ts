import { test } from 'node:test';
import assert from 'node:assert/strict';
import { briefly, runCheck, type CheckDeps } from '../src/check.ts';
import { ExposureError } from '../src/exposure.ts';
import { GleifError, type LeiRecord, type ParentLink } from '../src/gleif.ts';
import { TelegraphError } from '../src/telegraph.ts';
import type { ScreenQuery, ScreenResult } from '../src/screener.ts';
import type { Transfer } from '../src/exposure.ts';

const NOW = new Date('2026-10-24T12:00:00Z');
const rec = (lei: string, legalName: string): LeiRecord => ({ lei, legalName, otherNames: [], jurisdiction: null, country: null, category: 'GENERAL', entityStatus: 'ACTIVE', registrationStatus: 'ISSUED' });

function screener(blocked: string[] = [], detectedAs = 'name') {
  return {
    screen: async (q: ScreenQuery): Promise<ScreenResult> => {
      const label = blocked.includes(q.q) ? 'BLOCK' : 'CLEAR';
      return {
        input: { value: q.q, detected_as: detectedAs }, label, is_match: label === 'BLOCK', confidence: 1, summary: `${label}: ${q.q}`,
        regimes: { US: label === 'BLOCK' ? 'match' : 'clear', UN: 'clear', EU: 'clear', UK: 'clear' }, candidates: [], near_misses: [], screened_at: '',
        lists: [{ regime: 'US', published_at: '2026-10-21T00:00:00Z', fetched_at: '', sha256: 'aa', entries: 1, stale: false }],
      };
    },
  };
}

const gleif = (links: Record<string, ParentLink>) => ({
  search: async () => [rec('SUB00000000000000001', 'Alpha Shipping Limited')],
  fuzzyNames: async () => [],
  record: async () => null,
  parent: async (lei: string, level: 'direct' | 'ultimate') => (level === 'direct' ? links[lei] : undefined) ?? { kind: 'exception' as const, reason: 'NO_KNOWN_PERSON' },
});

test('a company gets sanctions and ownership; a sanctioned parent decides the verdict', async () => {
  const deps = {
    screener: screener(['Bad Holding PJSC']),
    gleif: gleif({ SUB00000000000000001: { kind: 'parent', record: rec('PAR00000000000000002', 'Bad Holding PJSC') } }),
  };
  const outcome = await runCheck(deps, { input: 'Alpha Shipping Limited', type: 'entity' }, NOW);
  assert.equal(outcome.pack.verdict.label, 'REVIEW');
  assert.equal(outcome.company?.legalName, 'Alpha Shipping Limited');
  assert.deepEqual(outcome.coverage.map((c) => [c.part, c.status]), [['sanctions', 'checked'], ['ownership', 'checked'], ['exposure', 'not applicable'], ['second opinion', 'not applicable']]);
});

test('with no type given, a name ending in a legal form is followed up its ownership chain', async () => {
  const deps = {
    screener: screener(['Bad Holding PJSC']),
    gleif: gleif({ SUB00000000000000001: { kind: 'parent', record: rec('PAR00000000000000002', 'Bad Holding PJSC') } }),
  };
  const outcome = await runCheck(deps, { input: 'Alpha Shipping Limited' }, NOW);
  assert.equal(outcome.pack.verdict.label, 'REVIEW');
  assert.equal(outcome.coverage.find((c) => c.part === 'ownership')?.status, 'checked');
  // A bare name could be a person; without a legal form or a chosen type it is not looked up in the company register.
  const bare = await runCheck(deps, { input: 'Alpha Shipping' }, NOW);
  assert.equal(bare.coverage.find((c) => c.part === 'ownership')?.status, 'not applicable');
});

test('a person gets sanctions only', async () => {
  const outcome = await runCheck({ screener: screener(), gleif: gleif({}) }, { input: 'Germain Katanga', type: 'individual' }, NOW);
  assert.deepEqual(outcome.coverage.map((c) => c.status), ['checked', 'not applicable', 'not applicable', 'not applicable']);
  assert.equal(outcome.pack.ownership, null);
});

test('a wallet gets sanctions and exposure', async () => {
  const me = '0x1111111111111111111111111111111111111111';
  const bad = '0x2222222222222222222222222222222222222222';
  const transfers: Transfer[] = [{ hash: '0x1', timestamp: '2026-10-01', from: me, to: bad, asset: 'ETH', value: '1' }];
  const outcome = await runCheck({ screener: screener([bad], 'EVM address'), explorer: { transfers: async () => transfers } }, { input: me }, NOW);
  assert.equal(outcome.pack.verdict.label, 'REVIEW');
  assert.equal(outcome.coverage.find((c) => c.part === 'exposure')?.status, 'checked');
});

test('a registry outage is recorded as not checked, and the screening still completes', async () => {
  const down = { search: async () => { throw new Error('GLEIF unreachable'); }, fuzzyNames: async () => [], record: async () => null, parent: async () => ({ kind: 'unreported' as const }) };
  const outcome = await runCheck({ screener: screener(), gleif: down }, { input: 'Alpha Shipping Limited', type: 'entity' }, NOW);
  const own = outcome.coverage.find((c) => c.part === 'ownership')!;
  assert.equal(own.status, 'failed');
  assert.equal(own.note, 'ownership not checked: the owners could not be screened');
  assert.equal(outcome.pack.verdict.label, 'REVIEW', 'owners that could not be checked must not read as clear');
  assert.equal(outcome.pack.verdict.reasons[0], "Incomplete check: the company's owners could not be checked, so this cannot be called clear.");
  assert.equal(outcome.pack.verdict.reasons.at(-1), 'Not checked (ownership): ownership not checked: the owners could not be screened');
  assert.deepEqual(outcome.pack.coverage, outcome.coverage, 'coverage is sealed into the pack');
});

test('a company the register cannot find is also not called clear', async () => {
  const empty = { search: async () => [], fuzzyNames: async () => [], record: async () => null, parent: async () => ({ kind: 'unreported' as const }) };
  const outcome = await runCheck({ screener: screener(), gleif: empty }, { input: 'Alpha Shipping Limited', type: 'entity' }, NOW);
  assert.equal(outcome.coverage.find((c) => c.part === 'ownership')!.status, 'failed');
  assert.equal(outcome.pack.verdict.label, 'REVIEW');
});

test('a wallet whose transfers cannot be read is not called clear', async () => {
  const down = { transfers: async () => { throw new Error('explorer unreachable'); } } as unknown as CheckDeps['explorer'];
  const outcome = await runCheck({ screener: screener(), explorer: down }, { input: '0x000000000000000000000000000000000000dEaD' }, NOW);
  assert.equal(outcome.coverage.find((c) => c.part === 'exposure')!.status, 'failed');
  assert.equal(outcome.pack.verdict.label, 'REVIEW');
  assert.equal(outcome.pack.verdict.reasons[0], "Incomplete check: the wallet's counterparties could not be checked, so this cannot be called clear.");
});

test('failures are explained in plain language, and the technical reason only goes to the log', async () => {
  const cases: [Error, string][] = [
    [new TelegraphError('PAYMENT_NOT_ACCEPTED', 'payment was not accepted after retries'), 'Telegraph did not accept the payment'],
    [new TelegraphError('PAYMENT_FAILED', 'payment not completed: Failed to create payment payload: spendControls'), 'the payment could not be completed'],
    [new TelegraphError('PAYMENT_FAILED', 'payment aborted: quoted 10000 uUSDC would pass the daily cap of 5000000'), "today's spending limit for second opinions has been reached"],
    [new TelegraphError('NO_TEST_NETWORK_OPTION', 'the challenge from /engine/v1/ask offers no exact test-USDC payment'), 'Telegraph asked for a kind of payment this app does not make'],
    [new TelegraphError('HTTP_502', 'Telegraph answered HTTP 502'), "the miner failed after payment; Telegraph credits that payment back to this app's wallet"],
    [new Error('socket hang up'), 'Telegraph could not be reached or did not answer'],
  ];
  for (const [error, plain] of cases) {
    const logged: string[] = [];
    const outcome = await runCheck({ screener: screener(), telegraph: { askIntent: async () => { throw error; } }, onSecondOpinionFailed: (r) => logged.push(r) }, { input: 'Ivan Petrov', type: 'individual' }, NOW);
    const note = outcome.coverage.find((c) => c.part === 'second opinion')!.note;
    assert.equal(note, `second opinion not checked: ${plain}`);
    assert.deepEqual(logged, [error.message]);
    assert.ok(!JSON.stringify(outcome.pack).includes(error.message), 'the technical reason is not sealed into the pack');
  }
});

test('an unreachable register or explorer is named plainly', async () => {
  const register = { search: async () => { throw new GleifError('GLEIF /lei-records?filter=Alpha: HTTP 500'); }, fuzzyNames: async () => [], record: async () => null, parent: async () => ({ kind: 'unreported' as const }) };
  const company = await runCheck({ screener: screener(), gleif: register }, { input: 'Alpha Shipping Limited', type: 'entity' }, NOW);
  assert.equal(company.coverage.find((c) => c.part === 'ownership')!.note, 'ownership not checked: the company register did not answer');
  const explorer = { transfers: async () => { throw new ExposureError('explorer unreachable: fetch failed'); } } as unknown as CheckDeps['explorer'];
  const wallet = await runCheck({ screener: screener(), explorer }, { input: '0x000000000000000000000000000000000000dEaD' }, NOW);
  assert.equal(wallet.coverage.find((c) => c.part === 'exposure')!.note, 'exposure not checked: the block explorer did not answer');
});

test('a failed second opinion alone leaves a clear result clear', async () => {
  const telegraph = { askIntent: async () => { throw new Error('payment was not accepted'); } };
  const outcome = await runCheck({ screener: screener(), telegraph }, { input: 'Ivan Petrov', type: 'individual' }, NOW);
  assert.equal(outcome.pack.verdict.label, 'CLEAR');
  assert.match(outcome.pack.verdict.reasons.at(-1)!, /^Not checked \(second opinion\)/);
});

test('when Telegraph routes the second opinion to our own miner, the pack says it is not independent', async () => {
  const purchase = { minerId: '731002', minerName: 'Counterproof Sanctions Screener', intent: null, endpoint: null, reasoning: null, result: { label: 'CLEAR' }, costUsd: 0.01, durationMs: 5, signalHash: '0xsig', receipt: null };
  const outcome = await runCheck({ screener: screener(), telegraph: { askIntent: async () => purchase } }, { input: 'Ivan Petrov' }, NOW);
  assert.equal(outcome.pack.purchases[0]!.purpose, 'second opinion from our own miner, not independent');
  assert.match(outcome.coverage.find((c) => c.part === 'second opinion')!.note, /our own miner, so it is not independent/);
});

test('with a wallet, a second opinion is bought from Telegraph and sealed with its receipt', async () => {
  const asked: string[] = [];
  const telegraph = {
    askIntent: async (intent: string, params: Record<string, unknown>) => {
      asked.push(JSON.stringify({ intent, params }));
      return { minerId: '4000', minerName: 'second-miner', intent: 'SANCTIONS_SCREENING_MATCH', endpoint: '/screen', reasoning: null, result: { matches: [] }, costUsd: 0.01, durationMs: 300, signalHash: '0xsig', receipt: null };
    },
  };
  const outcome = await runCheck({ screener: screener(), telegraph }, { input: 'Ivan Petrov', type: 'individual', dob: '1974', nationality: 'Cyprus' }, NOW);
  assert.equal(asked[0], JSON.stringify({ intent: 'SANCTIONS_SCREENING_MATCH_GENERAL', params: { name: 'Ivan Petrov' } }), 'asked by its intent, which takes only the name');
  assert.deepEqual(outcome.pack.purchases.map((p) => [p.purpose, p.miner_name, p.signal_hash]), [['independent second opinion', 'second-miner', '0xsig']]);
  assert.match(outcome.coverage.at(-1)!.note, /bought from Telegraph miner second-miner for \$0\.01/);
});

test('a refused purchase (budget, no funds) is recorded and the check still completes', async () => {
  const telegraph = { askIntent: async () => { throw new Error('quoted 10000 uUSDC would pass the daily cap'); } };
  const outcome = await runCheck({ screener: screener(), telegraph }, { input: 'x', type: 'individual' }, NOW);
  assert.equal(outcome.coverage.at(-1)!.status, 'failed');
  assert.equal(outcome.pack.purchases.length, 0);
});

test('an IMO number or crypto address is never looked up as a company, even when typed as one', async () => {
  let looked = false;
  const watching = { ...gleif({}), search: async () => ((looked = true), []) };
  const imo = await runCheck({ screener: screener([], 'IMO number'), gleif: watching }, { input: 'IMO 9562233', type: 'entity' }, NOW);
  assert.equal(imo.coverage.find((c) => c.part === 'ownership')?.status, 'not applicable');
  const btc = await runCheck({ screener: screener([], 'Bitcoin address'), gleif: watching }, { input: '1986rYHckYbJpGQJy6ornuMyD2N5MTqwDt', type: 'entity' }, NOW);
  assert.equal(btc.coverage.find((c) => c.part === 'ownership')?.status, 'not applicable');
  assert.equal(looked, false);
  assert.ok(!imo.pack.verdict.reasons.some((r) => r.startsWith('Not checked')), 'no false "not everything could be checked" warning');
});

test('the sanctions coverage note names stale and unavailable lists', async () => {
  const partial = {
    screen: async (q: ScreenQuery): Promise<ScreenResult> => ({
      ...(await screener(['x']).screen(q)),
      regimes: { US: 'match', UN: 'clear', EU: 'clear', UK: 'unavailable' },
      lists: [
        { regime: 'US', published_at: '2026-10-21T00:00:00Z', fetched_at: '', sha256: 'a', entries: 1, stale: false },
        { regime: 'UN', published_at: '2026-10-24T00:00:00Z', fetched_at: '', sha256: 'b', entries: 1, stale: true },
        { regime: 'EU', published_at: '2026-10-23', fetched_at: '', sha256: 'c', entries: 1, stale: false },
      ],
    }),
  };
  const outcome = await runCheck({ screener: partial }, { input: 'x', type: 'individual' }, NOW);
  assert.equal(
    outcome.coverage[0]!.note,
    'US published 2026-10-21; UN published 2026-10-24 (older copy: the latest could not be downloaded); EU published 2026-10-23; not checked: the UK list was unavailable',
  );
});

test('a failure reason in a coverage note is its first line, cut to a readable length', () => {
  assert.equal(briefly(new Error('\npayment not completed: nonce too low\n\nRequest Arguments:\n  from: 0xabc')), 'payment not completed: nonce too low');
  const long = briefly(new Error('x'.repeat(500)));
  assert.equal(long.length, 200);
  assert.ok(long.endsWith('…'));
  assert.equal(briefly('plain text'), 'plain text');
  assert.equal(briefly(new Error('')), 'unknown error');
});
