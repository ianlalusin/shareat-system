/**
 * The only place SQL is written for order/channel wastage — T-178.
 *
 * ⭐ Mirrors `trade-discrepancies.ts` (T-174) deliberately: `findById` locks `FOR UPDATE` so two
 * managers resolving the same wastage at the same moment cannot both post, and the backstop's own
 * query (`pastBackstop`) is the SAME predicate the screen's "open" list uses, just filtered by age
 * — one source of truth for what is still outstanding, never two that can disagree.
 */
import { and, asc, eq, lt, ne, or, sql } from 'drizzle-orm';
import { orderWastageAllocations, orderWastages } from '../../schema/order-wastage';
import { salesDays } from '../../schema/sales-days';
import { stores } from '../../schema/stores';
import type { Tx } from '../client';
import type { Decimal, Money } from '@shareat/core/money';
import type { SafeInsert } from './numeric-input';

export interface OrderWastageRow {
  readonly id: string;
  readonly orgId: string;
  readonly storeId: string;
  readonly salesDayId: string;
  /** ⭐ T-230 — the pointer. `channel` below is the name AS RECORDED, for memo and display. */
  readonly channelId: string;
  readonly channel: string;
  readonly orderRef: string | null;
  readonly typeMode: 'instant' | 'tracked';
  readonly amount: string;
  readonly reason: string;
  readonly status: 'open' | 'disputed' | 'resolved';
  readonly disposition: 'platform_paid' | 'absorbed' | 'charged' | null;
  readonly autoCharged: boolean;
  /** T-716: resolved `platform_paid` by the settlement approve (false = a person decided it). */
  readonly resolvedBySettlement: boolean;
  readonly settlementId: string | null;
  readonly journalEntryId: string | null;
  readonly openedAt: Date;
  readonly resolvedAt: Date | null;
  readonly resolvedBy: string | null;
  readonly createdBy: string;
}

export interface AllocationRow {
  readonly id: string;
  readonly wastageId: string;
  readonly personId: string;
  readonly percent: string;
}

const COLUMNS = {
  id: orderWastages.id,
  orgId: orderWastages.orgId,
  storeId: orderWastages.storeId,
  salesDayId: orderWastages.salesDayId,
  channelId: orderWastages.channelId,
  channel: orderWastages.channel,
  orderRef: orderWastages.orderRef,
  typeMode: orderWastages.typeMode,
  amount: orderWastages.amount,
  reason: orderWastages.reason,
  status: orderWastages.status,
  disposition: orderWastages.disposition,
  autoCharged: orderWastages.autoCharged,
  resolvedBySettlement: orderWastages.resolvedBySettlement,
  settlementId: orderWastages.settlementId,
  journalEntryId: orderWastages.journalEntryId,
  openedAt: orderWastages.openedAt,
  resolvedAt: orderWastages.resolvedAt,
  resolvedBy: orderWastages.resolvedBy,
  createdBy: orderWastages.createdBy,
} as const;

export interface CreateOrderWastageInput {
  readonly orgId: string;
  readonly storeId: string;
  readonly salesDayId: string;
  readonly channelId: string;
  readonly channel: string;
  readonly orderRef: string | null;
  readonly typeMode: 'instant' | 'tracked';
  /** ⭐ T-371 C2 — a branded `Decimal`, minted by `decimal()` in the domain; a plain string does not compile. */
  readonly amount: Money;
  readonly reason: string;
  readonly createdBy: string;
}

/** ⭐ T-371 C2 — one allocation row as the writer takes it: `percent` is a branded `Decimal`. */
export interface ReplaceAllocationInput {
  readonly personId: string;
  readonly percent: Decimal<'5,2'>;
}

/**
 * ⭐ ALWAYS inserts `open`, even for `instant` — the domain layer (`wastage/orders.ts`) then
 * calls `resolve()` in the SAME transaction for an instant wastage, mirroring how
 * `channel-settlements` inserts a settlement `draft` before it posts (insert -> post ->
 * mark-posted). Nothing outside the transaction ever observes the intermediate `open` row.
 */
export async function create(tx: Tx, input: CreateOrderWastageInput): Promise<{ id: string }> {
  const [row] = await tx
    .insert(orderWastages)
    .values({
      orgId: input.orgId,
      storeId: input.storeId,
      salesDayId: input.salesDayId,
      channelId: input.channelId,
      channel: input.channel,
      orderRef: input.orderRef,
      typeMode: input.typeMode,
      amount: input.amount,
      reason: input.reason,
      createdBy: input.createdBy,
    })
    .returning({ id: orderWastages.id });
  return row!;
}

export async function findById(tx: Tx, orgId: string, id: string): Promise<OrderWastageRow | null> {
  const [row] = await tx
    .select(COLUMNS)
    .from(orderWastages)
    .where(and(eq(orderWastages.orgId, orgId), eq(orderWastages.id, id)))
    .for('update');
  return (row as OrderWastageRow) ?? null;
}

export async function listAllocations(tx: Tx, wastageId: string): Promise<AllocationRow[]> {
  return tx
    .select()
    .from(orderWastageAllocations)
    .where(eq(orderWastageAllocations.wastageId, wastageId)) as unknown as Promise<AllocationRow[]>;
}

/**
 * ⭐ Replace ALL allocations for one wastage in one statement pair — never a partial edit. The
 * sum-to-100 check is a DEFERRABLE constraint trigger (migration 0126), so delete-then-insert
 * inside one transaction never sees a spurious mid-way failure.
 */
export async function replaceAllocations(
  tx: Tx,
  wastageId: string,
  allocations: readonly ReplaceAllocationInput[],
): Promise<void> {
  await tx.delete(orderWastageAllocations).where(eq(orderWastageAllocations.wastageId, wastageId));
  if (allocations.length === 0) return;
  const rows: (SafeInsert<typeof orderWastageAllocations> & { percent: Decimal<'5,2'> })[] = allocations.map((a) => ({
    wastageId,
    personId: a.personId,
    percent: a.percent,
  }));
  await tx.insert(orderWastageAllocations).values(rows);
}

export async function markDisputed(tx: Tx, orgId: string, id: string): Promise<void> {
  await tx
    .update(orderWastages)
    .set({ status: 'disputed', updatedAt: sql`now()` })
    .where(and(eq(orderWastages.orgId, orgId), eq(orderWastages.id, id)));
}

export interface ResolveInput {
  readonly id: string;
  readonly disposition: 'platform_paid' | 'absorbed' | 'charged';
  readonly journalEntryId: string | null;
  /** ⚠️ Required — the caller (domain layer, which already read the row) decides whether this is
   *  a fresh match or the row's existing value carried forward. No self-referential SQL here. */
  readonly settlementId: string | null;
  readonly autoCharged?: boolean;
  /** `null` for the backstop's own system-triggered resolutions — nullable on the row itself. */
  readonly resolvedBy: string | null;
}

export async function resolve(tx: Tx, input: ResolveInput): Promise<void> {
  await tx
    .update(orderWastages)
    .set({
      status: 'resolved',
      disposition: input.disposition,
      journalEntryId: input.journalEntryId,
      settlementId: input.settlementId,
      autoCharged: input.autoCharged ?? false,
      resolvedAt: sql`now()`,
      resolvedBy: input.resolvedBy,
      updatedAt: sql`now()`,
    })
    .where(eq(orderWastages.id, input.id));
}

/**
 * ⭐ Invariant 6 — undo an auto-charge as a reversal plus a NEW resolution, never an edit. Puts
 * the row back to `open` with every resolution field cleared, so `resolve()` above is the only
 * path back to `resolved` — there is no separate "un-resolve" shape to drift from it.
 */
export async function reopenAfterReversal(tx: Tx, id: string): Promise<void> {
  await tx
    .update(orderWastages)
    .set({
      status: 'open',
      disposition: null,
      journalEntryId: null,
      autoCharged: false,
      resolvedAt: null,
      resolvedBy: null,
      updatedAt: sql`now()`,
    })
    .where(eq(orderWastages.id, id));
}

/**
 * T-716: the unresolved TRACKED wastages of one store, channel and business date, locked FOR UPDATE, oldest first. The settlement approve
 * (domain `wastage/settlement-resolve.ts`) is the one caller; the date is the sales day's, the same key `settlement-match` uses.
 */
export async function openForChannelDay(tx: Tx, orgId: string, storeId: string, channelId: string, businessDate: string): Promise<OrderWastageRow[]> {
  return (await tx
    .select(COLUMNS)
    .from(orderWastages)
    .innerJoin(salesDays, eq(salesDays.id, orderWastages.salesDayId))
    .where(
      and(
        eq(orderWastages.orgId, orgId),
        eq(orderWastages.storeId, storeId),
        eq(orderWastages.channelId, channelId),
        eq(orderWastages.typeMode, 'tracked'),
        ne(orderWastages.status, 'resolved'),
        eq(salesDays.businessDate, businessDate),
      ),
    )
    .orderBy(asc(orderWastages.openedAt), asc(orderWastages.id))
    .for('update', { of: orderWastages })) as unknown as OrderWastageRow[];
}

/** T-716: the business date of a sales day (the key a settlement is matched on), or null when the day is not this org's. */
export async function businessDateOf(tx: Tx, orgId: string, salesDayId: string): Promise<string | null> {
  const [row] = await tx.select({ d: salesDays.businessDate }).from(salesDays).where(and(eq(salesDays.orgId, orgId), eq(salesDays.id, salesDayId))).limit(1);
  return row?.d ?? null;
}

/** T-716: the settlement approve resolves a wastage `platform_paid`, stamped with the settlement and the person who recorded it. Posts nothing. */
export async function resolveBySettlement(tx: Tx, input: { id: string; settlementId: string; resolvedBy: string }): Promise<void> {
  await tx
    .update(orderWastages)
    .set({
      status: 'resolved',
      disposition: 'platform_paid',
      journalEntryId: null,
      settlementId: input.settlementId,
      autoCharged: false,
      resolvedBySettlement: true,
      // the right-hand side reads the row's OLD status (an UPDATE evaluates every expression before it assigns), so a void can give it back
      statusBeforeSettlement: sql`case when ${orderWastages.status} = 'disputed' then 'disputed' else 'open' end`,
      resolvedAt: sql`now()`,
      resolvedBy: input.resolvedBy,
      updatedAt: sql`now()`,
    })
    .where(eq(orderWastages.id, input.id));
}

/** T-716: the wastages a settlement resolved (marker set, still resolved), with the order reference each was matched on. Read by the late-wastage match so one order's pay is never spent twice. */
export async function resolvedBySettlementOf(tx: Tx, orgId: string, settlementId: string): Promise<{ id: string; amount: string; orderRef: string | null }[]> {
  return tx
    .select({ id: orderWastages.id, amount: orderWastages.amount, orderRef: orderWastages.orderRef })
    .from(orderWastages)
    .where(and(eq(orderWastages.orgId, orgId), eq(orderWastages.settlementId, settlementId), eq(orderWastages.resolvedBySettlement, true), eq(orderWastages.status, 'resolved')));
}

/**
 * T-716: a void of a settlement reopens ONLY the wastages that settlement resolved (`resolved_by_settlement`); a row a person marked before the rule keeps its
 * settlement_id and stays resolved. Each goes back to the status it had when the settlement resolved it (`open` or `disputed`). Returns the reopened ids and that status.
 * `opened_at` is untouched, so the 15-day clock keeps running from the original date.
 */
export async function reopenBySettlement(tx: Tx, orgId: string, settlementId: string): Promise<{ id: string; storeId: string; status: 'open' | 'disputed' }[]> {
  return tx
    .update(orderWastages)
    .set({
      status: sql`coalesce(${orderWastages.statusBeforeSettlement}, 'open')`,
      statusBeforeSettlement: null,
      disposition: null,
      settlementId: null,
      resolvedBySettlement: false,
      resolvedAt: null,
      resolvedBy: null,
      updatedAt: sql`now()`,
    })
    .where(and(eq(orderWastages.orgId, orgId), eq(orderWastages.settlementId, settlementId), eq(orderWastages.resolvedBySettlement, true), eq(orderWastages.status, 'resolved')))
    .returning({ id: orderWastages.id, storeId: orderWastages.storeId, status: orderWastages.status })
    .then((rows) => rows.map((r) => ({ ...r, status: r.status === 'disputed' ? ('disputed' as const) : ('open' as const) })));
}

/**
 * ⭐ Everything the 15-day backstop must decide on, across every store in the org — invariant 4:
 * DISPUTED rows are included, uniformly with `open` ones. The clock runs from `opened_at`.
 */
export async function pastBackstop(tx: Tx, orgId: string, cutoff: Date): Promise<OrderWastageRow[]> {
  return (await tx
    .select(COLUMNS)
    .from(orderWastages)
    .where(
      and(
        eq(orderWastages.orgId, orgId),
        eq(orderWastages.typeMode, 'tracked'),
        or(eq(orderWastages.status, 'open'), eq(orderWastages.status, 'disputed')),
        lt(orderWastages.openedAt, cutoff),
      ),
    )
    .orderBy(asc(orderWastages.openedAt))) as unknown as OrderWastageRow[];
}

/** The screen's list: every unresolved tracked wastage for one store, oldest first. */
export async function listOpen(tx: Tx, orgId: string, storeId: string): Promise<OrderWastageRow[]> {
  return (await tx
    .select(COLUMNS)
    .from(orderWastages)
    .where(
      and(
        eq(orderWastages.orgId, orgId),
        eq(orderWastages.storeId, storeId),
        ne(orderWastages.status, 'resolved'),
      ),
    )
    .orderBy(asc(orderWastages.openedAt))) as unknown as OrderWastageRow[];
}

/** Recent history for one store, resolved rows included — the screen's "all" view. */
export async function listRecent(tx: Tx, orgId: string, storeId: string, limit = 100): Promise<OrderWastageRow[]> {
  return (await tx
    .select(COLUMNS)
    .from(orderWastages)
    .where(and(eq(orderWastages.orgId, orgId), eq(orderWastages.storeId, storeId)))
    .orderBy(sql`${orderWastages.openedAt} desc`)
    .limit(limit)) as unknown as OrderWastageRow[];
}

/**
 * ⭐ T-229 slice 3 (DEF-206) — what an unset Monitor is costing RIGHT NOW: unresolved TRACKED
 * wastages at this store that nobody is answering for.
 *
 * ⚠️ **Ownerless means "no allocation row", not "no Monitor"** — an explicit allocation at
 * creation counts as owned even with no Monitor configured, and that is the honest question: at
 * the 15-day backstop these are the rows that fall to the third tier, *store absorbs, net zero*.
 *
 * ⭐ Derived on read, never a stored counter — bible §4.2 rule 7 (§13 row 173: a
 * separately-accumulated counter is forbidden even when it is called a cache).
 */
export async function ownerlessTrackedWastages(
  tx: Tx,
  orgId: string,
  storeId: string,
): Promise<{ count: number; amount: string }> {
  const [row] = (await tx.execute(sql`
    select count(*)::int as n, coalesce(sum(w.amount), 0)::text as total
      from order_wastages w
     where w.org_id = ${orgId} and w.store_id = ${storeId}
       and w.type_mode = 'tracked' and w.status <> 'resolved'
       and not exists (select 1 from order_wastage_allocations a where a.wastage_id = w.id)
  `)) as unknown as Record<string, unknown>[];
  return { count: Number(row?.n ?? 0), amount: Number(row?.total ?? 0).toFixed(2) };
}

/** The store's configured Wastage Monitor, if any — invariant 2's default owner. */
export async function wastageMonitorFor(tx: Tx, orgId: string, storeId: string): Promise<string | null> {
  const [row] = await tx
    .select({ id: stores.wastageMonitorPersonId })
    .from(stores)
    .where(and(eq(stores.orgId, orgId), eq(stores.id, storeId)));
  return row?.id ?? null;
}

/**
 * A real `sales_channels` row for this store, resolved by NAME (case-insensitive).
 *
 * ⭐ **T-230: this runs at CREATION, and only there.** It turns what the recorder picked into a
 * `channel_id`, and carries back the two facts creation needs — whether the channel is still
 * active, and the wastage policy the row's `type_mode` is derived from (bible §13 row 180). The
 * posting path uses `channelById`; nothing looks a channel up by name after the row exists.
 *
 * ⛔ **It does NOT filter on `is_active`, deliberately.** A wastage opened before a channel was
 * retired must still post — the `1220` leg needs that channel as its party whatever its current
 * status. Refusing a NEW wastage against a retired channel is the domain's call, at creation.
 */
export interface WastageChannelRow {
  readonly id: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly wastageTypeMode: 'tracked' | 'instant';
  /** DEF-925: the account the channel's own sales sit on (null for a channel remitted daily). */
  readonly receivableAccountCode: string | null;
  /** T-720: 'grab' or 'foodpanda' when the channel is a delivery platform (its payout file pays wastages by order number), else null. */
  readonly platform: 'grab' | 'foodpanda' | null;
}

export async function findChannelByName(
  tx: Tx,
  orgId: string,
  storeId: string,
  channel: string,
): Promise<WastageChannelRow | null> {
  const [row] = (await tx.execute(sql`
    select id, name, is_active, wastage_type_mode, receivable_account_code, platform from sales_channels
    where org_id = ${orgId} and store_id = ${storeId}
      and lower(trim(name)) = lower(trim(${channel}))
    limit 1
  `)) as unknown as Record<string, unknown>[];
  if (!row) return null;
  return {
    id: String(row.id),
    name: String(row.name),
    isActive: Boolean(row.is_active),
    wastageTypeMode: String(row.wastage_type_mode) as 'tracked' | 'instant',
    receivableAccountCode: row.receivable_account_code === null ? null : String(row.receivable_account_code),
    platform: String(row.platform) === 'grab' ? 'grab' : String(row.platform) === 'foodpanda' ? 'foodpanda' : null,
  };
}

/**
 * ⭐ T-230. The posting path's resolution — **by id**, so a rename cannot strand an open wastage.
 * Before T-230 `postDisposition` re-looked-up by name at posting time, which meant renaming a
 * channel left every open wastage against it unresolvable by a human AND by the 15-day backstop.
 */
export async function channelById(
  tx: Tx,
  orgId: string,
  channelId: string,
): Promise<WastageChannelRow | null> {
  const [row] = (await tx.execute(sql`
    select id, name, is_active, wastage_type_mode, receivable_account_code, platform from sales_channels
    where org_id = ${orgId} and id = ${channelId}
    limit 1
  `)) as unknown as Record<string, unknown>[];
  if (!row) return null;
  return {
    id: String(row.id),
    name: String(row.name),
    isActive: Boolean(row.is_active),
    wastageTypeMode: String(row.wastage_type_mode) as 'tracked' | 'instant',
    receivableAccountCode: row.receivable_account_code === null ? null : String(row.receivable_account_code),
    platform: String(row.platform) === 'grab' ? 'grab' : String(row.platform) === 'foodpanda' ? 'foodpanda' : null,
  };
}

