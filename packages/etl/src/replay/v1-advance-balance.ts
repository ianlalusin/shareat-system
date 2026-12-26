/** T-777 S7 - what v1 says each staff member owes on a day: every live record up to it, advances and charges plus, repayments minus. PURE. */
import { moneyFromLegacyFloat, toCentavos } from '@shareat/core/money';
import { classifyAdvance } from './v1-advance-fields';

export interface V1StaffBalance {
  readonly name: string;
  readonly centavos: bigint;
}

export function v1AdvanceBalances(docs: readonly { readonly data: Readonly<Record<string, unknown>> }[], on: string): Map<string, V1StaffBalance> {
  const out = new Map<string, V1StaffBalance>();
  for (const { data } of docs) {
    const verdict = classifyAdvance(data);
    const day = data['dayKey'];
    const staff = data['staffId'];
    const amount = data['totalAmount'];
    if (verdict.voided || typeof day !== 'string' || day.localeCompare(on) > 0 || typeof staff !== 'string' || typeof amount !== 'number' || !Number.isFinite(amount)) continue;
    const sign = verdict.txType === 'repayment' ? -1n : verdict.txType === 'salary_advance' || verdict.txType === 'charge' ? 1n : 0n;
    const before = out.get(staff);
    const name = typeof data['staffName'] === 'string' && data['staffName'].trim() !== '' ? data['staffName'].trim() : (before?.name ?? staff);
    out.set(staff, { name, centavos: (before?.centavos ?? 0n) + sign * toCentavos(moneyFromLegacyFloat(amount).value) });
  }
  return out;
}
