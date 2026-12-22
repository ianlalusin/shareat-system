/**
 * Server-only helpers for `/salary-advances`. T-678. Every reader authorizes at the store it reads (the page filter is one layer, the domain is the other).
 * No rule lives here: the domain (`packages/domain/src/salary-advance`) judges every write and owns every refusal sentence.
 */
import { can, type Actor } from '@shareat/auth';
import { moneyAccountsRepo, storesRepo } from '@shareat/db';
import { accountAsSource, type MoneyAccountOption, type SourceOption } from '@shareat/domain/money-lines';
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
  balance: string;
}

export interface PayFromOptions {
  ownSources: SourceOption[];
  otherStoreSources: SourceOption[];
  storeNames: Record<string, string>;
  repayAccounts: PayFromAccount[];
}

function asAdvanceSource(
  a: Awaited<ReturnType<typeof moneyAccountsRepo.listMoneyAccounts>>[number],
  balances: ReadonlyMap<string, string>,
): SourceOption {
  const opt: MoneyAccountOption = {
    id: a.id,
    name: a.name,
    storeId: a.storeId,
    custodian: a.custodian,
    instrument: a.instrument,
    glAccountCode: a.glAccountCode,
    balance: balances.get(a.id) ?? '0.00',
    overdraftLimit: a.overdraftLimit,
    floatTarget: a.floatTarget,
  };
  return accountAsSource(opt);
}

const isEligible = (a: Awaited<ReturnType<typeof moneyAccountsRepo.listMoneyAccounts>>[number]) =>
  a.isActive && a.glAccountCode !== '1120' && a.custodian !== 'staff';

const isTillAccount = (a: Awaited<ReturnType<typeof moneyAccountsRepo.listMoneyAccounts>>[number]) =>
  a.custodian === 'cashier' && a.glAccountCode === '1110';

/**
 * Accounts a salary advance can be paid from, with live ledger balances (same pattern as `loadMoneyLines` for expenses):
 * - Anyone holding `record_salary_advance`: this store's cashier till (with balance).
 * - Manager rights (`approve_expense` here): ALL active non-1120 accounts at this store, PLUS active non-1120 accounts at every
 *   other store where the viewer also holds `transfer_funds` (so Head Office / bank accounts show up under "Another branch").
 */
export async function payFromAccounts(actor: Actor, storeId: string, isManager: boolean): Promise<PayFromOptions> {
  return withOrgPrincipal(actor.orgId, async (tx) => {
    const [ownRaw, ownBalances] = await Promise.all([
      moneyAccountsRepo.listMoneyAccounts(tx, actor.orgId, { storeId }),
      moneyAccountsRepo.balancesFor(tx, actor.orgId, storeId),
    ]);
    const ownEligible = ownRaw.filter(isEligible).filter((a) => isManager || isTillAccount(a));
    const ownSources = ownEligible.map((a) => asAdvanceSource(a, ownBalances));
    const repayAccounts: PayFromAccount[] = ownEligible.map((a) => ({
      id: a.id,
      name: a.name,
      isTill: isTillAccount(a),
      balance: ownBalances.get(a.id) ?? '0.00',
    }));

    const otherStoreSources: SourceOption[] = [];
    const storeNames: Record<string, string> = {};
    if (isManager) {
      const stores = await storesRepo.listForOrg(tx, actor.orgId);
      for (const st of stores) {
        if (st.id === storeId) continue;
        if (!(await can(tx, actor, 'transfer_funds', { storeId: st.id }))) continue;
        const [theirs, theirBalances] = await Promise.all([
          moneyAccountsRepo.listMoneyAccounts(tx, actor.orgId, { storeId: st.id }),
          moneyAccountsRepo.balancesFor(tx, actor.orgId, st.id),
        ]);
        const eligible = theirs.filter(isEligible);
        if (eligible.length > 0) storeNames[st.id] = st.name;
        otherStoreSources.push(...eligible.map((a) => asAdvanceSource(a, theirBalances)));
      }
    }

    return { ownSources, otherStoreSources, storeNames, repayAccounts };
  });
}
