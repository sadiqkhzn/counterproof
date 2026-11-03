// One counterparty check, end to end: screen the input, add ownership (companies) or wallet exposure (EVM addresses),
// and seal everything into an audit pack. A part that cannot run is recorded as not checked, never silently dropped.

import type { BlockscoutClient } from './exposure.ts';
import { walletExposure, type ExposureFinding } from './exposure.ts';
import type { GleifClient } from './gleif.ts';
import { legalForm } from './names.ts';
import { ownershipChain, resolveCompany, screenOwnership, type OwnershipFinding } from './ownership.ts';
import { buildPack, type Pack, type PackCoverage } from './pack.ts';
import type { ScreenQuery, ScreenerClient } from './screener.ts';
import type { Purchase, TelegraphClient } from './telegraph.ts';

// Our own sanctions miner's id on Telegraph (miners/sanctions-screener/telegraph.yaml).
const OWN_MINER_ID = '731002';
const OWN_MINER_PURPOSE = 'second opinion from our own miner, not independent';

export type CheckDeps = {
  screener: Pick<ScreenerClient, 'screen'>;
  gleif?: Pick<GleifClient, 'record' | 'search' | 'fuzzyNames' | 'parent'>;
  explorer?: Pick<BlockscoutClient, 'transfers'>;
  // When set, an independent second opinion is bought from the Telegraph network and sealed into the pack.
  telegraph?: Pick<TelegraphClient, 'ask'>;
};

export type CheckInput = { input: string; type?: ScreenQuery['type']; dob?: string; nationality?: string };

export type CheckOutcome = {
  pack: Pack;
  // what ran, what was skipped and why: shown to the user next to the verdict
  coverage: PackCoverage[];
  // the company GLEIF matched, so the user can see which entity's ownership was followed
  company: { lei: string; legalName: string; ambiguous: boolean } | null;
};

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const LEI = /^[A-Za-z0-9]{18}\d{2}$/;

// Notes go into the sealed pack and the page. Library and node errors can run to many lines of request detail,
// so only the first line is kept, cut to a readable length.
const NOTE_REASON_MAX = 200;

export function briefly(error: unknown): string {
  const line = String((error as Error)?.message ?? error).split('\n').find((l) => l.trim()) ?? 'unknown error';
  return line.length > NOTE_REASON_MAX ? `${line.slice(0, NOTE_REASON_MAX - 1).trimEnd()}…` : line.trim();
}

export async function runCheck(deps: CheckDeps, request: CheckInput, now: Date = new Date()): Promise<CheckOutcome> {
  const input = request.input.trim();
  const coverage: CheckOutcome['coverage'] = [];
  const screening = await deps.screener.screen({ q: input, type: request.type, dob: request.dob, nationality: request.nationality });
  // Say exactly which list versions answered: a list can be unavailable (on a match) or only an older copy (stale).
  const listed = screening.lists.map((l) => `${l.regime} published ${l.published_at?.slice(0, 10) ?? 'unknown'}${l.stale ? ' (older copy: the latest could not be downloaded)' : ''}`);
  const missing = (Object.entries(screening.regimes) as [string, string][]).filter(([, state]) => state === 'unavailable').map(([regime]) => regime);
  coverage.push({
    part: 'sanctions',
    status: 'checked',
    note: `${listed.join('; ')}${missing.length ? `; not checked: the ${missing.join(', ')} list${missing.length > 1 ? 's were' : ' was'} unavailable` : ''}`,
  });

  const isWallet = EVM_ADDRESS.test(input);
  // Only a name or an LEI can be looked up in the company register; an IMO number or a crypto address cannot,
  // even when the caller says it is an entity.
  const resolvable = screening.input.detected_as === 'name' || screening.input.detected_as === 'LEI';
  // With no type chosen (the page's default), a name that ends in a legal form ("... LIMITED", "... PJSC") is a company:
  // its owners must be followed, or an unlisted subsidiary of a sanctioned parent comes back CLEAR.
  const looksLikeCompany = !request.type && legalForm(input) !== null;
  const isCompany = !isWallet && resolvable && (request.type === 'entity' || looksLikeCompany || LEI.test(input) || screening.input.detected_as === 'LEI');

  let ownership: OwnershipFinding | null = null;
  let company: CheckOutcome['company'] = null;
  if (!isCompany || !deps.gleif) {
    coverage.push({ part: 'ownership', status: 'not applicable', note: isCompany ? 'no company registry configured' : 'only companies have an ownership chain' });
  } else {
    try {
      const resolved = await resolveCompany(deps.gleif, input);
      if (!resolved.chosen) {
        coverage.push({ part: 'ownership', status: 'failed', note: 'no company in the GLEIF register matches this name closely enough; give its LEI to follow its owners' });
      } else {
        company = { lei: resolved.chosen.lei, legalName: resolved.chosen.legalName, ambiguous: resolved.ambiguous };
        ownership = await screenOwnership(deps.screener, await ownershipChain(deps.gleif, resolved.chosen));
        coverage.push({ part: 'ownership', status: 'checked', note: `GLEIF parents of ${resolved.chosen.legalName} (${resolved.chosen.lei})${resolved.ambiguous ? '; other registered companies have a similar name' : ''}` });
      }
    } catch (error) {
      coverage.push({ part: 'ownership', status: 'failed', note: `ownership not checked: ${briefly(error)}` });
    }
  }

  let exposure: ExposureFinding | null = null;
  if (!isWallet || !deps.explorer) {
    coverage.push({ part: 'exposure', status: 'not applicable', note: isWallet ? 'no block explorer configured' : 'only EVM wallets have on-chain counterparties' });
  } else {
    try {
      exposure = await walletExposure(deps.explorer, deps.screener, input);
      coverage.push({ part: 'exposure', status: 'checked', note: `${exposure.coverage.screened} counterparties from ${exposure.coverage.transfers} Ethereum transfers` });
    } catch (error) {
      coverage.push({ part: 'exposure', status: 'failed', note: `exposure not checked: ${briefly(error)}` });
    }
  }

  const purchases: (Purchase & { purpose: string })[] = [];
  if (!deps.telegraph) {
    coverage.push({ part: 'second opinion', status: 'not applicable', note: 'no Telegraph wallet configured' });
  } else {
    try {
      // Routed by intent: the node picks the best-ranked sanctions miner, and it may pick ours. That cannot be excluded
      // from the request, so such an answer is kept but labelled: it comes from the same lists, so it is not independent.
      const extra = [request.dob && `born ${request.dob}`, request.nationality && `nationality ${request.nationality}`].filter(Boolean).join(', ');
      const purchase = await deps.telegraph.ask(`Screen "${input}"${extra ? ` (${extra})` : ''} against the OFAC SDN, UN, EU and UK sanctions lists and report any matches with confidence.`);
      const ours = purchase.minerId === OWN_MINER_ID;
      purchases.push({ ...purchase, purpose: ours ? OWN_MINER_PURPOSE : 'independent second opinion' });
      coverage.push({ part: 'second opinion', status: 'checked', note: `bought from Telegraph miner ${purchase.minerName || purchase.minerId} for $${purchase.costUsd.toFixed(2)} (signal ${purchase.signalHash?.slice(0, 12) ?? 'none'}…)${ours ? '; this is our own miner, so it is not independent' : ''}` });
    } catch (error) {
      coverage.push({ part: 'second opinion', status: 'failed', note: `second opinion not bought: ${briefly(error)}` });
    }
  }

  const pack = buildPack({ subject: { input, type: request.type ?? null }, screening, ownership, exposure, coverage, purchases, now });
  return { pack, coverage, company };
}
