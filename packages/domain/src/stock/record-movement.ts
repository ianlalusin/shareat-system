/**
 * T-673 S2: THE ONE WAY a domain writer adds a row to the stock ledger. It is `stockLedgerRepo.insertMovement` plus the auto sold-out hook, so the rule "a stock-in clears the
 * system's sold-out marks; a stock-out may make them" lives in ONE place instead of one copy per writer (delivery receipt, transfer in/out, count adjustment, production, returns...).
 * A unit guard (tests/unit/t673-s2-single-movement-hook.test.ts) refuses a domain file that calls `insertMovement` directly.
 *
 *  - quantity > 0 (any stock-in): clear the store's `auto_stock` sold-out rows that no longer depend on a zero.
 *  - quantity < 0 that is NOT a per-sale movement: re-evaluate the sizes that use the item (a wastage, a transfer out, a count down to zero can run an item out). A per-sale movement
 *    is evaluated once per sale by `sale.ts` instead (`evaluateAfterSale`), not once per ingredient.
 *
 * ⭐ BATCHING (the audit's cost and noise finding): a writer that adds several rows in one transaction (a count, a transfer's out and in, a production run's inputs and outputs, opening stock)
 * adds them through `recordMovements(tx, rows)`, or wraps its loop in `withSoldOutBatch(tx, ...)` when each row is interleaved with other work. The hook then settles ONCE, on the NET state,
 * for the touched items: one gate read per store per batch (not per row), and no transient zero (a transfer between two rooms of one store, or a recipe run that consumes then produces the
 * same item, never writes a mark-and-clear pair and a state bump). A single `recordMovement` outside a batch is a batch of one.
 *
 * The hook runs in a savepoint and swallows its own failure (logged with the store and items): it can never fail the movement's caller.
 */
import { stockLedgerRepo, type Tx } from '@shareat/db';
import { reconcileAutoSoldOutSafely } from './auto-sold-out';

/** The per-sale writer's movement source (`pos/sale-usage.ts` SALE_STOCK_SOURCE_TYPE); restated here so this file stays a leaf. */
const PER_SALE_SOURCE_TYPE = 'pos_sale_line';

interface Pending {
  readonly orgId: string;
  inbound: boolean;
  readonly outItemIds: Set<string>;
}

/** Open batches, by transaction. A WeakMap: a batch that is never settled (its transaction threw) is not kept alive. */
const batches = new WeakMap<object, Map<string, Pending>>();

/**
 * The sign of a signed decimal string, without parsing it as a quantity: the hook must not be able to throw outside its savepoint, and the ledger insert has already validated the value.
 * `-0.000` and `0` are zero.
 */
function signOf(raw: string): -1 | 0 | 1 {
  const text = String(raw).trim();
  if (!/[1-9]/.test(text)) return 0;
  return text.startsWith('-') ? -1 : 1;
}

function note(pending: Map<string, Pending>, input: stockLedgerRepo.RecordMovementInput): void {
  const sign = signOf(input.quantity);
  if (sign === 0) return;
  if (sign === -1 && input.sourceType === PER_SALE_SOURCE_TYPE) return; // evaluated once per sale by sale.ts
  const p = pending.get(input.storeId) ?? { orgId: input.orgId, inbound: false, outItemIds: new Set<string>() };
  if (sign === 1) p.inbound = true;
  else p.outItemIds.add(input.itemId);
  pending.set(input.storeId, p);
}

async function settle(tx: Tx, pending: Map<string, Pending>): Promise<void> {
  for (const [storeId, p] of pending) {
    if (!p.inbound && p.outItemIds.size === 0) continue;
    await reconcileAutoSoldOutSafely(tx, p.orgId, storeId, { inbound: p.inbound, outItemIds: [...p.outItemIds] });
  }
}

/** Runs `work` with every `recordMovement` inside it settled ONCE at the end. Re-entrant: inside an open batch of the same transaction it simply joins it. If `work` throws, nothing is settled. */
export async function withSoldOutBatch<T>(tx: Tx, work: () => Promise<T>): Promise<T> {
  if (batches.has(tx)) return work();
  const pending = new Map<string, Pending>();
  batches.set(tx, pending);
  let result: T;
  try {
    result = await work();
  } finally {
    batches.delete(tx);
  }
  await settle(tx, pending);
  return result;
}

export async function recordMovement(tx: Tx, input: stockLedgerRepo.RecordMovementInput): Promise<stockLedgerRepo.StockMovementRow> {
  const row = await stockLedgerRepo.insertMovement(tx, input);
  const open = batches.get(tx);
  if (open) {
    note(open, input);
    return row;
  }
  const single = new Map<string, Pending>();
  note(single, input);
  await settle(tx, single);
  return row;
}

/** Writes every row, then settles the sold-out state ONCE for all of them. Returns the rows in order. */
export async function recordMovements(tx: Tx, inputs: readonly stockLedgerRepo.RecordMovementInput[]): Promise<stockLedgerRepo.StockMovementRow[]> {
  return withSoldOutBatch(tx, async () => {
    const out: stockLedgerRepo.StockMovementRow[] = [];
    for (const input of inputs) out.push(await recordMovement(tx, input));
    return out;
  });
}
