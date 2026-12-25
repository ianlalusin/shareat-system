/** T-785 S2 — the SQL of counting waiting goods into a room. The rules are in `packages/domain/src/stock/put-away.ts`. */
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { stockPutawayCounts, type PutawayDecision, type PutawayResult } from '../../schema/stock-putaway';
import type { Tx } from '../client';
import type { Decimal, Quantity } from '@shareat/core/money';

const rows = <T>(r: unknown) => r as T[];

export interface WaitingBalance {
  readonly store_id: string;
  readonly item_id: string;
  readonly location_id: string;
  readonly quantity: string;
}

/** On hand in each store's Receiving room, items with something there only. `storeId` null = every store of the org. */
export async function waitingBalances(tx: Tx, orgId: string, storeId: string | null): Promise<WaitingBalance[]> {
  return rows<WaitingBalance>(await tx.execute(sql`
    select m.store_id::text as store_id, m.item_id::text as item_id, m.location_id::text as location_id, sum(m.quantity)::text as quantity
    from stock_movements m
    join stock_locations l on l.id = m.location_id and l.purpose = 'receiving'
    where m.org_id = ${orgId} and (${storeId}::uuid is null or m.store_id = ${storeId}::uuid)
    group by m.store_id, m.item_id, m.location_id
    having sum(m.quantity) > 0`));
}

export interface ReceiptIntoReceiving {
  readonly item_id: string;
  readonly delivery_id: string;
  readonly quantity: string;
  readonly received_at: string;
  readonly created_by: string;
  readonly received_by: string | null;
  readonly supplier_id: string | null;
  readonly kind: string;
}

/** Deliveries received into Receiving that are not voided, newest first. */
export async function receiptsIntoReceiving(tx: Tx, orgId: string, storeId: string, itemIds: readonly string[]): Promise<ReceiptIntoReceiving[]> {
  if (itemIds.length === 0) return [];
  return rows<ReceiptIntoReceiving>(await tx.execute(sql`
    select m.item_id::text as item_id, d.id::text as delivery_id, m.quantity::text as quantity, d.received_at::text as received_at,
           d.created_by::text as created_by, d.received_by::text as received_by, d.supplier_id::text as supplier_id, d.kind
    from stock_movements m
    join stock_locations l on l.id = m.location_id and l.purpose = 'receiving'
    join deliveries d on d.id = m.source_id and d.status = 'received'
    where m.org_id = ${orgId} and m.store_id = ${storeId} and m.source_type = 'delivery' and m.kind = 'receipt' and m.quantity > 0
      and m.item_id in (${sql.join(itemIds.map((i) => sql`${i}::uuid`), sql`, `)})
      and not exists (select 1 from stock_movements r where r.reversal_of_id = m.id)
    order by d.received_at desc, m.id desc`));
}

export interface DeliveryUnit {
  readonly delivery_id: string;
  readonly item_id: string;
  readonly purchase_unit: string;
  readonly conversion_factor: string;
}

export async function deliveryUnits(tx: Tx, deliveryIds: readonly string[]): Promise<DeliveryUnit[]> {
  if (deliveryIds.length === 0) return [];
  return rows<DeliveryUnit>(await tx.execute(sql`
    select delivery_id::text as delivery_id, item_id::text as item_id, purchase_unit, conversion_factor::text as conversion_factor
    from delivery_lines where delivery_id in (${sql.join(deliveryIds.map((d) => sql`${d}::uuid`), sql`, `)})`));
}

export type PutawayRow = typeof stockPutawayCounts.$inferSelect;

export async function rowsOfRequest(tx: Tx, orgId: string, requestId: string): Promise<PutawayRow[]> {
  return tx.select().from(stockPutawayCounts).where(and(eq(stockPutawayCounts.orgId, orgId), eq(stockPutawayCounts.requestId, requestId)));
}

export async function latestTry(tx: Tx, orgId: string, storeId: string, itemId: string, personId: string): Promise<PutawayRow | undefined> {
  const [row] = await tx
    .select()
    .from(stockPutawayCounts)
    .where(and(eq(stockPutawayCounts.orgId, orgId), eq(stockPutawayCounts.storeId, storeId), eq(stockPutawayCounts.itemId, itemId), eq(stockPutawayCounts.personId, personId)))
    .orderBy(desc(stockPutawayCounts.countedAt), desc(stockPutawayCounts.id))
    .limit(1);
  return row;
}

export type NewCount = Omit<typeof stockPutawayCounts.$inferInsert, 'counted' | 'waiting' | 'unitFactor'> & {
  readonly counted: Quantity;
  readonly waiting: Quantity;
  readonly unitFactor: Decimal<'14,6'>;
};

export async function insertCount(tx: Tx, values: NewCount): Promise<{ id: string }> {
  const [row] = await tx
    .insert(stockPutawayCounts)
    .values({ ...values, counted: values.counted, waiting: values.waiting, unitFactor: values.unitFactor })
    .returning({ id: stockPutawayCounts.id });
  return row!;
}

export async function getCountForUpdate(tx: Tx, orgId: string, id: string): Promise<PutawayRow | undefined> {
  const [row] = await tx.select().from(stockPutawayCounts).where(and(eq(stockPutawayCounts.orgId, orgId), eq(stockPutawayCounts.id, id))).for('update');
  return row;
}

/** Differences nobody has decided, oldest first. */
export async function openDifferences(tx: Tx, orgId: string, storeId: string): Promise<PutawayRow[]> {
  return tx
    .select()
    .from(stockPutawayCounts)
    .where(
      and(
        eq(stockPutawayCounts.orgId, orgId),
        eq(stockPutawayCounts.storeId, storeId),
        isNull(stockPutawayCounts.decision),
        or(eq(stockPutawayCounts.result, 'short_moved'), eq(stockPutawayCounts.result, 'extra_moved'), eq(stockPutawayCounts.result, 'not_waiting')),
      ),
    )
    .orderBy(asc(stockPutawayCounts.countedAt), asc(stockPutawayCounts.id));
}

/** Counts that moved goods of these items into a room since `since`, newest first. */
export async function movesSince(tx: Tx, orgId: string, storeId: string, itemIds: readonly string[], since: Date): Promise<{ transferId: string; itemId: string; roomId: string; quantity: string }[]> {
  if (itemIds.length === 0) return [];
  return rows<{ transferId: string; itemId: string; roomId: string; quantity: string }>(await tx.execute(sql`
    select c.transfer_id::text as "transferId", c.item_id::text as "itemId", c.room_id::text as "roomId", l.quantity::text as quantity
    from stock_putaway_counts c
    join stock_transfers t on t.id = c.transfer_id and t.status = 'received'
    join stock_transfer_lines l on l.transfer_id = t.id and l.item_id = c.item_id
    where c.org_id = ${orgId} and c.store_id = ${storeId} and c.counted_at >= ${since.toISOString()}::timestamptz
      and c.item_id in (${sql.join(itemIds.map((i) => sql`${i}::uuid`), sql`, `)})
    order by c.counted_at desc, c.id desc`));
}

export async function decide(tx: Tx, orgId: string, ids: readonly string[], decision: PutawayDecision, note: string | null, personId: string): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .update(stockPutawayCounts)
    .set({ decision, decisionNote: note, decidedBy: personId, decidedAt: sql`now()` })
    .where(and(eq(stockPutawayCounts.orgId, orgId), inArray(stockPutawayCounts.id, [...ids]), isNull(stockPutawayCounts.decision)));
}

export type { PutawayResult, PutawayDecision };

export async function alertHoursByStore(tx: Tx, orgId: string): Promise<{ id: string; name: string; hours: number }[]> {
  return rows<{ id: string; name: string; hours: number }>(await tx.execute(sql`
    select id::text as id, name, receiving_alert_hours::int as hours from stores where org_id = ${orgId}`));
}
