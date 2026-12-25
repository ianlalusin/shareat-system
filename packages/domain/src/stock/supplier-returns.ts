/**
 * Supplier returns — T-170, bible row 166. The goods go back, and we hold a credit.
 *
 * ⭐ **Stock relief reuses `consume()` verbatim** (kind `return_out`, already in
 * `STOCK_MOVEMENT_KINDS`/`VALUE_MOVING_KINDS`) — a return is FIFO consumption like any other, and
 * invariant 3's "no negative on-hand, no override, not even admin" is `consume()`'s own refusal,
 * not a second copy of the rule here.
 *
 * ⭐ **`credit_basis` is about the receipt's bill, not the shelf the goods came off** (T-785, DEF-124): `returnCreditBasis`
 * reads the delivery's linked bill and its posted expense.
 *
 * ⚠️ **An untraceable return (no `deliveryLineId`) defaults to `supplier_advance`.** Not in the
 * task spec's 15 tests — a judgement call for the case it left silent. Reasoning: with no receipt
 * to check, assuming the goods were already paid for is the safer business default (it gives a
 * spendable credit rather than crediting a GRNI balance nothing ever opened), and matches Ian's
 * own framing that a return should end up as something the business can use, not a number nobody
 * can explain.
 *
 * ⭐ **The return's own id is minted before anything else** (`supplierReturnsRepo.nextReturnId`) —
 * same reason `attendance-adjustments.ts`'s `nextAdjustmentId` mints early: the journal entry
 * that must reference this return (`sourceId`) has to exist before the row does, so the id is
 * fixed first and both the stock movements and the entry carry it from the start.
 */
import { add, compare, decimal, money, multiplyToMoney, ZERO, type Decimal, type Money } from '@shareat/core/money';
import { advisoryLocksRepo, apRepo, deliveriesRepo, itemsRepo, moneyAccountsRepo, billedGoodsRepo, storesRepo, supplierReturnsRepo, type Tx } from '@shareat/db';
import { parseMoneyInput } from '../shared/money-input';
import { assertFieldRules } from '../shared/field-rules-assert';
import { INVENTORY_REFUND_RULES } from '../field-rules/inventory';
import { refuse } from '../shared/refusal';
import { authorize, AuthorizationError, type Actor } from '@shareat/auth';
import { consume, reverseConsumption } from './consume';
import { repeatedItemSentence } from './usage';
import { postEntry } from '../ledger/post-entry';
import { postEntryOnce, requireRequestId } from '../ledger/replay';
import { reverseEntry } from '../ledger/reverse-entry';
import { GRNI_ACCOUNT, INVENTORY_ACCOUNT_BY_ITEM_KIND } from './receipt-posting';
import { perBaseUnit } from '../deliveries/receive';
import { returnCreditBasis } from '../deliveries/billed-goods';
import { closedStockPeriodSentence, closedStockPeriodSentenceToday } from './period-guard';
import { addQuantity, compareQuantity, isPositiveQuantity, quantity, subtractQuantity, type Quantity } from './quantity';
import { parseRequiredQuantity } from './quantity-field';
import { isReceivingRoom, RECEIVING_SENTENCE } from './consume';
import { waitingView } from './waiting';
import { toBaseUnits } from '../deliveries/receive';

const ADVANCES_ACCOUNT = apRepo.ADVANCES_CODE;

export interface ReturnLineInput {
  readonly itemId: string;
  readonly itemKind: string;
  readonly locationId: string;
  /** T-371 S3: the raw typed figure (a `Quantity` is one too), parsed at the entry after `authorize()`. */
  readonly quantity: string;
  readonly deliveryLineId: string | null;
}

export interface RecordReturnInput {
  /** ⛔ NO `orgId`. T-231/DEF-210: the organisation is derived from `actor`, never supplied —
   *  a caller that can name a tenant can name someone else's. */
  readonly storeId: string;
  readonly supplierId: string;
  readonly deliveryId: string | null;
  readonly returnedOn: string;
  readonly reason: string;
  readonly lines: readonly ReturnLineInput[];
  readonly actor: Actor;
}

export type RecordReturnOutcome =
  | { readonly ok: true; readonly returnId: string }
  | { readonly ok: false; readonly reason: string };

/** T-574 (DEF-857): a return is made at the store that received the goods; names both stores. null = same store. */
async function otherStoreSentence(tx: Tx, orgId: string, deliveryStoreId: string, returnStoreId: string): Promise<string | null> {
  if (deliveryStoreId === returnStoreId) return null;
  const name = async (id: string) => (await storesRepo.getById(tx, orgId, id))?.name ?? 'another store';
  return `That delivery was received at ${await name(deliveryStoreId)}, not ${await name(returnStoreId)}.`;
}

/** DEF-608: a line is named by its item in every sentence a person reads, never by its id (the id scrubber turned it into "[hidden]"). */
async function itemLabel(tx: Tx, orgId: string, itemId: string): Promise<string> {
  return (await itemsRepo.getItemById(tx, orgId, itemId))?.name ?? 'That item';
}

export async function recordReturn(tx: Tx, input: RecordReturnInput): Promise<RecordReturnOutcome> {
  await authorize(tx, input.actor, 'record_supplier_return', { storeId: input.storeId });
  // ⭐ The org comes from the session-resolved actor. `authorize` above has just proven the store
  // belongs to THIS org, so the two can no longer disagree (T-231/DEF-210).
  const orgId = input.actor.orgId;
  // T-371 S3 (R5, R6): every line's quantity becomes the brand here, after `authorize()`; a blank is refused.
  const lines = input.lines.map((l, i) => ({
    ...l,
    quantity: parseRequiredQuantity(l.quantity, `recordReturn: the quantity for item ${l.itemId}`, `Line ${i + 1}'s quantity`),
  }));

  // T-785: goods still waiting go back only on a manager's or the recorder's word, so no refusal here tells anyone else how many there are.
  const waiting = await waitingView(tx, input.actor, input.storeId);
  for (const line of lines) {
    if (waiting.hiddenItems.has(line.itemId) && (await isReceivingRoom(tx, line.locationId))) return { ok: false, reason: RECEIVING_SENTENCE };
  }

  // T-369 S4a (DEF-528): the stock moves at NOW but the entry posts at `returnedOn`, so BOTH months have to
  // take it. Said in words, before the first write; the trigger stays the backstop.
  const closedReturnedOn = await closedStockPeriodSentence(tx, orgId, input.returnedOn, 'returned');
  if (closedReturnedOn) return { ok: false, reason: closedReturnedOn };
  const now = new Date(); // ONE instant: tested here, and stamped on every movement below
  const closedToday = await closedStockPeriodSentenceToday(tx, orgId, now, 'returned');
  if (closedToday) return { ok: false, reason: closedToday };

  if (lines.length === 0) {
    return { ok: false, reason: 'a return with no lines returns nothing' };
  }
  if (!input.reason.trim()) {
    return { ok: false, reason: 'a return needs a reason' };
  }
  for (const line of lines) {
    if (!isPositiveQuantity(line.quantity)) {
      return { ok: false, reason: `the quantity for item ${line.itemId} must be greater than zero` };
    }
    if (!INVENTORY_ACCOUNT_BY_ITEM_KIND[line.itemKind]) {
      return { ok: false, reason: `item kind "${line.itemKind}" has no inventory account in COA-ALIGNMENT §4.1` };
    }
  }

  // T-512 (CR-1): one return id is the source of every line, so the same item in the same room twice would collide on the
  // movement's unique source pair. Refused in words, before any write.
  const repeated = await repeatedItemSentence(tx, orgId, lines.map((l) => ({ key: `${l.itemId}|${l.locationId}`, itemId: l.itemId })));
  if (repeated) return { ok: false, reason: repeated };

  // ⭐ `stock_movements` carries no composite FK tying `location_id` to `store_id` (unlike
  // T-167's `stock_transfers`, which added one) — so this is checked explicitly rather than
  // trusted to a constraint that does not exist. Invariant 15's cross-store analogue for returns.
  for (const line of lines) {
    const belongs = await supplierReturnsRepo.locationBelongsToStore(tx, line.locationId, input.storeId);
    if (!belongs) {
      return { ok: false, reason: `location ${line.locationId} does not belong to store ${input.storeId}` };
    }
  }

  // ⭐ Invariant 11 — a return may not name a supplier the linked delivery did not come from.
  if (input.deliveryId) {
    const delivery = await deliveriesRepo.getDelivery(tx, orgId, input.deliveryId);
    if (!delivery) return { ok: false, reason: `delivery ${input.deliveryId} does not exist` };
    if (delivery.supplierId !== input.supplierId) {
      return { ok: false, reason: `delivery ${input.deliveryId} was not from supplier ${input.supplierId}` };
    }
    const elsewhere = await otherStoreSentence(tx, orgId, delivery.storeId, input.storeId);
    if (elsewhere) return { ok: false, reason: elsewhere };
  }

  // ⭐ Invariant 2 — capped at received minus already returned, per delivery line. Checked BEFORE
  // any write, same "all preconditions first" discipline T-166 §7.2 named.
  // T-574 (DEF-857): a line is judged by ITS OWN delivery's store too, so a return that names no delivery (or another one) cannot cite
  // a line received elsewhere. Read before the lock (a line never changes delivery), refused before any stock read.
  const ofLines = new Map<string, NonNullable<Awaited<ReturnType<typeof deliveriesRepo.getDeliveryLine>>>>();
  for (const line of lines) {
    if (!line.deliveryLineId) continue;
    const deliveryLine = await deliveriesRepo.getDeliveryLine(tx, line.deliveryLineId);
    if (!deliveryLine) return { ok: false, reason: `${await itemLabel(tx, orgId, line.itemId)} is not on a delivery line that exists.` };
    if (deliveryLine.itemId !== line.itemId) {
      return { ok: false, reason: `${await itemLabel(tx, orgId, line.itemId)} is not the item on the delivery line that this return names.` };
    }
    const lineDelivery = await deliveriesRepo.getDelivery(tx, orgId, deliveryLine.deliveryId);
    if (!lineDelivery) return { ok: false, reason: `delivery ${deliveryLine.deliveryId} does not exist` };
    const elsewhere = await otherStoreSentence(tx, orgId, lineDelivery.storeId, input.storeId);
    if (elsewhere) return { ok: false, reason: elsewhere };
    // T-574 audit: the line must sit on the delivery the return names, and on a delivery from the supplier the return names.
    if (input.deliveryId && deliveryLine.deliveryId !== input.deliveryId) {
      return { ok: false, reason: 'That item is on a different delivery than the one this return names.' };
    }
    if (lineDelivery.supplierId !== input.supplierId) {
      const supplierName = async (id: string | null) => (id ? (await apRepo.getSupplierById(tx, orgId, id))?.name : undefined) ?? 'another supplier';
      return { ok: false, reason: `That item came from ${await supplierName(lineDelivery.supplierId)}'s delivery, not ${await supplierName(input.supplierId)}'s.` };
    }
    if (waiting.hiddenDeliveries.has(deliveryLine.deliveryId)) return { ok: false, reason: RECEIVING_SENTENCE };
    ofLines.set(line.deliveryLineId, deliveryLine);
  }
  // T-574 (DEF-838): serialise per delivery line BEFORE the first read of what is already returned, in sorted id order so two
  // multi-line returns naming the same lines the other way round queue instead of deadlocking.
  for (const id of [...ofLines.keys()].sort()) await advisoryLocksRepo.lockDeliveryLine(tx, id);
  // T-574 audit: one request may name a delivery line from two rooms (the item+room guard allows it), so the cap is judged on the
  // running SUM requested for that line, not on each request line alone.
  const requested = new Map<string, Quantity>();
  for (const line of lines) {
    if (!line.deliveryLineId) continue;
    const deliveryLine = ofLines.get(line.deliveryLineId)!; // set for every id in the loop above
    // DEF-1093: a return is in base units, so the cap is what was received in base units, not in the purchase unit.
    const received = toBaseUnits(quantity(deliveryLine.receivedQuantity ?? '0'), deliveryLine.conversionFactor);
    const alreadyReturned = quantity(
      await supplierReturnsRepo.returnedQuantityForDeliveryLine(tx, line.deliveryLineId),
    );
    const cap = subtractQuantity(received, alreadyReturned);
    const total = addQuantity(requested.get(line.deliveryLineId) ?? quantity('0'), line.quantity);
    requested.set(line.deliveryLineId, total);
    if (compareQuantity(total, cap) > 0) {
      return {
        ok: false,
        reason: `${await itemLabel(tx, orgId, line.itemId)}: only ${cap} is still returnable (received ${received}, already returned ${alreadyReturned})`,
      };
    }
  }

  // T-785 (DEF-124): billed or not, read from the bill itself, before the first write. Invoice then delivery, as Void delivery and
  // Add bill lock them; read again under the lock, so a bill added or a void in flight is waited for and seen.
  if (input.deliveryId) {
    const billId = (await billedGoodsRepo.getBillDelivery(tx, orgId, input.deliveryId))?.supplier_invoice_id ?? null;
    if (billId) await apRepo.lockInvoiceForRecording(tx, orgId, billId);
    const locked = await billedGoodsRepo.getBillDelivery(tx, orgId, input.deliveryId, true);
    if (!locked || locked.status === 'void' || locked.supplier_invoice_id !== billId) {
      return { ok: false, reason: 'This delivery changed while you were recording the return. Reload the page and try again.' };
    }
  }
  const basis = input.deliveryId ? await returnCreditBasis(tx, orgId, input.deliveryId) : 'supplier_advance';
  // An item that was never on the named delivery has nothing sitting in 2120 for it.
  const onDelivery = new Set(input.deliveryId ? (await billedGoodsRepo.receivedLines(tx, input.deliveryId)).map((l) => l.item_id) : []);

  const returnId = await supplierReturnsRepo.nextReturnId(tx);
  const returnLines: {
    lineNo: string;
    itemId: string;
    locationId: string;
    quantity: Quantity;
    deliveryLineId: string | null;
    movementId: string;
    unitCost: Decimal<'14,4'>;
    creditBasis: 'grni' | 'supplier_advance';
    itemKind: string;
    cost: Money;
  }[] = [];

  // ⭐ Invariant 3 — no negative on-hand, NO override. `consume()` is the one place that rule is
  // enforced; a shortfall returns ok:false before anything is written for that line.
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const result = await consume(tx, {
      orgId,
      storeId: input.storeId,
      locationId: line.locationId,
      itemId: line.itemId,
      quantity: line.quantity,
      movedAt: now,
      kind: 'return_out',
      sourceType: 'supplier_return',
      sourceId: returnId,
      createdBy: input.actor.personId,
    });
    // DEF-888: THROWN, not returned. By now earlier lines have already written their stock movements in this transaction, and a
    // returned `{ok:false}` lets the caller commit them with no return row. The throw rolls the whole return back; same sentence.
    if (!result.ok) throw refuse(`recordReturn: ${result.reason}`, result.reason);

    const creditBasis = onDelivery.has(line.itemId) ? basis : ('supplier_advance' as const);
    const unitCost = perBaseUnit(result.totalCost, line.quantity);

    returnLines.push({
      lineNo: String(i + 1),
      itemId: line.itemId,
      locationId: line.locationId,
      quantity: line.quantity,
      deliveryLineId: line.deliveryLineId,
      movementId: result.movementId,
      unitCost,
      creditBasis,
      itemKind: line.itemKind,
      cost: result.totalCost,
    });
  }

  // ⭐ Invariant 5 — grouped by (basis, inventory account) so a mixed return posts BOTH legs in
  // one entry, never one entry per line.
  const byGroup = new Map<string, { basis: 'grni' | 'supplier_advance'; account: string; total: Money }>();
  for (const line of returnLines) {
    const account = INVENTORY_ACCOUNT_BY_ITEM_KIND[line.itemKind]!;
    const key = `${line.creditBasis}:${account}`;
    const existing = byGroup.get(key);
    if (existing) byGroup.set(key, { ...existing, total: add(existing.total, line.cost) });
    else byGroup.set(key, { basis: line.creditBasis, account, total: line.cost });
  }

  const supplier = await apRepo.getSupplierById(tx, input.actor.orgId, input.supplierId);
  const supplierName = supplier?.name ?? input.supplierId;

  const journalLines = [];
  for (const { basis, account, total } of byGroup.values()) {
    const creditAccount = basis === 'grni' ? GRNI_ACCOUNT : ADVANCES_ACCOUNT;
    journalLines.push({
      accountCode: creditAccount,
      storeId: input.storeId,
      debit: total,
      ...(basis === 'supplier_advance' ? { partyType: 'supplier' as const, partyId: input.supplierId } : {}),
      lineMemo: basis === 'grni' ? `Supplier return — ${supplierName}` : `Return credit — ${supplierName}`,
    });
    journalLines.push({
      accountCode: account,
      storeId: input.storeId,
      credit: total,
      lineMemo: `Supplier return — ${supplierName}`,
    });
  }

  const totalGrni = sumWhere(byGroup, 'grni');
  const totalAdvance = sumWhere(byGroup, 'supplier_advance');
  const headerBasis =
    compare(totalGrni, ZERO) === 0 ? 'supplier_advance' : compare(totalAdvance, ZERO) === 0 ? 'grni' : 'mixed';

  const posted = await postEntry(tx, {
    orgId,
    entryDate: input.returnedOn,
    sourceType: 'supplier_return',
    sourceId: returnId,
    idempotencyKey: `supplier_return:${returnId}:post`,
    memo: `Supplier return — ${supplierName}`,
    postedBy: input.actor.personId,
    lines: journalLines,
  });

  await supplierReturnsRepo.createReturn(tx, {
    id: returnId,
    orgId,
    storeId: input.storeId,
    supplierId: input.supplierId,
    deliveryId: input.deliveryId,
    returnedOn: input.returnedOn,
    reason: input.reason.trim(),
    creditBasis: headerBasis,
    journalEntryId: posted.entryId,
    createdBy: input.actor.personId,
    lines: returnLines.map((l) => ({
      lineNo: l.lineNo,
      itemId: l.itemId,
      locationId: l.locationId,
      quantity: l.quantity,
      deliveryLineId: l.deliveryLineId,
      movementId: l.movementId,
      unitCost: l.unitCost,
      creditBasis: l.creditBasis,
    })),
  });

  return { ok: true, returnId };
}

export interface VoidReturnOutcome {
  readonly ok: boolean;
  readonly reason?: string;
}

/** What the loser of a double void reads — no id (I7); said above the lock and again below it. */
const RETURN_VOID_OUT_OF_REACH = 'That return does not exist, or it is not at a store where you may void it.';

export const RETURN_ALREADY_VOIDED = 'This return has already been voided.';
const ALREADY_VOIDED = RETURN_ALREADY_VOIDED;

export async function voidReturn(
  tx: Tx,
  actor: Actor,
  returnId: string,
  reason: string,
): Promise<VoidReturnOutcome> {
  // DEF-562 (DEF-546's shape): a missing return and one the caller may not act on are ONE refusal, carrying no id.
  const ret = await supplierReturnsRepo.getReturn(tx, returnId);
  if (!ret) throw new AuthorizationError(`voidReturn: no return ${returnId}`, 'void_supplier_return', RETURN_VOID_OUT_OF_REACH);
  try {
    await authorize(tx, actor, 'void_supplier_return', { storeId: ret.storeId });
  } catch (err) {
    if (err instanceof AuthorizationError) throw new AuthorizationError(`voidReturn: ${err.message}`, 'void_supplier_return', RETURN_VOID_OUT_OF_REACH);
    throw err;
  }

  if (ret.status === 'void') return { ok: false, reason: ALREADY_VOIDED };
  if (!reason.trim()) return { ok: false, reason: 'a void needs a reason' };

  // T-369 S4a (DEF-528): the reversal posts at the return's own date AND moves stock at NOW, so both months
  // have to take it. Said in words, before the first write. (Both are tested below, once the lock is ours.)

  // Serialise on the supplier's credit, then read the status AGAIN with the lock ours: a double submit
  // queued behind the first void must be told "already void" whether or not this return carried credit.
  await advisoryLocksRepo.lockSupplierCredit(tx, ret.supplierId);
  const fresh = await supplierReturnsRepo.getReturn(tx, returnId);
  if (!fresh || fresh.status === 'void') return { ok: false, reason: ALREADY_VOIDED };

  // ONE instant, taken only now the lock is ours: a void that queued behind another must not be stamped with
  // the moment it started waiting. Tested here, and stamped on every reversal and on the void below.
  const now = new Date();
  const closedToday = await closedStockPeriodSentenceToday(tx, actor.orgId, now, 'voided');
  if (closedToday) return { ok: false, reason: closedToday };
  const closedReturnedOn = await closedStockPeriodSentence(tx, actor.orgId, ret.returnedOn, 'voided');
  if (closedReturnedOn) return { ok: false, reason: closedReturnedOn };

  const lines = await supplierReturnsRepo.getReturnLines(tx, returnId);
  // T-574 (DEF-838): a void gives quantity back to the lines' returnable cap, so it takes the same per-line locks as a new return (sorted).
  for (const id of [...new Set(lines.flatMap((l) => (l.deliveryLineId ? [l.deliveryLineId] : [])))].sort()) {
    await advisoryLocksRepo.lockDeliveryLine(tx, id);
  }

  // T-785: a bill added after an unbilled return was matched without these goods; bringing them back would leave 2120 open.
  // The delivery is locked after the line locks, the order a new return takes them, so an Add bill in flight is waited for.
  if (ret.deliveryId && lines.some((l) => l.creditBasis === 'grni')) {
    const delivery = await billedGoodsRepo.getBillDelivery(tx, actor.orgId, ret.deliveryId, true);
    if (delivery?.supplier_invoice_id) {
      return { ok: false, reason: 'A bill was added for this delivery after the return, so the return can not be voided.' };
    }
  }

  // ⭐ Invariant 9. The credit this return contributed to 1240 is not tracked per-return — it is
  // a pooled, fungible balance (invariant 6: a query, never a stored column) — so "has THIS
  // return's credit been spent" is answered the only way a pooled balance can answer it: would
  // reversing this return's own 1240 contribution take the supplier's CURRENT balance negative?
  // If yes, some of what this return credited has already been drawn down elsewhere, and voiding
  // would leave that spend backed by nothing — the exact orphan the invariant exists to prevent.
  const advanceContribution = lines
    .filter((l) => l.creditBasis === 'supplier_advance')
    .reduce((sum, l) => add(sum, multiplyToMoney(quantity(l.quantity), decimal(l.unitCost, '14,4'))), ZERO);
  if (compare(advanceContribution, ZERO) > 0) {
    const balance = money(await apRepo.advancesPositionOf(tx, actor.orgId, ret.supplierId));
    if (compare(balance, advanceContribution) < 0) {
      return {
        ok: false,
        reason:
          `cannot void — the ₱${advanceContribution} credit this return holds has already been ` +
          `partly or fully spent (current balance ₱${balance}). Unwind the allocation first.`,
      };
    }
  }

  for (const line of lines) {
    const result = await reverseConsumption(tx, {
      orgId: ret.orgId,
      storeId: ret.storeId,
      locationId: line.locationId,
      itemId: line.itemId,
      originalMovementId: line.movementId,
      quantity: quantity(line.quantity),
      movedAt: now,
      kind: 'return_out',
      sourceType: 'supplier_return_void',
      sourceId: returnId,
      createdBy: actor.personId,
    });
    // DEF-560: THROWN, not returned. By now earlier lines have already written their reversal movements in this
    // transaction, and a returned `{ok:false}` would let the caller commit them with the return still active.
    // The throw rolls the whole void back; the person reads the same sentence.
    if (!result.ok) throw refuse(`voidReturn: ${result.reason}`, result.reason);
  }

  await reverseEntry(tx, { entryId: ret.journalEntryId, reason: reason.trim(), reversedBy: actor.personId });
  await supplierReturnsRepo.markVoid(tx, returnId, actor.personId, reason.trim(), now);

  return { ok: true };
}

/** How much of a delivery line is still returnable — `received − already returned`. */
export async function returnableQuantity(tx: Tx, deliveryLineId: string): Promise<Quantity> {
  const line = await deliveriesRepo.getDeliveryLine(tx, deliveryLineId);
  if (!line) return quantity('0');
  const received = toBaseUnits(quantity(line.receivedQuantity ?? '0'), line.conversionFactor);
  const alreadyReturned = quantity(await supplierReturnsRepo.returnedQuantityForDeliveryLine(tx, deliveryLineId));
  return subtractQuantity(received, alreadyReturned);
}

/** ⭐ Derived from `1240`, never stored (invariant 6). */
export async function supplierCreditBalance(tx: Tx, orgId: string, supplierId: string): Promise<Money> {
  return money(await apRepo.advancesPositionOf(tx, orgId, supplierId));
}

/** T-602 S6-3: `supplierCreditBalance` for every supplier with a `1240` line, in one query (a supplier not in the map holds 0). */
export async function supplierCreditBalances(tx: Tx, orgId: string): Promise<Map<string, Money>> {
  return new Map([...(await apRepo.advancesBySupplier(tx, orgId))].map(([id, bal]) => [id, money(bal)]));
}

export interface RefundCreditInput {
  /** ⛔ NO `orgId` — see `RecordReturnInput`. T-231/DEF-210. */
  readonly storeId: string;
  readonly supplierId: string;
  readonly moneyAccountId: string;
  readonly amount: string;
  readonly businessDate: string;
  readonly actor: Actor;
  /** The form's per-render id (T-488): the refund is keyed on it, never on (supplier, date, amount). */
  readonly requestId: string;
}

export type RefundCreditOutcome =
  | { readonly ok: true; readonly entryId: string }
  | { readonly ok: false; readonly reason: string };

/**
 * ⭐ Invariant 8: "a cash refund from the supplier draws 1240 down and is not a new document
 * type." Not named in the task spec's own Contract §"ts block — only `recordPayment`'s
 * allocation-side extension is (§5) — but invariant 8 and test 9 both require the posting to
 * exist somewhere, and a REFUND (cash coming IN because of a credit) is not shaped like an
 * ALLOCATION (an open AP item being settled), so it does not fit inside `recordPayment` the way
 * spending the credit against an invoice does. Reported as a small necessary addition beyond the
 * contract's function list, not a silent scope expansion — see the task report.
 */
export async function refundSupplierCredit(tx: Tx, input: RefundCreditInput): Promise<RefundCreditOutcome> {
  await authorize(tx, input.actor, 'apply_supplier_credit', { storeId: input.storeId });
  assertFieldRules(INVENTORY_REFUND_RULES, { amount: input.amount });
  const requestId = requireRequestId('refundSupplierCredit', input.requestId);
  const orgId = input.actor.orgId; // T-231/DEF-210 — see recordReturn.

  const amount = parseMoneyInput(input.amount, 'refundSupplierCredit: the amount', 'The refund amount');
  if (compare(amount, ZERO) <= 0) {
    return { ok: false, reason: 'a refund must be for a positive amount' };
  }
  // T-369 S0·N3: the same per-supplier lock `recordPayment` / `voidPayment` take, before the balance read.
  await advisoryLocksRepo.lockSupplierCredit(tx, input.supplierId);
  const balance = money(await apRepo.advancesPositionOf(tx, orgId, input.supplierId));
  if (compare(amount, balance) > 0) {
    return { ok: false, reason: `only ${balance} of credit is available — ${amount} does not fit` };
  }

  const supplier = await apRepo.getSupplierById(tx, orgId, input.supplierId);
  const supplierName = supplier?.name ?? input.supplierId;
  const account = await moneyAccountsRepo.getById(tx, orgId, input.moneyAccountId);
  if (!account) return { ok: false, reason: `money account ${input.moneyAccountId} does not exist` };
  // DEF-888: the refund lands in one of THIS store's live accounts (the page picks one, but a crafted POST can name any).
  if (account.storeId !== input.storeId) {
    return { ok: false, reason: "That money account belongs to another store. Choose one of this store's accounts for the refund." };
  }
  if (!account.isActive) {
    return { ok: false, reason: `"${account.name}" is retired and cannot receive the refund. Choose another account.` };
  }
  // DEF-933 (T-613): a staff cash float belongs to one person through a cash request, so no refund lands in it - refused here, not left to the page filter.
  if (account.glAccountCode === '1120') {
    return { ok: false, reason: 'That account is a staff cash float, which belongs to one person through a cash request. A supplier refund cannot land in it. Choose an office or e-wallet account.' };
  }

  const posted = await postEntryOnce(tx, {
    orgId,
    entryDate: input.businessDate,
    sourceType: 'supplier_credit_refund',
    sourceId: input.supplierId,
    idempotencyKey: `supplier_credit_refund:${input.supplierId}:${requestId}`,
    memo: `Return credit refunded — ${supplierName}`,
    postedBy: input.actor.personId,
    lines: [
      {
        accountCode: account.glAccountCode,
        storeId: input.storeId,
        debit: amount,
        ...(account.glAccountCode === '1140' ? { partyType: 'money_account' as const, partyId: account.id } : {}),
        lineMemo: `Refund received — ${supplierName}`,
      },
      {
        accountCode: ADVANCES_ACCOUNT,
        storeId: input.storeId,
        credit: amount,
        partyType: 'supplier',
        partyId: input.supplierId,
        lineMemo: `Return credit refunded — ${supplierName}`,
      },
    ],
  });

  return { ok: true, entryId: posted.entryId };
}

function sumWhere(
  groups: Map<string, { basis: 'grni' | 'supplier_advance'; account: string; total: Money }>,
  basis: 'grni' | 'supplier_advance',
): Money {
  let sum = ZERO;
  for (const g of groups.values()) if (g.basis === basis) sum = add(sum, g.total);
  return sum;
}
