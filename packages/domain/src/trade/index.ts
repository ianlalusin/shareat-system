/**
 * Trade orders — ONE flow, TWO accounting treatments. T-132 and T-133.
 * `docs/tasks/132-wholesale-orders.md`, `docs/tasks/133-inter-entity-trade.md`.
 *
 * ⭐ ADR-008 §8: *"One ordering and fulfilment flow. Two accounting treatments, derived from the
 * counterparty. … A mode is a fork; a derived treatment is a fact."* The commissary staff pack the
 * same crates on the same morning whoever is receiving; only the posting differs.
 *
 * | Counterparty | Dispatch posts |
 * |---|---|
 * | `external` / a franchise buying from us | `DR 1210 AR` / `CR 4300 Wholesale sales` — a real sale |
 * | `internal` — our own store | the four-leg `1330`/`1250`/`2150` transfer, which ELIMINATES |
 *
 * ⛔ **A branch is not a customer of its own company.** v1 books branch sales as revenue, which is
 * why it then needed `excludeBranchSales` to stop its own insights being wrong — the exclusion is
 * the tell that the recognition was wrong upstream.
 *
 * ⭐ **Dispatch is the billing event**, and it bills by calling `recordCharge` rather than posting
 * its own entry. One function owns the `1210`/revenue legs, so the double-post class of bug — the
 * one that cost ₱198,148.29 in v1 when a platform fee was recognised twice — is impossible here by
 * construction rather than by a rule someone must remember.
 *
 * ⛔ **No COGS, and that is a stated omission, not an oversight.** There is no inventory module in
 * v2, so a dispatch relieves no stock. Wholesale revenue is measurable after this task; wholesale
 * MARGIN is not. See the spec's Out of scope.
 */
import { arRepo, auditLogRepo, commissaryRepo, customersRepo, interEntityRepo, itemsRepo, journalRepo, moneyTransfersRepo, stockLedgerRepo, stockLocationsRepo, tradeRepo, type Tx } from '@shareat/db';
import { isUniqueViolation } from '@shareat/db/pg-error';
import { authorize, AuthorizationError, type Actor, type Capability, can } from '@shareat/auth';
import { parseDecimalInput, parseMoneyInput } from '../shared/money-input';
import { assertFiguresReconcile } from '../shared/reconcile';
import { parseQuantityInput } from '../shared/quantity-input';
import { CHARGE_HAS_CREDIT_SENTENCE, recordCharge, recordChargeWithCollection, voidCharge, type PayNowInput } from '../ar';
import { branchPriceFor } from '../items';
import { noQuoteSentence, quoteForCustomer, quoteWithReason } from '../customers/quote';
import { postEntry } from '../ledger/post-entry';
import { reverseEntry } from '../ledger/reverse-entry';
import { add, compare, decimal, money, subtract, toCentavos, ZERO, type Decimal, type Money } from '@shareat/core/money';
import { isPackUnit, packOf, piecesIn, shareOfAmount } from '../shared/pack';
import { bookedReceiptQuantity, confirmReceipt, dispatchOrder, postInternalFreight, roomStockKey, type ReceiptLineInput } from '../commissary/transfer';
import { consume, reverseConsumption } from '../stock/consume';
import { postConsumption } from '../stock/consumption-posting';
import type { ConsumedLine } from '../stock/layers';
import { addQuantity, isPositiveQuantity, quantity, toThousandths, type Quantity } from '../stock/quantity';

/**
 * ⭐ T-172. A BRANCH order has two legitimate actors from two stores — the branch that asked and
 * the commissary that fills it — and some acts are either's (receiving: T-173 invariant 8;
 * withdrawing before anything moved). `authorize()` deliberately throws on the first failing axis
 * and answers for ONE store, so "either store" is tried in turn — and the FIRST attempt's
 * refusal (the primary capability's) is what the caller sees, never a later fallback attempt's,
 * so the message shown always matches the action the caller actually meant to take (Amendment R3
 * item 1; was the LAST refusal until fixed here). ⚠️ Only an `AuthorizationError` moves on to the
 * next attempt — a dead connection or a missing person stays loud, exactly as the credit-override
 * check below treats it.
 */
async function authorizeEither(
  tx: Tx,
  actor: Actor,
  attempts: readonly { capability: Capability; storeId: string }[],
): Promise<void> {
  // T-402 S2 (A2): every alternative is asked with the non-logging `can()`; only when ALL are refused is the FIRST asked
  // again with `authorize()`, which logs one real denial and throws the same refusal the old first-failure path did.
  for (const attempt of attempts) {
    if (await can(tx, actor, attempt.capability, { storeId: attempt.storeId })) return;
  }
  const first = attempts[0];
  if (first) await authorize(tx, actor, first.capability, { storeId: first.storeId });
  throw new AuthorizationError('authorizeEither: nothing to try', attempts[0]!.capability);
}
import { INVENTORY_ACCOUNT_BY_ITEM_KIND } from '../stock/receipt-posting';
import { closedStockPeriodSentence, closedStockPeriodSentenceToday } from '../stock/period-guard';
import { toBusinessDate } from '@shareat/core/datetime';
import { gone, internalFault, refuse } from '../shared/refusal';
import { dispatchShortfall } from './dispatch-shortfall';
import { assertFieldRules } from '../shared/field-rules-assert';
import { TRADE_ORDER_RULES } from '../field-rules/trade';
import { notActiveItemSentence } from '../items/not-active';
import type { StockMovementKind } from '@shareat/db/schema';

/** The account T-132 adds to the chart. Every 4xxx leaf before it was retail. */
export const WHOLESALE_REVENUE_CODE = '4300';

/**
 * ⭐ **RETIRED 2026-09-02 — T-165, the switch.** Until then this file posted the PERIODIC
 * internal-transfer shape itself (`Dr 1250 · Cr 5175` at the seller, `Dr 5170 · Cr 2150` at the
 * buyer, one entry, both stores, at DISPATCH). `dispatchOrder`/`confirmReceipt`
 * (`../commissary/transfer.ts`, T-172/173) were built alongside it and called by nothing — this
 * file now calls them instead: `dispatchTradeOrder`'s internal branch relieves the commissary's
 * real layers into `1340`, and `receiveTradeOrder` is where both stores' books move, keyed to
 * what actually arrived. `5170`/`5175` stay in the chart (ADR-008 §4 / bible row 111 — a
 * franchise dispatch, not built, still needs them) but nothing here posts to them any more; see
 * `commissary/transfer.ts`'s header for where `5175` is load-bearing now (the transfer MARGIN,
 * not the whole value). DEF-125 names why this rewiring was overdue.
 */

/** Decimal noise only, never a business allowance. Same value and reasoning as AP's and AR's. */
const EPSILON = 0.005;


/**
 * T-328 Contract §4b — the reconciliation check as a pure, exported, directly-callable function,
 * so a fabricated non-finite operand can prove the refusal without going through `createTradeOrder`
 * at all (bible §15.11 — a second layer nothing can test is decoration). `createTradeOrder`'s own
 * guard below delegates to this for the check itself; its richer, figure-quoting message on an
 * ordinary mismatch is unchanged and stays at that call site — a pre-existing regression test
 * (`packages/domain/tests/integration/trade.test.ts`) pins that exact wording, and this function
 * has no access to the goods/fees breakdown needed to reproduce it.
 *
 * T-340 — the finiteness-then-tolerance check itself now lives in `shared/reconcile.ts`'s
 * `assertFiguresReconcile`, shared with `items/index.ts`'s line/header checks; this function is a
 * thin, byte-identical-message wrapper so its name, export and signature never change.
 */
export function assertTradeTotalReconciles(stated: number, computed: number): void {
  assertFiguresReconcile('assertTradeTotalReconciles', stated, computed, EPSILON);
}

/**
 * T-371 — a line's total, `quantity × rate`, exact in scaled bigint and rounded HALF-UP (away from zero) once, at the
 * centavo. Deliberately UNBOUNDED: the caller passes the text to `parseMoneyInput`, which owns the column's range check
 * and its presentable "too large" sentence.
 */
function lineProductText(q: Quantity, rate: Money): string {
  const product = toThousandths(q) * toCentavos(rate); // units of 1e-5
  const negative = product < 0n;
  const centavos = ((negative ? -product : product) + 500n) / 1000n;
  return `${negative && centavos !== 0n ? '-' : ''}${centavos / 100n}.${(centavos % 100n).toString().padStart(2, '0')}`;
}

export interface TradeLineDraft {
  itemId: string;
  quantity: string;
  unit?: string | null;
  /**
   * Omit to take the customer's price-list rate. ⚠️ Whatever is used is **captured** onto the
   * line — a later price-list edit never reaches back and changes it.
   */
  rate?: string | null;
  /** S7 / S5.3b R3 — the operator's own VISIBLE form row (1-based), assigned by the caller BEFORE
   *  it drops any empty rows. Falls back to the post-filter array position when a caller omits it
   *  (existing callers, tests), so "Line n" still names something rather than nothing. Not
   *  persisted — `tradeRepo.insertLines` and the `lines.push` shape below are unchanged. */
  readonly lineNo?: number;
  /** T-795. Sold by the pack: `quantity` is a count of packs and `rate` the price of one pack. Outside buyers only. */
  sellBy?: 'pack';
  /** The pack size the person saw; a different one on the item is refused. */
  packSizeShown?: string;
}

export interface CreateTradeOrderInput {
  storeId: string;
  customerId: string;
  orderDate: string;
  lines: TradeLineDraft[];
  referenceNo?: string | null;
  notes?: string | null;
  /** Optional. When given it must equal the sum of the lines PLUS the fees, to the centavo. */
  totalAmount?: string | null;
  /**
   * T-151. Outbound freight - us to the receiving store. Ian, 2026-08-28: *"delivery fee on top
   * of that is the fee from Lipa to Malvar."*
   *
   * ON TOP of the priced goods, never into an item's cost: it is a haulage charge for one
   * shipment, not a property of the item.
   *
   * ⭐ T-372/DEF-127 — on an INTERNAL order this does NOT ride the goods posting (true until
   * T-165, false since). `receiveTradeOrder` posts it as its own entry, via
   * `commissary/transfer.ts`'s `postInternalFreight`, at RECEIPT, never at dispatch.
   */
  deliveryFee?: string | null;
  otherFees?: string | null;
}

/**
 * Create a wholesale order — the document that finally consumes the item master, the price lists
 * and the wholesale flag.
 */
export async function createTradeOrder(
  tx: Tx,
  actor: Actor,
  input: CreateTradeOrderInput,
): Promise<{ orderId: string; totalAmount: string }> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'approve_buyer', { storeId: input.storeId });
    // T-440 / S9: the screen's own rules judge the boxes AFTER the gate (T-364 order). Moved here from the action.
    assertFieldRules(TRADE_ORDER_RULES, {
      storeId: input.storeId,
      customerId: input.customerId,
      orderDate: input.orderDate,
      deliveryFee: input.deliveryFee,
      otherFees: input.otherFees,
    });

    const customer = await customersRepo.getById(trx, actor.orgId, input.customerId);
    if (!customer) throw gone(`createTradeOrder: customer ${input.customerId} does not exist.`, 'customer');
    if (customer.status !== 'active') {
      // T-715: a retired customer is not sold to. Collections on what they already owe still work.
      throw refuse(
        `createTradeOrder: ${customer.name} is ${customer.status}, not active.`,
        `${customer.name} is retired, so a new order cannot be started for them. Reactivate the customer first.`,
      );
    }

    // ⭐ T-133. The treatment is DERIVED from the counterparty links, never from the group label
    // and never stored (ADR-008 §2). This one fact decides the whole posting below.
    const treatment = customersRepo.treatmentOf(customer);

    if (treatment === 'external' && customer.customerGroup !== 'wholesale' && customer.customerGroup !== 'franchise') {
      throw refuse(
        `createTradeOrder: ${customer.name} is a ${customer.customerGroup} account, not a ` +
            'wholesale or franchise buyer.',
        `${customer.name} is a ${customer.customerGroup} account, not a ` +
            'wholesale or franchise buyer.',
      );
    }
    // ⛔ A store cannot transfer to itself: the four legs would net to nothing while looking
    // like a real movement, and the reciprocal pair would silently balance against itself.
    if (treatment === 'internal' && customer.counterpartyStoreId === input.storeId) {
      throw refuse(
        `createTradeOrder: ${customer.name} points at the very store dispatching this order. ` +
            'A store cannot transfer to itself.',
        `${customer.name} points at the very store dispatching this order. ` +
            'A store cannot transfer to itself.',
      );
    }

    if (input.lines.length === 0) {
      throw refuse(
        'createTradeOrder: an order with no lines is the lump sum this task exists to replace.',
        'An order with no lines is the lump sum this task exists to replace.',
      );
    }

    const lines: { itemId: string; quantity: Quantity; unit: string; rate: Money; lineTotal: Money; pack?: { unit: string; size: Decimal<'14,3'>; rate: Money } }[] = [];
    let total: Money = ZERO;

    // S5e L3a: the shipment note and its reconciliation tell items apart one line at a time, so a franchise order names each item once.
    // Said here, before any write, instead of failing later on a duplicate key.
    if (treatment === 'inter_entity') {
      const seen = new Set<string>();
      for (const draft of input.lines) {
        if (seen.has(draft.itemId)) {
          const dup = await itemsRepo.getItemById(trx, actor.orgId, draft.itemId);
          throw refuse(
            `createTradeOrder: item ${draft.itemId} is on more than one line of an inter-entity order.`,
            `${dup?.name ?? 'An item'} is on more than one line. Combine them into one line with the total quantity.`,
          );
        }
        seen.add(draft.itemId);
      }
    }

    for (const [i, draft] of input.lines.entries()) {
      // S7 / S5.3b R3 — `lineNo` is the operator's own VISIBLE form row, assigned by the caller
      // before it drops empty rows; the post-filter array index (`i + 1`) is only a fallback for
      // callers that never numbered their rows (existing callers, tests).
      const n = draft.lineNo ?? i + 1;
      const item = await itemsRepo.getItemById(trx, actor.orgId, draft.itemId);
      if (!item) throw gone(`createTradeOrder: line ${n} names an item that does not exist.`, 'item');
      if (item.status !== 'active') {
        throw refuse(
          `createTradeOrder: line ${n} names ${item.name}, which is ${item.status}.`,
          notActiveItemSentence(item.status, 'ordered', `Line ${n}`),
        );
      }

      // ⭐ Resolved AT THE SELLING STORE, not org-wide. Ian's bulgogi case, read from the selling
      // side: Lipa may sell the sauce it makes, while a branch that only buys it in may not.
      //
      // ⚠️ T-133: this gate is about SELLING, so it does not apply to an internal transfer.
      // Moving prepped goods to our own branch is not a wholesale sale, and demanding the
      // wholesale flag for it would force every transferable item to be marked sellable to
      // franchisees — which is the opposite of what that flag means.
      if (treatment !== 'internal') {
        const sellability = await itemsRepo.sellabilityAt(trx, actor.orgId, draft.itemId, input.storeId);
        if (!sellability?.sellableWholesale) {
          throw refuse(
            `createTradeOrder: line ${n} names ${item.name}, which this store does not sell ` +
                'wholesale. A bento box is sold à la carte and not to a franchisee — mark it sellable ' +
                'wholesale here first if that is genuinely what you mean.',
            `Line ${n} names ${item.name}, which this store does not sell ` +
                'wholesale. A bento box is sold à la carte and not to a franchisee — mark it sellable ' +
                'wholesale here first if that is genuinely what you mean.',
          );
        }
      }

      // T-795. The pack is read from the item here, and this is the only place a quantity is multiplied by it.
      const pack = draft.sellBy === 'pack' ? packOf(item) : null;
      if (draft.sellBy === 'pack') {
        if (treatment !== 'external') {
          throw refuse(
            `createTradeOrder: line ${n} is sold by the pack to a ${treatment} customer.`,
            `Line ${n}: Packs are only for sales to outside buyers. Enter ${item.name} in ${item.baseUnit}.`,
          );
        }
        if (!pack || (draft.packSizeShown !== undefined && Number(draft.packSizeShown) !== Number(pack.size))) {
          throw refuse(`createTradeOrder: line ${n}'s pack of ${item.name} changed.`, `The pack of ${item.name} changed. Check the line and save again.`);
        }
      }

      // T-151. An INTERNAL transfer is charged cost-plus, not off a rate card: a branch is not
      // quoted a price list, it is charged what the goods cost plus the agreed markup. A stated
      // rate still wins - the branch price is a default, never a lock.
      let derived: string | null = null;
      if (treatment === 'internal' && draft.rate == null) {
        const bp = await branchPriceFor(trx, actor.orgId, draft.itemId);
        derived = bp?.price ?? null;
      }
      // T-649: an outside buyer's rate comes from ONE resolver: its own price list, else the org's default list; a markup row works off the delivery cost today.
      // Read even when the line states its own rate: the list's unit still applies (a stated rate wins, the quote is a default).
      const quoted = treatment === 'internal' ? undefined : ((await quoteForCustomer(trx, actor.orgId, input.customerId, draft.itemId)) ?? undefined);
      const rawRate = draft.rate ?? derived ?? (pack ? quoted?.packRate : quoted?.rate);
      if (rawRate === undefined || rawRate === null) {
        const unpriced =
          treatment === 'internal'
            ? `createTradeOrder: line ${n} names ${item.name}, and nothing can price it — it ` +
              'has no branch price rule, or no purchase history to base one on. Set a pricing ' +
              'rule, or state a rate on the line.'
            : await (async () => {
                // T-701 S3: refuse in the resolver's own words (no row and no default rule; or a cost rule on an item with no cost yet).
                const why = await quoteWithReason(trx, actor.orgId, input.customerId, draft.itemId);
                const listId = why.quote ? null : why.listId;
                const listName = listId ? ((await customersRepo.getPriceList(trx, actor.orgId, listId))?.name ?? 'its price list') : 'its price list';
                return `createTradeOrder: line ${n}: ${noQuoteSentence(why.reason ?? 'not_on_list', item.name, listName)} Or state a rate on the line.`;
              })();
        throw refuse(unpriced, unpriced.replace(/^createTradeOrder: l/, 'L'));
      }
      // T-328 — `rate` and `quantity` each parsed and blamed by their OWN name before they are
      // ever multiplied together. Previously `Number(rate) < 0` / `Number(draft.quantity) <= 0`
      // were each NaN-blind (`NaN < 0` and `NaN <= 0` are both `false`), so a typo in either one
      // survived both guards, and only the DERIVED `lineTotal` below caught it — blaming "line
      // N's total" on whichever box the operator actually mistyped. `rate` is `numeric(14,2)`
      // (packages/db/schema/trade.ts:201), the same shape `parseMoneyInput` enforces; `quantity`
      // is `numeric(14,3)`, a different axis (`parseQuantityInput`, defined above).
      // T-371 — both are branded by the parse and compared in scaled bigint (C4), never as floats.
      const rate = parseMoneyInput(rawRate, `createTradeOrder: line ${n}'s rate`, `Line ${n}'s rate`);
      if (compare(rate, ZERO) < 0) throw refuse(`createTradeOrder: line ${n} has a negative rate.`, `Line ${n} has a negative rate.`);
      const parsedQuantity = parseQuantityInput(
        draft.quantity,
        `createTradeOrder: line ${n}'s quantity`,
        `Line ${n}'s quantity`,
      );
      if (!isPositiveQuantity(parsedQuantity)) {
        throw refuse(`createTradeOrder: line ${n} has a quantity of ${draft.quantity}.`, `Line ${n} has a quantity of ${draft.quantity}.`);
      }

      if (pack) {
        const packs = parsedQuantity;
        const pieces = toThousandths(packs) % 1000n === 0n ? piecesIn(packs, pack.size) : null;
        if (pieces === null) {
          throw refuse(`createTradeOrder: line ${n} has ${draft.quantity} packs.`, `Line ${n}: enter a whole number of packs.`);
        }
        const baseQuantity = parseQuantityInput(pieces, `createTradeOrder: line ${n}'s quantity`, `Line ${n}'s quantity`);
        const packTotal = parseMoneyInput(lineProductText(packs, rate), `createTradeOrder: line ${n}'s total`, `Line ${n}'s total`);
        if (compare(packTotal, ZERO) <= 0) {
          throw refuse(`createTradeOrder: line ${n} comes to zero, so it bills nothing.`, `Line ${n} comes to zero, so it bills nothing.`);
        }
        total = add(total, packTotal);
        lines.push({
          itemId: draft.itemId,
          quantity: baseQuantity,
          unit: item.baseUnit,
          rate: money(shareOfAmount(rate, '1', pack.size)),
          lineTotal: packTotal,
          pack: { unit: pack.unit, size: decimal(pack.size, '14,3'), rate },
        });
        continue;
      }

      // T-328/DEF-272 — this call now STANDS BETWEEN a non-finite `quantity`/`rate` pair and two
      // `numeric` columns (`trade_order_lines.rate`, `.line_total`): rate and quantity are parsed
      // above, but that parses each FIELD on its own — the PRODUCT of two valid numbers still
      // needs its own finite check before `.toFixed(2)` can turn a stray `Infinity` into a string
      // Postgres would otherwise have to refuse. Do not delete this call as decoration; the two
      // guards above and this one are not redundant with each other.
      // T-371 — the product is now exact (scaled bigint, half-up at the centavo) rather than a float `toFixed(2)`;
      // `parseMoneyInput` still owns the range check and its "too large" sentence.
      const lineTotal = parseMoneyInput(
        lineProductText(parsedQuantity, rate),
        `createTradeOrder: line ${n}'s total`,
        `Line ${n}'s total`,
      );
      if (compare(lineTotal, ZERO) <= 0) {
        throw refuse(`createTradeOrder: line ${n} comes to zero, so it bills nothing.`, `Line ${n} comes to zero, so it bills nothing.`);
      }
      total = add(total, lineTotal);
      lines.push({
        itemId: draft.itemId,
        quantity: parsedQuantity,
        // T-795: a container on the price row says how it is PRICED; a line by the piece is never labelled with it.
        unit: draft.unit?.trim() || (quoted?.unit && !isPackUnit(quoted.unit) ? quoted.unit : item.baseUnit),
        rate,
        lineTotal,
      });
    }

    // T-371 R6 — a blank fee follows its column: `delivery_fee` / `other_fees` are NOT NULL DEFAULT 0, so a blank is
    // OMITTED (undefined), never parsed as an invented '0'. The arithmetic below reads an omitted fee as the default.
    const deliveryFee = parseDecimalInput(input.deliveryFee, '14,2', 'createTradeOrder: the delivery fee', 'The delivery fee', { blank: 'omit' });
    const otherFees = parseDecimalInput(input.otherFees, '14,2', 'createTradeOrder: other fees', 'The other fees', { blank: 'omit' });
    if ((deliveryFee !== undefined && compare(deliveryFee, ZERO) < 0) || (otherFees !== undefined && compare(otherFees, ZERO) < 0)) {
      throw refuse('createTradeOrder: a fee cannot be negative.', 'A fee cannot be negative.');
    }
    const goodsTotal = total;
    const fees = add(deliveryFee ?? ZERO, otherFees ?? ZERO);
    // T-398 S5c (QO-6): another company's books have no freight leg, so a fee would be a figure the two sides could never agree on.
    // Refused here, before any write; the price list carries the freight.
    if (treatment === 'inter_entity' && compare(fees, ZERO) > 0) {
      throw refuse(
        `createTradeOrder: ${customer.name} is an inter-entity customer; a delivery fee or other fee cannot be added.`,
        `Delivery charges to ${customer.name} go into the franchise price, so this order carries no delivery fee or other fee. Take the fee off, or put it in the price.`,
      );
    }
    total = add(total, fees);

    const totalAmount = total;
    if (input.totalAmount != null) {
      const statedTotal = Number(parseMoneyInput(input.totalAmount, 'createTradeOrder: the total', 'The stated total'));
      // T-328 Contract §4b — delegates to the extracted, independently-testable guard. Its own
      // message (either refusal reason) is not what the operator sees here: this call site keeps
      // its pre-existing, figure-quoting message on an ORDINARY MISMATCH, unchanged (a regression
      // test, packages/domain/tests/integration/trade.test.ts, pins its exact wording, and that
      // test predates this task). `statedTotal`/`total` are both already parsed by this point, so
      // the guard's own finiteness branch cannot fire from here TODAY — proven directly by the
      // unit test instead (T-328 Test 2(b)), which is the whole reason it was extracted (bible
      // §15.11) — but "cannot fire today" is not "will never fire", and a bare `catch` would trust
      // that unreachability forever rather than for now: it would flatten a future finiteness
      // refusal (a parser weakened, a new caller, a third operand) into this mismatch sentence,
      // destroying the exact distinction the tester's two non-overlapping matchers exist to keep.
      // So re-throw anything that is not the ordinary-mismatch case unchanged, rather than
      // assuming every refusal here means the same thing.
      try {
        assertTradeTotalReconciles(statedTotal, Number(total));
      } catch (err) {
        if (!Number.isFinite(statedTotal) || !Number.isFinite(Number(total))) throw err;
        throw refuse(
          `createTradeOrder: the lines come to ₱${goodsTotal} plus ₱${fees} ` +
              `of fees, so ₱${totalAmount} — but the order says ₱${input.totalAmount}. One of the two is wrong.`,
          `The lines come to ₱${goodsTotal} plus ₱${fees} ` +
              `of fees, so ₱${totalAmount} — but the order says ₱${input.totalAmount}. One of the two is wrong.`,
        );
      }
    }

    const { id: orderId } = await tradeRepo.insertOrder(trx, {
      orgId: actor.orgId,
      storeId: input.storeId,
      customerId: input.customerId,
      orderDate: input.orderDate,
      referenceNo: input.referenceNo?.trim() || null,
      notes: input.notes?.trim() || null,
      totalAmount,
      // T-371 R13: a blank fee is OMITTED, so the column's own default applies.
      deliveryFee,
      otherFees,
      createdBy: actor.personId,
    });
    await tradeRepo.insertLines(trx, actor.orgId, orderId, lines);
    return { orderId, totalAmount };
  };
  return run(tx);
}

/** Nothing posts here. Confirming says the order is agreed and ready to go out. */
export async function confirmTradeOrder(
  tx: Tx,
  actor: Actor,
  input: { orderId: string },
): Promise<void> {
  const run = async (trx: Tx) => {
    const order = await tradeRepo.getOrderById(trx, actor.orgId, input.orderId);
    if (!order) throw gone(`confirmTradeOrder: order ${input.orderId} does not exist.`, 'order');
    await authorize(trx, actor, 'approve_buyer', { storeId: order.storeId });
    if (order.status !== 'draft') {
      throw refuse(`confirmTradeOrder: order is ${order.status}, not draft.`, `Order is ${order.status}, not draft.`);
    }
    await tradeRepo.setStatus(trx, actor.orgId, order.id, 'confirmed');
  };
  return run(tx);
}

export interface DispatchResult {
  /** T-441 S2: the proof belongs to the payment collection, never the order. */
  collectionId: string | null;
  orderId: string;
  /** ⛔ Null for an INTERNAL transfer — a branch is not extended credit, so nothing is receivable. */
  chargeId: string | null;
  entryId: string;
  /** True when the credit limit was breached and someone with the capability let it through. */
  creditOverridden: boolean;
  treatment: 'internal' | 'external' | 'inter_entity';
  /** T-433. What was paid at the door in the same transaction, and what is still owed on this order; null when nothing was. */
  paidNow: string | null;
  balanceAfterPayment: string | null;
}

/**
 * ⭐ **The billing event.** Goods leave, the receivable exists, revenue is recognised — one act,
 * because for a dozen named buyers billed per delivery there is nothing for a separate invoice
 * step to add. (`docs/discovery/19-b2b-order-to-cash.md` §2.5; Dolibarr bills straight from a
 * validated order, and even ERPNext ships a switch to skip the delivery note.)
 *
 * ⚠️ Idempotent: dispatching an already-dispatched order returns what it already did.
 */
export async function dispatchTradeOrder(
  tx: Tx,
  actor: Actor,
  input: { orderId: string; creditOverrideReason?: string | null; payNow?: PayNowInput | null },
): Promise<DispatchResult> {
  const run = async (trx: Tx): Promise<DispatchResult> => {
    const order = await tradeRepo.getOrderById(trx, actor.orgId, input.orderId, { forUpdate: true });
    if (!order) throw gone(`dispatchTradeOrder: order ${input.orderId} does not exist.`, 'order');
    // ⭐ T-172. A BRANCH order's dispatch is its own capability — the posting event on the
    // commissary's side, manager+ — and never `approve_buyer`, which is about extending credit to
    // a buyer. A branch is not a buyer.
    if (order.requestedByStoreId) {
      await authorize(trx, actor, 'dispatch_branch_order', { storeId: order.storeId });
    } else {
      await authorize(trx, actor, 'approve_buyer', { storeId: order.storeId });
    }

    // Idempotent by design — a retried dispatch must not raise a second receivable.
    if (order.status === 'dispatched' || order.status === 'received') {
      // T-433 R4: a payment sent with a dispatch that already happened is refused out loud, never dropped silently
      // (the buyer would believe it was recorded).
      if (input.payNow) {
        throw refuse(
          `dispatchTradeOrder: order ${order.id} is already ${order.status}; a pay-now payment cannot be added.`,
          "This order is already dispatched; record the payment on the customer's page.",
        );
      }
      if (!order.journalEntryId) {
        throw internalFault('dispatchTradeOrder: order is dispatched but carries no entry — that is a bug.');
      }
      return {
        orderId: order.id,
        chargeId: order.arChargeId,
        entryId: order.journalEntryId,
        creditOverridden: order.creditOverrideReason !== null,
        // ⚠️ Read back from the FACT — an internal transfer never raised a charge, and an inter-entity sale left a shipment note.
        treatment: order.arChargeId ? ((await interEntityRepo.findByTradeOrder(trx, actor.orgId, order.id)) ? 'inter_entity' : 'external') : 'internal',
        paidNow: null,
        balanceAfterPayment: null,
        collectionId: null,
      };
    }
    if (order.status !== 'draft' && order.status !== 'confirmed') {
      throw refuse(
        `dispatchTradeOrder: order is ${order.status}, so it cannot be dispatched.`,
        `Order is ${order.status}, so it cannot be dispatched.`,
      );
    }
    // T-369 S4b: the dispatch moves stock dated by the ORDER's date, not the day it is pressed. A closed
    // month's stock stays as it was - said in words, before the first write; the trigger stays the backstop.
    const closedDispatch = await closedStockPeriodSentence(trx, actor.orgId, order.orderDate, 'dispatched');
    if (closedDispatch) throw refuse(`dispatchTradeOrder: ${closedDispatch}`, closedDispatch);
    // ⭐ T-172. A branch order goes out READY or not at all — "ready" is the commissary's statement
    // that the list is final, after the branch has answered every proposal. The trigger (0121)
    // refuses this at the database too; this names the reason.
    if (order.requestedByStoreId && !order.readyAt) {
      throw refuse(
        'dispatchTradeOrder: a branch order is dispatched only after the commissary marks it ready ' +
            `(it is ${order.status === 'draft' ? 'still a draft' : order.acceptedAt ? 'being packed' : 'awaiting acceptance'}).`,
        'A branch order is dispatched only after the commissary marks it ready ' +
            `(it is ${order.status === 'draft' ? 'still a draft' : order.acceptedAt ? 'being packed' : 'awaiting acceptance'}).`,
      );
    }

    const customer = await customersRepo.getById(trx, actor.orgId, order.customerId);
    if (!customer) throw gone('dispatchTradeOrder: the order names a customer that no longer exists.', 'customer');

    // -----------------------------------------------------------------------------------------
    // ⭐ T-165. The INTERNAL transfer, on the REAL perpetual shape — `dispatchOrder`
    // (`../commissary/transfer.ts`, T-172/173), not the periodic `5170`/`5175`/`1250`/`2150`
    // four-leg entry this branch posted before. That old shape moved COST with no stock ledger
    // effect at all; this one relieves the commissary's actual layers into `1340`, and the
    // cross-store legs post at CONFIRM RECEIPT (`receiveTradeOrder` below), not here — see
    // `commissary/transfer.ts`'s header for why running both would count one transfer twice.
    // ⛔ NO REVENUE: a branch is not a customer of its own company.
    // -----------------------------------------------------------------------------------------
    if (customersRepo.treatmentOf(customer) === 'internal') {
      // T-433 R2: a branch transfer is not sold, so nothing is paid for it.
      if (input.payNow) {
        throw refuse(
          `dispatchTradeOrder: order ${order.id} is a branch transfer; a pay-now payment does not apply.`,
          'A branch transfer is not paid for; remove the payment.',
        );
      }
      const allLines = await tradeRepo.linesFor(trx, actor.orgId, order.id);
      if (allLines.length === 0) {
        throw internalFault('dispatchTradeOrder: order has no lines — that is a bug, createTradeOrder refuses this.');
      }
      // ⭐ T-172 invariant 5. A line the commissary PROPOSED counts toward nothing until the branch
      // approves it — not the total, not this gate, not the truck — and a rejected one never does.
      // `lineCounts` is the ONE predicate the total, the dispatch and the receipt all read. And a
      // line fulfilled at ZERO ("we couldn't fill this") has nothing to relieve.
      if (allLines.some((l) => l.approval === 'pending')) {
        throw refuse(
          'dispatchTradeOrder: a proposed line still awaits the branch\'s decision.',
          'A proposed line still awaits the branch\'s decision.',
        );
      }
      const lines = allLines.filter(
        (l) => tradeRepo.lineCounts(l) && isPositiveQuantity(quantity(l.fulfilledQuantity ?? l.quantity)),
      );
      if (lines.length === 0) {
        throw refuse(
          'dispatchTradeOrder: nothing would be sent — every line is at zero or declined.',
          'Nothing would be sent — every line is at zero or declined.',
        );
      }
      // ⭐ T-172's `fulfilLine` sets the source room per line since 2026-09-03; a line that has none
      // — every commissary-initiated transfer, and a branch line the packer left at the default —
      // falls back to the store's one default room, the same "optional override, else the obvious
      // default" shape rate capture and unit fallback already use elsewhere in this file.
      const commissaryDefault = await stockLocationsRepo.defaultLocationFor(trx, order.storeId);

      const dispatchLines: {
        lineId: string; itemId: string; itemKind: string; sourceLocationId: string; sourceLocationName?: string; fulfilledQuantity: Quantity;
      }[] = [];
      // DEF-1034: per item + source ROOM — `consume` draws per room, so the gate must read the room.
      const onHandByItemRoom: Record<string, Quantity> = {};
      const dispatchItemNames = new Map<string, string>();
      for (const line of lines) {
        const item = await itemsRepo.getItemById(trx, actor.orgId, line.itemId);
        if (!item) throw gone('dispatchTradeOrder: a line names an item that no longer exists.', 'item');
        const sourceLocationId = line.sourceLocationId ?? commissaryDefault?.id;
        if (!sourceLocationId) {
          throw refuse(
            `dispatchTradeOrder: ${item.name} has no source room, and ${customer.name}'s commissary ` +
                'has no default location either — set one before dispatching.',
            `${item.name} has no source room, and ${customer.name}'s commissary ` +
                'has no default location either — set one before dispatching.',
          );
        }
        dispatchItemNames.set(line.itemId, item.name);
        dispatchLines.push({
          lineId: line.id, itemId: line.itemId, itemKind: item.kind, sourceLocationId,
          sourceLocationName: (await stockLocationsRepo.getLocation(trx, sourceLocationId))?.name,
          fulfilledQuantity: quantity(line.fulfilledQuantity ?? line.quantity),
        });
        const roomKey = roomStockKey(line.itemId, sourceLocationId);
        if (!(roomKey in onHandByItemRoom)) {
          // ⚠️ An item the commissary has NEVER moved (in any room) stays ABSENT from the map — that is how
          // `dispatchOrder` tells "untracked" from "zero on hand", and the two get different
          // refusals on purpose (T-172 §9.1: an untracked item is the commissary's data problem).
          const tracked = await stockLedgerRepo.onHandByItemInStore(trx, order.storeId, line.itemId);
          if (tracked !== null) onHandByItemRoom[roomKey] = quantity(await stockLedgerRepo.onHand(trx, line.itemId, sourceLocationId));
        }
      }

      const dispatched = await dispatchOrder(trx, {
        orgId: actor.orgId,
        commissaryStoreId: order.storeId,
        orderId: order.id,
        dispatchedOn: order.orderDate,
        dispatchedBy: actor.personId,
        onHandByItemRoom,
        lines: dispatchLines,
      });
      if (!dispatched.ok) {
        // The shortfall names each item and its quantities (the raw reason carries ids).
        const short = dispatchShortfall(dispatchLines, onHandByItemRoom, dispatchItemNames);
        if (short.length > 0 && dispatched.reason.startsWith('cannot dispatch more than the commissary holds')) {
          throw refuse(
            `dispatchTradeOrder: ${dispatched.reason}`,
            `The commissary does not hold enough stock to dispatch this order: ${short.join('; ')}. Receive or count the stock first, or lower the quantity.`,
          );
        }
        throw refuse(
          `dispatchTradeOrder: ${dispatched.reason}`,
          'This order could not be dispatched: the stock on hand or the cost on its lines does not allow it. Check the stock and cost on each line, then try again.',
        );
      }

      // ⭐ Persisted so `receiveTradeOrder` can relieve `1340` at what the goods actually COST,
      // never at `rate` — the mechanism `commissary/transfer.ts`'s header names as load-bearing.
      for (const [lineId, cost] of Object.entries(dispatched.costByLineId)) {
        await tradeRepo.setLineDispatchCost(trx, lineId, cost);
      }

      await tradeRepo.markDispatched(trx, actor.orgId, order.id, {
        arChargeId: null,
        journalEntryId: dispatched.entryId,
        dispatchedBy: actor.personId,
        creditOverrideBy: null,
        creditOverrideReason: null,
      });
      // ⛔ No credit gate. A branch is not extended credit, so a limit on an internal counterparty
      // is meaningless and is deliberately not consulted.
      return {
        orderId: order.id, chargeId: null, entryId: dispatched.entryId, creditOverridden: false, treatment: 'internal',
        paidNow: null, balanceAfterPayment: null, collectionId: null,
      };
    }

    // ⭐ T-398 S5c. A customer linked to another organisation is billed exactly like an outside buyer; the only additions are the
    // refusals below (decided before the first write) and the shipment note written after the sale, in this same transaction.
    const interEntity = customersRepo.treatmentOf(customer) === 'inter_entity';
    if (interEntity) {
      // Row 370 (Ian, 17 Oct): each company records its own payments, so nothing is paid at dispatch.
      if (input.payNow) {
        throw refuse(
          `dispatchTradeOrder: order ${order.id} is an inter-entity sale; a pay-now payment does not apply.`,
          `${customer.name} is another company and pays from its own books, so a payment cannot be taken at dispatch. Record the payment on the customer's page once it arrives.`,
        );
      }
      // The note must add up to the bill, and a fee has no place on it (the order was linked after a fee was set).
      if (compare(add(money(order.deliveryFee), money(order.otherFees)), ZERO) > 0) {
        throw refuse(
          `dispatchTradeOrder: order ${order.id} carries a fee and its customer is an inter-entity buyer.`,
          `Delivery charges to ${customer.name} go into the franchise price, so this order cannot carry a delivery fee or other fee. Remove the fee first.`,
        );
      }
    }

    // ⭐ Bills by calling AR, never by posting its own legs. One owner of the 1210/4200 entry —
    // and DEF-158, the credit-limit gate itself now lives inside `recordCharge`, the one place
    // every AR-charging caller goes through, rather than a copy kept here.
    // T-433: with a payment at the door, the charge and its collection are ONE call (one transaction), so a crash between
    // them cannot bill a buyer who already paid. The charge is dated the ORDER's date; the payment is dated today.
    const chargeInput = {
      storeId: order.storeId,
      customerId: order.customerId,
      chargeDate: order.orderDate,
      totalAmount: order.totalAmount,
      revenueAccountCode: WHOLESALE_REVENUE_CODE,
      referenceNo: order.referenceNo,
      notes: `Wholesale order ${order.referenceNo ?? order.id}`,
      creditOverrideReason: input.creditOverrideReason,
      billsExistingOrder: true, // T-715: a customer retired after the order was made still gets billed for it
    };
    const billed: Awaited<ReturnType<typeof recordCharge>> & { collectionId?: string } = input.payNow
      ? await recordChargeWithCollection(trx, actor, { ...chargeInput, payNow: input.payNow })
      : await recordCharge(trx, actor, chargeInput);
    const { chargeId, entryId, creditOverrideBy, creditOverrideReason } = billed;

    // ---------------------------------------------------------------------------------------
    // ⭐ T-165 / DEF-125. COGS and inventory relief — T-132's own header called this a "stated
    // omission" back when no inventory module existed; Phase 3 shipped one and this dispatch
    // never gained the leg that goes with it, so every wholesale sale silently overstated its
    // margin. Posted as its OWN entry, the same separation `postConsumption`/`recordCharge`
    // already keep everywhere else — one document for the sale, a second for what it cost.
    // ⚠️ `cogsCategory` has no per-item source of truth anywhere in the schema yet (T-164's own
    // callers take it as a caller-supplied field with nothing behind it either) — every line
    // here books through the `food` catch-all COA-ALIGNMENT §4.1 names for exactly this case,
    // flagged rather than invented as a real classification.
    // ---------------------------------------------------------------------------------------
    const sellingLocation = await stockLocationsRepo.defaultLocationFor(trx, order.storeId);
    if (!sellingLocation) {
      throw refuse(
        `dispatchTradeOrder: ${order.storeId} has no default stock location to sell from.`,
        'This store has no default stock location to sell from. Set one for the store, then dispatch again.',
      );
    }
    const soldLines = await tradeRepo.linesFor(trx, actor.orgId, order.id);

    // ⭐ EVERY refusal decided before the first write — the T-166 lesson, applied here exactly as
    // `dispatchOrder` applies it for the internal path. Validating inside the write loop leaves
    // line 1's stock moved when line 2 is the one with no inventory account.
    const cogsLines: { itemId: string; quantity: Quantity; inventoryAccount: string }[] = [];
    const itemNameById = new Map<string, string>();
    for (const line of soldLines) {
      const item = await itemsRepo.getItemById(trx, actor.orgId, line.itemId);
      if (!item) throw gone('dispatchTradeOrder: a line names an item that no longer exists.', 'item');
      const inventoryAccount = INVENTORY_ACCOUNT_BY_ITEM_KIND[item.kind];
      if (!inventoryAccount) {
        throw internalFault(`dispatchTradeOrder: item kind "${item.kind}" has no inventory account in COA-ALIGNMENT §4.1.`);
      }
      // DEF-900 (T-600): one item on two lines (a tiered price, a free portion) is ONE stock withdrawal —
      // a second `consume` for the same order and item hits `stock_movements_source_pair_key` after the AR charge.
      const sameItem = cogsLines.find((c) => c.itemId === line.itemId);
      if (sameItem) sameItem.quantity = addQuantity(sameItem.quantity, quantity(line.quantity));
      else cogsLines.push({ itemId: line.itemId, quantity: quantity(line.quantity), inventoryAccount });
      itemNameById.set(line.itemId, item.name);
    }

    const cogsGroups = new Map<string, { inventoryAccount: string; lines: ConsumedLine[] }>();
    for (const line of cogsLines) {
      const consumed = await consume(trx, {
        orgId: actor.orgId, storeId: order.storeId, locationId: sellingLocation.id,
        itemId: line.itemId, quantity: line.quantity,
        movedAt: new Date(`${order.orderDate}T00:00:00Z`),
        kind: 'usage', sourceType: 'trade_order_dispatch', sourceId: order.id,
        createdBy: actor.personId,
      });
      // ⛔ Validated above, so a refusal here is a real shortfall, not a data problem — thrown
      // rather than returned, since the AR charge above has already posted (T-166 §7.2).
      if (!consumed.ok) {
        const name = itemNameById.get(line.itemId) ?? 'an item on this order';
        throw refuse(
          `dispatchTradeOrder: posting refused after billing — ${consumed.reason}`,
          `There is not enough ${name} in stock to complete this dispatch, so nothing was sent or billed. Check the stock, then try again.`,
        );
      }
      const group = cogsGroups.get(line.inventoryAccount);
      if (group) group.lines.push(...consumed.lines);
      else cogsGroups.set(line.inventoryAccount, { inventoryAccount: line.inventoryAccount, lines: [...consumed.lines] });
    }
    for (const [inventoryAccount, group] of cogsGroups) {
      const posted = await postConsumption(trx, {
        orgId: actor.orgId, storeId: order.storeId, inventoryAccount,
        movedOn: order.orderDate, sourceType: 'trade_order_dispatch',
        sourceId: `${order.id}:${inventoryAccount}`, costLines: group.lines,
        cogsCategory: 'food', postedBy: actor.personId,
      });
      // ⛔ Stock is already written. Throw so the transaction unwinds — T-166 §7.2's lesson.
      if (!posted.ok) throw internalFault(`dispatchTradeOrder: posting refused after stock moved — ${posted.reason}`);
    }

    await tradeRepo.markDispatched(trx, actor.orgId, order.id, {
      arChargeId: chargeId,
      journalEntryId: entryId,
      dispatchedBy: actor.personId,
      creditOverrideBy,
      creditOverrideReason,
    });

    // T-398 S5c. The shipment note: what was sent, how many, at what price - a snapshot of the order lines (no cost, no staff name), carrying
    // the booklet number. Written here, in the sale's own transaction, so a failed dispatch leaves no note and a sale never lacks one.
    // The one retry that reaches this point already returned above, so the UNIQUE on the order is only a backstop.
    if (interEntity) {
      await interEntityRepo.create(trx, {
        orgId: actor.orgId,
        buyerOrgId: customer.counterpartyOrgId!, // inter-entity means this link is set
        tradeOrderId: order.id,
        storeId: order.storeId,
        shippedOn: order.orderDate,
        birInvoiceNo: order.birInvoiceNo,
        billedTotal: money(order.totalAmount),
        lines: soldLines.map((l, i) => ({
          tradeOrderLineId: l.id,
          lineNo: i + 1,
          itemName: itemNameById.get(l.itemId) ?? 'Item',
          unit: l.unit,
          quantity: quantity(l.quantity),
          rate: money(l.rate),
          lineTotal: money(l.lineTotal),
        })),
      });
    }

    const paidNow = input.payNow ? parseMoneyInput(input.payNow.amount, 'dispatchTradeOrder: the payment', 'The amount paid now') : null;
    return {
      orderId: order.id, chargeId, entryId,
      collectionId: billed.collectionId ?? null,
      creditOverridden: creditOverrideReason !== null, treatment: interEntity ? 'inter_entity' : 'external',
      paidNow,
      balanceAfterPayment: paidNow ? subtract(money(order.totalAmount), paidNow) : null,
    };
  };
  return run(tx);
}

/** `-3.500` → `3.500`. `Quantity` carries no arithmetic of its own — this is string trimming. */
function absQuantity(q: string): Quantity {
  return quantity(q.startsWith('-') ? q.slice(1) : q);
}

/**
 * ⭐ T-165. Give back whatever a dispatch moved — the stock, either treatment, and (for an
 * EXTERNAL sale only) the COGS entries that came with it; an internal transfer's ONE entry is
 * already reversed by `voidTradeOrder` itself just above this call. ⚠️ Movements are found BY
 * SOURCE, not remembered on the order line — `stock_movements_source_pair_key` guarantees at
 * most one non-reversed movement per (item, location), so this is safe rather than a workaround.
 */
async function reverseDispatchStock(
  tx: Tx,
  actor: Actor,
  order: { id: string },
  reason: string,
  now: Date,
): Promise<void> {
  const movements = await stockLedgerRepo.movementsBySource(tx, 'trade_order_dispatch', order.id);
  const cogsAccounts = new Set<string>();

  for (const m of movements) {
    const original = await stockLedgerRepo.findMovement(tx, m.id);
    if (!original) continue;

    const reversed = await reverseConsumption(tx, {
      orgId: actor.orgId, storeId: m.storeId, locationId: m.locationId, itemId: m.itemId,
      originalMovementId: m.id, quantity: absQuantity(original.quantity), movedAt: now,
      kind: original.kind as StockMovementKind,
      sourceType: 'trade_order_dispatch_void', sourceId: order.id, createdBy: actor.personId,
    });
    if (!reversed.ok) {
      throw refuse(
        `voidTradeOrder: ${reversed.reason}`,
        'The stock movement for this order could not be reversed, so nothing was voided. Try again, or ask for help if it keeps happening.',
      );
    }

    if (original.kind === 'usage') {
      const item = await itemsRepo.getItemById(tx, actor.orgId, m.itemId);
      const account = item && INVENTORY_ACCOUNT_BY_ITEM_KIND[item.kind];
      if (account) cogsAccounts.add(account);
    }
  }

  // ⭐ Reconstructed, not stored: the same deterministic (item kind → account) map the dispatch
  // used to key the entry, so the same key finds it again.
  for (const account of cogsAccounts) {
    const entry = await journalRepo.findEntryByIdempotencyKey(
      tx, actor.orgId, `trade_order_dispatch:${order.id}:${account}:consumption`,
    );
    if (!entry) continue;
    await reverseEntry(tx, { entryId: entry.id, reason, reversedBy: actor.personId });
  }
}

/**
 * Void an order. ⚠️ A dispatched order's receivable is **reversed**, never deleted — `voidCharge`
 * posts the mirror entry, so the ledger keeps both halves of what happened.
 */
export async function voidTradeOrder(
  tx: Tx,
  actor: Actor,
  input: { orderId: string; reason: string },
): Promise<{ reversedEntryId: string | null }> {
  const run = async (trx: Tx) => {
    const order = await tradeRepo.getOrderById(trx, actor.orgId, input.orderId, { forUpdate: true });
    if (!order) throw gone(`voidTradeOrder: order ${input.orderId} does not exist.`, 'order');
    if (order.requestedByStoreId) {
      // ⭐ T-172. Before anything moved, EITHER side may withdraw — the branch its own request, the
      // commissary an order it will not fill (rejectOrder is the same act with a reason column).
      // After dispatch it reverses a posting, which is the dispatcher's capability, manager+.
      if (order.status === 'dispatched' || order.status === 'received') {
        await authorize(trx, actor, 'dispatch_branch_order', { storeId: order.storeId });
      } else {
        await authorizeEither(trx, actor, [
          { capability: 'place_branch_order', storeId: order.requestedByStoreId },
          { capability: 'fulfil_branch_order', storeId: order.storeId },
        ]);
      }
    } else {
      await authorize(trx, actor, 'approve_buyer', { storeId: order.storeId });
    }
    if (order.status === 'void') throw refuse('voidTradeOrder: this order is already void.', tradeRepo.ORDER_ALREADY_VOIDED);

    const reason = input.reason.trim();
    if (!reason) throw refuse('voidTradeOrder: say why this order is being voided.', 'Say why this order is being voided.');

    // T-398 S5c (E10/E11/E17). An inter-entity order has a shipment note the buyer can receive against. Void and receive serialise on that
    // ONE row: the lock is taken before the first write, so exactly one wins; a void that loses is refused in words, naming the receipt.
    const shipment =
      order.status === 'dispatched' || order.status === 'received'
        ? await interEntityRepo.findByTradeOrder(trx, actor.orgId, order.id, true)
        : null;
    if (shipment && shipment.status === 'received') {
      const customer = await customersRepo.getById(trx, actor.orgId, order.customerId);
      const day = toBusinessDate(shipment.receivedAt ?? new Date());
      throw refuse(
        `voidTradeOrder: shipment ${shipment.id} was received by the buyer on ${day}.`,
        `${customer?.name ?? 'The buyer'} received this order on ${day}, so it can no longer be voided. Correct a shortage with a credit note or a return instead.`,
      );
    }

    // DEF-796: a sale whose charge has a posted return or credit note cannot be voided - said before the stock checks below.
    if (order.arChargeId && (order.status === 'dispatched' || order.status === 'received')) {
      if ((await arRepo.postedCreditCount(trx, actor.orgId, order.arChargeId)) > 0) {
        throw refuse(`voidTradeOrder: order ${order.id} has a posted return or credit note against it.`, CHARGE_HAS_CREDIT_SENTENCE);
      }
    }

    // T-369 S4: voiding a DISPATCHED order gives the goods back, dated by the order; a closed month's stock
    // stays as it was - said in words, before the first write. (A draft or confirmed order moved no stock.)
    // The reversal moves stock at NOW, so today's month has to take it too (the trigger sees the UTC date).
    const now = new Date(); // ONE instant: tested here, and stamped on every reversal below
    if (order.status === 'dispatched' || order.status === 'received') {
      const closedToday = await closedStockPeriodSentenceToday(trx, actor.orgId, now, 'voided');
      if (closedToday) throw refuse(`voidTradeOrder: ${closedToday}`, closedToday);
      const closedVoid = await closedStockPeriodSentence(trx, actor.orgId, order.orderDate, 'voided');
      if (closedVoid) throw refuse(`voidTradeOrder: ${closedVoid}`, closedVoid);
    }

    // ⭐ T-165. Voiding an already-RECEIVED internal transfer needs a real reverse-transfer —
    // BOTH stores' layers unwound, T-174's discrepancy rows accounted for — which is a
    // materially bigger problem than this task, reported rather than attempted blind. Voiding
    // before receipt (the common case — an order dispatched in error) is single-store and safe,
    // and is what this function builds.
    if (order.status === 'received' && !order.arChargeId) {
      throw refuse(
        'voidTradeOrder: this internal transfer has already been received at the other store — ' +
            'voiding it needs a two-store reverse-transfer that is not built yet. Correct it with a ' +
            'new transfer the other way instead.',
        'This internal transfer has already been received at the other store — ' +
            'voiding it needs a two-store reverse-transfer that is not built yet. Correct it with a ' +
            'new transfer the other way instead.',
      );
    }

    let reversedEntryId: string | null = null;
    if (order.status === 'dispatched' || order.status === 'received') {
      if (order.arChargeId) {
        // A sale: AR owns the money, so AR unwinds it.
        const { entryId } = await voidCharge(trx, actor, { chargeId: order.arChargeId, reason });
        reversedEntryId = entryId;

        // ⭐ T-165/DEF-125. `voidCharge` only unwinds the revenue/AR leg — give the goods and the
        // COGS entry back too, or a voided sale permanently loses the stock it never delivered.
        await reverseDispatchStock(trx, actor, order, reason, now);
      } else {
        // ⭐ T-165. The internal dispatch's `1340`/inventory entry, reversed directly — ⚠️
        // reverseEntry, never a delete: the ledger keeps both halves, and the reciprocal pair
        // nets to zero again the honest way.
        if (!order.journalEntryId) {
          throw internalFault('voidTradeOrder: order is dispatched but carries no entry — that is a bug.');
        }
        const reversal = await reverseEntry(trx, {
          entryId: order.journalEntryId,
          reason,
          reversedBy: actor.personId,
        });
        reversedEntryId = reversal.reversalEntryId;
        await reverseDispatchStock(trx, actor, order, reason, now);
      }
    }

    await tradeRepo.markVoided(trx, actor.orgId, order.id, {
      voidedBy: actor.personId,
      voidReason: reason,
    });
    // The note stops being offered to the buyer in the same transaction (it is still in_transit: we hold its lock).
    if (shipment && shipment.status === 'in_transit') {
      await interEntityRepo.markVoid(trx, { shipmentId: shipment.id, voidedBy: actor.personId, reason });
    }
    // T-433: a void frees the booklet number (the paper may be reused on a new order); the change is audited.
    if (order.birInvoiceNo) {
      await tradeRepo.setBirInvoiceNo(trx, actor.orgId, order.id, null);
      // The note frees the number too (a no-op when the order has no shipment).
      await interEntityRepo.setBirInvoiceNo(trx, actor.orgId, order.id, null);
      await auditLogRepo.append(trx, actor.orgId, {
        actorPersonId: actor.personId,
        action: 'trade_order.bir_invoice_set',
        storeId: order.storeId,
        entityId: order.id,
        before: { birInvoiceNo: order.birInvoiceNo },
        after: { birInvoiceNo: null, voided: true },
        source: 'web',
      });
    }
    return { reversedEntryId };
  };
  return run(tx);
}

/**
 * ⭐ Who confirmed what actually landed.
 *
 * ⚠️ **For a same-org transfer this posts nothing**, and that is not an omission. The value
 * already moved in ONE entry at dispatch, because both stores are rows in one database (bible
 * landmine #27's fix). Receipt is a recorded fact — goods can arrive short or damaged, and knowing
 * who signed for them is a real control even when no leg follows.
 *
 * ⛔ It becomes a posting when the counterparty is another ORG, whose side cannot be written from
 * here at all. See `docs/tasks/133-inter-entity-trade.md` §4.
 */
export interface ReceiveTradeOrderLineInput {
  readonly lineId: string;
  /** Omit for a full receipt — what was dispatched. T-174's short-receipt input. */
  readonly receivedQuantity?: string | null;
  readonly shortageReason?: ReceiptLineInput['shortageReason'];
}

export interface ReceiveTradeOrderInput {
  readonly orderId: string;
  readonly lines?: readonly ReceiveTradeOrderLineInput[];
  /** YYYY-MM-DD. Defaults to today — this is a real-time signing event, not backdated. */
  readonly receivedOn?: string;
}

export interface ReceiveTradeOrderResult {
  readonly receivedAt: Date;
  /** `null` for an EXTERNAL order (nothing posts here) or an all-ledger-only internal receipt. */
  readonly entryId: string | null;
  /** ⭐ T-372/DEF-127. The OUTBOUND FREIGHT entry, distinct from `entryId` (the goods entry) — the
   *  two can exist independently of each other (R7: a freight-only receipt has `entryId: null`; a
   *  fee-free order has `freightEntryId: null`). `null` for an EXTERNAL order, a zero-fee order, or
   *  when `confirmReceipt`/`postInternalFreight` is never reached at all. */
  readonly freightEntryId: string | null;
  /** ⭐ T-372 S6b. Lines the branch COUNTED over what was dispatched: the receipt booked `booked` and the `excess`
   *  waits as an `over` discrepancy for the commissary to resolve. Empty for an external order or when nothing was
   *  over. For the screens' confirmation banners, so an over-count is never silent. */
  readonly overCounts: readonly { lineId: string; itemName: string; counted: string; booked: string; excess: string }[];
}

/**
 * ⭐ T-165/T-173. For an INTERNAL transfer this is now the one event where BOTH stores' books
 * move — `confirmReceipt`, keyed to what was actually received, never to what was dispatched
 * (`commissary/transfer.ts`'s header rule). For an EXTERNAL sale this still posts nothing: the
 * value moved at dispatch, and receipt is a recorded fact about who signed for it.
 */
export async function receiveTradeOrder(
  tx: Tx,
  actor: Actor,
  input: ReceiveTradeOrderInput,
): Promise<ReceiveTradeOrderResult> {
  const run = async (trx: Tx): Promise<ReceiveTradeOrderResult> => {
    const order = await tradeRepo.getOrderById(trx, actor.orgId, input.orderId);
    if (!order) throw gone(`receiveTradeOrder: order ${input.orderId} does not exist.`, 'order');
    if (order.requestedByStoreId) {
      // ⭐ T-173 invariant 8, finally wired: BOTH stores are legitimate callers of a branch order's
      // receipt, from opposite grants — the branch cook who signs for the crates, or the commissary
      // side on the branch's behalf. `confirm_receipt` is staff-open precisely because the real
      // control is this two-sided store check, not the role (CAPABILITY-MATRIX.md).
      await authorizeEither(trx, actor, [
        { capability: 'confirm_receipt', storeId: order.requestedByStoreId },
        { capability: 'confirm_receipt', storeId: order.storeId },
      ]);
    } else {
      await authorize(trx, actor, 'approve_buyer', { storeId: order.storeId });
    }
    if (order.status !== 'dispatched') {
      throw refuse(`receiveTradeOrder: order is ${order.status}, not dispatched.`, `Order is ${order.status}, not dispatched.`);
    }

    const customer = await customersRepo.getById(trx, actor.orgId, order.customerId);
    if (!customer) throw gone('receiveTradeOrder: the order names a customer that no longer exists.', 'customer');
    // T-398 S5c (E22): another company signs for its own goods in its own books. Nothing is written here for it.
    if (customersRepo.treatmentOf(customer) === 'inter_entity') {
      throw refuse(
        `receiveTradeOrder: ${customer.name} confirms receipt in its own books; order ${order.id} was sold to another organisation.`,
        `${customer.name} confirms receipt in its own books. You cannot confirm it from here; once it does, this order's page shows the date.`,
      );
    }

    let entryId: string | null = null;
    let freightEntryId: string | null = null;
    const overCounts: { lineId: string; itemName: string; counted: string; booked: string; excess: string }[] = [];

    if (customersRepo.treatmentOf(customer) === 'internal') {
      const branchStoreId = customer.counterpartyStoreId!;
      const receivedOn = input.receivedOn ?? toBusinessDate();
      // T-369 S4b: BEFORE the line loop - `setLineReceivedQuantity` writes inside it. A closed month's stock
      // stays as it was, said in words; the trigger stays the backstop (I3).
      const closedReceipt = await closedStockPeriodSentence(trx, actor.orgId, receivedOn, 'received');
      if (closedReceipt) throw refuse(`receiveTradeOrder: ${closedReceipt}`, closedReceipt);
      const orderLines = await tradeRepo.linesFor(trx, actor.orgId, order.id);
      const overrides = new Map((input.lines ?? []).map((l) => [l.lineId, l]));
      const codes = await moneyTransfersRepo.storeCodes(trx, actor.orgId, [order.storeId, branchStoreId]);
      const commissaryStoreCode = codes.get(order.storeId);
      const branchStoreCode = codes.get(branchStoreId);
      if (!commissaryStoreCode || !branchStoreCode) {
        throw internalFault('receiveTradeOrder: could not resolve both store codes for the receipt.');
      }
      const branchLocation = await stockLocationsRepo.defaultLocationFor(trx, branchStoreId);

      const receiptLines: ReceiptLineInput[] = [];
      const itemNameByLineId = new Map<string, string>();
      const orderLineIdByLineId: Record<string, string> = {};
      for (const line of orderLines) {
        // ⭐ T-172. A declined proposal never arrives, and a line fulfilled at zero was never packed
        // — neither was dispatched, neither carries a dispatch cost, neither is received. The same
        // `lineCounts` predicate the dispatch used decides it here.
        if (!tradeRepo.lineCounts(line)) continue;
        const dispatchedQuantity = quantity(line.fulfilledQuantity ?? line.quantity);
        if (!isPositiveQuantity(dispatchedQuantity)) continue;

        const item = await itemsRepo.getItemById(trx, actor.orgId, line.itemId);
        if (!item) throw gone('receiveTradeOrder: a line names an item that no longer exists.', 'item');

        // ⭐ T-172 invariant 12. A BRANCH order captured its ledger-only decision onto the line at
        // submit (or at approval), and THAT is what the receipt honours — a map edited while the
        // goods were on the truck does not reach it. A commissary-initiated transfer has no
        // capture, so the map decides.
        if (order.requestedByStoreId && line.isLedgerOnly) continue;

        // ⭐ T-171. Required — commissary_item_map.branch_item_id is NOT NULL by design (the
        // schema's own comment: an overloaded null cannot tell "unmapped" from "deliberately
        // ledger-only"), so a missing row is refused rather than guessed at receipt time.
        const map = await commissaryRepo.mapItem(trx, order.storeId, branchStoreId, line.itemId);
        if (!map) {
          throw refuse(
            `receiveTradeOrder: ${item.name} has no commissary_item_map row for this store pair — ` +
                'map it (T-171) before confirming receipt.',
            `${item.name} has not been matched to a branch item for this pair of stores — ` +
                'match it on the commissary item mapping before confirming receipt.',
          );
        }
        if (!order.requestedByStoreId && map.isLedgerOnly) continue;

        const branchItem = await itemsRepo.getItemById(trx, actor.orgId, map.branchItemId);
        if (!branchItem) throw gone('receiveTradeOrder: the mapped branch item no longer exists.', 'item');
        if (!line.dispatchCost) {
          throw internalFault(`receiveTradeOrder: ${item.name} carries no dispatch cost — that is a bug.`);
        }
        if (!branchLocation) {
          throw refuse(
            `receiveTradeOrder: the branch has no default location to receive into.`,
            `The branch has no default location to receive into.`,
          );
        }

        const override = overrides.get(line.id);
        const receivedQuantity =
          override?.receivedQuantity != null ? quantity(override.receivedQuantity) : dispatchedQuantity;
        // ⭐ T-372 S6a (DEF-513 G1): a negative count is refused HERE, before anything is written — v1 clamps at 0, and
        // the CHECK on `trade_order_lines.received_quantity` (0175) would only say so with its raw constraint name.
        if (toThousandths(receivedQuantity) < 0n) {
          throw refuse(
            `receiveTradeOrder: line ${line.id} received quantity ${override?.receivedQuantity ?? receivedQuantity} is negative`,
            `${item.name} — a received quantity cannot be negative. Enter 0 if none arrived.`,
          );
        }

        receiptLines.push({
          lineId: line.id,
          itemId: line.itemId,
          branchItemId: map.branchItemId,
          branchLocationId: branchLocation.id,
          dispatchedQuantity,
          receivedQuantity,
          branchBaseUnit: branchItem.baseUnit,
          commissaryBaseUnit: item.baseUnit,
          rate: line.rate,
          dispatchCost: money(line.dispatchCost),
          branchItemKind: branchItem.kind,
          shortageReason: override?.shortageReason ?? null,
        });
        orderLineIdByLineId[line.id] = line.id;
        itemNameByLineId.set(line.id, item.name);
        // ⚠️ The BOOKED figure (the count capped at what was dispatched), never the raw count: three readers treat
        // `trade_order_lines.received_quantity` as what entered the branch's books (`commissary-kpis.ts`
        // goods_received, `returns.ts`' returnable cap, `findings.ts` signed_for). Counted = booked + the `over` row.
        await tradeRepo.setLineReceivedQuantity(trx, line.id, bookedReceiptQuantity(dispatchedQuantity, receivedQuantity));
      }

      if (receiptLines.length > 0) {
        const confirmed = await confirmReceipt(trx, {
          orgId: actor.orgId,
          commissaryStoreId: order.storeId,
          branchStoreId,
          commissaryStoreCode,
          branchStoreCode,
          orderId: order.id,
          receivedOn,
          lines: receiptLines,
          receivedBy: actor.personId,
          orderLineIdByLineId,
        });
        if (!confirmed.ok) {
          throw refuse(
            `receiveTradeOrder: ${confirmed.reason}`,
            'This receipt could not be posted: check the quantities and costs on its lines, then try again.',
          );
        }
        entryId = confirmed.entryId;
        for (const d of confirmed.discrepancies) {
          if (d.direction !== 'over') continue;
          const rl = receiptLines.find((l) => l.lineId === d.lineId)!;
          overCounts.push({
            lineId: d.lineId,
            itemName: itemNameByLineId.get(d.lineId) ?? 'An item',
            counted: rl.receivedQuantity,
            booked: bookedReceiptQuantity(rl.dispatchedQuantity, rl.receivedQuantity),
            excess: d.shortfall,
          });
        }
      }

      // ⭐ T-372/DEF-127 (R8) — OUTSIDE the `receiptLines.length > 0` block, deliberately: the truck
      // still ran even when every line was received short to zero (F7, Ian's Q2), so the freight is
      // owed whether or not the goods entry above exists at all.
      const freight = add(money(order.deliveryFee), money(order.otherFees));
      const freightPosted = await postInternalFreight(trx, {
        orgId: actor.orgId,
        commissaryStoreId: order.storeId,
        branchStoreId,
        commissaryStoreCode,
        branchStoreCode,
        orderId: order.id,
        receivedOn,
        freight,
        postedBy: actor.personId,
      });
      freightEntryId = freightPosted?.entryId ?? null;
    }

    const receivedAt = await tradeRepo.markReceived(trx, actor.orgId, order.id, actor.personId);
    return { receivedAt, entryId, freightEntryId, overCounts };
  };
  return run(tx);
}

// -------------------------------------------------------------------------------------
// T-433 S2 - the BIR booklet invoice number
// -------------------------------------------------------------------------------------

/** "January 2026" - the month a fiscal period covers. */
function periodMonthLabel(startsOn: string): string {
  return new Date(`${startsOn}T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/**
 * T-433 S2. Note the number from the pre-printed BIR booklet on a SALE that has gone out, so the delivery receipt can show it.
 * This system never issues the official invoice (bible row 75); it only remembers the booklet's number.
 *
 * Trimmed; a blank clears it. Unique per organisation (a second order with the same number is refused in words, and the
 * partial unique index is the backstop). Refused once the order's month is closed. Audited with before and after.
 */
export async function setBirInvoiceNo(
  tx: Tx,
  actor: Actor,
  input: { orderId: string; value: string },
): Promise<{ birInvoiceNo: string | null }> {
  const run = async (trx: Tx) => {
    const order = await tradeRepo.getOrderById(trx, actor.orgId, input.orderId, { forUpdate: true });
    if (!order) throw refuse(`setBirInvoiceNo: order ${input.orderId} does not exist.`, 'That order no longer exists.');
    await authorize(trx, actor, 'approve_buyer', { storeId: order.storeId });

    if ((order.status !== 'dispatched' && order.status !== 'received') || !order.arChargeId) {
      throw refuse(
        `setBirInvoiceNo: order ${order.id} is ${order.status}${order.arChargeId ? '' : ' / not a sale'}.`,
        'An invoice number can be noted only on a sale that has been dispatched.',
      );
    }

    const next = input.value.trim() || null;
    if (next === order.birInvoiceNo) return { birInvoiceNo: next };

    const period = await journalRepo.findPeriodForDate(trx, actor.orgId, order.orderDate);
    if (period && period.status !== 'open') {
      const sentence = `${periodMonthLabel(period.startsOn)} is ${period.status}. The invoice number on an order from that month can't be changed.`;
      throw refuse(`setBirInvoiceNo: ${sentence}`, sentence);
    }

    if (next) {
      const other = await tradeRepo.findByBirInvoiceNo(trx, actor.orgId, next);
      if (other && other.id !== order.id) {
        throw refuse(
          `setBirInvoiceNo: invoice no. ${next} is already on order ${other.id}.`,
          `Invoice no. ${next} is already on order ${other.referenceNo ?? other.id}.`,
        );
      }
    }

    try {
      // A savepoint, so a lost race on the unique index does not poison the surrounding transaction.
      await trx.transaction(async (sp) => {
        await tradeRepo.setBirInvoiceNo(sp, actor.orgId, order.id, next);
        // T-398 S5c (ruling 2): an inter-entity sale's shipment note carries the same number, whatever its status. No-op for an ordinary sale.
        await interEntityRepo.setBirInvoiceNo(sp, actor.orgId, order.id, next);
      });
    } catch (err) {
      if (next && isUniqueViolation(err)) {
        const holder = await tradeRepo.findByBirInvoiceNo(trx, actor.orgId, next);
        throw refuse(
          `setBirInvoiceNo: invoice no. ${next} is already on another order.`,
          `Invoice no. ${next} is already on order ${holder?.referenceNo ?? holder?.id ?? 'another order'}.`,
        );
      }
      throw err;
    }
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'trade_order.bir_invoice_set',
      storeId: order.storeId,
      entityId: order.id,
      before: { birInvoiceNo: order.birInvoiceNo },
      after: { birInvoiceNo: next },
      source: 'web',
    });
    return { birInvoiceNo: next };
  };
  return run(tx);
}
