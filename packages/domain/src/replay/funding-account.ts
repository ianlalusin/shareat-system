/** Which v2 money account a v1 payment used: a linked account, else the store's single till, office safe or staff float for cash. */
import { masterLinksRepo, moneyAccountsRepo, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { accountLinkFor } from './sales-day';
import type { Refused, ReplayStore } from './types';

export async function v1FundingAccount(
  tx: Tx,
  actor: Actor,
  store: ReplayStore,
  input: { readonly v1Account: string | null; readonly method: string | null; readonly fromFloat?: boolean; readonly direction?: 'left from' | 'went into' },
): Promise<{ readonly moneyAccountId: string } | Refused> {
  const { v1Account, method } = input;
  const linked = v1Account && v1Account !== 'office' ? accountLinkFor(await masterLinksRepo.linksFor(tx, actor.orgId, 'money_account'), v1Account, store.v1StoreId) : undefined;
  if (linked) return { moneyAccountId: linked.v2Id };
  if (v1Account && v1Account !== 'office') return { refused: `money account not linked: v1 account ${v1Account} has no v2 money account` };
  // Only a cash payment may fall back to the till / office safe: online, bank, e-wallet, check or an unknown label needs its own linked account.
  if (!method) return { refused: 'the v1 payment has no method and no account' };
  if (method.toLowerCase() !== 'cash') return { refused: `payment method ${method} has no linked v2 account` };
  const custodian = input.fromFloat ? 'staff' : v1Account === 'office' ? 'office' : 'cashier';
  const accounts = (await moneyAccountsRepo.listMoneyAccounts(tx, actor.orgId, { storeId: store.storeId })).filter((x) => x.instrument === 'cash' && x.custodian === custodian);
  if (accounts.length !== 1) return { refused: `money account not linked: ${store.name} has ${accounts.length} ${custodian} cash accounts in v2, so the replay cannot tell which one the money ${input.direction ?? 'left from'}` };
  return { moneyAccountId: accounts[0]!.id };
}
