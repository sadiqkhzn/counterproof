import type { IdentifierType } from './types.ts';

export type DetectedInput =
  | { kind: 'identifier'; type: IdentifierType; value: string; label: string }
  | { kind: 'name'; value: string };

const EVM = /^0x[0-9a-fA-F]{40}$/;
const BTC = /^(bc1[02-9ac-hj-np-z]{11,71}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/;
const TRON = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;
const IMO = /^(?:IMO\s*)?(\d{7})$/i;

export function detectInput(raw: string): DetectedInput {
  const value = raw.trim();
  if (EVM.test(value)) return { kind: 'identifier', type: 'CRYPTO', value: value.toLowerCase(), label: 'EVM address' };
  if (TRON.test(value)) return { kind: 'identifier', type: 'CRYPTO', value, label: 'TRON address' };
  if (BTC.test(value)) return { kind: 'identifier', type: 'CRYPTO', value, label: 'Bitcoin address' };
  const imo = IMO.exec(value);
  if (imo) return { kind: 'identifier', type: 'IMO', value: imo[1]!, label: 'IMO number' };
  return { kind: 'name', value };
}
