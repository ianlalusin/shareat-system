/**
 * T-785 S1 (WO-22) — goods typed once: the delivery into Receiving, its bill and the money, in one transaction.
 * Each step is the existing function with its own right, so nothing here can do more than the screens it replaces.
 */
import { authorize, type Actor } from '@shareat/auth';
import { advisoryLocksRepo, billedGoodsRepo, deliveriesRepo, expensesRepo, itemsRepo, type Tx } from '@shareat/db';
import type { SupplierInvoiceVatType } from '@shareat/db/schema';
import { add, compare, money, ZERO, type Money } from '@shareat/core/money';
import { recordInvoice } from '../ap';
import { recordInvoiceExpensesBatch } from '../expenses/batch';
import type { CreateExpensePaymentInput } from '../expenses/create';
import { buildInvoiceParts } from '../expenses/parts';
import { requireRequestId } from '../ledger/replay';
import { lineTotalFromParts, type InvoiceLineDraft } from '../items';
import { INVENTORY_ACCOUNT_BY_ITEM_KIND } from '../stock/receipt-posting';
import { fromThousandths, quantity, toThousandths } from '../stock/quantity';
import { repeatedItemSentence } from '../stock/usage';
import { linkBillToDelivery, refuseIfWaitingForOthers } from './billed-goods';
import { createDeliveryDocument, receiveDeliveryDocument, type CreateDeliveryLineInput } from './documents';
import type { DuplicateWarning } from './duplicate-risk';
import { toBaseUnits } from './receive';
import { gone, internalFault, refuse } from '../shared/refusal';

export interface GoodsBillInput {
  readonly invoiceNo: string | null;
  readonly invoiceDate: string;
  readonly dueDate?: string | null;
  readonly isOfficialReceipt?: boolean;
  readonly vatType?: SupplierInvoiceVatType | 'supplier_default' | null;
  readonly vatAmount?: string | null;
  readonly deliveryFee?: string | null;
  readonly otherFees?: string | null;
  /** `pay_later` is one credit line for the whole bill. */
  readonly payments: readonly CreateExpensePaymentInput[] | 'pay_later';
  /** Needed only when the bill has fees, or an item with no category. */
  readonly feesCategoryId?: string | null;
  readonly uncategorisedCategoryId?: string | null;
}

export interface RecordGoodsPurchaseInput {
  readonly requestId: string;
  readonly storeId: string;
  readonly kind: 'supplier' | 'purchase';
  readonly supplierId: string | null;
  readonly referenceNo: string | null;
  /** YYYY-MM-DD. */
  readonly deliveredOn: string;
  /** The photo of the paper: the delivery's proof and, with a bill, its receipt. */
  readonly proofFileId: string;
  readonly lines: readonly CreateDeliveryLineInput[];
  /** `null` is "No bill yet". */
  readonly bill: GoodsBillInput | null;
}

export interface GoodsPurchaseResult {
  readonly deliveryId: string;
  readonly invoiceId: string | null;
  /** True when this request had already been saved. */
  readonly replay: boolean;
  readonly warnings: readonly DuplicateWarning[];
  readonly duplicateBillWarning?: string;
}

/** A goods line names a stocked item; anything else is an Other expense, said in words. */
async function assertStocked(tx: Tx, orgId: string, lines: readonly CreateDeliveryLineInput[]): Promise<void> {
  for (const [i, line] of lines.entries()) {
    const item = await itemsRepo.getItemById(tx, orgId, line.itemId);
    if (item && !INVENTORY_ACCOUNT_BY_ITEM_KIND[item.kind]) {
      throw refuse(
        `recordGoodsPurchase: line ${line.lineNo ?? i + 1} names ${item.name}, a ${item.kind} item`,
        `${item.name} is not a stocked item. Record it as an Other expense.`,
      );
    }
  }
}

async function isSameRequest(tx: Tx, deliveryId: string, orgId: string, input: RecordGoodsPurchaseInput): Promise<boolean> {
  const saved = await billedGoodsRepo.receivedLines(tx, deliveryId);
  const delivery = await billedGoodsRepo.getBillDelivery(tx, orgId, deliveryId);
  if (!delivery || delivery.store_id !== input.storeId || delivery.delivered_on !== input.deliveredOn) return false;
  const key = (itemId: string, qty: string, cost: string) => `${itemId}|${Number(qty)}|${Number(cost)}`;
  const a = saved.map((l) => key(l.item_id, l.received_quantity, l.unit_cost)).sort();
  const b = input.lines.map((l) => key(l.itemId, l.orderedQuantity, l.unitCost)).sort();
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

/** Records the bill for goods already in stock, links them, and writes the expense that pays it (or owes it). */
async function recordBillFor(
  tx: Tx,
  actor: Actor,
  target: { deliveryId: string; storeId: string; supplierId: string; receiptFileId: string | null },
  bill: GoodsBillInput,
  lines: { itemId: string; quantity: string; purchaseUnit: string; conversionFactor: string; unitPrice: string }[],
): Promise<{ invoiceId: string; duplicateWarning?: string }> {
  const priced = lines.map((l) => {
    const lineTotal = lineTotalFromParts(l.quantity, l.unitPrice);
    if (!lineTotal) throw refuse(`recordBillFor: item ${l.itemId} price does not parse`, 'Every goods line needs a price.');
    return { ...l, purchaseUnit: l.purchaseUnit as InvoiceLineDraft['purchaseUnit'], lineTotal };
  });
  const feeOf = (raw: string | null | undefined): Money => {
    try {
      return raw?.trim() ? money(raw.trim()) : ZERO;
    } catch {
      return ZERO; // recordInvoice refuses it by name, before anything is written
    }
  };
  const total = add(...priced.map((l) => money(l.lineTotal)), feeOf(bill.deliveryFee), feeOf(bill.otherFees));

  const invoice = await recordInvoice(tx, actor, {
    storeId: target.storeId,
    supplierId: target.supplierId,
    invoiceNo: bill.invoiceNo,
    invoiceDate: bill.invoiceDate,
    dueDate: bill.dueDate,
    totalAmount: String(total),
    deliveryFee: bill.deliveryFee,
    otherFees: bill.otherFees,
    vatType: bill.vatType,
    vatAmount: bill.vatAmount,
    ...(bill.isOfficialReceipt === undefined ? {} : { isOfficialReceipt: bill.isOfficialReceipt }),
    receiptFileId: target.receiptFileId,
    lines: priced,
  });
  await linkBillToDelivery(tx, actor, { deliveryId: target.deliveryId, invoiceId: invoice.id });

  const facts = await expensesRepo.invoicePartsFacts(tx, actor.orgId, invoice.id);
  if (!facts) throw internalFault(`recordBillFor: invoice ${invoice.id} has no facts`);
  const groups = buildInvoiceParts(facts)
    .parts.filter((p) => compare(p.left, ZERO) > 0)
    .map((p) =>
      p.kind === 'category'
        ? { categoryId: p.categoryId }
        : { categoryId: null, fees: p.kind === 'fees', pickedCategoryId: p.kind === 'fees' ? bill.feesCategoryId : bill.uncategorisedCategoryId },
    );
  await recordInvoiceExpensesBatch(tx, actor, {
    storeId: target.storeId,
    supplierInvoiceId: invoice.id,
    supplierId: target.supplierId,
    groups,
    payments: bill.payments === 'pay_later' ? [{ method: 'credit', amount: String(total) }] : [...bill.payments],
  });
  return { invoiceId: invoice.id, ...(invoice.duplicateWarning ? { duplicateWarning: invoice.duplicateWarning } : {}) };
}

export async function recordGoodsPurchase(tx: Tx, actor: Actor, input: RecordGoodsPurchaseInput): Promise<GoodsPurchaseResult> {
  await authorize(tx, actor, 'receive_delivery', { storeId: input.storeId });
  const requestId = requireRequestId('recordGoodsPurchase', input.requestId);
  await advisoryLocksRepo.lockGoodsRequest(tx, requestId);
  const saved = await billedGoodsRepo.deliveryByRequestId(tx, actor.orgId, requestId);
  if (saved) {
    if (!(await isSameRequest(tx, saved.id, actor.orgId, input))) {
      throw refuse(
        `recordGoodsPurchase: request ${requestId} was already saved with other figures`,
        'This was already recorded with different figures. Reload the page and try again.',
      );
    }
    return { deliveryId: saved.id, invoiceId: saved.supplier_invoice_id, replay: true, warnings: [] };
  }

  if (input.bill && !input.supplierId) {
    throw refuse('recordGoodsPurchase: a bill needs a supplier', 'Choose the supplier. A bill needs one.');
  }
  await assertStocked(tx, actor.orgId, input.lines);
  // A bill is matched one line per item.
  const repeated = await repeatedItemSentence(tx, actor.orgId, input.lines.map((l) => ({ key: l.itemId, itemId: l.itemId })));
  if (repeated) throw refuse(`recordGoodsPurchase: ${repeated}`, repeated);
  const rooms = await deliveriesRepo.listLocationsLike(tx, input.storeId);
  if (!rooms.some((r) => r.purpose === 'receiving' && r.status === 'active')) {
    throw refuse(
      `recordGoodsPurchase: store ${input.storeId} has no active Receiving room`,
      'This store has no Receiving room. Add one under Inventory, Rooms, then save again.',
    );
  }

  const { deliveryId, warnings } = await createDeliveryDocument(tx, actor, {
    storeId: input.storeId,
    kind: input.kind,
    supplierId: input.supplierId,
    referenceNo: input.referenceNo,
    deliveredOn: input.deliveredOn,
    proofFileId: input.proofFileId,
    lines: input.lines.map((l) => ({ ...l, locationId: null })),
  });
  const document = await deliveriesRepo.getDeliveryDocument(tx, actor.orgId, deliveryId);
  if (!document) throw internalFault(`recordGoodsPurchase: delivery ${deliveryId} vanished`);
  await receiveDeliveryDocument(tx, actor, {
    deliveryId,
    lines: document.lines.map((l) => ({ lineId: l.id, receivedQuantity: l.orderedQuantity })),
  });
  await billedGoodsRepo.setDeliveryRequestId(tx, actor.orgId, deliveryId, requestId);

  if (!input.bill) return { deliveryId, invoiceId: null, replay: false, warnings };
  const billed = await recordBillFor(
    tx,
    actor,
    { deliveryId, storeId: input.storeId, supplierId: input.supplierId!, receiptFileId: input.proofFileId },
    input.bill,
    document.lines.map((l) => ({
      itemId: l.itemId,
      quantity: l.orderedQuantity,
      purchaseUnit: l.purchaseUnit,
      conversionFactor: l.conversionFactor,
      unitPrice: l.unitCost,
    })),
  );
  return { deliveryId, invoiceId: billed.invoiceId, replay: false, warnings, ...(billed.duplicateWarning ? { duplicateBillWarning: billed.duplicateWarning } : {}) };
}

export interface BillableLine {
  readonly itemId: string;
  readonly itemName: string;
  readonly quantity: string;
  readonly unit: string;
  readonly conversionFactor: string;
  /** The delivery's own price per `unit`, to start from. */
  readonly unitPrice: string;
}

/** What a bill added later must list: what was received and kept, per item. */
export async function billableLines(tx: Tx, orgId: string, deliveryId: string): Promise<BillableLine[]> {
  const back = new Map((await billedGoodsRepo.grniReturned(tx, orgId, deliveryId)).map((r) => [r.item_id, toThousandths(quantity(r.quantity))]));
  const out: BillableLine[] = [];
  for (const l of await billedGoodsRepo.receivedLines(tx, deliveryId)) {
    const received = quantity(l.received_quantity);
    if (toThousandths(received) === 0n) continue;
    const returned = back.get(l.item_id) ?? 0n;
    if (returned === 0n) {
      out.push({ itemId: l.item_id, itemName: l.item_name, quantity: received, unit: l.purchase_unit, conversionFactor: l.conversion_factor, unitPrice: l.unit_cost });
      continue;
    }
    // After a return the kept quantity need not be a whole number of purchase units, so it is billed in the item's own unit.
    const kept = toThousandths(toBaseUnits(received, l.conversion_factor)) - returned;
    if (kept <= 0n) continue;
    const item = await itemsRepo.getItemById(tx, orgId, l.item_id);
    if (!item) throw internalFault(`billableLines: item ${l.item_id} vanished`);
    const perBase = (Number(l.unit_cost) / Number(l.conversion_factor)).toFixed(4);
    out.push({ itemId: l.item_id, itemName: l.item_name, quantity: fromThousandths(kept), unit: item.baseUnit, conversionFactor: '1', unitPrice: perBase });
  }
  return out;
}

export interface AddBillInput {
  readonly deliveryId: string;
  /** Price per billable line's `unit`, by item. */
  readonly prices: Readonly<Record<string, string>>;
  readonly supplierId: string | null;
  readonly bill: GoodsBillInput;
}

/** "Add bill" on a delivery recorded with no bill yet. */
export async function addBillToDelivery(tx: Tx, actor: Actor, input: AddBillInput): Promise<{ invoiceId: string; duplicateWarning?: string }> {
  const delivery = await billedGoodsRepo.getBillDelivery(tx, actor.orgId, input.deliveryId, true);
  if (!delivery) throw gone(`addBillToDelivery: delivery ${input.deliveryId} does not exist`, 'delivery');
  await authorize(tx, actor, 'receive_delivery', { storeId: delivery.store_id });
  await refuseIfWaitingForOthers(tx, actor, delivery.store_id, input.deliveryId);
  if (delivery.supplier_invoice_id) throw refuse('addBillToDelivery: already billed', 'This delivery already has a bill.');
  const supplierId = delivery.supplier_id ?? input.supplierId;
  if (!supplierId) throw refuse('addBillToDelivery: a bill needs a supplier', 'Choose the supplier. A bill needs one.');
  const document = await deliveriesRepo.getDeliveryDocument(tx, actor.orgId, input.deliveryId);
  if (!document) throw internalFault(`addBillToDelivery: delivery ${input.deliveryId} vanished`);
  const lines = (await billableLines(tx, actor.orgId, input.deliveryId)).map((l) => ({
    itemId: l.itemId,
    quantity: l.quantity,
    purchaseUnit: l.unit,
    conversionFactor: l.conversionFactor,
    unitPrice: input.prices[l.itemId] ?? '',
  }));
  return recordBillFor(
    tx,
    actor,
    { deliveryId: input.deliveryId, storeId: delivery.store_id, supplierId, receiptFileId: document.proofFileId },
    input.bill,
    lines,
  );
}
