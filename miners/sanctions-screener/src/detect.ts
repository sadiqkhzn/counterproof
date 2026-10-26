import type { IdentifierType } from './types.ts';

export type DetectedInput =
  | { kind: 'identifier'; type: IdentifierType; value: string; label: string }
  | { kind: 'name'; value: string };

const EVM = /^0[xX][0-9a-fA-F]{40}$/;
const BTC = /^(bc1[02-9ac-hj-np-z]{11,71}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/;
const BECH32_UPPER = /^BC1[02-9AC-HJ-NP-Z]{11,71}$/;
const TRON = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;
// Separators people type after a prefix: "IMO 9562233", "IMO: 9562233", "IMO-9562233", "LEI: …".
const IMO = /^(?:IMO[\s:#.-]*)?(\d{7})$/i;
const LEI = /^(?:LEI[\s:#.-]*)?([A-Z0-9]{18}\d{2})$/i;

// ISO 17442 LEIs carry ISO 7064 MOD 97-10 check digits: letters become 10-35 and the number mod 97 must be 1.
export function isValidLei(value: string): boolean {
  let remainder = 0;
  for (const ch of value.toUpperCase()) {
    const digits = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of digits) remainder = (remainder * 10 + Number(d)) % 97;
  }
  return remainder === 1;
}

export function detectInput(raw: string): DetectedInput {
  const value = raw.trim();
  if (EVM.test(value)) return { kind: 'identifier', type: 'CRYPTO', value: value.toLowerCase(), label: 'EVM address' };
  if (BECH32_UPPER.test(value)) return { kind: 'identifier', type: 'CRYPTO', value: value.toLowerCase(), label: 'Bitcoin address' };
  if (TRON.test(value)) return { kind: 'identifier', type: 'CRYPTO', value, label: 'TRON address' };
  if (BTC.test(value)) return { kind: 'identifier', type: 'CRYPTO', value, label: 'Bitcoin address' };
  const lei = LEI.exec(value);
  if (lei && isValidLei(lei[1]!)) return { kind: 'identifier', type: 'LEI', value: lei[1]!.toUpperCase(), label: 'LEI' };
  const imo = IMO.exec(value);
  if (imo) return { kind: 'identifier', type: 'IMO', value: imo[1]!, label: 'IMO number' };
  return { kind: 'name', value };
}

// Any single token this long could be a wallet address on a chain without its own pattern above (Monero, Litecoin,
// Zcash, Solana, XRP...). The screener looks such tokens up among the lists' published addresses before name matching.
export const ADDRESS_LIKE = /^[A-Za-z0-9]{24,120}$/;
