/**
 * Live balances for the outflow "Pay from" pickers.
 *
 * ⭐ One `balancesFor` call per store (never a `balanceOf` per account), looked up by account id.
 * ⛔ A staff float (GL 1120, or custodian 'staff') has NO balance shown: `balancesFor` returns the
 * sum of every open float at the store for it, which belongs to nobody and is not spendable.
 */
import { moneyAccountsRepo } from '@shareat/db';

type Tx = Parameters<typeof moneyAccountsRepo.balancesFor>[0];

export interface BalanceSubject {
  id: string;
  storeId: string;
  glAccountCode: string;
  custodian?: string | null;
}

export function isStaffFloat(a: { glAccountCode: string; custodian?: string | null }): boolean {
  return a.glAccountCode === '1120' || a.custodian === 'staff';
}

/** Attach `balance` (string, or null for a staff float) to each account — one query per distinct store. */
export async function withBalances<T extends BalanceSubject>(
  tx: Tx,
  orgId: string,
  accounts: readonly T[],
): Promise<(T & { balance: string | null })[]> {
  const storeIds = [...new Set(accounts.map((a) => a.storeId))];
  const maps = new Map<string, Map<string, string>>();
  for (const storeId of storeIds) maps.set(storeId, await moneyAccountsRepo.balancesFor(tx, orgId, storeId));
  return accounts.map((a) => ({
    ...a,
    balance: isStaffFloat(a) ? null : (maps.get(a.storeId)?.get(a.id) ?? '0.00'),
  }));
}
