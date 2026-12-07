/**
 * Server-only helpers for `/salary-advances`. T-678. Every reader authorizes at the store it reads (the page filter is one layer, the domain is the other).
 * No rule lives here: the domain (`packages/domain/src/salary-advance`) judges every write and owns every refusal sentence.
 */
import { can, type Actor } from '@shareat/auth';
import { moneyAccountsRepo } from '@shareat/db';
import { staffStoresFor, withOrgPrincipal } from '../staff/lib';

export { peso } from '../../lib/format';
export { withOrgPrincipal };

export interface AdvanceStore {
  id: string;
  name: string;
  code: string;
  /** may pay an advance here */
  canRecord: boolean;
  /** manager rights here: the office accounts, the list, voids, cash repayments, going past a limit */
  isManager: boolean;
  /** may set the store's limits */
  canPolicy: boolean;
}

/** The stores where the actor may do anything on this screen, with what they may do at each. */
export async function advanceStoresFor(actor: Actor): Promise<AdvanceStore[]> {
  const stores = await staffStoresFor(actor, ['record_salary_advance', 'approve_expense', 'manage_store_settings']);
  return withOrgPrincipal(actor.orgId, async (tx) =>
    Promise.all(
      stores.map(async (s) => ({
        id: s.id,
        name: s.name,
        code: s.code,
        canRecord: await can(tx, actor, 'record_salary_advance', { storeId: s.id }),
        isManager: await can(tx, actor, 'approve_expense', { storeId: s.id }),
        canPolicy: await can(tx, actor, 'manage_store_settings', { storeId: s.id }),
      })),
    ),
  );
}

export interface PayFromAccount {
  id: string;
  name: string;
  isTill: boolean;
}

/** The accounts the cash can come from: the cashier till for anyone who may record; the others only with manager rights. Never the staff float or a retired account. */
export async function payFromAccounts(actor: Actor, storeId: string, isManager: boolean): Promise<PayFromAccount[]> {
  return withOrgPrincipal(actor.orgId, async (tx) => {
    const all = await moneyAccountsRepo.listMoneyAccounts(tx, actor.orgId, { storeId });
    return all
      .filter((a) => a.isActive && a.glAccountCode !== '1120')
      .map((a) => ({ id: a.id, name: a.name, isTill: a.custodian === 'cashier' && a.glAccountCode === '1110' }))
      .filter((a) => isManager || a.isTill);
  });
}
