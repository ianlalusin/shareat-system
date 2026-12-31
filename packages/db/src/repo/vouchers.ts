/**
 * T-729 (migration 0327) - the only place SQL is written for one-time promo and complaint vouchers: `voucher_batches` and `vouchers`.
 * docs/tasks/729-promo-and-complaint-vouchers.md.
 *
 * Every function filters by org explicitly as well as by RLS. Times are the DATABASE's clock (`now()`). A voucher is EXPIRED when it is `active` and `now() > batch.expires_at`:
 * expiry is derived here (`expired` in the row), never stored. A code is looked up by its text only to redeem; no function logs it.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { LIST_PAGE_SIZE, clampPage, searchCondition, type Paged } from './list-search';
import { voucherBatches, vouchers, type VoucherReason } from '../../schema/vouchers';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => r as Row[];

export interface VoucherBatchRow {
  readonly id: string;
  readonly orgId: string;
  readonly reason: VoucherReason;
  readonly name: string;
  readonly menuItemId: string;
  readonly storeIds: string[] | null;
  readonly expiresAt: Date;
  readonly issuedBy: string;
  readonly createdAt: Date;
}

const batchOf = (r: Row): VoucherBatchRow => ({
  id: String(r.id),
  orgId: String(r.org_id),
  reason: r.reason as VoucherReason,
  name: String(r.name),
  menuItemId: String(r.menu_item_id),
  storeIds: (r.store_ids as string[] | null) ?? null,
  expiresAt: new Date(r.expires_at as string | Date),
  issuedBy: String(r.issued_by),
  createdAt: new Date(r.created_at as string | Date),
});

/** A voucher with its batch and the database's verdict on expiry. */
export interface VoucherLookup {
  readonly id: string;
  readonly orgId: string;
  readonly batchId: string;
  readonly status: 'active' | 'used' | 'cancelled';
  readonly usedStoreId: string | null;
  readonly usedStoreName: string | null;
  readonly usedAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly reason: VoucherReason;
  readonly batchName: string;
  readonly menuItemId: string;
  readonly storeIds: string[] | null;
  readonly expiresAt: Date;
  /** `active` and past the batch's expiry (the database clock). */
  readonly expired: boolean;
}

const lookupOf = (r: Row): VoucherLookup => ({
  id: String(r.id),
  orgId: String(r.org_id),
  batchId: String(r.batch_id),
  status: r.status as VoucherLookup['status'],
  usedStoreId: (r.used_store_id as string | null) ?? null,
  usedStoreName: (r.used_store_name as string | null) ?? null,
  usedAt: r.used_at ? new Date(r.used_at as string | Date) : null,
  cancelledAt: r.cancelled_at ? new Date(r.cancelled_at as string | Date) : null,
  reason: r.reason as VoucherReason,
  batchName: String(r.batch_name),
  menuItemId: String(r.menu_item_id),
  storeIds: (r.store_ids as string[] | null) ?? null,
  expiresAt: new Date(r.expires_at as string | Date),
  expired: r.expired === true,
});

const LOOKUP_SELECT = sql`
  select v.id, v.org_id, v.batch_id, v.status, v.used_store_id, us.name as used_store_name, v.used_at, v.cancelled_at,
         b.reason, b.name as batch_name, b.menu_item_id, b.store_ids, b.expires_at,
         (v.status = 'active' and now() > b.expires_at) as expired
    from vouchers v
    join voucher_batches b on b.org_id = v.org_id and b.id = v.batch_id
    left join stores us on us.id = v.used_store_id`;

/** The database's clock, for building an expiry relative to now in tests and screens. */
export async function dbNow(tx: Tx): Promise<Date> {
  const [r] = rowsOf(await tx.execute(sql`select now() as now`));
  return new Date(r!.now as string | Date);
}

export async function insertBatch(
  tx: Tx,
  o: { orgId: string; reason: VoucherReason; name: string; menuItemId: string; storeIds: string[] | null; expiresAt: Date; issuedBy: string },
): Promise<VoucherBatchRow> {
  const [row] = await tx
    .insert(voucherBatches)
    .values({ orgId: o.orgId, reason: o.reason, name: o.name, menuItemId: o.menuItemId, storeIds: o.storeIds, expiresAt: o.expiresAt, issuedBy: o.issuedBy })
    .returning();
  const r = row!;
  return { id: r.id, orgId: r.orgId, reason: r.reason, name: r.name, menuItemId: r.menuItemId, storeIds: r.storeIds ?? null, expiresAt: r.expiresAt, issuedBy: r.issuedBy, createdAt: r.createdAt };
}

/** Inserts the codes that are free in the organisation and returns the ones that went in (a collision with an existing code is skipped, not an error). */
export async function insertCodes(tx: Tx, orgId: string, batchId: string, codes: readonly string[]): Promise<string[]> {
  if (codes.length === 0) return [];
  const inserted = await tx
    .insert(vouchers)
    .values(codes.map((code) => ({ orgId, batchId, code })))
    .onConflictDoNothing({ target: [vouchers.orgId, vouchers.code] })
    .returning({ code: vouchers.code });
  return inserted.map((r) => r.code);
}

/** A voucher by its code, locked for the redeem. Undefined when no such code. */
export async function findByCodeForUpdate(tx: Tx, orgId: string, code: string): Promise<VoucherLookup | undefined> {
  // FOR UPDATE OF v: the voucher row only, so two cashiers redeeming the same code queue here and the second reads the first's answer.
  const [r] = rowsOf(await tx.execute(sql`${LOOKUP_SELECT} where v.org_id = ${orgId} and v.code = ${code} for update of v`));
  return r ? lookupOf(r) : undefined;
}

export async function getVoucherForUpdate(tx: Tx, orgId: string, voucherId: string): Promise<VoucherLookup | undefined> {
  const [r] = rowsOf(await tx.execute(sql`${LOOKUP_SELECT} where v.org_id = ${orgId} and v.id = ${voucherId} for update of v`));
  return r ? lookupOf(r) : undefined;
}

export async function getBatch(tx: Tx, orgId: string, batchId: string): Promise<VoucherBatchRow | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select * from voucher_batches where org_id = ${orgId} and id = ${batchId}`));
  return r ? batchOf(r) : undefined;
}

/** Marks an ACTIVE voucher used. Returns false when it was not active any more (a racing redeem or a cancel won). */
export async function markUsed(tx: Tx, orgId: string, voucherId: string, o: { storeId: string; sessionId: string; lineId: string; by: string }): Promise<boolean> {
  const done = await tx
    .update(vouchers)
    .set({ status: 'used', usedStoreId: o.storeId, usedSessionId: o.sessionId, usedLineId: o.lineId, usedBy: o.by, usedAt: sql`now()` })
    .where(and(eq(vouchers.orgId, orgId), eq(vouchers.id, voucherId), eq(vouchers.status, 'active')))
    .returning({ id: vouchers.id });
  return done.length === 1;
}

export interface FreedVoucher {
  readonly voucherId: string;
  readonly storeId: string;
  readonly sessionId: string;
  readonly lineId: string;
}

const idList = (ids: readonly string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
const byWhere = (by: { lineIds: readonly string[] } | { sessionId: string }) => ('lineIds' in by ? sql`used_line_id in (${idList(by.lineIds)})` : sql`used_session_id = ${by.sessionId}`);

/**
 * Returns a USED voucher to `active` (an unpaid line removed, or an unpaid session voided). `lineIds` frees the vouchers redeemed on those lines; `sessionId` frees every voucher
 * redeemed on that session. Never touches a cancelled or active voucher. The caller has checked the bill is unpaid.
 */
export async function freeUsed(tx: Tx, orgId: string, by: { lineIds: readonly string[] } | { sessionId: string }): Promise<number> {
  if ('lineIds' in by && by.lineIds.length === 0) return 0;
  const freed = rowsOf(
    await tx.execute(sql`
      update vouchers set status = 'active', used_store_id = null, used_session_id = null, used_line_id = null, used_by = null, used_at = null
       where org_id = ${orgId} and status = 'used' and ${byWhere(by)}
      returning id`),
  );
  return freed.length;
}

/** The used vouchers of a session or of some lines, read BEFORE freeing them so the audit can say where. */
export async function usedOn(tx: Tx, orgId: string, by: { lineIds: readonly string[] } | { sessionId: string }): Promise<FreedVoucher[]> {
  if ('lineIds' in by && by.lineIds.length === 0) return [];
  const rows = rowsOf(await tx.execute(sql`select id, used_store_id, used_session_id, used_line_id from vouchers where org_id = ${orgId} and status = 'used' and ${byWhere(by)}`));
  return rows.map((r) => ({ voucherId: String(r.id), storeId: String(r.used_store_id), sessionId: String(r.used_session_id), lineId: String(r.used_line_id) }));
}

/** Cancels one voucher that is still active (a used or already-cancelled one is left). Returns false when nothing changed. */
export async function cancelOne(tx: Tx, orgId: string, voucherId: string, by: string): Promise<boolean> {
  const done = await tx
    .update(vouchers)
    .set({ status: 'cancelled', cancelledBy: by, cancelledAt: sql`now()` })
    .where(and(eq(vouchers.orgId, orgId), eq(vouchers.id, voucherId), eq(vouchers.status, 'active')))
    .returning({ id: vouchers.id });
  return done.length === 1;
}

/** Cancels every unused (active) voucher of a batch; returns how many. */
export async function cancelUnusedOfBatch(tx: Tx, orgId: string, batchId: string, by: string): Promise<number> {
  const done = await tx
    .update(vouchers)
    .set({ status: 'cancelled', cancelledBy: by, cancelledAt: sql`now()` })
    .where(and(eq(vouchers.orgId, orgId), eq(vouchers.batchId, batchId), eq(vouchers.status, 'active')))
    .returning({ id: vouchers.id });
  return done.length;
}

export interface BatchSummary extends VoucherBatchRow {
  readonly itemName: string;
  readonly issued: number;
  readonly used: number;
  readonly expired: number;
  readonly cancelled: number;
  readonly active: number;
  /** Food cost booked for the batch: the sum of its `pos_voucher_usage` postings to 6650, as a decimal string. */
  readonly foodCost: string;
}

export interface BatchesFilter {
  /** One batch by id (the detail page), whatever its date. */
  id?: string;
  /** Created-at range as instants: `fromAt` included, `toAt` excluded. */
  fromAt?: Date;
  toAt?: Date;
  /** The batch name (every word, case-insensitive). */
  q?: string;
  page?: number;
}

/**
 * T-737 S4: one page (50) of the organisation's batches, newest first, with its counts and the food cost booked. Expired = active and past expiry.
 * The date range is served by voucher_batches_org_idx (org_id, created_at); the counts are aggregated for the page's batches only.
 */
export async function listBatches(tx: Tx, orgId: string, f: BatchesFilter = {}): Promise<Paged<BatchSummary>> {
  const name = searchCondition(f.q ?? '', [sql`lower(b.name)`]);
  const where = sql`b.org_id = ${orgId}
         ${f.id ? sql`and b.id = ${f.id}` : sql``}
         ${f.fromAt ? sql`and b.created_at >= ${f.fromAt.toISOString()}::timestamptz` : sql``}
         ${f.toAt ? sql`and b.created_at < ${f.toAt.toISOString()}::timestamptz` : sql``}
         ${name ? sql`and ${name}` : sql``}`;
  const [cnt] = rowsOf(await tx.execute(sql`select count(*)::int as n from voucher_batches b where ${where}`));
  const total = Number(cnt?.n ?? 0);
  const page = clampPage(f.page ?? 1, total);
  const rows = rowsOf(
    await tx.execute(sql`
      select b.*, mi.name as item_name,
             count(v.id)::int as issued,
             count(v.id) filter (where v.status = 'used')::int as used,
             count(v.id) filter (where v.status = 'active' and now() > b.expires_at)::int as expired,
             count(v.id) filter (where v.status = 'cancelled')::int as cancelled,
             count(v.id) filter (where v.status = 'active' and now() <= b.expires_at)::int as active,
             coalesce((
               select sum(jl.debit - jl.credit) from journal_entries je
                 join journal_lines jl on jl.entry_id = je.id
                 join accounts a on a.id = jl.account_id
                where je.org_id = b.org_id and je.source_type = 'pos_voucher_usage' and je.status <> 'draft' and a.code = '6650'
                  and split_part(je.source_id, ':', 1)::uuid in (select v2.id from vouchers v2 where v2.org_id = b.org_id and v2.batch_id = b.id)
             ), 0)::text as food_cost
        from voucher_batches b
        join menu_items mi on mi.org_id = b.org_id and mi.id = b.menu_item_id
        left join vouchers v on v.org_id = b.org_id and v.batch_id = b.id
       where ${where}
       group by b.id, mi.name
       order by b.created_at desc, b.id desc
       limit ${LIST_PAGE_SIZE} offset ${(page - 1) * LIST_PAGE_SIZE}`),
  );
  const mapped = rows.map((r) => ({
    ...batchOf(r),
    itemName: String(r.item_name),
    issued: Number(r.issued),
    used: Number(r.used),
    expired: Number(r.expired),
    cancelled: Number(r.cancelled),
    active: Number(r.active),
    foodCost: String(r.food_cost),
  }));
  return { rows: mapped, total, page, pageSize: LIST_PAGE_SIZE };
}

export interface VoucherListRow {
  readonly id: string;
  readonly code: string;
  readonly status: 'active' | 'used' | 'cancelled';
  readonly expired: boolean;
  readonly usedStoreName: string | null;
  readonly usedAt: Date | null;
  readonly usedByName: string | null;
  readonly cancelledAt: Date | null;
}

/** The codes of one batch (the batch detail table, print and CSV). The code text is returned here on purpose: this is the owner's own list. */
export async function listCodes(tx: Tx, orgId: string, batchId: string): Promise<VoucherListRow[]> {
  const rows = rowsOf(
    await tx.execute(sql`
      select v.id, v.code, v.status, (v.status = 'active' and now() > b.expires_at) as expired, us.name as used_store_name, v.used_at, p.display_name as used_by_name, v.cancelled_at
        from vouchers v
        join voucher_batches b on b.org_id = v.org_id and b.id = v.batch_id
        left join stores us on us.id = v.used_store_id
        left join persons p on p.org_id = v.org_id and p.id = v.used_by
       where v.org_id = ${orgId} and v.batch_id = ${batchId}
       order by v.created_at, v.code`),
  );
  return rows.map((r) => ({
    id: String(r.id),
    code: String(r.code),
    status: r.status as VoucherListRow['status'],
    expired: r.expired === true,
    usedStoreName: (r.used_store_name as string | null) ?? null,
    usedAt: r.used_at ? new Date(r.used_at as string | Date) : null,
    usedByName: (r.used_by_name as string | null) ?? null,
    cancelledAt: r.cancelled_at ? new Date(r.cancelled_at as string | Date) : null,
  }));
}

export interface MonthSummaryRow {
  readonly reason: VoucherReason;
  readonly storeId: string;
  readonly storeName: string;
  readonly used: number;
  readonly foodCost: string;
}

/** One month (business dates `from` .. `to` inclusive): vouchers used, and the food cost booked on entries dated in it, by reason and store.
 *  DEF-1120: a use counts on the business day its cost was booked (a sale at 01:00 belongs to the day before), else on the day it was used. */
export async function monthSummary(tx: Tx, orgId: string, from: string, to: string): Promise<MonthSummaryRow[]> {
  const rows = rowsOf(
    await tx.execute(sql`
      with booked as (
        select split_part(source_id, ':', 1)::uuid as voucher_id, min(entry_date) as day
          from journal_entries
         where org_id = ${orgId} and source_type = 'pos_voucher_usage' and status <> 'draft'
         group by 1
      ), used as (
        select b.reason, v.used_store_id as store_id, count(*)::int as n
          from vouchers v join voucher_batches b on b.org_id = v.org_id and b.id = v.batch_id
          left join booked k on k.voucher_id = v.id
         where v.org_id = ${orgId} and v.status = 'used'
           and coalesce(k.day, (v.used_at at time zone 'Asia/Manila')::date) between ${from}::date and ${to}::date
         group by b.reason, v.used_store_id
      ), cost as (
        select b.reason, jl.store_id, sum(jl.debit - jl.credit) as amount
          from journal_entries je
          join journal_lines jl on jl.entry_id = je.id
          join accounts a on a.id = jl.account_id
          join vouchers v on v.org_id = je.org_id and v.id = split_part(je.source_id, ':', 1)::uuid
          join voucher_batches b on b.org_id = v.org_id and b.id = v.batch_id
         where je.org_id = ${orgId} and je.source_type = 'pos_voucher_usage' and je.status <> 'draft' and a.code = '6650'
           and je.entry_date between ${from}::date and ${to}::date
         group by b.reason, jl.store_id
      )
      select coalesce(u.reason, c.reason) as reason, coalesce(u.store_id, c.store_id) as store_id, s.name as store_name,
             coalesce(u.n, 0)::int as used, coalesce(c.amount, 0)::text as food_cost
        from used u full join cost c on c.reason = u.reason and c.store_id = u.store_id
        join stores s on s.id = coalesce(u.store_id, c.store_id)
       order by 1, s.name`),
  );
  return rows.map((r) => ({ reason: r.reason as VoucherReason, storeId: String(r.store_id), storeName: String(r.store_name), used: Number(r.used), foodCost: String(r.food_cost) }));
}

/** The stores of the organisation that exist, from a list of ids (to refuse a batch that names a store of another organisation). */
export async function countStoresOfOrg(tx: Tx, orgId: string, storeIds: readonly string[]): Promise<number> {
  if (storeIds.length === 0) return 0;
  const [r] = rowsOf(await tx.execute(sql`select count(*)::int as n from stores where org_id = ${orgId} and id in (${idList(storeIds)})`));
  return Number(r?.n ?? 0);
}

export interface BatchItem {
  readonly id: string;
  readonly name: string;
  readonly itemType: string;
}

export async function getItem(tx: Tx, orgId: string, itemId: string): Promise<BatchItem | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select id, name, item_type from menu_items where org_id = ${orgId} and id = ${itemId}`));
  return r ? { id: String(r.id), name: String(r.name), itemType: String(r.item_type) } : undefined;
}

/** The active a-la-carte items of the organisation, for the Issue dialog's searchable list. */
export async function listALaCarteItems(tx: Tx, orgId: string): Promise<BatchItem[]> {
  const rows = rowsOf(await tx.execute(sql`select id, name, item_type from menu_items where org_id = ${orgId} and item_type = 'a_la_carte' order by name`));
  return rows.map((r) => ({ id: String(r.id), name: String(r.name), itemType: String(r.item_type) }));
}
