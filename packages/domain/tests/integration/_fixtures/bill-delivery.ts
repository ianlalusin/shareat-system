import type postgres from 'postgres';
import type { Actor } from '@shareat/auth';
import { recordExpenseForInvoice, recordInvoice } from '../../../src/ap';
import { linkBillToDelivery } from '../../../src/deliveries/billed-goods';
import type { Tx } from '@shareat/db';

/**
 * T-785 — a delivery whose goods are billed the way the app bills them: a bill of its received lines, linked, verified and
 * recorded as an expense on credit (so no money account is needed). The supplier needs credit terms.
 */
export async function billDelivery(
  sql: postgres.Sql,
  asOrg: <T>(orgId: string, fn: (tx: Tx) => Promise<T>) => Promise<T>,
  o: { orgId: string; storeId: string; deliveryId: string; maker: Actor; verifierId: string },
): Promise<string> {
  // Older fixtures receive through the engine alone, which leaves the document a draft.
  await sql`update deliveries set status = 'received', received_at = now(), received_by = ${o.maker.personId} where id = ${o.deliveryId} and status = 'draft'`;
  const [d] = await sql<{ supplier_id: string; delivered_on: string }[]>`select supplier_id, delivered_on::text from deliveries where id = ${o.deliveryId}`;
  const lines = await sql<{ item_id: string; received_quantity: string; unit_cost: string; total: string }[]>`
    select item_id, received_quantity::text, unit_cost::text, round(received_quantity * unit_cost, 2)::text as total
    from delivery_lines where delivery_id = ${o.deliveryId} order by line_no`;
  const total = (await sql<{ t: string }[]>`
    select sum(round(received_quantity * unit_cost, 2))::text as t from delivery_lines where delivery_id = ${o.deliveryId}`)[0]!.t;
  const [category] = await sql<{ id: string }[]>`select id from expense_categories where org_id = ${o.orgId} and category = 'Meat'`;

  const bill = await asOrg(o.orgId, (tx) =>
    recordInvoice(tx, o.maker, {
      storeId: o.storeId, supplierId: d!.supplier_id, invoiceDate: d!.delivered_on, totalAmount: total,
      lines: lines.map((l) => ({ itemId: l.item_id, quantity: l.received_quantity, purchaseUnit: 'kg', conversionFactor: '1', unitPrice: l.unit_cost, lineTotal: l.total })),
    }),
  );
  await asOrg(o.orgId, (tx) => linkBillToDelivery(tx, o.maker, { deliveryId: o.deliveryId, invoiceId: bill.id }));
  await sql`
    update supplier_invoices set status = 'verified', verified_by = ${o.verifierId}, verified_at = now(),
      attested_supplier = true, attested_invoice = true, attested_items = true, attested_price = true where id = ${bill.id}`;
  await asOrg(o.orgId, (tx) =>
    recordExpenseForInvoice(tx, o.maker, {
      storeId: o.storeId, supplierInvoiceId: bill.id, supplierId: d!.supplier_id, categoryId: category!.id,
      particulars: 'Goods on the delivery', payments: [{ method: 'credit', amount: total }],
    }),
  );
  return bill.id;
}
