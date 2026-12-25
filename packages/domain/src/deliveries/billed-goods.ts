/**
 * T-785 S1 (WO-22, DEF-1089) — a delivery that names its bill.
 *
 * The LINK decides the posting, never the item's kind. An expense of a linked bill debits `2120` for its goods part (the
 * goods are already stock, and cost when used) and its category only for the fees part. A bill at another price than the
 * delivery carries the difference in the same entry (open share to stock, used share to `5450`) and the open layers take
 * the new unit cost. POSTING-PATTERNS "Expense of a linked bill".
 */
import { billedGoodsRepo, apRepo, expensesRepo, type Tx } from '@shareat/db';
import { add, compare, decimal, fromCentavos, money, subtract, toCentavos, ZERO, type Decimal, type Money } from '@shareat/core/money';
import { authorize, type Actor } from '@shareat/auth';
import { buildInvoiceParts } from '../expenses/parts';
import { lineCost } from '../stock/layers';
import { INVENTORY_ACCOUNT_BY_ITEM_KIND, GRNI_ACCOUNT, PRICE_VARIANCE_ACCOUNT } from '../stock/receipt-posting';
import { splitVariance } from '../stock/invoice-link';
import { waitingView } from '../stock/waiting';
import { fromThousandths, quantity, toThousandths } from '../stock/quantity';
import { perBaseUnit, toBaseUnits } from './receive';
import { gone, internalFault, refuse } from '../shared/refusal';

export interface PriceDifferenceLine {
  readonly accountCode: string;
  readonly debit: Money;
  readonly credit: Money;
}

export interface BilledGoodsPlan {
  /** Dr 2120. */
  readonly goods: Money;
  /** Dr the expense's category. */
  readonly fees: Money;
  /** The price difference's own lines, empty when the bill agrees with the delivery. */
  readonly variance: readonly PriceDifferenceLine[];
  readonly layerDeltas: readonly { layerId: string; delta: Decimal<'14,4'> }[];
}

export const BILL_WAITS_SENTENCE = 'These goods are still in Receiving. A manager or the person who recorded them can add the bill.';

/** T-785: a bill shows the quantities, so it waits for the count unless a manager or the recorder adds it. */
export async function refuseIfWaitingForOthers(tx: Tx, actor: Actor, storeId: string, deliveryId: string): Promise<void> {
  if ((await waitingView(tx, actor, storeId)).hiddenDeliveries.has(deliveryId)) {
    throw refuse(`refuseIfWaitingForOthers: delivery ${deliveryId} is still waiting`, BILL_WAITS_SENTENCE);
  }
}

const max0 = (m: Money): Money => (compare(m, ZERO) < 0 ? ZERO : m);
const minOf = (a: Money, b: Money): Money => (compare(a, b) <= 0 ? a : b);

interface ItemGoods {
  name: string;
  kind: string;
  /** Base units still the supplier's to bill (received less what went back unbilled). */
  keptThousandths: bigint;
  /** What the delivery put in stock for those units. */
  cost: Money;
  /** The receipt layer's own unit cost. */
  unitCost: Decimal<'14,4'>;
}

async function goodsByItem(tx: Tx, orgId: string, deliveryId: string): Promise<Map<string, ItemGoods>> {
  const lines = await billedGoodsRepo.receivedLines(tx, deliveryId);
  const back = await billedGoodsRepo.grniReturned(tx, orgId, deliveryId);
  const out = new Map<string, ItemGoods>();
  for (const l of lines) {
    const received = quantity(l.received_quantity);
    if (toThousandths(received) === 0n) continue;
    if (out.has(l.item_id)) {
      throw refuse(
        `goodsByItem: delivery ${deliveryId} lists item ${l.item_id} twice`,
        `${l.item_name} is on this delivery twice. A bill can be matched only to one line per item.`,
      );
    }
    const base = toBaseUnits(received, l.conversion_factor);
    const cost = lineCost(received, l.unit_cost);
    out.set(l.item_id, { name: l.item_name, kind: l.item_kind, keptThousandths: toThousandths(base), cost, unitCost: perBaseUnit(cost, base) });
  }
  for (const r of back) {
    const item = out.get(r.item_id);
    if (!item) continue;
    item.keptThousandths -= toThousandths(quantity(r.quantity));
    item.cost = subtract(item.cost, money(r.cost));
  }
  return out;
}

/** Signed money over thousandths of a unit, half-up to 4dp: the change in cost per base unit. */
function perUnit4(amount: Money, thousandths: bigint): Decimal<'14,4'> {
  const cents = toCentavos(amount);
  const abs = cents < 0n ? -cents : cents;
  const scaled = (abs * 100_000n * 2n + thousandths) / (thousandths * 2n);
  return decimal(`${cents < 0n ? '-' : ''}${scaled / 10_000n}.${(scaled % 10_000n).toString().padStart(4, '0')}`, '14,4');
}

function signedLine(accountCode: string, debitPositive: Money): PriceDifferenceLine {
  const c = toCentavos(debitPositive);
  return c >= 0n ? { accountCode, debit: debitPositive, credit: ZERO } : { accountCode, debit: ZERO, credit: fromCentavos(-c) };
}

async function planVariance(
  tx: Tx,
  orgId: string,
  deliveryId: string,
  invoiceId: string,
  billedGoods: Money,
): Promise<{ lines: PriceDifferenceLine[]; layerDeltas: { layerId: string; delta: Decimal<'14,4'> }[] }> {
  const provisional = money(await billedGoodsRepo.grniFromReceipt(tx, orgId, deliveryId));
  const total = subtract(billedGoods, provisional);

  const goods = await goodsByItem(tx, orgId, deliveryId);
  const billed = new Map((await billedGoodsRepo.invoiceItemTotals(tx, invoiceId)).map((r) => [r.item_id, money(r.total)]));
  const layers = await billedGoodsRepo.deliveryLayersForUpdate(tx, orgId, deliveryId);

  const items = [...goods.entries()];
  let apportioned = ZERO;
  // The last item takes the remainder, so the shares add up to the entry's difference to the centavo.
  const owns = items.map(([itemId, g], index) => {
    const own = index === items.length - 1 ? subtract(total, apportioned) : subtract(billed.get(itemId) ?? ZERO, g.cost);
    apportioned = add(apportioned, own);
    return own;
  });
  if (owns.every((own) => toCentavos(own) === 0n)) return { lines: [], layerDeltas: [] };

  // One stock line per item, never one per account: items that cancel out must still be posted, and a layer is only re-costed under its own line.
  const lines: PriceDifferenceLine[] = [];
  const layerDeltas: { layerId: string; delta: Decimal<'14,4'> }[] = [];
  let consumed = ZERO;
  for (const [index, [itemId, g]] of items.entries()) {
    const own = owns[index]!;
    const mine = layers.filter((l) => l.item_id === itemId);
    const open = mine.reduce((sum, l) => sum + toThousandths(quantity(l.remaining)), 0n);
    const split = splitVariance(own, fromThousandths(open), fromThousandths(g.keptThousandths));
    let inventory = split.inventoryShare;
    let used = split.consumedShare;
    if (open === 0n) {
      used = add(used, inventory);
      inventory = ZERO;
    }
    if (toCentavos(inventory) !== 0n) {
      const account = INVENTORY_ACCOUNT_BY_ITEM_KIND[g.kind];
      if (!account) throw internalFault(`planVariance: item kind ${g.kind} has no inventory account`);
      lines.push(signedLine(account, inventory));
      const delta = perUnit4(inventory, open);
      for (const l of mine) if (toThousandths(quantity(l.remaining)) > 0n) layerDeltas.push({ layerId: l.id, delta });
    }
    consumed = add(consumed, used);
  }

  if (toCentavos(consumed) !== 0n) lines.push(signedLine(PRICE_VARIANCE_ACCOUNT, consumed));
  if (toCentavos(total) !== 0n) lines.push(signedLine(GRNI_ACCOUNT, subtract(ZERO, total)));
  return { lines, layerDeltas };
}

/** Null when the bill has no delivery: the expense posts to its category as before. */
export async function planBilledGoods(
  tx: Tx,
  orgId: string,
  expense: { id: string; categoryId: string; totalAmount: string; supplierInvoiceId: string },
): Promise<BilledGoodsPlan | null> {
  const delivery = await billedGoodsRepo.liveDeliveryOfInvoice(tx, orgId, expense.supplierInvoiceId);
  if (!delivery && (await billedGoodsRepo.hasVoidedDelivery(tx, orgId, expense.supplierInvoiceId))) {
    throw refuse(
      `planBilledGoods: the delivery of invoice ${expense.supplierInvoiceId} was voided`,
      'The delivery for this bill was voided, so it can not be recorded as a cost. Void the bill.',
    );
  }
  if (!delivery || delivery.status !== 'received') return null;

  const facts = await expensesRepo.invoicePartsFacts(tx, orgId, expense.supplierInvoiceId, expense.id);
  if (!facts) throw internalFault(`planBilledGoods: invoice ${expense.supplierInvoiceId} vanished`);
  const parts = buildInvoiceParts(facts);
  const postings = await billedGoodsRepo.billPostings(tx, orgId, expense.supplierInvoiceId);

  const goodsBy = new Map<string, Money>();
  for (const p of postings) {
    goodsBy.set(p.category_id, add(goodsBy.get(p.category_id) ?? ZERO, subtract(money(p.amount), money(p.fees))));
  }
  const uncategorised = subtract(parts.linesTotal, add(ZERO, ...parts.linesBy.values()));
  const spilled = add(ZERO, ...[...goodsBy].map(([c, g]) => max0(subtract(g, parts.linesBy.get(c) ?? ZERO))));
  const ownRoom = max0(subtract(parts.linesBy.get(expense.categoryId) ?? ZERO, goodsBy.get(expense.categoryId) ?? ZERO));
  const openRoom = max0(subtract(uncategorised, spilled));
  const unbilled = max0(subtract(parts.linesTotal, add(ZERO, ...goodsBy.values())));
  const amount = money(expense.totalAmount);
  const goods = minOf(amount, minOf(add(ownRoom, openRoom), unbilled));
  const fees = subtract(amount, goods);

  if (toCentavos(goods) === 0n || postings.some((p) => p.revalued)) return { goods, fees, variance: [], layerDeltas: [] };
  const variance = await planVariance(tx, orgId, delivery.id, expense.supplierInvoiceId, parts.linesTotal);
  return { goods, fees, variance: variance.lines, layerDeltas: variance.layerDeltas };
}

export async function applyLayerDeltas(tx: Tx, plan: BilledGoodsPlan): Promise<void> {
  for (const d of plan.layerDeltas) await billedGoodsRepo.addLayerCost(tx, d.layerId, d.delta);
}

/**
 * Before the reversal of an expense that re-costed stock: put the layers back to the delivery's own cost. Refused once any of
 * those goods was used after the posting, because the reversal could no longer match what the stock is worth.
 */
export async function restoreCostBeforeVoid(
  tx: Tx,
  orgId: string,
  expense: { id: string; supplierInvoiceId: string; journalEntryId: string },
): Promise<void> {
  const mine = (await billedGoodsRepo.billPostings(tx, orgId, expense.supplierInvoiceId)).find((p) => p.expense_id === expense.id);
  if (!mine?.revalued) return;
  const delivery = await billedGoodsRepo.liveDeliveryOfInvoice(tx, orgId, expense.supplierInvoiceId);
  if (!delivery) return;
  const goods = await goodsByItem(tx, orgId, delivery.id);
  const layers = await billedGoodsRepo.deliveryLayersForUpdate(tx, orgId, delivery.id);
  if ((await billedGoodsRepo.standingConsumptions(tx, orgId, delivery.id, expense.journalEntryId)) > 0) {
    throw refuse(
      `restoreCostBeforeVoid: stock of delivery ${delivery.id} was consumed after expense ${expense.id} re-costed it`,
      "This bill's price changed what the goods cost, and some of them were used since. It can't be voided now.",
    );
  }
  for (const l of layers) {
    const g = goods.get(l.item_id);
    if (g) await billedGoodsRepo.setLayerCost(tx, l.id, g.unitCost);
  }
}

/** A delivery's lines must say what the bill says: the same items, the same quantities (only the price may differ). */
async function assertBillMatches(tx: Tx, orgId: string, deliveryId: string, invoiceId: string): Promise<void> {
  const goods = await goodsByItem(tx, orgId, deliveryId);
  const billed = new Map((await billedGoodsRepo.invoiceItemTotals(tx, invoiceId)).map((r) => [r.item_id, toThousandths(quantity(r.base_quantity))]));
  const mismatch = () =>
    refuse(
      `linkBillToDelivery: invoice ${invoiceId} lines do not match delivery ${deliveryId}`,
      "The bill's items and quantities must be the same as what was received. Only the prices may differ.",
    );
  if (billed.size !== goods.size) throw mismatch();
  for (const [itemId, g] of goods) if (billed.get(itemId) !== g.keptThousandths) throw mismatch();
}

export async function linkBillToDelivery(tx: Tx, actor: Actor, input: { deliveryId: string; invoiceId: string }): Promise<void> {
  const found = await billedGoodsRepo.getBillDelivery(tx, actor.orgId, input.deliveryId);
  if (!found) throw gone(`linkBillToDelivery: delivery ${input.deliveryId} does not exist`, 'delivery');
  await authorize(tx, actor, 'receive_delivery', { storeId: found.store_id });
  await authorize(tx, actor, 'record_supplier_invoice', { storeId: found.store_id });
  await refuseIfWaitingForOthers(tx, actor, found.store_id, input.deliveryId);

  const invoice = await apRepo.getSupplierInvoiceById(tx, actor.orgId, input.invoiceId);
  if (!invoice || invoice.storeId !== found.store_id) {
    throw gone(`linkBillToDelivery: invoice ${input.invoiceId} is not a bill of store ${found.store_id}`, 'supplier invoice');
  }
  await apRepo.lockInvoiceForRecording(tx, actor.orgId, input.invoiceId);
  const delivery = await billedGoodsRepo.getBillDelivery(tx, actor.orgId, input.deliveryId, true);
  if (!delivery) throw internalFault(`linkBillToDelivery: delivery ${input.deliveryId} vanished`);

  const say = (why: string, sentence: string) => refuse(`linkBillToDelivery: ${why}`, sentence);
  if (delivery.status !== 'received') throw say(`delivery is ${delivery.status}`, 'Only a received delivery can have a bill.');
  if (delivery.kind !== 'supplier' && delivery.kind !== 'purchase') {
    throw say(`delivery kind ${delivery.kind}`, 'This delivery comes from our own side and has its own bill.');
  }
  if (delivery.supplier_invoice_id) throw say('delivery already has a bill', 'This delivery already has a bill.');
  if (invoice.status === 'voided') throw say('invoice voided', 'That bill was voided.');
  if (delivery.supplier_id && delivery.supplier_id !== invoice.supplierId) {
    throw say('supplier differs', 'That bill is from another supplier than the delivery.');
  }
  if (await billedGoodsRepo.liveDeliveryOfInvoice(tx, actor.orgId, input.invoiceId)) {
    throw say('invoice already has a delivery', 'That bill already has a delivery.');
  }
  if ((await billedGoodsRepo.billPostings(tx, actor.orgId, input.invoiceId)).length > 0) {
    throw say('invoice has a posted expense', 'That bill is already recorded as a cost. Void its expense first, then add the delivery to it.');
  }
  await assertBillMatches(tx, actor.orgId, input.deliveryId, input.invoiceId);
  await billedGoodsRepo.setDeliveryBill(tx, actor.orgId, input.deliveryId, input.invoiceId);
}

/** DEF-124: were the goods of this delivery billed? Decides whether a return credits the supplier (1240) or 2120. */
export async function returnCreditBasis(tx: Tx, orgId: string, deliveryId: string): Promise<'grni' | 'supplier_advance'> {
  const delivery = await billedGoodsRepo.getBillDelivery(tx, orgId, deliveryId);
  if (!delivery) return 'supplier_advance';
  if (await billedGoodsRepo.hasReceiptInvoiceEntry(tx, orgId, deliveryId)) return 'supplier_advance';
  if (!delivery.supplier_invoice_id) return 'grni';
  const postings = await billedGoodsRepo.billPostings(tx, orgId, delivery.supplier_invoice_id);
  if (postings.some((p) => compare(money(p.amount), money(p.fees)) > 0)) return 'supplier_advance';
  throw refuse(
    `returnCreditBasis: delivery ${deliveryId} has a bill with no posted goods expense`,
    "This delivery's bill is still waiting for a manager's check. Verify it first, then return the goods.",
  );
}
