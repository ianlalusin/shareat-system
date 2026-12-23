/**
 * T-785 — a delivery that names its bill. The SQL only; the rules are in `packages/domain/src/deliveries/billed-goods.ts`.
 */
import { sql } from 'drizzle-orm';
import type { Decimal } from '@shareat/core/money';
import type { Tx } from '../client';

const rowsOf = async <T>(tx: Tx, query: ReturnType<typeof sql>): Promise<T[]> => (await tx.execute(query)) as unknown as T[];

export interface BillDelivery {
  id: string;
  store_id: string;
  supplier_id: string | null;
  kind: string;
  status: string;
  delivered_on: string;
  supplier_invoice_id: string | null;
}

const DELIVERY_COLUMNS = sql`id, store_id, supplier_id, kind, status, delivered_on::text as delivered_on, supplier_invoice_id`;

/** The live (not void) delivery that names this bill, if any. */
export async function liveDeliveryOfInvoice(tx: Tx, orgId: string, invoiceId: string): Promise<BillDelivery | undefined> {
  const [row] = await rowsOf<BillDelivery>(tx, sql`
    select ${DELIVERY_COLUMNS} from deliveries where org_id = ${orgId} and supplier_invoice_id = ${invoiceId} and status <> 'void'`);
  return row;
}

/** A bill whose goods were taken back off the books: its delivery is void and no other names it. */
export async function hasVoidedDelivery(tx: Tx, orgId: string, invoiceId: string): Promise<boolean> {
  const [row] = await rowsOf<{ n: number }>(tx, sql`
    select count(*)::int as n from deliveries where org_id = ${orgId} and supplier_invoice_id = ${invoiceId} and status = 'void'`);
  return row!.n > 0;
}

export async function getBillDelivery(tx: Tx, orgId: string, deliveryId: string, forUpdate = false): Promise<BillDelivery | undefined> {
  const [row] = await rowsOf<BillDelivery>(tx, sql`
    select ${DELIVERY_COLUMNS} from deliveries where org_id = ${orgId} and id = ${deliveryId} ${forUpdate ? sql`for update` : sql``}`);
  return row;
}

export async function deliveryByRequestId(tx: Tx, orgId: string, requestId: string): Promise<BillDelivery | undefined> {
  const [row] = await rowsOf<BillDelivery>(tx, sql`
    select ${DELIVERY_COLUMNS} from deliveries where org_id = ${orgId} and request_id = ${requestId}`);
  return row;
}

export async function setDeliveryBill(tx: Tx, orgId: string, deliveryId: string, invoiceId: string): Promise<void> {
  await tx.execute(sql`update deliveries set supplier_invoice_id = ${invoiceId}, updated_at = now() where org_id = ${orgId} and id = ${deliveryId}`);
}

export async function setDeliveryRequestId(tx: Tx, orgId: string, deliveryId: string, requestId: string): Promise<void> {
  await tx.execute(sql`update deliveries set request_id = ${requestId} where org_id = ${orgId} and id = ${deliveryId}`);
}

export async function markDeliveryVoid(tx: Tx, orgId: string, deliveryId: string, by: string, reason: string): Promise<void> {
  await tx.execute(sql`
    update deliveries set status = 'void', voided_at = now(), voided_by = ${by}, void_reason = ${reason}, updated_at = now()
    where org_id = ${orgId} and id = ${deliveryId}`);
}

export interface ReceivedLine {
  item_id: string;
  item_name: string;
  item_kind: string;
  received_quantity: string;
  conversion_factor: string;
  unit_cost: string;
  purchase_unit: string;
  line_no: string;
}

export async function receivedLines(tx: Tx, deliveryId: string): Promise<ReceivedLine[]> {
  return rowsOf<ReceivedLine>(tx, sql`
    select l.item_id, i.name as item_name, i.kind as item_kind, coalesce(l.received_quantity, 0)::text as received_quantity,
           l.conversion_factor::text as conversion_factor, l.unit_cost::text as unit_cost, l.purchase_unit, l.line_no
    from delivery_lines l join items i on i.id = l.item_id
    where l.delivery_id = ${deliveryId}
    order by l.line_no::int`);
}

/** What went back to the supplier before the goods were billed (credit basis `grni`), per item, in base units and cost. */
export async function grniReturned(tx: Tx, orgId: string, deliveryId: string): Promise<{ item_id: string; quantity: string; cost: string }[]> {
  return rowsOf(tx, sql`
    select l.item_id, sum(l.quantity)::text as quantity, sum(round(l.quantity * l.unit_cost, 2))::text as cost
    from supplier_returns r join supplier_return_lines l on l.return_id = r.id
    where r.org_id = ${orgId} and r.delivery_id = ${deliveryId} and r.status <> 'void' and l.credit_basis = 'grni'
    group by l.item_id`);
}

/** The delivery's goods still in 2120 before any expense: the receipt's credit less the live unbilled returns' debits. */
export async function grniFromReceipt(tx: Tx, orgId: string, deliveryId: string): Promise<string> {
  const [row] = await rowsOf<{ net: string }>(tx, sql`
    select coalesce(sum(l.credit - l.debit), 0)::numeric(14,2)::text as net
    from journal_lines l
    join journal_entries e on e.id = l.entry_id
    join accounts a on a.id = l.account_id
    where e.org_id = ${orgId} and a.code = '2120'
      and ((e.source_type = 'stock_receipt' and e.source_id = ${deliveryId})
        or e.id in (select journal_entry_id from supplier_returns where org_id = ${orgId} and delivery_id = ${deliveryId} and status <> 'void'))`);
  return row!.net;
}

export interface BillPosting {
  expense_id: string;
  category_id: string;
  amount: string;
  /** Debited to anything other than 2120, stock or the price difference: the fees part. */
  fees: string;
  /** This posting re-costed the stock (it carries the price difference). */
  revalued: boolean;
}

/** The posted expenses of a bill, read from their journal entries. */
export async function billPostings(tx: Tx, orgId: string, invoiceId: string): Promise<BillPosting[]> {
  return rowsOf<BillPosting>(tx, sql`
    select e.id as expense_id, e.category_id, e.total_amount::text as amount,
      coalesce(sum(l.debit) filter (where a.code not in ('2120', '1310', '1320', '1330', '5450', '1250', '2150')), 0)::numeric(14,2)::text as fees,
      coalesce(bool_or(a.code in ('1310', '1320', '1330', '5450') or (a.code = '2120' and l.credit > 0)), false) as revalued
    from expenses e
    join journal_lines l on l.entry_id = e.journal_entry_id
    join accounts a on a.id = l.account_id
    where e.org_id = ${orgId} and e.supplier_invoice_id = ${invoiceId} and e.status = 'posted'
    group by e.id, e.category_id, e.total_amount`);
}

export async function hasReceiptInvoiceEntry(tx: Tx, orgId: string, deliveryId: string): Promise<boolean> {
  const [row] = await rowsOf<{ n: number }>(tx, sql`
    select count(*)::int as n from journal_entries
    where org_id = ${orgId} and source_type = 'stock_receipt_invoice' and idempotency_key like ${`stock_receipt:${deliveryId}:invoice:%`}`);
  return row!.n > 0;
}

export async function invoiceItemTotals(tx: Tx, invoiceId: string): Promise<{ item_id: string; total: string; base_quantity: string }[]> {
  return rowsOf(tx, sql`
    select item_id, sum(line_total)::text as total, sum(round(quantity * conversion_factor, 3))::text as base_quantity
    from supplier_invoice_lines where supplier_invoice_id = ${invoiceId} group by item_id`);
}

export interface DeliveryLayer {
  id: string;
  item_id: string;
  remaining: string;
  unit_cost: string;
  split: boolean;
}

/** Every cost layer of a delivery, locked, oldest first. */
export async function deliveryLayersForUpdate(tx: Tx, orgId: string, deliveryId: string): Promise<DeliveryLayer[]> {
  return rowsOf<DeliveryLayer>(tx, sql`
    select id, item_id, remaining_quantity::text as remaining, unit_cost::text as unit_cost, split_from_layer_id is not null as split
    from stock_layers where org_id = ${orgId} and source = 'delivery' and source_id = ${deliveryId}
    order by received_at, id for update`);
}

export async function setLayerCost(tx: Tx, layerId: string, unitCost: Decimal<'14,4'>): Promise<void> {
  await tx.execute(sql`update stock_layers set unit_cost = ${unitCost}::numeric, updated_at = now() where id = ${layerId}`);
}

export async function addLayerCost(tx: Tx, layerId: string, delta: Decimal<'14,4'>): Promise<void> {
  await tx.execute(sql`update stock_layers set unit_cost = unit_cost + ${delta}::numeric, updated_at = now() where id = ${layerId}`);
}

/** How many consumptions still stand against this delivery's stock; `since` narrows to those written after that journal entry. */
export async function standingConsumptions(tx: Tx, orgId: string, deliveryId: string, sinceEntryId?: string): Promise<number> {
  const [row] = await rowsOf<{ n: number }>(tx, sql`
    select count(*)::int as n
    from stock_layer_consumptions c join stock_layers l on l.id = c.layer_id
    where l.org_id = ${orgId} and l.source = 'delivery' and l.source_id = ${deliveryId} and c.reversed_by_movement_id is null
      ${sinceEntryId ? sql`and c.created_at > (select created_at from journal_entries where id = ${sinceEntryId})` : sql``}`);
  return row!.n;
}

export async function liveReturnCount(tx: Tx, orgId: string, deliveryId: string): Promise<number> {
  const [row] = await rowsOf<{ n: number }>(tx, sql`
    select count(*)::int as n from supplier_returns r
    where r.org_id = ${orgId} and r.status <> 'void'
      and (r.delivery_id = ${deliveryId} or exists (
        select 1 from supplier_return_lines l join delivery_lines dl on dl.id = l.delivery_line_id
        where l.return_id = r.id and dl.delivery_id = ${deliveryId}))`);
  return row!.n;
}

export interface ReceiptMovement {
  id: string;
  location_id: string;
  item_id: string;
  item_name: string;
  quantity: string;
  on_hand: string;
  layer_id: string;
  unit_cost: string;
  remaining: string;
}

/** The receipt's movements with what their room holds now, and the layer each made. */
export async function receiptMovements(tx: Tx, orgId: string, deliveryId: string): Promise<ReceiptMovement[]> {
  return rowsOf<ReceiptMovement>(tx, sql`
    select m.id, m.location_id, m.item_id, i.name as item_name, m.quantity::text as quantity,
      (select coalesce(sum(s.quantity), 0)::text from stock_movements s where s.item_id = m.item_id and s.location_id = m.location_id) as on_hand,
      l.id as layer_id, l.unit_cost::text as unit_cost, l.remaining_quantity::text as remaining
    from stock_movements m
    join items i on i.id = m.item_id
    join stock_layers l on l.movement_id = m.id and l.split_from_layer_id is null
    where m.org_id = ${orgId} and m.source_type = 'delivery' and m.source_id = ${deliveryId} and m.reversal_of_id is null`);
}
