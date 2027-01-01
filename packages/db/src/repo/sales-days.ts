/**
 * The only place SQL is written for sales days. docs/tasks/123-sales-day.md.
 *
 * ⭐ **`findOldestUnverifiedBefore` is the create-block's whole mechanism** (bible row 126) — see
 * its own comment for the three carve-outs that stop it deadlocking.
 *
 * ⛔ **No remittance functions here, deliberately.** A remittance references the days it covers
 * and is pooled across them (T-136, bible row 128); putting it on the day is exactly the v1 shape
 * that makes pooling impossible.
 */
import { and, asc, desc, eq, gte, inArray, lt, lte, ne, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { refuse } from '../refusal';
import { recordGone } from './record-gone';
import { LIST_PAGE_SIZE, clampPage, type Paged } from './list-search';
import {
  salesChannels,
  salesDayChannels,
  salesDayTenders,
  salesDays,
} from '../../schema/sales-days';
import { moneyAccounts } from '../../schema/money-accounts';
import { stores } from '../../schema/stores';
import { isZero, type Money } from '@shareat/core/money';
import type { SafeInsert } from './numeric-input';

export type SalesDayStatus = 'open' | 'submitted' | 'verified' | 'voided';

/** The statuses that mean "this day has not yet recognised its revenue". The create-block and
 *  every readiness check key off this ONE definition — v1 re-stated its equivalent in three
 *  separate readers with a note saying "keep them in sync if you add a 4th", which is exactly the
 *  drift this constant exists to prevent. */
export const UNVERIFIED_STATUSES = ['open', 'submitted'] as const;

export interface SalesDayRow {
  id: string;
  orgId: string;
  storeId: string;
  businessDate: string;
  status: SalesDayStatus;
  posSourced: boolean;
  posSourcedAt: Date | null;
  /** T-375: `legacy_typed` (a typed day) or `pos_v1_day_feed` (derived from a stored POS response); T-531: `pos_receipts` (derived from the POS receipts by the day close). */
  source: 'legacy_typed' | 'pos_v1_day_feed' | 'pos_receipts';
  /** The `sales` feed a feed day was derived from; null on a typed day. */
  posV1DayFeedId: string | null;
  /** POS refunds of a feed day (posts to 4950); always 0.00 on a typed day. */
  refunds: string;
  /** T-628: reservation deposits the Z applied to bills (posts as Dr 2170); 0.00 on every day not derived from POS receipts. */
  depositsApplied: string;
  /** T-734: loyalty rewards taken off the day's bills (posts as Dr 4910); 0.00 on every day not derived from POS receipts. */
  loyaltyDiscount: string;
  /** T-801: money vouchers taken off the day's bills (posts as Dr 4920); 0.00 on every day not derived from POS receipts. */
  voucherDiscount: string;
  totalSales: string;
  unliSales: string;
  alaCarteSales: string;
  seniorDiscount: string;
  pwdDiscount: string;
  otherDiscount: string;
  comps: string;
  serviceCharge: string;
  otherCharges: string;
  /** DEF-1085: refunded service charges (Dr 2160, not Dr 4950); 0.00 except on POS-receipt days with refunded service charges. */
  serviceChargeRefunded: string;
  cashCollected: string;
  onlineCollected: string;
  creditSales: string;
  journalEntryId: string | null;
  createdBy: string;
  submittedBy: string | null;
  submittedAt: Date | null;
  verifiedBy: string | null;
  verifiedAt: Date | null;
  voidedBy: string | null;
  voidedAt: Date | null;
  voidReason: string | null;
  /** T-726: plain-text note, at most 1000 characters. */
  note: string | null;
  createdAt: Date;
}

const COLUMNS = {
  id: salesDays.id,
  orgId: salesDays.orgId,
  storeId: salesDays.storeId,
  businessDate: salesDays.businessDate,
  status: salesDays.status,
  posSourced: salesDays.posSourced,
  posSourcedAt: salesDays.posSourcedAt,
  source: salesDays.source,
  posV1DayFeedId: salesDays.posV1DayFeedId,
  refunds: salesDays.refunds,
  depositsApplied: salesDays.depositsApplied,
  loyaltyDiscount: salesDays.loyaltyDiscount,
  voucherDiscount: salesDays.voucherDiscount,
  totalSales: salesDays.totalSales,
  unliSales: salesDays.unliSales,
  alaCarteSales: salesDays.alaCarteSales,
  seniorDiscount: salesDays.seniorDiscount,
  pwdDiscount: salesDays.pwdDiscount,
  otherDiscount: salesDays.otherDiscount,
  comps: salesDays.comps,
  serviceCharge: salesDays.serviceCharge,
  otherCharges: salesDays.otherCharges,
  serviceChargeRefunded: salesDays.serviceChargeRefunded,
  cashCollected: salesDays.cashCollected,
  onlineCollected: salesDays.onlineCollected,
  creditSales: salesDays.creditSales,
  journalEntryId: salesDays.journalEntryId,
  createdBy: salesDays.createdBy,
  submittedBy: salesDays.submittedBy,
  submittedAt: salesDays.submittedAt,
  verifiedBy: salesDays.verifiedBy,
  verifiedAt: salesDays.verifiedAt,
  voidedBy: salesDays.voidedBy,
  voidedAt: salesDays.voidedAt,
  voidReason: salesDays.voidReason,
  note: salesDays.note,
  createdAt: salesDays.createdAt,
} as const;

// -------------------------------------------------------------------------------------
// Channels — per-store configuration
// -------------------------------------------------------------------------------------

export interface SalesChannelRow {
  id: string;
  name: string;
  isRemittedDaily: boolean;
  receivableAccountCode: string | null;
  isActive: boolean;
  /** ⭐ T-230, bible §13 row 180 — the channel's wastage policy. */
  wastageTypeMode: 'tracked' | 'instant';
  destinationMoneyAccountId: string | null;
  taxTreatment: string;
  /** T-511 S2a: which delivery platform this channel is, and the store code that platform prints on its statements. Both set or both NULL. */
  platform: 'grab' | 'foodpanda' | null;
  platformStoreCode: string | null;
  /** T-564: bank-name fragments for the payout parser. Stored, not yet read by intake. */
  bankHints: string[];
}

/**
 * Every channel configured for this store.
 *
 * ⚠️ **`activeOnly` defaults to FALSE, and that default is load-bearing.** `writeChannels`
 * (`domain/sales-days/create.ts`) validates a submitted channel against this list, and EDITING an
 * old sales day that names a since-retired channel has to keep working. A PICKER offering a new
 * choice passes `activeOnly: true`; a validator does not. T-230 shipped the first writer
 * `is_active` has ever had, so before it the distinction could not bite.
 */
export async function listChannels(
  tx: Tx,
  orgId: string,
  storeId: string,
  opts: { activeOnly?: boolean } = {},
): Promise<SalesChannelRow[]> {
  const where = opts.activeOnly
    ? and(eq(salesChannels.orgId, orgId), eq(salesChannels.storeId, storeId), eq(salesChannels.isActive, true))
    : and(eq(salesChannels.orgId, orgId), eq(salesChannels.storeId, storeId));
  return tx
    .select({
      id: salesChannels.id,
      name: salesChannels.name,
      isRemittedDaily: salesChannels.isRemittedDaily,
      receivableAccountCode: salesChannels.receivableAccountCode,
      isActive: salesChannels.isActive,
      wastageTypeMode: salesChannels.wastageTypeMode,
      destinationMoneyAccountId: salesChannels.destinationMoneyAccountId,
      taxTreatment: salesChannels.taxTreatment,
      platform: salesChannels.platform,
      platformStoreCode: salesChannels.platformStoreCode,
      bankHints: salesChannels.bankHints,
    })
    .from(salesChannels)
    .where(where)
    .orderBy(asc(salesChannels.name));
}

// -------------------------------------------------------------------------------------
// Channel writes — T-230 (DEF-207). ⛔ No business rule lives here: eligibility of an account,
// who may write, and what a missing remittance flag means are all
// `packages/domain/src/sales-channels/index.ts`'s call.
// -------------------------------------------------------------------------------------

export interface InsertSalesChannelInput {
  orgId: string;
  storeId: string;
  name: string;
  isRemittedDaily: boolean;
  receivableAccountCode: string | null;
  wastageTypeMode: 'tracked' | 'instant';
}

export async function insertChannel(tx: Tx, input: InsertSalesChannelInput): Promise<{ id: string }> {
  const [row] = await tx
    .insert(salesChannels)
    .values({
      orgId: input.orgId,
      storeId: input.storeId,
      name: input.name,
      isRemittedDaily: input.isRemittedDaily,
      receivableAccountCode: input.receivableAccountCode,
      wastageTypeMode: input.wastageTypeMode,
    })
    .returning({ id: salesChannels.id });
  return row!;
}

/** One channel, by id, scoped to the org. `storeId` comes back so the domain can gate on the
 *  channel's OWN store rather than one the caller supplied. */
export async function channelById(tx: Tx, orgId: string, channelId: string): Promise<(SalesChannelRow & { storeId: string }) | null> {
  const [row] = await tx
    .select({
      id: salesChannels.id,
      storeId: salesChannels.storeId,
      name: salesChannels.name,
      isRemittedDaily: salesChannels.isRemittedDaily,
      receivableAccountCode: salesChannels.receivableAccountCode,
      isActive: salesChannels.isActive,
      wastageTypeMode: salesChannels.wastageTypeMode,
      destinationMoneyAccountId: salesChannels.destinationMoneyAccountId,
      taxTreatment: salesChannels.taxTreatment,
      platform: salesChannels.platform,
      platformStoreCode: salesChannels.platformStoreCode,
      bankHints: salesChannels.bankHints,
    })
    .from(salesChannels)
    .where(and(eq(salesChannels.orgId, orgId), eq(salesChannels.id, channelId)))
    .limit(1);
  return row ?? null;
}

/**
 * The name-collision pre-read, normalised the same way the unique index is.
 * ⚠️ It exists ONLY to word the refusal — the index is the authority, and a caller that skips this
 * (or races another transaction) is still refused by the database.
 */
export async function channelByNormalisedName(
  tx: Tx,
  orgId: string,
  storeId: string,
  name: string,
): Promise<{ id: string; name: string } | null> {
  const [row] = (await tx.execute(sql`
    select id, name from sales_channels
     where org_id = ${orgId} and store_id = ${storeId}
       and lower(trim(name)) = lower(trim(${name}))
     limit 1
  `)) as unknown as Record<string, unknown>[];
  return row ? { id: String(row.id), name: String(row.name) } : null;
}

/**
 * The eligibility facts a channel's `receivable_account_code` is judged on — T-230 invariant 4.
 * ⛔ Judgement itself is the domain's; this only reports what the account IS.
 *
 * ⚠️ `requires_party` is here and not obvious. `sales-days/routing.ts` debits this account with
 * `party_type = 'channel'`, and T-118's trigger refuses a party on an account that does not want
 * one — so an account with `requires_party = false` produces a channel that configures cleanly and
 * then blocks every sales day it appears on.
 */
export async function receivableAccountFor(
  tx: Tx,
  orgId: string,
  code: string,
): Promise<{ code: string; name: string; type: string; isPostable: boolean; requiresParty: boolean; status: string } | null> {
  const [row] = (await tx.execute(sql`
    select code, name, type, is_postable, requires_party, status from accounts
     where org_id = ${orgId} and code = ${code} limit 1
  `)) as unknown as Record<string, unknown>[];
  if (!row) return null;
  return {
    code: String(row.code),
    name: String(row.name),
    type: String(row.type),
    isPostable: Boolean(row.is_postable),
    requiresParty: Boolean(row.requires_party),
    status: String(row.status),
  };
}

/**
 * T-606 S4: take the channel's row lock (held to commit) and answer its CURRENT row, so a verify or an edit that queued behind us reads what we committed.
 * `null` when the channel is not in this org.
 */
export async function lockChannel(tx: Tx, orgId: string, channelId: string): Promise<(SalesChannelRow & { storeId: string }) | null> {
  await tx.execute(sql`select 1 from sales_channels where id = ${channelId} and org_id = ${orgId} for update`);
  return channelById(tx, orgId, channelId);
}

/**
 * T-618 (DEF-927): a channel's sales are owed on 1210 (customer receivable) or 1220 (channel receivable) only. Cash, clearing, advances, due-from-store, payable and equity accounts also carry a party or sit near them, so "postable and party-bearing" alone
 * offered them. One definition for the picker (`receivableAccountOptions`) and the server check (`validateWiring`).
 * Chart constants, not business settings: an explicit list, extended here if the chart ever gains another channel receivable.
 */
export const CHANNEL_RECEIVABLE_CODES = ['1210', '1220'] as const;
export function isReceivableAccount(account: { code: string; type: string }): boolean {
  return account.type === 'asset' && (CHANNEL_RECEIVABLE_CODES as readonly string[]).includes(account.code);
}

/** The receivable picker's list — postable, active, party-bearing (invariant 4), and a receivable (DEF-927). */
export async function receivableAccountOptions(tx: Tx, orgId: string): Promise<{ code: string; name: string }[]> {
  const rows = (await tx.execute(sql`
    select code, name from accounts
     where org_id = ${orgId} and is_postable and requires_party and status = 'active' and type = 'asset' and code in (${sql.join(CHANNEL_RECEIVABLE_CODES.map((c) => sql`${c}`), sql`, `)})
     order by code
  `)) as unknown as Record<string, unknown>[];
  return rows.map((r) => ({ code: String(r.code), name: String(r.name) }));
}

export interface UpdateSalesChannelRow {
  name: string;
  isRemittedDaily: boolean;
  receivableAccountCode: string | null;
  wastageTypeMode: 'tracked' | 'instant';
}

/** ⛔ Does not touch `is_active`, `destination_money_account_id` or `tax_treatment` — T-230
 *  invariants 8 and 9. Retiring a channel and correcting one is not the same act. */
export async function updateChannel(
  tx: Tx,
  orgId: string,
  channelId: string,
  patch: UpdateSalesChannelRow,
): Promise<void> {
  await tx
    .update(salesChannels)
    .set({
      name: patch.name,
      isRemittedDaily: patch.isRemittedDaily,
      receivableAccountCode: patch.receivableAccountCode,
      wastageTypeMode: patch.wastageTypeMode,
      updatedAt: new Date(),
    })
    .where(and(eq(salesChannels.orgId, orgId), eq(salesChannels.id, channelId)));
}

/** T-511 S2b: the channel (any state, retired included) that already holds this platform code in the org, for the sentence
 *  "That code is already used by <store> <channel>." Compared the way the unique index compares: ignoring case and
 *  surrounding spaces. `excludeChannelId` keeps a channel from being its own rival. Only to WORD the refusal: the unique index
 *  `sales_channels_org_platform_code_key` is the authority, including for a race this read cannot see. */
export async function channelByPlatformCode(
  tx: Tx,
  orgId: string,
  platform: 'grab' | 'foodpanda',
  code: string,
  excludeChannelId?: string,
): Promise<{ id: string; name: string; storeId: string; storeName: string; isActive: boolean } | null> {
  const rows = (await tx.execute(sql`
    select c.id, c.name, c.store_id, c.is_active, s.name as store_name
      from sales_channels c
      join stores s on s.org_id = c.org_id and s.id = c.store_id
     where c.org_id = ${orgId}
       and c.platform = ${platform}
       and lower(trim(c.platform_store_code)) = lower(trim(${code}))
       ${excludeChannelId ? sql`and c.id <> ${excludeChannelId}` : sql``}
     limit 1
  `)) as unknown as Record<string, unknown>[];
  const r = rows[0];
  return r ? { id: String(r.id), name: String(r.name), storeId: String(r.store_id), storeName: String(r.store_name), isActive: Boolean(r.is_active) } : null;
}

/** T-592: another ACTIVE channel at this store already on this platform, only to WORD the refusal. The unique index
 *  `sales_channels_store_platform_active_key` is the authority, including for a race this read cannot see. */
export async function activeChannelOnPlatformAtStore(
  tx: Tx,
  orgId: string,
  storeId: string,
  platform: 'grab' | 'foodpanda',
  excludeChannelId: string,
): Promise<{ id: string; name: string } | null> {
  const [row] = await tx
    .select({ id: salesChannels.id, name: salesChannels.name })
    .from(salesChannels)
    .where(
      and(
        eq(salesChannels.orgId, orgId),
        eq(salesChannels.storeId, storeId),
        eq(salesChannels.platform, platform),
        eq(salesChannels.isActive, true),
        ne(salesChannels.id, excludeChannelId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** T-511 S2b: the only writer of `platform` / `platform_store_code`. Both set or both null (the pair CHECK enforces it). */
export async function setChannelPlatformCode(
  tx: Tx,
  orgId: string,
  channelId: string,
  platform: 'grab' | 'foodpanda' | null,
  code: string | null,
): Promise<void> {
  await tx
    .update(salesChannels)
    .set({ platform, platformStoreCode: code, updatedAt: sql`now()` })
    .where(and(eq(salesChannels.orgId, orgId), eq(salesChannels.id, channelId)));
}

/** T-564: the only writer of `bank_hints`. Does not touch anything else on the channel. */
export async function setChannelBankHints(tx: Tx, orgId: string, channelId: string, bankHints: string[]): Promise<void> {
  await tx
    .update(salesChannels)
    .set({ bankHints, updatedAt: sql`now()` })
    .where(and(eq(salesChannels.orgId, orgId), eq(salesChannels.id, channelId)));
}

export async function setChannelActive(
  tx: Tx,
  orgId: string,
  channelId: string,
  isActive: boolean,
): Promise<void> {
  await tx
    .update(salesChannels)
    .set({ isActive, updatedAt: new Date() })
    .where(and(eq(salesChannels.orgId, orgId), eq(salesChannels.id, channelId)));
}

// -------------------------------------------------------------------------------------
// Sales days
// -------------------------------------------------------------------------------------

/**
 * T-371 C2 — every figure is a `Money` brand minted by `decimal()`.
 * ✎R13 the nine defaulted figures (NOT NULL DEFAULT '0') are OPTIONAL: a blank is omitted so the column
 * default applies, never a guessed zero. The three revenue figures (NOT NULL, no default) stay required.
 */
export type InsertSalesDayInput = Pick<
  SafeInsert<typeof salesDays>,
  'orgId' | 'storeId' | 'businessDate' | 'createdBy'
> & {
  posSourced: boolean;
  posSourcedAt: Date | null;
  /** T-375: absent = `legacy_typed`. A feed day names its `sales` feed and carries its refunds (W11). */
  source?: 'legacy_typed' | 'pos_v1_day_feed';
  posV1DayFeedId?: string | null;
  refunds?: Money;
  totalSales: Money;
  unliSales: Money;
  alaCarteSales: Money;
  seniorDiscount?: Money;
  pwdDiscount?: Money;
  otherDiscount?: Money;
  comps?: Money;
  serviceCharge?: Money;
  otherCharges?: Money;
  cashCollected?: Money;
  onlineCollected?: Money;
  creditSales?: Money;
};

export async function insertSalesDay(tx: Tx, input: InsertSalesDayInput): Promise<{ id: string }> {
  const [row] = await tx.insert(salesDays).values(input).returning({ id: salesDays.id });
  return row!;
}

/**
 * T-531: the day the Z derives from the POS receipts (`source = 'pos_receipts'`). Written only inside `withSalesDayDerivation` (the 0247 trigger refuses it
 * otherwise), by `pos/day-close.ts`. A separate function, not `insertSalesDay`: that one has two callers by guard (t375 G1 e).
 */
export interface InsertPosReceiptsDayInput {
  orgId: string;
  storeId: string;
  businessDate: string;
  posDayCloseId: string;
  createdBy: string;
  posSourcedAt: Date;
  totalSales: Money;
  unliSales: Money;
  alaCarteSales: Money;
  seniorDiscount: Money;
  pwdDiscount: Money;
  otherDiscount: Money;
  cashCollected: Money;
  onlineCollected: Money;
  /** T-534 S4: the refunds the Z collected (posts as Dr 4950; cash and wallets above are net of them). Absent = 0. */
  refunds?: Money;
  /** DEF-1085: the Z's service charges held for staff, posted to 2160 by the router. Absent = 0. */
  serviceCharge?: Money;
  /** T-627: the Z's store charges (leftover, an extra griller), posted to 4500 by the router. Absent = 0. */
  otherCharges?: Money;
  /** DEF-1085: the Z's refunded service charges, posted as Dr 2160 by the router. Absent = 0. */
  serviceChargeRefunded?: Money;
  /** T-628: the reservation deposits the Z applied to bills (posts as Dr 2170, a tender of the sale). Absent = 0. */
  depositsApplied?: Money;
  /** T-734: the Z's loyalty rewards (posts as Dr 4910). Absent = 0. */
  loyaltyDiscount?: Money;
  /** T-801: the Z's money vouchers (posts as Dr 4920). Absent = 0. */
  voucherDiscount?: Money;
}

export async function insertPosReceiptsDay(tx: Tx, input: InsertPosReceiptsDayInput): Promise<{ id: string }> {
  const [row] = await tx
    .insert(salesDays)
    .values({ ...input, source: 'pos_receipts', posSourced: true })
    .returning({ id: salesDays.id });
  return row!;
}

/**
 * T-531 R10: who closed the Z(s) behind a POS-derived day: the day's own Z, and any other Z of the same store and business date.
 */
export async function listZClosersForDay(tx: Tx, orgId: string, day: { storeId: string; businessDate: string; posDayCloseId?: string | null }): Promise<string[]> {
  const rows = (await tx.execute(sql`
    select distinct c.closed_by as person_id
      from pos_day_closes c
     where c.org_id = ${orgId}
       and c.store_id = ${day.storeId}
       and (c.business_date = ${day.businessDate}::date ${day.posDayCloseId ? sql`or c.id = ${day.posDayCloseId}` : sql``})
  `)) as unknown as { person_id: string }[];
  return rows.map((r) => r.person_id);
}

/** T-531: the sales day derived from one Z (a replayed close answers with it), or undefined (test mode derives none). */
export async function getIdByPosDayClose(tx: Tx, orgId: string, posDayCloseId: string): Promise<string | undefined> {
  const [row] = await tx
    .select({ id: salesDays.id })
    .from(salesDays)
    .where(and(eq(salesDays.orgId, orgId), eq(salesDays.posDayCloseId, posDayCloseId)))
    .limit(1);
  return row?.id;
}

export async function getById(tx: Tx, orgId: string, id: string): Promise<SalesDayRow | undefined> {
  const [row] = await tx
    .select(COLUMNS)
    .from(salesDays)
    .where(and(eq(salesDays.id, id), eq(salesDays.orgId, orgId)))
    .limit(1);
  return row;
}

/**
 * T-369 S3 / R5 - the day, read with `SELECT ... FOR UPDATE`. `editSalesDay`, `voidSalesDay` and
 * `runVerify` each take this lock BEFORE any other read, so verify can never post figures an edit is
 * half-way through changing, and an edit can never land on a day a verify just posted. A plain
 * `getById` read under READ COMMITTED would let both pass their status check on the same snapshot.
 */
export async function getByIdForUpdate(tx: Tx, orgId: string, id: string): Promise<SalesDayRow | undefined> {
  const [row] = await tx
    .select(COLUMNS)
    .from(salesDays)
    .where(and(eq(salesDays.id, id), eq(salesDays.orgId, orgId)))
    .limit(1)
    .for('update');
  return row;
}

/**
 * T-373 S1 (R1): the day row under `FOR SHARE`. A writer that records something AGAINST a day (a POS
 * usage pull, an order wastage) takes this before its first write. `FOR SHARE` conflicts with the
 * `FOR UPDATE` that void, edit and verify take (`getByIdForUpdate`), so a writer and a void
 * serialize and the one that waited re-reads the committed status; two writers do not block each other.
 */
export async function getByIdForShare(tx: Tx, orgId: string, id: string): Promise<SalesDayRow | undefined> {
  const [row] = await tx
    .select(COLUMNS)
    .from(salesDays)
    .where(and(eq(salesDays.id, id), eq(salesDays.orgId, orgId)))
    .limit(1)
    .for('share');
  return row;
}

/**
 * The LIVE day for this store and date - open, submitted or verified - never a voided one (T-369 S7:
 * a voided day frees its date; migration 0177 narrowed the unique index to match). At most one row can
 * qualify, which is what `limit(1)` was already assuming.
 */
export async function findByBusinessDate(
  tx: Tx,
  orgId: string,
  storeId: string,
  businessDate: string,
): Promise<SalesDayRow | undefined> {
  const [row] = await tx
    .select(COLUMNS)
    .from(salesDays)
    .where(
      and(
        eq(salesDays.orgId, orgId),
        eq(salesDays.storeId, storeId),
        eq(salesDays.businessDate, businessDate),
        ne(salesDays.status, 'voided'),
      ),
    )
    .limit(1);
  return row;
}

/**
 * T-396: the day on this store and date in ANY status, voided included (the morning import's "already there"
 * question; a voided date is a manager's decision to re-enter, never the timer's). The live day wins over a voided one.
 */
export async function findAnyByBusinessDate(
  tx: Tx,
  orgId: string,
  storeId: string,
  businessDate: string,
): Promise<{ id: string; status: SalesDayStatus } | undefined> {
  const [row] = await tx
    .select({ id: salesDays.id, status: salesDays.status })
    .from(salesDays)
    .where(and(eq(salesDays.orgId, orgId), eq(salesDays.storeId, storeId), eq(salesDays.businessDate, businessDate)))
    .orderBy(sql`(${salesDays.status} = 'voided') asc`, desc(salesDays.createdAt))
    .limit(1);
  return row as { id: string; status: SalesDayStatus } | undefined;
}

/** T-396: every business date in [from, to] that has a sales day in ANY status (voided included). */
export async function datesWithAnyDay(
  tx: Tx,
  orgId: string,
  storeId: string,
  from: string,
  to: string,
): Promise<Set<string>> {
  const rows = await tx
    .select({ d: sql<string>`${salesDays.businessDate}::text` })
    .from(salesDays)
    .where(
      and(
        eq(salesDays.orgId, orgId),
        eq(salesDays.storeId, storeId),
        gte(salesDays.businessDate, from),
        lte(salesDays.businessDate, to),
      ),
    );
  return new Set(rows.map((r) => r.d));
}

/** T-396: how many POS-imported days of this store are still open or submitted (the morning import's backlog notice). */
export async function countUnverifiedFeedDays(tx: Tx, orgId: string, storeId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(salesDays)
    .where(
      and(
        eq(salesDays.orgId, orgId),
        eq(salesDays.storeId, storeId),
        eq(salesDays.source, 'pos_v1_day_feed'),
        inArray(salesDays.status, [...UNVERIFIED_STATUSES]),
      ),
    );
  return row?.n ?? 0;
}

/** Whether a day for this store and date was ever voided - the fact that makes re-entering the date a
 *  manager's decision, not staff's (T-369 S7, Ian Q1). */
export async function hasVoidedOn(tx: Tx, orgId: string, storeId: string, businessDate: string): Promise<boolean> {
  const rows = await tx
    .select({ id: salesDays.id })
    .from(salesDays)
    .where(
      and(
        eq(salesDays.orgId, orgId),
        eq(salesDays.storeId, storeId),
        eq(salesDays.businessDate, businessDate),
        eq(salesDays.status, 'voided'),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * ⭐ **The create-block** (bible row 126, T-123 §4.2): the oldest day for this store, strictly
 * BEFORE `businessDate`, that has not yet been verified.
 *
 * ⚠️ **`lt` — strictly before — is load-bearing, and so is what this function does NOT do.**
 * v1's carve-outs are what stop the rule deadlocking, and every one of them falls out of calling
 * this only on the create path:
 *
 *   - **Editing an existing draft** never calls it (the row is already there).
 *   - **Backfilling an OLDER date** passes an earlier `businessDate`, so the blocking day is not
 *     `lt` it — you can always go back and fill the gap that caused the block.
 *   - **Starting a shift** is a different document entirely. The block is about RECOGNITION,
 *     never about trading.
 *
 * `voided` is excluded because a voided day is a decision, not an omission.
 */
export async function findOldestUnverifiedBefore(
  tx: Tx,
  orgId: string,
  storeId: string,
  businessDate: string,
): Promise<{ id: string; businessDate: string; status: SalesDayStatus } | undefined> {
  const [row] = await tx
    .select({ id: salesDays.id, businessDate: salesDays.businessDate, status: salesDays.status })
    .from(salesDays)
    .where(
      and(
        eq(salesDays.orgId, orgId),
        eq(salesDays.storeId, storeId),
        lt(salesDays.businessDate, businessDate),
        inArray(salesDays.status, [...UNVERIFIED_STATUSES]),
      ),
    )
    .orderBy(asc(salesDays.businessDate))
    .limit(1);
  return row;
}

export interface ListSalesDaysInput {
  orgId: string;
  storeId?: string;
  /** DEF-809: limit to these stores (the viewer's own). An empty list matches nothing. Ignored when `storeId` is given. */
  storeIds?: readonly string[];
  status?: SalesDayStatus;
  /** T-507: open + submitted (waiting for verification). Ignored when `status` is given. */
  unverified?: boolean;
  limit?: number;
}

export async function listSalesDays(tx: Tx, input: ListSalesDaysInput): Promise<SalesDayRow[]> {
  const filters = [eq(salesDays.orgId, input.orgId)];
  if (input.storeId) filters.push(eq(salesDays.storeId, input.storeId));
  else if (input.storeIds) filters.push(input.storeIds.length ? inArray(salesDays.storeId, [...input.storeIds]) : sql`false`);
  if (input.status) filters.push(eq(salesDays.status, input.status));
  else if (input.unverified) filters.push(inArray(salesDays.status, [...UNVERIFIED_STATUSES]));
  return tx
    .select(COLUMNS)
    .from(salesDays)
    .where(and(...filters))
    .orderBy(desc(salesDays.businessDate))
    .limit(input.limit ?? 100);
}

export interface ListSalesDaysPageInput {
  orgId: string;
  storeId?: string;
  /** The viewer's own stores. An empty list matches nothing. Ignored when `storeId` is given. */
  storeIds?: readonly string[];
  status?: SalesDayStatus;
  unverified?: boolean;
  /** YYYY-MM-DD, inclusive. */
  from?: string;
  to?: string;
  page: number;
}

/**
 * T-737 S3: the sales-days list, paged in SQL (50 a page, newest first), with store + date range. Served by the unique index
 * (org_id, store_id, business_date) and (org_id, business_date) (0016, 0177): no new index.
 */
export async function listSalesDaysPage(tx: Tx, input: ListSalesDaysPageInput): Promise<Paged<SalesDayRow>> {
  const filters = [eq(salesDays.orgId, input.orgId)];
  if (input.storeId) filters.push(eq(salesDays.storeId, input.storeId));
  else if (input.storeIds) filters.push(input.storeIds.length ? inArray(salesDays.storeId, [...input.storeIds]) : sql`false`);
  if (input.status) filters.push(eq(salesDays.status, input.status));
  else if (input.unverified) filters.push(inArray(salesDays.status, [...UNVERIFIED_STATUSES]));
  if (input.from) filters.push(gte(salesDays.businessDate, input.from));
  if (input.to) filters.push(lte(salesDays.businessDate, input.to));
  const where = and(...filters);
  const [c] = await tx.select({ n: sql<number>`count(*)::int` }).from(salesDays).where(where);
  const total = c?.n ?? 0;
  const page = clampPage(input.page, total);
  const rows = await tx
    .select(COLUMNS)
    .from(salesDays)
    .where(where)
    .orderBy(desc(salesDays.businessDate), desc(salesDays.id))
    .limit(LIST_PAGE_SIZE)
    .offset((page - 1) * LIST_PAGE_SIZE);
  return { rows, total, page, pageSize: LIST_PAGE_SIZE };
}

/**
 * T-371 C2 — a figure, when present, is a `Money` brand; an absent one is left unchanged (✎R13).
 * T-375 S3: provenance (`posSourced`) is no longer written here - a typed day is never POS-sourced, and a feed day's
 * figures go through `updateDerivedFigures` inside `withSalesDayDerivation`.
 */
export interface UpdateDraftInput {
  totalSales?: Money;
  unliSales?: Money;
  alaCarteSales?: Money;
  seniorDiscount?: Money;
  pwdDiscount?: Money;
  otherDiscount?: Money;
  comps?: Money;
  serviceCharge?: Money;
  otherCharges?: Money;
  cashCollected?: Money;
  onlineCollected?: Money;
  creditSales?: Money;
}

/**
 * Header edits on an OPEN or SUBMITTED day only. The status predicate is repeated in the WHERE
 * clause on purpose — a concurrent verify() between the caller's read and this write must not
 * silently rewrite the figures a journal entry was posted from. Zero rows affected throws, because
 * an update that changed nothing is indistinguishable from success.
 */
export async function updateDraft(tx: Tx, orgId: string, id: string, patch: UpdateDraftInput): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  const updated = await tx
    .update(salesDays)
    .set({ ...patch, updatedAt: sql`now()` })
    .where(
      and(
        eq(salesDays.id, id),
        eq(salesDays.orgId, orgId),
        inArray(salesDays.status, [...UNVERIFIED_STATUSES]),
      ),
    )
    .returning({ id: salesDays.id });
  if (updated.length === 0) {
    throw recordGone(
      `updateDraft: sales day ${id} does not exist in org ${orgId}, or is not open/submitted`,
      'sales day',
      'open or submitted',
    );
  }
}

// -------------------------------------------------------------------------------------
// T-375 S3 - the derivation seam (R6). A feed day's figures, remitted channel rows and tender rows are written only
// inside `withSalesDayDerivation`; the 0185 triggers refuse the same writes without the flag. `import.ts` is the
// only caller of `updateDerivedFigures` / `replaceRemittedChannels` (guard G1).
// -------------------------------------------------------------------------------------

/**
 * Runs `fn` with the transaction-local flag `app.sales_day_derivation` on, then sets it off - ON SUCCESS ONLY.
 * After an error the transaction is already aborted: another statement would raise 25P02 and hide the real
 * constraint name, and the rollback discards the flag anyway.
 */
export async function withSalesDayDerivation<T>(tx: Tx, fn: () => Promise<T>): Promise<T> {
  await tx.execute(sql`select set_config('app.sales_day_derivation', 'on', true)`);
  const result = await fn();
  await tx.execute(sql`select set_config('app.sales_day_derivation', 'off', true)`);
  return result;
}

/** What a re-import replaces on a feed day: the figures, their provenance and the refunds. */
export interface DerivedFiguresPatch {
  posV1DayFeedId: string;
  posSourcedAt: Date;
  totalSales: Money;
  unliSales: Money;
  alaCarteSales: Money;
  seniorDiscount: Money;
  pwdDiscount: Money;
  otherDiscount: Money;
  comps: Money;
  serviceCharge: Money;
  otherCharges: Money;
  cashCollected: Money;
  onlineCollected: Money;
  creditSales: Money;
  refunds: Money;
}

/** Replaces the figures of an OPEN or SUBMITTED feed day (the status predicate is repeated in the WHERE, as
 *  `updateDraft` does). Status, sign-off and journal columns are not touched. */
export async function updateDerivedFigures(tx: Tx, orgId: string, id: string, patch: DerivedFiguresPatch): Promise<void> {
  const updated = await tx
    .update(salesDays)
    .set({ ...patch, posSourced: true, updatedAt: sql`now()` })
    .where(
      and(
        eq(salesDays.id, id),
        eq(salesDays.orgId, orgId),
        eq(salesDays.source, 'pos_v1_day_feed'),
        inArray(salesDays.status, [...UNVERIFIED_STATUSES]),
      ),
    )
    .returning({ id: salesDays.id });
  if (updated.length === 0) {
    throw recordGone(
      `updateDerivedFigures: sales day ${id} does not exist in org ${orgId}, or is not an open/submitted feed day`,
      'sales day',
      'open or submitted',
    );
  }
}

/**
 * Replaces the day's rows for channels REMITTED DAILY (what POS's till money lands in) and leaves every other channel
 * row (platform sales, R8) exactly as it is.
 */
export async function replaceRemittedChannels(tx: Tx, orgId: string, salesDayId: string, rows: InsertChannelInput[]): Promise<void> {
  await tx.execute(sql`
    delete from sales_day_channels
     where sales_day_id = ${salesDayId}
       and channel_id in (select id from sales_channels where org_id = ${orgId} and is_remitted_daily)`);
  if (rows.length === 0) return;
  const values: (SafeInsert<typeof salesDayChannels> & { amount: Money })[] = rows.map((r) => ({
    salesDayId,
    channelId: r.channelId,
    amount: r.amount,
    noSales: r.noSales,
  }));
  await tx.insert(salesDayChannels).values(values);
}

/**
 * The store row under `FOR KEY SHARE` (R13). A typed create or edit takes it before it reads the store's link:
 * `linkStoreToPos` holds the same row `FOR UPDATE`, which conflicts, so a typed write and a link of the one store
 * serialize. Returns the store's name (for the refusal sentence).
 */
export async function lockStoreKeyShare(tx: Tx, orgId: string, storeId: string): Promise<{ id: string; name: string } | undefined> {
  const [row] = await tx
    .select({ id: stores.id, name: stores.name })
    .from(stores)
    .where(and(eq(stores.orgId, orgId), eq(stores.id, storeId)))
    .limit(1)
    .for('key share');
  return row;
}

export async function markSubmitted(tx: Tx, orgId: string, id: string, submittedBy: string): Promise<void> {
  const updated = await tx
    .update(salesDays)
    .set({ status: 'submitted', submittedBy, submittedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(salesDays.id, id), eq(salesDays.orgId, orgId), eq(salesDays.status, 'open')))
    .returning({ id: salesDays.id });
  if (updated.length === 0) {
    throw recordGone(`markSubmitted: sales day ${id} does not exist in org ${orgId}, or is not open`, 'sales day', 'open');
  }
}

export async function markVerified(
  tx: Tx,
  orgId: string,
  id: string,
  input: { verifiedBy: string; journalEntryId: string },
): Promise<void> {
  const updated = await tx
    .update(salesDays)
    .set({
      status: 'verified',
      verifiedBy: input.verifiedBy,
      verifiedAt: sql`now()`,
      journalEntryId: input.journalEntryId,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(salesDays.id, id),
        eq(salesDays.orgId, orgId),
        eq(salesDays.status, 'submitted'),
      ),
    )
    .returning({ id: salesDays.id });
  if (updated.length === 0) {
    throw recordGone(`markVerified: sales day ${id} does not exist in org ${orgId}, or is not submitted`, 'sales day', 'submitted');
  }
}

export async function markVoided(
  tx: Tx,
  orgId: string,
  id: string,
  input: { voidedBy: string; voidReason: string },
): Promise<void> {
  const updated = await tx
    .update(salesDays)
    .set({ status: 'voided', voidedBy: input.voidedBy, voidedAt: sql`now()`, voidReason: input.voidReason, updatedAt: sql`now()` })
    .where(and(eq(salesDays.id, id), eq(salesDays.orgId, orgId), eq(salesDays.status, 'verified')))
    .returning({ id: salesDays.id });
  if (updated.length === 0) {
    throw recordGone(`markVoided: sales day ${id} does not exist in org ${orgId}, or is not verified`, 'sales day', 'verified');
  }
}

/**
 * T-369 S3 / R3 - withdraw an UNVERIFIED day: `voided`, with who and why, and no journal entry (an
 * unverified day posted nothing). The status predicate is repeated in the WHERE, as `updateDraft`
 * does, so a verify that committed between the caller's read and this write is a refusal, not a
 * void of a day that has since posted.
 */
export async function markUnverifiedVoided(
  tx: Tx,
  orgId: string,
  id: string,
  input: { voidedBy: string; voidReason: string },
): Promise<void> {
  const updated = await tx
    .update(salesDays)
    .set({ status: 'voided', voidedBy: input.voidedBy, voidedAt: sql`now()`, voidReason: input.voidReason, updatedAt: sql`now()` })
    .where(and(eq(salesDays.id, id), eq(salesDays.orgId, orgId), inArray(salesDays.status, [...UNVERIFIED_STATUSES])))
    .returning({ id: salesDays.id });
  if (updated.length === 0) {
    // The caller holds the row lock, so reaching here means the day moved between its read and this
    // write - say so plainly rather than with the generic "does not exist" text.
    throw refuse(
      `markUnverifiedVoided: sales day ${id} does not exist in org ${orgId}, or is not open/submitted`,
      'This sales day was verified or withdrawn by someone else a moment ago. Reload the page to see where it stands.',
    );
  }
}

/** Whether a POSTED remittance has an allocation on this store's business date (any account, or legacy NULL — DEF-1107) — cash handed over and
 *  counted against that date. Re-entering a withdrawn date while one stands would let a second day claim
 *  money the first was already settled with (T-369 S7 audit). */
export async function hasPostedHandoverOn(tx: Tx, orgId: string, storeId: string, businessDate: string): Promise<boolean> {
  const rows = (await tx.execute(sql`
    select 1 from remittance_allocations ra join remittances r on r.id = ra.remittance_id
     where r.org_id = ${orgId} and r.store_id = ${storeId} and r.status = 'posted' and ra.business_date = ${businessDate}
     limit 1`)) as unknown as unknown[];
  return rows.length > 0;
}

export interface WithdrawBlockers {
  /** An `order_wastages` row recorded against this day. */
  wastage: boolean;
  /** A POSTED remittance with an allocation on this day (by id, or by this store's date). */
  remittance: boolean;
  /** T-594 DEF-877: a POSTED channel settlement against this day (a voided one does not count). */
  channelSettlement: boolean;
}

/**
 * T-369 S3 / R3 - what else hangs off this day, read-only, one query each. Withdrawing a day that
 * still carries one of these would leave the dependent pointing at a voided day, so the domain
 * refuses and names it; nothing is reversed automatically.
 */
export async function withdrawBlockers(
  tx: Tx,
  orgId: string,
  day: { id: string; storeId: string; businessDate: string },
): Promise<WithdrawBlockers> {
  const exists = async (query: ReturnType<typeof sql>): Promise<boolean> => {
    const rows = (await tx.execute(query)) as unknown as unknown[];
    return rows.length > 0;
  };
  const wastage = await exists(sql`
    select 1 from order_wastages where org_id = ${orgId} and sales_day_id = ${day.id} limit 1`);
  const remittance = await exists(sql`
    select 1 from remittance_allocations ra join remittances r on r.id = ra.remittance_id
     where r.org_id = ${orgId} and r.status = 'posted'
       and (ra.sales_day_id = ${day.id} or (r.store_id = ${day.storeId} and ra.business_date = ${day.businessDate}))
     limit 1`);
  const channelSettlement = await exists(sql`
    select 1 from channel_settlements where org_id = ${orgId} and status = 'posted' and sales_day_id = ${day.id} limit 1`);
  return { wastage, remittance, channelSettlement };
}

// -------------------------------------------------------------------------------------
// The channel split
// -------------------------------------------------------------------------------------

export interface SalesDayChannelRow {
  id: string;
  channelId: string;
  channelName: string;
  isRemittedDaily: boolean;
  receivableAccountCode: string | null;
  /** T-606: the delivery platform the channel is, or null (a platform channel must post to the channel receivable). */
  platform: 'grab' | 'foodpanda' | null;
  amount: string;
  noSales: boolean;
}

/**
 * ⭐ Joined to the channel's own configuration, so `isRemittedDaily` is read from the ONE place it
 * is defined. That is what lets the remitted / non-remitted totals be derived rather than stored,
 * and it is why v1's stored non-remitted-total field has no counterpart here — on a v1 day
 * document that field silently held a copy of the day's own total (docs/GLOSSARY.md).
 */
export async function getChannelsForDay(tx: Tx, salesDayId: string): Promise<SalesDayChannelRow[]> {
  return tx
    .select({
      id: salesDayChannels.id,
      channelId: salesDayChannels.channelId,
      channelName: salesChannels.name,
      isRemittedDaily: salesChannels.isRemittedDaily,
      receivableAccountCode: salesChannels.receivableAccountCode,
      platform: salesChannels.platform,
      amount: salesDayChannels.amount,
      noSales: salesDayChannels.noSales,
    })
    .from(salesDayChannels)
    .innerJoin(salesChannels, eq(salesChannels.id, salesDayChannels.channelId))
    .where(eq(salesDayChannels.salesDayId, salesDayId))
    .orderBy(asc(salesChannels.name));
}

/**
 * T-618 (DEF-926): share-locks the channel rows a day posts to (in id order), so a channel edit or retire that holds the row lock finishes first, and verify then posts
 * on the receivable the channel has NOW, not the one it had when the guard read the balance.
 */
export async function shareLockChannelsOfDay(tx: Tx, salesDayId: string): Promise<void> {
  await tx.execute(sql`
    select 1 from sales_channels where id in (select channel_id from sales_day_channels where sales_day_id = ${salesDayId})
    order by id for share
  `);
}

/** T-371 C2 — `amount` is a `Money` brand. */
export interface InsertChannelInput {
  channelId: string;
  amount: Money;
  noSales: boolean;
}

export async function replaceChannels(tx: Tx, salesDayId: string, rows: InsertChannelInput[]): Promise<void> {
  await tx.delete(salesDayChannels).where(eq(salesDayChannels.salesDayId, salesDayId));
  if (rows.length === 0) return;
  const values: (SafeInsert<typeof salesDayChannels> & { amount: Money })[] = rows.map((r) => ({
    salesDayId,
    channelId: r.channelId,
    amount: r.amount,
    noSales: r.noSales,
  }));
  await tx.insert(salesDayChannels).values(values);
}

// -------------------------------------------------------------------------------------
// ⭐ Tenders — WHERE the online money landed (DEF-068)
//
// ⚠️ Deliberately a separate pair from the channel functions above, not a widening of them.
// A channel says where the sale came FROM; a tender says where the money WENT. They are
// orthogonal, and folding them into one shape is precisely the conflation that let v2 ship
// without the second axis at all.
// -------------------------------------------------------------------------------------

export interface SalesDayTenderRow {
  id: string;
  moneyAccountId: string;
  moneyAccountName: string;
  custodian: string;
  amount: string;
}

export async function getTendersForDay(tx: Tx, salesDayId: string): Promise<SalesDayTenderRow[]> {
  return tx
    .select({
      id: salesDayTenders.id,
      moneyAccountId: salesDayTenders.moneyAccountId,
      moneyAccountName: moneyAccounts.name,
      custodian: moneyAccounts.custodian,
      amount: salesDayTenders.amount,
    })
    .from(salesDayTenders)
    .innerJoin(moneyAccounts, eq(moneyAccounts.id, salesDayTenders.moneyAccountId))
    .where(eq(salesDayTenders.salesDayId, salesDayId))
    .orderBy(asc(moneyAccounts.name));
}

/** T-371 C2 — `amount` is a `Money` brand. */
export interface InsertTenderInput {
  moneyAccountId: string;
  amount: Money;
}

/** Replace-wholesale, the same technique `replaceChannels` uses: a day's tender breakdown is
 *  one fact, and diffing rows would let a stale wallet survive an edit. */
export async function replaceTenders(
  tx: Tx,
  salesDayId: string,
  rows: InsertTenderInput[],
): Promise<void> {
  await tx.delete(salesDayTenders).where(eq(salesDayTenders.salesDayId, salesDayId));
  if (rows.length === 0) return;
  const values: (SafeInsert<typeof salesDayTenders> & { amount: Money })[] = rows.map((r) => ({
    salesDayId,
    moneyAccountId: r.moneyAccountId,
    amount: r.amount,
  }));
  await tx.insert(salesDayTenders).values(values);
}

// -------------------------------------------------------------------------------------
// T-375 S4 (R8) - platform sales: the typed, removable seam. A platform row is a `sales_day_channels` row for a
// NON-remitted channel of a feed day; the 0185 trigger lets it be written without the derivation flag while the day
// is open or submitted. `domain/sales-days/platform.ts` is the only caller.
// -------------------------------------------------------------------------------------

/** The day's channel rows for the given channels, as they stand. */
export async function getChannelRowsFor(tx: Tx, salesDayId: string, channelIds: string[]): Promise<{ channelId: string; amount: string; noSales: boolean }[]> {
  if (channelIds.length === 0) return [];
  return tx
    .select({ channelId: salesDayChannels.channelId, amount: salesDayChannels.amount, noSales: salesDayChannels.noSales })
    .from(salesDayChannels)
    .where(and(eq(salesDayChannels.salesDayId, salesDayId), inArray(salesDayChannels.channelId, channelIds)));
}

/**
 * Replaces the day's rows for exactly these (non-remitted) channels: each listed channel's row is deleted, then
 * written again unless it carries nothing (a zero that is not a confirmed "no sales" clears the row). Other channel
 * rows are never touched.
 */
export async function replacePlatformChannelRows(tx: Tx, salesDayId: string, rows: InsertChannelInput[]): Promise<void> {
  if (rows.length === 0) return;
  await tx
    .delete(salesDayChannels)
    .where(and(eq(salesDayChannels.salesDayId, salesDayId), inArray(salesDayChannels.channelId, rows.map((r) => r.channelId))));
  const values: (SafeInsert<typeof salesDayChannels> & { amount: Money })[] = rows
    .filter((r) => r.noSales || !isZero(r.amount))
    .map((r) => ({ salesDayId, channelId: r.channelId, amount: r.amount, noSales: r.noSales }));
  if (values.length > 0) await tx.insert(salesDayChannels).values(values);
}

/** T-692: how many days at these stores wait for verification (status 'submitted'): a real count, not the length of a capped list. */
export async function countSubmittedAtStores(tx: Tx, orgId: string, storeIds: readonly string[]): Promise<number> {
  if (storeIds.length === 0) return 0;
  const rows = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(salesDays)
    .where(and(eq(salesDays.orgId, orgId), inArray(salesDays.storeId, [...storeIds]), eq(salesDays.status, 'submitted')));
  return Number(rows[0]?.n ?? 0);
}

/** T-726 (0329): sets or clears the day's plain-text note (the caller has trimmed it and checked the 1000-character limit). Open or submitted days only, like every edit. */
export async function setNote(tx: Tx, orgId: string, id: string, note: string | null): Promise<void> {
  const updated = await tx
    .update(salesDays)
    .set({ note, updatedAt: sql`now()` })
    .where(and(eq(salesDays.id, id), eq(salesDays.orgId, orgId), inArray(salesDays.status, [...UNVERIFIED_STATUSES])))
    .returning({ id: salesDays.id });
  if (updated.length === 0) {
    throw recordGone(`setNote: sales day ${id} does not exist in org ${orgId}, or is not open/submitted`, 'sales day', 'open or submitted');
  }
}
