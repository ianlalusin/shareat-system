/**
 * Low stock, thresholds, the auto-order draft, and the order thread — T-175's SQL.
 *
 * ⭐ **`lowStock` is a QUERY, every time.** There is no cached list and no alert table. That is
 * DEF-075's rule, and it bites harder here than usual: a stale low-stock alert is indistinguishable
 * from a real one, so the person reading it cannot tell whether to act.
 */
import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { LIST_PAGE_SIZE, clampPage, searchCondition, type Paged } from './list-search';
import { items } from '../../schema/items';
import { storeItemThresholds, tradeOrderMessages } from '../../schema/item-thresholds';
import { stockMovements } from '../../schema/stock-ledger';
import { commissaryItemOfferings, commissaryLinks } from '../../schema/commissary';
import { tradeOrderLines, tradeOrders } from '../../schema/trade';
import { money, type Money, type Quantity } from '@shareat/core/money';
import type { Tx } from '../client';
import type { SafeInsert } from './numeric-input';

export interface LowStockRow {
  readonly itemId: string;
  readonly itemName: string;
  readonly baseUnit: string;
  readonly onHand: string;
  readonly threshold: string;
  /** `threshold − onHand`, never below zero. What the suggestion is computed from. */
  readonly shortfall: string;
}

/**
 * Items at or below their threshold, worst shortfall first.
 *
 * ⭐ **On-hand is summed across the store's LOCATIONS before comparing** — v1's behaviour and the
 * right one. A branch with three kilos in the kitchen and one in the stockroom has four kilos; a
 * per-room comparison would cry low stock while a shelf next door is full.
 *
 * ⚠️ An item with **no threshold row does not appear here**. That is not an oversight to paper over
 * with a default: no threshold is a different state from a threshold of zero, and it is surfaced as
 * a finding (`itemHasNoThreshold`) so it nags a manager instead of hiding.
 */
export async function lowStock(tx: Tx, orgId: string, storeId: string): Promise<LowStockRow[]> {
  return (await lowStockForStores(tx, orgId, [storeId])).map(({ storeId: _store, ...row }) => row);
}

export interface LowStockStoreRow extends LowStockRow {
  readonly storeId: string;
}

/**
 * T-602 S6-7: `lowStock` for SEVERAL stores in one query (the dashboard asked once per store). Same rule, same rows per store; each row carries its `storeId`.
 * Worst shortfall first, then name, then store (the store key only breaks a tie between two stores' rows).
 */
export async function lowStockForStores(tx: Tx, orgId: string, storeIds: readonly string[]): Promise<LowStockStoreRow[]> {
  if (storeIds.length === 0) return [];
  const ids = sql.join(storeIds.map((id) => sql`${id}`), sql`, `);
  const rows = await tx.execute(sql`
    with on_hand as (
      select ${stockMovements.storeId} as store_id,
             ${stockMovements.itemId} as item_id,
             coalesce(sum(${stockMovements.quantity}), 0) as qty
      from ${stockMovements}
      where ${stockMovements.orgId} = ${orgId} and ${stockMovements.storeId} in (${ids})
      group by ${stockMovements.storeId}, ${stockMovements.itemId}
    )
    select t.store_id                                  as "storeId",
           t.item_id                                   as "itemId",
           i.name                                      as "itemName",
           i.base_unit                                 as "baseUnit",
           coalesce(h.qty, 0)::text                    as "onHand",
           t.low_stock_threshold::text                 as "threshold",
           greatest(t.low_stock_threshold - coalesce(h.qty, 0), 0)::text as "shortfall"
    from ${storeItemThresholds} t
    join ${items} i on i.id = t.item_id
    left join on_hand h on h.store_id = t.store_id and h.item_id = t.item_id
    where t.org_id = ${orgId}
      and t.store_id in (${ids})
      and i.status = 'active'
      and coalesce(h.qty, 0) <= t.low_stock_threshold
    order by (t.low_stock_threshold - coalesce(h.qty, 0)) desc, i.name asc, t.store_id asc
  `);
  return rows as unknown as LowStockStoreRow[];
}

/**
 * ⚠️ Active items with stock movement in this store but NO threshold row — the finding's input.
 *
 * ⭐ This is the replacement for v1's forcing function, which blocked a usage post until somebody
 * filled a setting in. **It nags a manager instead of blocking a cook at 11pm**, which is the same
 * information reaching the person who can act on it rather than the person who cannot.
 */
export async function itemsWithoutThreshold(tx: Tx, orgId: string, storeId: string): Promise<{ itemId: string; itemName: string }[]> {
  const rows = await tx.execute(sql`
    select distinct m.item_id as "itemId", i.name as "itemName"
    from ${stockMovements} m
    join ${items} i on i.id = m.item_id
    left join ${storeItemThresholds} t on t.store_id = m.store_id and t.item_id = m.item_id
    where m.org_id = ${orgId} and m.store_id = ${storeId}
      and i.status = 'active' and t.id is null
    order by i.name asc
  `);
  return rows as unknown as { itemId: string; itemName: string }[];
}

export async function setThreshold(
  tx: Tx,
  input: Pick<SafeInsert<typeof storeItemThresholds>, 'orgId' | 'storeId' | 'itemId' | 'setBy'> & {
    /** T-371 C2 — `low_stock_threshold` is (14,3). */
    threshold: Quantity;
  },
): Promise<void> {
  await tx
    .insert(storeItemThresholds)
    .values({
      orgId: input.orgId, storeId: input.storeId, itemId: input.itemId,
      lowStockThreshold: input.threshold, setBy: input.setBy,
    })
    .onConflictDoUpdate({
      target: [storeItemThresholds.storeId, storeItemThresholds.itemId],
      set: { lowStockThreshold: input.threshold, setBy: input.setBy, updatedAt: new Date() },
    });
}

export async function clearThreshold(tx: Tx, storeId: string, itemId: string): Promise<void> {
  await tx
    .delete(storeItemThresholds)
    .where(and(eq(storeItemThresholds.storeId, storeId), eq(storeItemThresholds.itemId, itemId)));
}

/** ⭐ Is this store a BUYER? A commissary restocks from suppliers, never through this path. */
export async function commissaryFor(tx: Tx, orgId: string, branchStoreId: string): Promise<string | null> {
  const [row] = await tx
    .select({ id: commissaryLinks.commissaryStoreId })
    .from(commissaryLinks)
    .where(
      and(
        eq(commissaryLinks.orgId, orgId),
        eq(commissaryLinks.branchStoreId, branchStoreId),
        eq(commissaryLinks.status, 'active'),
      ),
    );
  return row?.id ?? null;
}

export interface OpenOrderRow {
  readonly id: string;
  readonly status: string;
}

/**
 * The branch's one open order with this commissary, if there is one.
 *
 * ⚠️ `dispatched` counts as open — v1's reason is the important half: *a dispatched order is
 * goods-in-transit not yet received, so it BLOCKS.* An auto-append must not quietly start a second
 * order while a truck is still on the road.
 */
export async function openOrderFor(
  tx: Tx,
  orgId: string,
  branchStoreId: string,
  commissaryStoreId: string,
): Promise<OpenOrderRow | null> {
  const [row] = await tx
    .select({ id: tradeOrders.id, status: tradeOrders.status })
    .from(tradeOrders)
    .where(
      and(
        eq(tradeOrders.orgId, orgId),
        eq(tradeOrders.requestedByStoreId, branchStoreId),
        eq(tradeOrders.storeId, commissaryStoreId),
        sql`${tradeOrders.status} in ('draft','confirmed','dispatched')`,
      ),
    )
    .for('update');
  return row ?? null;
}

export async function itemsAlreadyOnOrder(tx: Tx, orderId: string): Promise<Set<string>> {
  const rows = await tx
    .select({ itemId: tradeOrderLines.itemId })
    .from(tradeOrderLines)
    .where(and(eq(tradeOrderLines.orderId, orderId), isNotNull(tradeOrderLines.requestedQuantity)));
  return new Set(rows.map((r) => r.itemId));
}

/** T-371 C2 — every numeric figure is a brand of its own column's shape: quantities (14,3), rate and total (14,2). */
export interface AppendLineInput {
  readonly orgId: string;
  readonly orderId: string;
  readonly itemId: string;
  readonly unit: string;
  readonly suggestedQuantity: Quantity;
  readonly rate: Money;
  /**
   * ⛔ Computed by the CALLER with `lineCost`, never here. A repo may not reach into
   * `@shareat/domain` (ADR-004), and doing the multiplication locally would mean floats — the one
   * thing money arithmetic in this codebase never uses.
   */
  readonly lineTotal: Money;
  readonly expenseCategoryId?: string | null;
}

export async function appendAutoLine(tx: Tx, input: AppendLineInput): Promise<{ id: string }> {
  const [row] = await tx
    .insert(tradeOrderLines)
    .values({
      orgId: input.orgId,
      orderId: input.orderId,
      itemId: input.itemId,
      quantity: input.suggestedQuantity,
      unit: input.unit,
      rate: input.rate,
      lineTotal: input.lineTotal,
      requestedQuantity: input.suggestedQuantity,
      suggestedQuantity: input.suggestedQuantity,
      expenseCategoryId: input.expenseCategoryId ?? null,
    })
    .returning({ id: tradeOrderLines.id });
  return row!;
}

export async function createDraftOrder(
  tx: Tx,
  input: {
    orgId: string; commissaryStoreId: string; branchStoreId: string;
    customerId: string; orderDate: string; createdBy: string;
  },
): Promise<{ id: string }> {
  const [row] = await tx
    .insert(tradeOrders)
    .values({
      orgId: input.orgId,
      storeId: input.commissaryStoreId,
      customerId: input.customerId,
      orderDate: input.orderDate,
      status: 'draft',
      // ⚠️ `trade_orders_total_positive_check` refuses zero, and a draft with no lines yet has no
      // total. One centavo is a placeholder the first appended line replaces.
      totalAmount: money('0.01'),
      requestedByStoreId: input.branchStoreId,
      createdBy: input.createdBy,
    })
    .returning({ id: tradeOrders.id });
  return row!;
}

/**
 * ⭐ T-172 invariant 5: a line the commissary PROPOSED counts toward nothing until the branch
 * approves it, and a rejected one never does. The same predicate `tradeRepo.lineCounts` states in
 * TypeScript, here in SQL — the dispatch and the receipt read the TS one, the total reads this one,
 * and `branch-orders.test.ts` asserts they agree.
 */
export async function refreshOrderTotal(tx: Tx, orderId: string): Promise<void> {
  await tx.execute(sql`
    update ${tradeOrders}
    set total_amount = greatest((
      select coalesce(sum(l.line_total), 0) from ${tradeOrderLines} l
      where l.order_id = ${orderId} and l.approval in ('not_required', 'approved')
    ), 0.01)
    where id = ${orderId}
  `);
}

// ---- the order thread -------------------------------------------------------------------------

export interface OrderMessageRow {
  readonly id: string;
  readonly body: string;
  readonly authorId: string;
  readonly createdAt: Date;
}

export async function postMessage(
  tx: Tx,
  input: { orgId: string; orderId: string; body: string; authorId: string },
): Promise<{ id: string }> {
  const [row] = await tx
    .insert(tradeOrderMessages)
    .values({ orgId: input.orgId, orderId: input.orderId, body: input.body, authorId: input.authorId })
    .returning({ id: tradeOrderMessages.id });
  return row!;
}

export async function listMessages(tx: Tx, orderId: string): Promise<OrderMessageRow[]> {
  return tx
    .select({
      id: tradeOrderMessages.id,
      body: tradeOrderMessages.body,
      authorId: tradeOrderMessages.authorId,
      createdAt: tradeOrderMessages.createdAt,
    })
    .from(tradeOrderMessages)
    .where(eq(tradeOrderMessages.orderId, orderId))
    .orderBy(asc(tradeOrderMessages.createdAt));
}

/** ⚠️ Both stores are in this conversation — T-173 invariant 8's rule, in one place. */
export async function orderParties(
  tx: Tx,
  orderId: string,
): Promise<{ commissaryStoreId: string; branchStoreId: string | null } | null> {
  const [row] = await tx
    .select({ commissaryStoreId: tradeOrders.storeId, branchStoreId: tradeOrders.requestedByStoreId })
    .from(tradeOrders)
    .where(eq(tradeOrders.id, orderId));
  return row ?? null;
}

/**
 * ⚠️ Tier 3 of T-171's price fallback ONLY — the manager-set cost of last resort on the offering.
 *
 * ⛔ Returns null rather than a zero when the commissary has no price. T-171's rule, and it matters
 * more for a machine-made line than a hand-made one: nobody looks at this one before it lands, and
 * a ₱0 line becomes a ₱0 order becomes a ₱0 receivable that surfaces at month end.
 */
export async function offeringCost(
  tx: Tx,
  orgId: string,
  commissaryStoreId: string,
  itemId: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ cost: commissaryItemOfferings.manualCost })
    .from(commissaryItemOfferings)
    .where(
      and(
        eq(commissaryItemOfferings.orgId, orgId),
        eq(commissaryItemOfferings.commissaryStoreId, commissaryStoreId),
        eq(commissaryItemOfferings.itemId, itemId),
        eq(commissaryItemOfferings.status, 'active'),
      ),
    );
  return row?.cost ?? null;
}

// ---- the branch-order list ---------------------------------------------------------------------

export interface BranchOrderRow {
  readonly id: string;
  readonly orderDate: string;
  readonly status: 'draft' | 'confirmed' | 'dispatched' | 'received' | 'void';
  /** T-172. The stage markers `branchOrderStage()` derives from — see `domain/src/commissary/orders.ts`. */
  readonly acceptedAt: Date | null;
  readonly readyAt: Date | null;
  readonly rejectedAt: Date | null;
  readonly totalAmount: string;
  readonly commissaryStoreId: string;
  readonly commissaryName: string;
  readonly branchStoreId: string | null;
  readonly branchName: string | null;
  readonly lineCount: number;
  /** Lines the commissary proposed that the branch has not answered — what the list should flag. */
  readonly pendingCount: number;
  readonly messageCount: number;
}

export interface BranchOrdersPageFilter {
  /** order_date range, YYYY-MM-DD, both ends included. */
  from?: string;
  to?: string;
  /** The search box: every word is in the commissary's or the branch's store name. */
  q?: string;
  page?: number;
}

/**
 * Every INTERNAL order either side of this store is on.
 *
 * ⭐ Both directions in one list, deliberately: a commissary sees what it owes its branches, and a
 * branch sees what is coming. ⚠️ Two screens showing "my orders" from opposite ends is how the two
 * sides end up disagreeing about what was sent.
 */
/**
 * T-737 S4: one page (50) of this store's internal orders, newest first, in the database (it was the newest 100, silently). The date range
 * uses trade_orders_org_store_date_idx (the commissary side) and trade_orders_org_branch_date_idx (0343, the branch side).
 */
export async function branchOrdersPage(tx: Tx, orgId: string, storeId: string, f: BranchOrdersPageFilter = {}): Promise<Paged<BranchOrderRow>> {
  const search = searchCondition(f.q ?? '', [sql`lower(cs.name)`, sql`lower(bs.name)`]);
  // Open work (not yet received) never hides behind the date range; received / void orders keep it.
  const dated = f.from || f.to ? sql.join([f.from ? sql`o.order_date >= ${f.from}::date` : sql`true`, f.to ? sql`o.order_date <= ${f.to}::date` : sql`true`], sql` and `) : null;
  const where = sql`o.org_id = ${orgId}
      and o.requested_by_store_id is not null
      and (o.store_id = ${storeId} or o.requested_by_store_id = ${storeId})
      ${dated ? sql`and (o.status in ('draft', 'confirmed', 'dispatched') or (${dated}))` : sql``}
      ${search ? sql`and ${search}` : sql``}`;
  const counted = (await tx.execute(sql`
    select count(*)::int as n
    from trade_orders o
    join stores cs on cs.id = o.store_id
    left join stores bs on bs.id = o.requested_by_store_id
    where ${where}
  `)) as unknown as { n: number }[];
  const total = Number(counted[0]?.n ?? 0);
  const page = clampPage(f.page ?? 1, total);
  const rows = (await tx.execute(sql`
    select o.id,
           o.order_date::text                                as "orderDate",
           o.status,
           o.accepted_at                                     as "acceptedAt",
           o.ready_at                                        as "readyAt",
           o.rejected_at                                     as "rejectedAt",
           o.total_amount::text                              as "totalAmount",
           o.store_id                                        as "commissaryStoreId",
           cs.name                                           as "commissaryName",
           o.requested_by_store_id                           as "branchStoreId",
           bs.name                                           as "branchName",
           (select count(*)::int from trade_order_lines l where l.order_id = o.id)      as "lineCount",
           (select count(*)::int from trade_order_lines l where l.order_id = o.id and l.approval = 'pending') as "pendingCount",
           (select count(*)::int from trade_order_messages m where m.order_id = o.id)   as "messageCount"
    from trade_orders o
    join stores cs on cs.id = o.store_id
    left join stores bs on bs.id = o.requested_by_store_id
    where ${where}
    order by o.order_date desc, o.created_at desc, o.id desc
    limit ${LIST_PAGE_SIZE} offset ${(page - 1) * LIST_PAGE_SIZE}
  `)) as unknown as BranchOrderRow[];
  return { rows, total, page, pageSize: LIST_PAGE_SIZE };
}

export interface BranchOrderDetail {
  readonly id: string;
  readonly orderDate: string;
  readonly status: string;
  readonly totalAmount: string;
  readonly commissaryStoreId: string;
  readonly commissaryName: string;
  readonly branchStoreId: string | null;
  readonly branchName: string | null;
  readonly lines: readonly {
    id: string;
    itemName: string;
    unit: string;
    requested: string | null;
    fulfilled: string | null;
    received: string | null;
    rate: string;
    lineTotal: string;
    origin: string;
    approval: string;
    suggested: string | null;
  }[];
}

export async function branchOrderDetail(tx: Tx, orderId: string): Promise<BranchOrderDetail | null> {
  const [head] = (await tx.execute(sql`
    select o.id, o.order_date::text as "orderDate", o.status, o.total_amount::text as "totalAmount",
           o.store_id as "commissaryStoreId", cs.name as "commissaryName",
           o.requested_by_store_id as "branchStoreId", bs.name as "branchName"
    from trade_orders o
    join stores cs on cs.id = o.store_id
    left join stores bs on bs.id = o.requested_by_store_id
    where o.id = ${orderId}
  `)) as unknown as Omit<BranchOrderDetail, 'lines'>[];
  if (!head) return null;

  const lines = (await tx.execute(sql`
    select l.id, i.name as "itemName", l.unit,
           l.requested_quantity::text as requested,
           l.fulfilled_quantity::text as fulfilled,
           l.received_quantity::text  as received,
           l.rate::text, l.line_total::text as "lineTotal",
           l.origin, l.approval,
           l.suggested_quantity::text as suggested
    from trade_order_lines l
    join items i on i.id = l.item_id
    where l.order_id = ${orderId}
    order by i.name
  `)) as unknown as BranchOrderDetail['lines'];

  return { ...head, lines };
}

// ---- the discrepancy list, joined to what a person needs to read it -----------------------------

export interface DiscrepancyListRow {
  readonly id: string;
  readonly status: string;
  readonly disposition: string | null;
  readonly quantity: string;
  readonly value: string;
  readonly deferredTo: string | null;
  readonly itemName: string;
  readonly unit: string;
  readonly orderId: string;
  readonly orderDate: string;
  readonly branchName: string | null;
  readonly note: string | null;
  /** T-372 S6b: `short` or `over` — decides which dispositions the screen offers. */
  readonly direction: 'short' | 'over';
}

export interface DiscrepancyListFilter {
  /** Also return the resolved ones, one page of them (50), newest first. */
  includeResolved?: boolean;
  /** Raised-at range of the RESOLVED ones, as instants: `fromAt` included, `toAt` excluded. Open ones are never filtered. */
  fromAt?: Date;
  toAt?: Date;
  page?: number;
}

const DISCREPANCY_SELECT = sql`
    select d.id, d.direction, d.status, d.disposition, d.quantity::text, d.value::text,
           d.deferred_to::text as "deferredTo", d.note,
           i.name as "itemName", l.unit,
           d.order_id as "orderId", o.order_date::text as "orderDate",
           bs.name as "branchName"
    from trade_discrepancies d
    join trade_order_lines l on l.id = d.order_line_id
    join items i on i.id = l.item_id
    join trade_orders o on o.id = d.order_id
    left join stores bs on bs.id = o.requested_by_store_id`;

/**
 * T-737 S4: a store's transit discrepancies. `open` = every unresolved one, never hidden or capped (they block opening a sales day, and
 * trade_discrepancies_blocking_idx serves them); `resolved` = one page (50) of the finished ones inside a raised-at range
 * (trade_discrepancies_store_created_idx, 0344), only when asked for. The old silent `limit 200` is gone.
 */
export async function discrepancyList(
  tx: Tx,
  orgId: string,
  storeId: string,
  f: DiscrepancyListFilter = {},
): Promise<{ open: DiscrepancyListRow[]; resolved: Paged<DiscrepancyListRow> }> {
  const open = (await tx.execute(sql`${DISCREPANCY_SELECT}
    where d.org_id = ${orgId} and d.store_id = ${storeId} and d.status <> 'resolved'
    order by d.created_at desc, d.id desc
  `)) as unknown as DiscrepancyListRow[];
  if (!f.includeResolved) return { open, resolved: { rows: [], total: 0, page: 1, pageSize: LIST_PAGE_SIZE } };
  const where = sql`d.org_id = ${orgId} and d.store_id = ${storeId} and d.status = 'resolved'
      ${f.fromAt ? sql`and d.created_at >= ${f.fromAt.toISOString()}::timestamptz` : sql``}
      ${f.toAt ? sql`and d.created_at < ${f.toAt.toISOString()}::timestamptz` : sql``}`;
  const [c] = (await tx.execute(sql`select count(*)::int as n from trade_discrepancies d where ${where}`)) as unknown as { n: number }[];
  const total = Number(c?.n ?? 0);
  const page = clampPage(f.page ?? 1, total);
  const rows = (await tx.execute(sql`${DISCREPANCY_SELECT}
    where ${where}
    order by d.created_at desc, d.id desc
    limit ${LIST_PAGE_SIZE} offset ${(page - 1) * LIST_PAGE_SIZE}
  `)) as unknown as DiscrepancyListRow[];
  return { open, resolved: { rows, total, page, pageSize: LIST_PAGE_SIZE } };
}

// ---- the branch's own recount list (T-374 S6 / DEF-574) -----------------------------------------

export interface BranchRecountRow {
  readonly id: string;
  readonly direction: 'over';
  readonly quantity: string;
  readonly itemName: string;
  readonly unit: string;
  readonly orderId: string;
  readonly orderDate: string;
  /** The dispatching store's name (`d.store_id`) — where the extra came from. */
  readonly fromStoreName: string;
}

/**
 * Open over-receipts a BRANCH may recount and return (R6). Keyed on the domain's own definition of "the branch"
 * (`resolveDiscrepancy`'s gate): the order's CUSTOMER has `counterparty_store_id` = the store, never
 * `requested_by_store_id` and never `d.store_id` (that is the dispatching store, which `discrepancyList` serves).
 * Two definitions of "which store" exist on a discrepancy; this list uses the gate's so a branch is only ever
 * offered a row the gate will let it return.
 */
export async function branchRecountList(tx: Tx, orgId: string, branchStoreId: string): Promise<BranchRecountRow[]> {
  return (await tx.execute(sql`
    select d.id, d.direction, d.quantity::text, i.name as "itemName", l.unit,
           d.order_id as "orderId", o.order_date::text as "orderDate",
           ds.name as "fromStoreName"
    from trade_discrepancies d
    join trade_order_lines l on l.id = d.order_line_id
    join items i on i.id = l.item_id
    join trade_orders o on o.id = d.order_id
    join customers c on c.id = o.customer_id
    join stores ds on ds.id = d.store_id
    where d.org_id = ${orgId} and d.direction = 'over' and d.status <> 'resolved'
      and c.counterparty_store_id = ${branchStoreId}
    order by d.created_at desc
    limit 200
  `)) as unknown as BranchRecountRow[];
}
