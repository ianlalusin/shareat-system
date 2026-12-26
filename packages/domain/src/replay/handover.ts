/**
 * T-777 WO-30 - v1's transfers, as the `remittance` and `cash_transfer` kinds both read them. What a HANDOVER is lives here and nowhere else (ruling 2):
 * a posted transfer out of the cashier's drawer or a cashier account, into an office account, on a day that has a v1 sales report. `viaRemit` and `reason` decide nothing.
 */
import { masterLinksRepo, moneyAccountsRepo, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { refuse } from '../shared/refusal';
import type { TransferVerdict } from '../../../etl/src/replay/v1-transfer-fields';
import { accountLinkFor } from './sales-day';
import { dateTypeProblem } from './supplier-invoice';
import type { ReplayStore, V1Doc, V1Lister } from './types';

export const TRANSFER_DATE_FIELD = 'businessDate';
const DRAWER = 'cash__cashier';
const OFFICE_CASH: readonly string[] = ['cash__office', 'office'];

export async function listTransfers(lister: V1Lister, store: ReplayStore, from: string, to: string): Promise<V1Doc[]> {
  if (!lister.listByField) throw refuse('replay: the v1 reader cannot list documents by a field', 'The old ERP reader cannot list documents by a field, which transfers need.');
  const path = `stores/${store.v1StoreId}/transfers`;
  const problem = await dateTypeProblem(lister, path, TRANSFER_DATE_FIELD, 'transfer', 'transfers');
  if (problem) throw refuse(`replay: ${TRANSFER_DATE_FIELD} is not stored as text (${path})`, problem);
  return lister.listByField(path, TRANSFER_DATE_FIELD, from, to);
}

export interface HeldAccount {
  readonly id: string;
  readonly custodian: string;
  readonly instrument: string;
}
export type AccountResolver = (v1AccountId: string) => HeldAccount | undefined;

/** The store's v2 account a v1 account id is linked to. Retired accounts resolve too, so the domain says why it refuses them. */
export async function storeAccountResolver(tx: Tx, actor: Actor, store: ReplayStore): Promise<AccountResolver> {
  const links = await masterLinksRepo.linksFor(tx, actor.orgId, 'money_account');
  const accounts = await moneyAccountsRepo.listMoneyAccounts(tx, actor.orgId, { storeId: store.storeId, activeOnly: false });
  return (v1Id) => {
    const link = accountLinkFor(links, v1Id, store.v1StoreId);
    return link ? accounts.find((a) => a.id === link.v2Id) : undefined;
  };
}

/** True when the transfer left anything but the office safe, so it may be a handover. */
export const mayBeHandover = (v: TransferVerdict): boolean => !v.voided && !OFFICE_CASH.includes(v.sourceId);

export function isFromCashier(v: TransferVerdict, resolve: AccountResolver): boolean {
  return v.sourceId === DRAWER || resolve(v.sourceId)?.custodian === 'cashier';
}

export function isHandover(v: TransferVerdict, resolve: AccountResolver, hasSalesReport: boolean): boolean {
  return hasSalesReport && !v.voided && v.problem === null && isFromCashier(v, resolve) && resolve(v.targetId)?.custodian === 'office';
}

/** The account's kind, never its name or number. */
export function accountKind(v1AccountId: string): string {
  if (v1AccountId === DRAWER || v1AccountId === 'cashier') return 'cashier cash';
  return OFFICE_CASH.includes(v1AccountId) ? 'office cash' : 'online';
}

export const unlinkedAccount = (v1AccountId: string): string => `the ${accountKind(v1AccountId)} account of a v1 transfer is not linked to a v2 money account`;
