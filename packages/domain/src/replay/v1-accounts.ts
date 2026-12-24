/**
 * T-777 S0 - copy a store's money accounts from v1 and write the `money_account` links the replay looks up.
 * v1 is only read. A full account number never leaves this file: callers, the activity log and v2's rows get the last 4 digits.
 */
import { authorize, type Actor } from '@shareat/auth';
import { advisoryLocksRepo, auditLogRepo, masterLinksRepo, moneyAccountsRepo, posV1Repo, storesRepo, type Custodian, type MoneyInstrument, type Tx } from '@shareat/db';
import { createMoneyAccount } from '../money-accounts';
import { V1ErpUnavailableError, type V1ErpDoc } from '../pos/v1-erp-feed';
import { refuse } from '../shared/refusal';
import { accountLinkFor } from './sales-day';
import type { V1Lister } from './types';

export const NEW_ACCOUNT = 'new';

interface V1Account {
  /** `cash__cashier`, `cash__office` or `online__<id>`, as v1's transfers name it. */
  readonly key: string;
  /** Every id shape a v1 record may name this account by. */
  readonly ids: readonly string[];
  readonly name: string;
  readonly holder: string | null;
  readonly custodian: 'cashier' | 'office';
  readonly instrument: MoneyInstrument;
  readonly digits: string;
  readonly isActive: boolean;
}

export interface V1AccountRow {
  readonly key: string;
  readonly name: string;
  readonly holder: string | null;
  readonly custodian: 'cashier' | 'office';
  readonly instrument: MoneyInstrument;
  readonly last4: string | null;
  readonly isActive: boolean;
  /** The v2 account this v1 account is already linked to; it cannot be changed. */
  readonly linkedTo: string | null;
  /** A v2 account id, or `NEW_ACCOUNT`. */
  readonly suggested: string;
}

export interface V1AccountChoiceTarget {
  readonly id: string;
  readonly name: string;
  readonly instrument: MoneyInstrument;
  readonly custodian: Custodian;
  readonly isActive: boolean;
}

export interface V1AccountsProposal {
  readonly rows: readonly V1AccountRow[];
  readonly targets: readonly V1AccountChoiceTarget[];
}

const LONG_NUMBER = /\d(?:[ -]?\d){5,}/g;
const digitsOf = (s: string) => s.replace(/\D/g, '');
const masked = (s: string) => s.replace(LONG_NUMBER, (m) => `…${digitsOf(m).slice(-4)}`);
const textOf = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const idOf = (d: V1ErpDoc) => d.path.slice(d.path.lastIndexOf('/') + 1);
const holderWord = (c: Custodian) => (c === 'cashier' ? 'cashier' : c === 'office' ? 'office' : 'staff');

function cashAccount(custodian: 'cashier' | 'office', doc: V1ErpDoc | undefined): V1Account {
  return {
    key: `cash__${custodian}`,
    ids: [`cash__${custodian}`, custodian],
    name: masked(textOf(doc?.data['label'])) || (custodian === 'cashier' ? 'Cashier Cash' : 'Office Cash'),
    holder: null,
    custodian,
    instrument: 'cash',
    digits: '',
    isActive: true,
  };
}

function onlineAccount(doc: V1ErpDoc): V1Account {
  const id = idOf(doc);
  const d = doc.data;
  const holder = textOf(d['accountName']);
  return {
    key: `online__${id}`,
    ids: [`online__${id}`, id],
    name: masked(textOf(d['accountLabel']) || textOf(d['providerName']) || holder) || 'Online account',
    holder: holder ? masked(holder) : null,
    // v1 reads an account with no owner as the cashier's.
    custodian: d['owner'] === 'office' ? 'office' : 'cashier',
    instrument: d['accountCategory'] === 'bank' ? 'bank' : 'ewallet',
    digits: digitsOf(textOf(d['accountNumber'])),
    isActive: d['isActive'] !== false,
  };
}

async function readV1(lister: V1Lister | null, v1StoreId: string): Promise<V1Account[]> {
  if (!lister) throw refuse('v1 accounts: no v1 ERP key', 'v1 is not set up on this server, so its accounts cannot be read.');
  const all = (name: string) => lister.list(`stores/${v1StoreId}/${name}`, '!', '');
  try {
    const cash = await all('cashAccounts');
    const online = await all('paymentAccounts');
    const cashDoc = (c: string) => cash.find((d) => idOf(d) === `cash_${c}`);
    return [cashAccount('cashier', cashDoc('cashier')), cashAccount('office', cashDoc('office')), ...online.map(onlineAccount).sort((a, b) => a.key.localeCompare(b.key))];
  } catch (e) {
    if (e instanceof V1ErpUnavailableError) throw refuse(e.message, `v1 could not be read: ${e.userMessage}.`);
    throw e;
  }
}

async function requireLinkedStore(tx: Tx, actor: Actor, storeId: string): Promise<{ storeName: string; v1StoreId: string }> {
  await authorize(tx, actor, 'manage_chart_of_accounts', {});
  const store = await storesRepo.getById(tx, actor.orgId, storeId);
  if (!store) throw refuse(`v1 accounts: no store ${storeId}`, 'That store does not exist.');
  const link = (await posV1Repo.listLiveLinks(tx, actor.orgId)).find((l) => l.storeId === storeId);
  if (!link?.v1ErpStoreId) throw refuse(`v1 accounts: store ${storeId} has no v1 ERP store id`, `${store.name} is not linked to a v1 store, so it has no v1 accounts to copy.`);
  return { storeName: store.name, v1StoreId: link.v1ErpStoreId };
}

type Account = Awaited<ReturnType<typeof moneyAccountsRepo.listMoneyAccounts>>[number];

async function loadState(tx: Tx, actor: Actor, storeId: string) {
  const accounts = await moneyAccountsRepo.listMoneyAccounts(tx, actor.orgId, { storeId, activeOnly: false });
  const links = await masterLinksRepo.linksFor(tx, actor.orgId, 'money_account');
  return { accounts, links };
}

type Links = Awaited<ReturnType<typeof loadState>>['links'];

/** The v2 accounts of this store that any id shape of the v1 account already resolves to. */
function linkedOf(v1: V1Account, v1StoreId: string, links: Links, accounts: readonly Account[]): string[] {
  const found = v1.ids.flatMap((id) => {
    const link = accountLinkFor(links, id, v1StoreId);
    // An org-level link to another store's account is overridden by the store link the save writes.
    if (!link || (link.v1StoreId === '' && !accounts.some((a) => a.id === link.v2Id))) return [];
    return [link.v2Id];
  });
  return [...new Set(found)];
}

function sameNumber(v1: V1Account, a: Account): boolean {
  if (v1.digits.length < 4) return false;
  const text = `${a.name}\n${a.notes ?? ''}`;
  if (v1.digits.length >= 6 && [...text.matchAll(LONG_NUMBER)].some((m) => digitsOf(m[0]) === v1.digits)) return true;
  return a.instrument === v1.instrument && text.includes(`number ending ${v1.digits.slice(-4)}`);
}

export async function proposeV1Accounts(tx: Tx, actor: Actor, input: { readonly storeId: string }, lister: V1Lister | null): Promise<V1AccountsProposal> {
  const { v1StoreId } = await requireLinkedStore(tx, actor, input.storeId);
  const v1Accounts = await readV1(lister, v1StoreId);
  const { accounts, links } = await loadState(tx, actor, input.storeId);
  const linked = new Map(v1Accounts.map((v) => [v.key, linkedOf(v, v1StoreId, links, accounts)[0] ?? null]));
  const taken = new Set([...linked.values()].filter((v): v is string => v !== null));
  const open = accounts.filter((a) => a.isActive);
  const rows = v1Accounts.map((v): V1AccountRow => {
    const linkedTo = linked.get(v.key) ?? null;
    let match: Account | undefined;
    if (!linkedTo) {
      const free = open.filter((a) => !taken.has(a.id));
      if (v.instrument === 'cash') {
        const cash = free.filter((a) => a.instrument === 'cash' && a.custodian === v.custodian);
        match = cash.find((a) => a.isFoundation) ?? cash[0];
      } else {
        const same = free.filter((a) => a.instrument !== 'cash' && sameNumber(v, a));
        match = same.length === 1 ? same[0] : undefined;
      }
      if (match) taken.add(match.id);
    }
    return {
      key: v.key,
      name: v.name,
      holder: v.holder,
      custodian: v.custodian,
      instrument: v.instrument,
      last4: v.digits ? v.digits.slice(-4) : null,
      isActive: v.isActive,
      linkedTo,
      suggested: linkedTo ?? match?.id ?? NEW_ACCOUNT,
    };
  });
  return { rows, targets: accounts.map((a) => ({ id: a.id, name: a.name, instrument: a.instrument as MoneyInstrument, custodian: a.custodian as Custodian, isActive: a.isActive })) };
}

function freeName(v1: V1Account, used: Set<string>): string {
  const base = v1.name.slice(0, 110);
  const tries = [base, ...(v1.digits ? [`${base} ${v1.digits.slice(-4)}`] : [])];
  let name = tries.find((n) => !used.has(n));
  for (let i = 2; !name; i++) if (!used.has(`${base} ${i}`)) name = `${base} ${i}`;
  used.add(name);
  return name;
}

/** Saves the choices a person confirmed. Only v1 accounts named in `choices` are written; an existing v2 account is never changed. */
export async function copyV1Accounts(
  tx: Tx,
  actor: Actor,
  input: { readonly storeId: string; readonly choices: readonly { readonly key: string; readonly to: string }[] },
  lister: V1Lister | null,
): Promise<{ created: number; linked: number }> {
  const { storeName, v1StoreId } = await requireLinkedStore(tx, actor, input.storeId);
  await advisoryLocksRepo.lockStoreV1AccountCopy(tx, input.storeId);
  const v1Accounts = await readV1(lister, v1StoreId);
  const { accounts, links } = await loadState(tx, actor, input.storeId);
  const nameOfTarget = (id: string) => accounts.find((a) => a.id === id)?.name ?? 'another account';

  const chosen = new Map<string, string>();
  for (const c of input.choices) {
    if (chosen.has(c.key)) throw refuse(`v1 accounts: ${c.key} chosen twice`, 'One v1 account was chosen twice. Reload the page and try again.');
    if (!v1Accounts.some((v) => v.key === c.key)) throw refuse(`v1 accounts: unknown v1 account ${c.key}`, 'v1 no longer has one of those accounts. Reload the page and try again.');
    chosen.set(c.key, c.to);
  }

  const takenBy = new Map<string, string>();
  const claim = (accountId: string, v1: V1Account) => {
    const other = takenBy.get(accountId);
    if (other) throw refuse(`v1 accounts: ${other} and ${v1.name} share ${accountId}`, `${other} and ${v1.name} cannot share one v2 account (${nameOfTarget(accountId)}). Choose a different account for one of them.`);
    takenBy.set(accountId, v1.name);
  };

  const plan: { v1: V1Account; to: string }[] = [];
  for (const v1 of v1Accounts) {
    const linked = linkedOf(v1, v1StoreId, links, accounts);
    const to = chosen.get(v1.key);
    for (const id of linked) claim(id, v1);
    if (to === undefined) continue;
    if (linked.length > 1) throw refuse(`v1 accounts: ${v1.key} has two links`, `${v1.name} is linked to two different v2 accounts. Ask for the links to be checked.`);
    if (linked.length === 1) {
      if (to !== linked[0]) throw refuse(`v1 accounts: ${v1.key} already linked`, `${v1.name} is already linked to ${nameOfTarget(linked[0]!)}, and a link cannot be changed.`);
    } else if (to === NEW_ACCOUNT) {
      const cash = v1.instrument === 'cash' ? accounts.find((a) => a.isActive && a.instrument === 'cash' && a.custodian === v1.custodian) : undefined;
      if (cash) throw refuse(`v1 accounts: ${v1.key} new cash account`, `${storeName} already has a ${holderWord(v1.custodian)} cash account (${cash.name}). Choose it.`);
    } else {
      const target = accounts.find((a) => a.id === to);
      if (!target) throw refuse(`v1 accounts: ${to} is not an account of ${input.storeId}`, 'That account belongs to another store or no longer exists. Reload the page and try again.');
      if (!target.isActive) throw refuse(`v1 accounts: ${to} is retired`, `${target.name} is retired. Choose another account.`);
      if (v1.instrument === 'cash' ? target.instrument !== 'cash' || target.custodian !== v1.custodian : target.instrument === 'cash') {
        const need = v1.instrument === 'cash' ? `the ${holderWord(v1.custodian)} cash account` : 'an e-wallet or bank account, not cash';
        throw refuse(`v1 accounts: ${v1.key} cannot be ${to}`, `${v1.name} needs ${need}.`);
      }
      claim(target.id, v1);
    }
    plan.push({ v1, to });
  }

  const used = new Set(accounts.map((a) => a.name));
  let created = 0;
  let linkedCount = 0;
  for (const { v1, to } of plan) {
    let accountId = to;
    let name = nameOfTarget(to);
    if (to === NEW_ACCOUNT) {
      name = freeName(v1, used);
      const made = await createMoneyAccount(tx, actor, {
        storeId: input.storeId,
        name,
        instrument: v1.instrument,
        custodian: v1.custodian,
        notes: v1.digits ? `v1 number ending ${v1.digits.slice(-4)}` : null,
      });
      accountId = made.id;
      created += 1;
    }
    const missing = v1.ids.filter((id) => accountLinkFor(links, id, v1StoreId)?.v2Id !== accountId);
    if (missing.length === 0) continue;
    for (const v1Id of missing) {
      await masterLinksRepo.insertLink(tx, { orgId: actor.orgId, entity: 'money_account', v1StoreId, v1Id, v2Id: accountId, v1Unit: null, factorToBase: null, createdBy: actor.personId });
    }
    linkedCount += 1;
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'money_account.v1_copied',
      storeId: input.storeId,
      entityId: accountId,
      before: null,
      after: { name, created: to === NEW_ACCOUNT, v1StoreId, v1Ids: missing },
      source: 'manual',
    });
  }
  return { created, linked: linkedCount };
}
