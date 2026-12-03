/**
 * T-673 S2: THE ONE WAY a domain writer adds a row to the stock ledger. It is `stockLedgerRepo.insertMovement` plus the auto sold-out hook, so the rule "a stock-in clears the
 * system's sold-out marks; a stock-out may make them" lives in ONE place instead of one copy per writer (delivery receipt, transfer in/out, count adjustment, production, returns...).
 * A unit guard (tests/unit/t673-s2-single-movement-hook.test.ts) refuses a domain file that calls `insertMovement` directly.
 *
 *  - quantity > 0 (any stock-in): clear the store's `auto_stock` sold-out rows that no longer depend on a zero.
 *  - quantity < 0 that is NOT a per-sale movement: re-evaluate the sizes that use the item (a wastage, a transfer out, a count down to zero can run an item out). A per-sale movement
 *    is evaluated once per sale by `sale.ts` instead (`evaluateAfterSale`), not once per ingredient.
 * The hook runs in a savepoint and swallows its own failure: it can never fail the movement's caller.
 */
import { stockLedgerRepo, type Tx } from '@shareat/db';
import { clearAutoSoldOutSafely, evaluateAutoSoldOutSafely } from './auto-sold-out';
import { compareQuantity, quantity, ZERO_QUANTITY } from './quantity';

/** The per-sale writer's movement source (`pos/sale-usage.ts` SALE_STOCK_SOURCE_TYPE); restated here so this file stays a leaf. */
const PER_SALE_SOURCE_TYPE = 'pos_sale_line';

export async function recordMovement(tx: Tx, input: stockLedgerRepo.RecordMovementInput): Promise<stockLedgerRepo.StockMovementRow> {
  const row = await stockLedgerRepo.insertMovement(tx, input);
  const sign = compareQuantity(quantity(input.quantity), ZERO_QUANTITY);
  if (sign > 0) await clearAutoSoldOutSafely(tx, input.orgId, input.storeId);
  else if (sign < 0 && input.sourceType !== PER_SALE_SOURCE_TYPE) {
    await evaluateAutoSoldOutSafely(tx, input.orgId, input.storeId, { trigger: 'stock_out', at: new Date(), touchedItemIds: [input.itemId] });
  }
  return row;
}
