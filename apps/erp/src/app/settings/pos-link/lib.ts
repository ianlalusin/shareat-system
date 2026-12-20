/**
 * Server-only reads for `/settings/pos-link`. T-375 S1.
 *
 * The page gate (`requirePageAccess('/settings/pos-link')`, `manage_chart_of_accounts`) is the READ control; the
 * write gate is `linkStoreToPos`'s own `authorize()`. Plain reads here carry no second gate, the house rule of
 * `/settings/sales-channels/lib.ts`.
 */
import { moneyAccountsRepo, personsRepo, posV1Repo } from '@shareat/db';
import { fetchPosV1PaymentMethods, fetchPosV1Stores, liveV1ErpReader, normalizePosV1Alias, type PosV1StoreOption } from '@shareat/domain';
import { authorize, type Actor, can } from '@shareat/auth';
import { logger } from '@shareat/core/logger';
import { posStoreListReasonOf, type PosStoreListReason } from './store-list-reason';
import { withOrgPrincipal } from '../../expenses/lib';
import { channelsForStore, type SalesChannelAdminRow } from '../sales-channels/lib';

export { withOrgPrincipal };

export interface PosLinkStoreRow {
  readonly storeId: string;
  readonly storeName: string;
  readonly link: {
    readonly posStoreId: string;
    readonly posStoreName: string;
    readonly salesChannelId: string;
    readonly posTaxType: 'vat_inclusive' | 'vat_exclusive' | 'non_vat';
    /** T-707: the v1 ERP's store id (Grab/Foodpanda totals are read from it), or null. */
    readonly v1ErpStoreId: string | null;
    /** T-724: the last day the store's sales are copied from / sent to the old POS (`YYYY-MM-DD`), or null (still on v1). */
    readonly v1LastDay: string | null;
  } | null;
  /** T-382: set when the store WAS linked and was unlinked (it is typed again; `link` is null). Who, when, why. */
  readonly unlinked: { readonly at: Date; readonly byName: string | null; readonly reason: string } | null;
  /** T-382 R13: verified imported days (the confirm sentence's count) and R3's open or submitted ones (block the unlink). */
  readonly importedDays: number;
  readonly unverifiedImportedDates: readonly string[];
  /** Active channels whose money is remitted daily: the only kind a link may name. */
  readonly channels: readonly Pick<SalesChannelAdminRow, 'id' | 'name'>[];
}

/**
 * T-382 R13: does this viewer hold `unlink_store_from_pos` (super admin only)? One `authorize` probe, caught to a
 * boolean, the house pattern of the other settings loaders. It only decides whether the section is SHOWN; the action
 * and `unlinkStoreFromPos` authorize again.
 */
export async function canUnlink(actor: Actor): Promise<boolean> {
  return withOrgPrincipal(actor.orgId, (tx) => can(tx, actor, 'unlink_store_from_pos', {}));
}

export async function posLinkRows(actor: Actor, stores: readonly { id: string; name: string }[]): Promise<PosLinkStoreRow[]> {
  const links = await withOrgPrincipal(actor.orgId, (tx) => posV1Repo.listLinks(tx, actor.orgId));
  const byStore = new Map(links.map((l) => [l.storeId, l]));
  const out: PosLinkStoreRow[] = [];
  for (const s of stores) {
    const channels = await channelsForStore(actor, s.id);
    const l = byStore.get(s.id);
    const live = l && !l.unlinkedAt ? l : undefined;
    const extra = await withOrgPrincipal(actor.orgId, async (tx) => ({
      byName: l?.unlinkedBy ? ((await personsRepo.getPersonById(tx, actor.orgId, l.unlinkedBy))?.displayName ?? null) : null,
      importedDays: live ? await posV1Repo.countVerifiedFeedDays(tx, actor.orgId, s.id) : 0,
      unverified: live ? await posV1Repo.unverifiedFeedDates(tx, actor.orgId, s.id) : [],
    }));
    out.push({
      storeId: s.id,
      storeName: s.name,
      link: live
        ? { posStoreId: live.posStoreId, posStoreName: live.posStoreName, salesChannelId: live.salesChannelId, posTaxType: live.posTaxType, v1ErpStoreId: live.v1ErpStoreId, v1LastDay: live.v1LastDay }
        : null,
      unlinked: l && l.unlinkedAt ? { at: l.unlinkedAt, byName: extra.byName, reason: l.unlinkReason ?? '' } : null,
      importedDays: extra.importedDays,
      unverifiedImportedDates: extra.unverified,
      channels: channels.filter((c) => c.isActive && c.isRemittedDaily).map((c) => ({ id: c.id, name: c.name })),
    });
  }
  return out;
}

/**
 * POS's stores for the picker, or `null` when the bridge is not configured or not answering - the screen then
 * offers a text box with a note. Never throws: an unreachable POS must not take the settings screen down.
 */
export async function posStoreOptions(): Promise<PosV1StoreOption[] | null> {
  return (await posStoreOptionsOutcome()).options;
}

/** T-663 S-16: the same lookup, plus WHY it came back empty (not configured / wrong key / unreachable), logged once with the reason. */
export async function posStoreOptionsOutcome(): Promise<{ options: PosV1StoreOption[] | null; reason: PosStoreListReason | null }> {
  try {
    return { options: await fetchPosV1Stores(), reason: null };
  } catch (err) {
    const reason = posStoreListReasonOf(err);
    logger.warn({ reason }, 'pos link: the POS store list is not available');
    return { options: null, reason };
  }
}

// ---------------------------------------------------------------------------------------------
// Tenders (T-375 S2)
// ---------------------------------------------------------------------------------------------
export interface TenderAdminRow {
  readonly id: string;
  /** T-629: the master option this tender switches on. */
  readonly paymentOptionId: string;
  readonly name: string;
  readonly kind: 'cash' | 'wallet';
  readonly moneyAccountId: string | null;
  readonly moneyAccountName: string | null;
  readonly posV1Alias: string | null;
  readonly isActive: boolean;
  /** Optimistic-lock token (TenderRow.version); posted back by the edit and Retire/Restore forms. */
  readonly version: string;
}

export interface StoreTenders {
  readonly tenders: readonly TenderAdminRow[];
  /** The store's ACTIVE bank and e-wallet accounts (never a cash drawer): the only kind a wallet tender may point at (R6). */
  readonly accounts: readonly { id: string; name: string }[];
  /** POS's payment methods for the linked store, or null when the store is not linked or POS is not answering. */
  readonly methods: readonly string[] | null;
}

/** The database half of a store's tenders (T-704 S4): what the page awaits. No call leaves this server. */
export type StoreTenderRows = Omit<StoreTenders, 'methods'>;

/** The old POS's payment methods for a linked store, or null when not linked or POS is not answering. Never throws. */
export async function posMethodsFor(posStoreId: string | null): Promise<readonly string[] | null> {
  if (!posStoreId) return null;
  try {
    return [...(await fetchPosV1PaymentMethods(posStoreId))];
  } catch {
    return null;
  }
}

/** One store's tenders, its wallets' accounts, and POS's methods nothing answers to yet. Never throws on POS. */
export async function storeTenders(actor: Actor, storeId: string, posStoreId: string | null): Promise<StoreTenders> {
  const base = await storeTenderRows(actor, storeId);
  return { ...base, methods: await posMethodsFor(posStoreId) };
}

export async function storeTenderRows(actor: Actor, storeId: string): Promise<StoreTenderRows> {
  const { rows, accounts } = await withOrgPrincipal(actor.orgId, async (tx) => ({
    rows: await posV1Repo.listTendersByStore(tx, actor.orgId, storeId),
    accounts: await moneyAccountsRepo.listMoneyAccounts(tx, actor.orgId, { storeId }),
  }));
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  return {
    tenders: rows.map((t) => ({
      id: t.id,
      paymentOptionId: t.paymentOptionId,
      name: t.name,
      kind: t.kind,
      moneyAccountId: t.moneyAccountId,
      moneyAccountName: t.moneyAccountId ? (names.get(t.moneyAccountId) ?? null) : null,
      posV1Alias: t.posV1Alias,
      isActive: t.isActive,
      version: t.version,
    })),
    // R6 (DEF-611): the screen is a convenience; the domain's own account check stays the rule.
    accounts: accounts.filter((a) => a.instrument !== 'cash').map((a) => ({ id: a.id, name: a.name })),
  };
}

// ---------------------------------------------------------------------------------------------
// R9: how POS's payment methods land. Pure; no database.
// ---------------------------------------------------------------------------------------------
export type TenderMappingStatus =
  | 'mapped' //            an active tender answers to this POS method
  | 'not_mapped' //        POS lists this method and no active tender answers to it
  | 'pos_does_not_list' // an active tender has a POS name that no listed POS method matches
  | 'no_pos_name' //       an active tender has no POS name
  | 'unchecked'; //        POS's methods are not known (store not linked, or POS not answering)

/**
 * One row of the mapping table. Columns: POS method, Tender, Kind, Money account, Status.
 * A POS-method row has `posMethod` set; a tender-only row has `posMethod: null`. `tenderId`, `tenderName`, `kind` and
 * `moneyAccountName` are null on a POS method row that no tender answers (status `not_mapped`) and `moneyAccountName`
 * is null for a cash tender. `statusText` is the words the table prints.
 */
export interface TenderMappingRow {
  readonly posMethod: string | null;
  readonly tenderId: string | null;
  readonly tenderName: string | null;
  readonly kind: 'cash' | 'wallet' | null;
  readonly moneyAccountName: string | null;
  readonly status: TenderMappingStatus;
  readonly statusText: string;
}

const STATUS_TEXT: Record<TenderMappingStatus, string> = {
  mapped: 'Mapped',
  not_mapped: 'Not mapped — days that use it cannot be imported',
  pos_does_not_list: "POS doesn't list this name",
  no_pos_name: 'No POS name',
  unchecked: 'Not checked against POS',
};

/**
 * R9. Matches by `normalizePosV1Alias` (case and punctuation do not matter). Only ACTIVE tenders ever map. With POS's
 * methods: one row per method, then one row per active tender that no method names. Without them (`null`): one row per
 * active tender. Money accounts are read off the tender, falling back to `accounts` by id.
 */
export function tenderMapping(
  methods: readonly string[] | null,
  tenders: readonly TenderAdminRow[],
  accounts: readonly { id: string; name: string }[],
): TenderMappingRow[] {
  const active = tenders.filter((t) => t.isActive);
  const accountName = (t: TenderAdminRow): string | null =>
    t.kind === 'cash' ? null : (t.moneyAccountName ?? accounts.find((a) => a.id === t.moneyAccountId)?.name ?? null);
  const tenderCells = (t: TenderAdminRow) => ({ tenderId: t.id, tenderName: t.name, kind: t.kind, moneyAccountName: accountName(t) });
  const aliasOf = (t: TenderAdminRow): string => (t.posV1Alias ? normalizePosV1Alias(t.posV1Alias) : '');

  const rows: TenderMappingRow[] = [];
  const named = new Set<string>();
  if (methods) {
    for (const m of methods) {
      const key = normalizePosV1Alias(m);
      named.add(key);
      const hit = key ? active.find((t) => aliasOf(t) === key) : undefined;
      rows.push(
        hit
          ? { posMethod: m, ...tenderCells(hit), status: 'mapped', statusText: STATUS_TEXT.mapped }
          : { posMethod: m, tenderId: null, tenderName: null, kind: null, moneyAccountName: null, status: 'not_mapped', statusText: STATUS_TEXT.not_mapped },
      );
    }
  }
  for (const t of active) {
    const key = aliasOf(t);
    if (methods && key && named.has(key)) continue; // already shown on its POS method's row
    const status: TenderMappingStatus = !key ? 'no_pos_name' : methods ? 'pos_does_not_list' : 'unchecked';
    rows.push({ posMethod: null, ...tenderCells(t), status, statusText: STATUS_TEXT[status] });
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Payment options (T-629): the org's master list, with how many stores use each
// ---------------------------------------------------------------------------------------------
export interface PaymentOptionAdminRow {
  readonly id: string;
  readonly name: string;
  readonly kind: 'cash' | 'wallet';
  readonly status: 'active' | 'retired';
  /** Stores that have it switched on, and stores that ever held a tender for it (the kind is fixed once this is above zero). */
  readonly storesOn: number;
  readonly storesTotal: number;
}

export async function paymentOptionRows(actor: Actor): Promise<PaymentOptionAdminRow[]> {
  return withOrgPrincipal(actor.orgId, async (tx) => {
    const out: PaymentOptionAdminRow[] = [];
    for (const o of await posV1Repo.listPaymentOptions(tx, actor.orgId)) {
      const used = await posV1Repo.countTendersOfOption(tx, actor.orgId, o.id);
      out.push({ id: o.id, name: o.name, kind: o.kind, status: o.status, storesOn: used.active, storesTotal: used.total });
    }
    return out;
  });
}

// ---------------------------------------------------------------------------------------------
// T-707: the v1 ERP link - the v1 store id and which v1 channel is which v2 platform channel
// ---------------------------------------------------------------------------------------------
export interface V1ErpMappingRow {
  readonly v1ChannelId: string;
  readonly v1Name: string;
  /** The saved v2 channel, or null. */
  readonly saved: string | null;
  /** What the screen pre-selects when nothing is saved: the v2 channel whose platform or name matches. Applied only on Save. */
  readonly suggested: string | null;
}

export interface V1ErpLinkView {
  readonly v1ErpStoreId: string | null;
  /** The store's active NON-remitted channels: the only kind a v1 channel may map to. */
  readonly platformChannels: readonly { id: string; name: string }[];
  /** The v1 store's non-remitted channels (live), or the saved ones by id when v1 can't be read. Empty without a store id. */
  readonly rows: readonly V1ErpMappingRow[];
  /** Why the live list is missing (not set up, can't be reached), in plain words; null when it was read. */
  readonly note: string | null;
}

const norm = (v: string | null | undefined): string => (v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

export async function v1ErpLinkView(actor: Actor, storeId: string, v1ErpStoreId: string | null): Promise<V1ErpLinkView> {
  const [channels, saved] = await Promise.all([
    channelsForStore(actor, storeId),
    withOrgPrincipal(actor.orgId, (tx) => posV1Repo.listV1ErpChannelLinks(tx, actor.orgId, storeId)),
  ]);
  const platformChannels = channels.filter((c) => c.isActive && !c.isRemittedDaily);
  const savedBy = new Map(saved.map((s) => [s.v1ChannelId, s.salesChannelId]));
  const suggest = (v1Name: string): string | null => {
    const n = norm(v1Name);
    if (n === '') return null;
    const hit = platformChannels.find((c) => norm(c.platform) !== '' && n.includes(norm(c.platform))) ?? platformChannels.find((c) => norm(c.name) === n);
    return hit?.id ?? null;
  };
  if (!v1ErpStoreId) return { v1ErpStoreId: null, platformChannels: platformChannels.map((c) => ({ id: c.id, name: c.name })), rows: [], note: null };
  const asView = (rows: V1ErpMappingRow[], note: string | null): V1ErpLinkView => ({
    v1ErpStoreId,
    platformChannels: platformChannels.map((c) => ({ id: c.id, name: c.name })),
    rows,
    note,
  });
  const savedOnly = (): V1ErpMappingRow[] => saved.map((s) => ({ v1ChannelId: s.v1ChannelId, v1Name: s.v1ChannelId, saved: s.salesChannelId, suggested: null }));
  const reader = liveV1ErpReader();
  if (!reader) return asView(savedOnly(), "The v1 ERP connection isn't set up on this server, so its channels can't be listed.");
  try {
    const live = (await reader.storeChannels(v1ErpStoreId)).filter((c) => !c.isRemittedDaily && (c.isActive || savedBy.has(c.channelId)));
    if (live.length === 0) return asView(savedOnly(), 'The v1 ERP store has no platform channels (check the store id).');
    return asView(
      live.map((c) => ({ v1ChannelId: c.channelId, v1Name: c.name, saved: savedBy.get(c.channelId) ?? null, suggested: suggest(c.name) })),
      null,
    );
  } catch (err) {
    const reason = (err as { userMessage?: unknown } | null)?.userMessage;
    return asView(savedOnly(), `The v1 ERP channels couldn't be listed: ${typeof reason === 'string' ? reason : "it couldn't be read"}.`);
  }
}
