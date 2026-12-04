/**
 * T-673 S2 (Ian, 3 Dec 2026: "the inventory must link so it automatically becomes unavailable when no inventory"; spec rules 5-7): sold out BY ITSELF at zero stock.
 *
 *  - EVALUATE (`evaluateAutoSoldOut`): an à-la-carte / add-on size whose rule in force is `direct` or `recipe`, and whose direct stock item - or ANY recipe ingredient - has a
 *    STORE-WIDE on-hand (the sum across every room) of 0 or less, gets one `menu_sold_out` row for the store's current business day with reason `auto_stock`, set by the org's
 *    system person ("POS usage pull (system)", the same system actor the usage auto-post uses), audited `menu.sold_out_auto_set`, and the tablets' state counter bumped (the 3-second poll).
 *    It runs after a paid sale (`evaluateAfterSale`), after any other stock-out, and once at each business-day start (the `sold_out_day_start` scheduler job). Only where a sale lowers
 *    stock itself (`lowersStockAtEachSale`: the org flag, the menu-rules usage source, the new POS live): elsewhere nothing is marked.
 *    An item the store has NEVER moved is "untracked", not "ran out": it is never marked (a store that has not started counting must not lose its whole menu).
 *  - CLEAR (`clearAutoSoldOutWhereStocked`): a stock-in that leaves nothing the size depends on at zero clears the system's own `auto_stock` row (audited `menu.sold_out_auto_cleared`).
 *    A MANUAL row (reason `manual`) is NEVER cleared by the system.
 *  - STAFF OVERRIDE (rule 7): a person pressing "Available again" clears the row (`clearSoldOut`, cleared_by = that person). The system then does not re-mark that size that business day,
 *    unless another sale or stock-out happens AFTER the override: the person's `cleared_at` is the override time, compared with the event's own time.
 *
 * The write paths call this through `record-movement.ts` (one hook for every stock movement) and `sale.ts` (after the per-sale stock work). Nothing here ever refuses or rolls back its
 * caller: each entry point runs in a savepoint and swallows its own failure (a sold-out mark is a convenience, never a reason to fail a sale, a delivery or a count).
 */
import { logger } from '@shareat/core';
import { auditLogRepo, menuRepo, posMappingRepo, posV2Repo, soldOutRepo, stockLedgerRepo, stockUsageRepo, type Tx } from '@shareat/db';
import { businessDateOf } from '../pos/shared';
import { lowersStockAtEachSale } from '../pos/per-sale-gate';
import { isSoldOut } from '../pos/sold-out';
import { compareQuantity, quantity, ZERO_QUANTITY } from './quantity';

export type AutoSoldOutTrigger = 'sale' | 'stock_out' | 'day_start';

/** Every stock item each size depends on right now (the rule in force: the direct item, or every ingredient of the ACTIVE recipe). A size with no stock rule is absent. */
async function requiredItems(tx: Tx, orgId: string, variantIds: readonly string[], at: Date): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (variantIds.length === 0) return out;
  const rules = await menuRepo.rulesInForce(tx, orgId, variantIds, at);
  const recipeIds = [...new Set([...rules.values()].filter((r) => r.mode === 'recipe' && r.recipeId).map((r) => r.recipeId!))];
  const recipes = new Map((await posMappingRepo.getRecipesForExplosion(tx, orgId, recipeIds)).filter((r) => r.status === 'active').map((r) => [r.id, r.lines.map((l) => l.itemId)]));
  for (const [variantId, r] of rules) {
    if (r.mode === 'direct' && r.itemId) out.set(variantId, [r.itemId]);
    else if (r.mode === 'recipe' && r.recipeId) {
      const ids = [...new Set(recipes.get(r.recipeId) ?? [])];
      if (ids.length > 0) out.set(variantId, ids);
    }
  }
  return out;
}

/** True when a required item is TRACKED at the store and its store-wide on-hand is 0 or less. */
const blockedBy = (ids: readonly string[], onHand: ReadonlyMap<string, string>): boolean => ids.some((id) => onHand.has(id) && compareQuantity(quantity(onHand.get(id)!), ZERO_QUANTITY) <= 0);

export interface EvaluateInput {
  readonly trigger: AutoSoldOutTrigger;
  /** The moment of the event (a sale's own device time; now otherwise): compared with a person's "Available again". */
  readonly at: Date;
  /** The business date to mark; default: the store's current one. */
  readonly businessDate?: string;
  /** Only sizes that depend on one of these stock items are considered (a stock-out of one item). */
  readonly touchedItemIds?: readonly string[];
  /** Only sizes that share a stock item with one of these sold sizes are considered (a sale). */
  readonly soldVariantIds?: readonly string[];
}

/**
 * The ONE gate question, asked once per (call, store): the business date this event falls on, and whether a sale at this store lowers stock itself on it. A flag-off store costs this
 * and nothing more.
 */
async function openGate(tx: Tx, orgId: string, storeId: string, at: Date, businessDate?: string): Promise<{ open: boolean; businessDate: string }> {
  const date = businessDate ?? (await businessDateOf(tx, orgId, storeId, undefined, at));
  return { open: await lowersStockAtEachSale(tx, orgId, storeId, date), businessDate: date };
}

/** Marks the sizes that ran out. Returns how many rows it wrote. Write paths use the `...Safely` forms below, which swallow failure. */
export async function evaluateAutoSoldOut(tx: Tx, orgId: string, storeId: string, input: EvaluateInput & { gateChecked?: boolean }): Promise<number> {
  const gate = input.gateChecked && input.businessDate ? { open: true, businessDate: input.businessDate } : await openGate(tx, orgId, storeId, input.at, input.businessDate);
  if (!gate.open) return 0;
  const businessDate = gate.businessDate;

  // Which stock items this event touched. A sale: what the sold sizes use. A stock-out: the items named. The day start sweeps every size (no restriction).
  const restrict = input.trigger !== 'day_start';
  const touched = new Set(input.touchedItemIds ?? []);
  if (input.soldVariantIds && input.soldVariantIds.length > 0) {
    for (const ids of (await requiredItems(tx, orgId, input.soldVariantIds, input.at)).values()) for (const id of ids) touched.add(id);
  }
  if (restrict && touched.size === 0) return 0;

  // Only the sizes that use a touched item are read at all (never the whole store menu per event).
  const considered = await soldOutRepo.autoSoldOutCandidates(tx, orgId, storeId, restrict ? [...touched] : undefined);
  if (considered.length === 0) return 0;
  const required = await requiredItems(tx, orgId, considered.map((c) => c.variantId), new Date());
  const live = considered.filter((c) => required.has(c.variantId));
  if (live.length === 0) return 0;

  const onHand = await stockLedgerRepo.onHandByItemsInStore(tx, storeId, [...new Set(live.flatMap((c) => required.get(c.variantId)!))]);
  const blocked = live.filter((c) => blockedBy(required.get(c.variantId)!, onHand));
  if (blocked.length === 0) return 0;

  const marks = await soldOutRepo.activeMarks(tx, orgId, storeId, businessDate);
  const system = await stockUsageRepo.systemAuthorId(tx, orgId);
  let wrote = 0;
  for (const c of blocked) {
    if (isSoldOut(marks, c.menuItemId, c.variantId)) continue; // already out (manual, auto, or the whole item)
    const override = await soldOutRepo.lastPersonClearAt(tx, orgId, storeId, c.menuItemId, c.variantId, businessDate, system);
    // Rule 7: a person put it back today. Day start never re-marks it; a sale or stock-out re-marks it only if it happened AFTER that moment.
    if (override && (input.trigger === 'day_start' || input.at.getTime() <= override.getTime())) continue;
    const saved = await soldOutRepo.insertMark(tx, { orgId, storeId, menuItemId: c.menuItemId, variantId: c.variantId, businessDate, setByPersonId: system, reason: 'auto_stock' });
    if (!saved) continue;
    await auditLogRepo.appendSystem(tx, orgId, {
      action: 'menu.sold_out_auto_set',
      storeId,
      entityId: saved.id,
      before: null,
      after: { menuItemId: c.menuItemId, itemName: c.itemName, variantId: c.variantId, variantLabel: c.variantLabel, businessDate, reason: 'auto_stock', trigger: input.trigger },
      source: 'web',
    });
    wrote += 1;
  }
  if (wrote > 0) await posV2Repo.bumpStateVersion(tx, orgId, storeId);
  return wrote;
}

/** Clears the system's own marks at this store (today) that no longer depend on a zero. Returns how many it cleared. Manual rows are not even read. */
export async function clearAutoSoldOutWhereStocked(tx: Tx, orgId: string, storeId: string, at: Date = new Date(), knownBusinessDate?: string): Promise<number> {
  const businessDate = knownBusinessDate ?? (await businessDateOf(tx, orgId, storeId, undefined, at));
  const marks = await soldOutRepo.activeAutoMarks(tx, orgId, storeId, businessDate);
  if (marks.length === 0) return 0;
  const variantIds = marks.map((m) => m.variantId).filter((v): v is string => v !== null);
  const required = await requiredItems(tx, orgId, variantIds, new Date());
  const onHand = await stockLedgerRepo.onHandByItemsInStore(tx, storeId, [...new Set([...required.values()].flat())]);
  const system = await stockUsageRepo.systemAuthorId(tx, orgId);
  let cleared = 0;
  for (const m of marks) {
    // a size whose rule is gone (or turned no_stock) depends on nothing: its auto mark has no reason left either
    const ids = m.variantId ? required.get(m.variantId) ?? [] : [];
    if (blockedBy(ids, onHand)) continue;
    if (!(await soldOutRepo.clearAutoMark(tx, orgId, m.id, system))) continue;
    await auditLogRepo.appendSystem(tx, orgId, {
      action: 'menu.sold_out_auto_cleared',
      storeId,
      entityId: m.id,
      before: { menuItemId: m.menuItemId, itemName: m.itemName, variantId: m.variantId, businessDate, reason: 'auto_stock' },
      after: null,
      source: 'web',
    });
    cleared += 1;
  }
  if (cleared > 0) await posV2Repo.bumpStateVersion(tx, orgId, storeId);
  return cleared;
}

/**
 * Runs `work` in a savepoint and swallows its failure: the caller (a sale, a delivery, a count) must never fail because of a sold-out mark. The failure is NOT silent: it is logged
 * with the store (and the items) it concerned, so "this store's items stopped going sold out" has a trace.
 */
async function safely(tx: Tx, context: { orgId: string; storeId: string; what: string; itemIds?: readonly string[] }, work: (inner: Tx) => Promise<unknown>): Promise<void> {
  try {
    await tx.transaction(async (sp) => {
      await work(sp as Tx);
    });
  } catch (err) {
    // swallowed on purpose (the next sale, stock movement or day-start sweep evaluates again), but said
    logger.error({ err: err instanceof Error ? err.message : String(err), orgId: context.orgId, storeId: context.storeId, itemIds: context.itemIds?.slice(0, 20), what: context.what }, 'auto sold-out hook failed (swallowed; the caller is unaffected)');
  }
}

/**
 * What a BATCH of stock movements at one store did, settled ONCE on the net state: a stock-in somewhere (clear what no longer depends on a zero) and the items that went out (mark the
 * sizes that now sit at zero). One gate read per store per batch; a transfer between two rooms of one store, or a production run's inputs and outputs, never show a transient zero.
 */
export async function reconcileAutoSoldOutSafely(tx: Tx, orgId: string, storeId: string, batch: { inbound: boolean; outItemIds: readonly string[] }): Promise<void> {
  await safely(tx, { orgId, storeId, what: 'reconcile', itemIds: batch.outItemIds }, async (inner) => {
    const gate = await openGate(inner, orgId, storeId, new Date());
    if (!gate.open) return;
    if (batch.inbound) await clearAutoSoldOutWhereStocked(inner, orgId, storeId, new Date(), gate.businessDate);
    if (batch.outItemIds.length > 0) await evaluateAutoSoldOut(inner, orgId, storeId, { trigger: 'stock_out', at: new Date(), businessDate: gate.businessDate, touchedItemIds: batch.outItemIds, gateChecked: true });
  });
}

/** After a paid sale's per-sale stock work (sale.ts): re-evaluate every size that shares a stock item with what was sold. */
export async function evaluateAfterSale(
  tx: Tx,
  orgId: string,
  input: { storeId: string; sessionId: string; businessDate: string; at: Date; sessionLineIds: readonly string[] },
): Promise<void> {
  await safely(tx, { orgId, storeId: input.storeId, what: 'after_sale' }, async (inner) => {
    // gate BEFORE reading the session's lines: a store that does not lower stock per sale pays one read, not a lines read per paid sale
    if (!(await lowersStockAtEachSale(inner, orgId, input.storeId, input.businessDate))) return;
    const lines = new Map((await posV2Repo.listSessionLines(inner, orgId, input.storeId, input.sessionId)).map((l) => [l.id, l]));
    const soldVariantIds = [...new Set(input.sessionLineIds.map((id) => lines.get(id)).filter((l) => l?.kind === 'item' && l.menuItemVariantId).map((l) => l!.menuItemVariantId!))];
    if (soldVariantIds.length === 0) return;
    await evaluateAutoSoldOut(inner, orgId, input.storeId, { trigger: 'sale', at: input.at, businessDate: input.businessDate, soldVariantIds, gateChecked: true });
  });
}

/**
 * The day-start sweep's unit of work for ONE org (called under the system principal by the scheduler, HOURLY): every live store, its CURRENT business date, every size. A store is swept
 * ONCE per business date: the date is the store's own (`businessDateOf`, which moves on at that store's own `pos.business_day_start_hour`, so before that hour the "current" date is
 * yesterday's, already swept, and nothing happens), and a store whose current date was swept by an earlier run is skipped (read back from `scheduler_runs`: `swept` notices). Idempotent
 * anyway: a size already out, or put back by a person today, is left alone. A store that fails is not recorded as swept (the next hour tries it again) and does not stop the next.
 */
export async function evaluateDayStartForOrg(
  tx: Tx,
  orgId: string,
  now: Date,
): Promise<{ stores: number; marked: number; skipped: number; swept: { storeId: string; businessDate: string }[]; failures: { storeId: string; reason: string }[] }> {
  let marked = 0;
  let skipped = 0;
  const swept: { storeId: string; businessDate: string }[] = [];
  const failures: { storeId: string; reason: string }[] = [];
  const storeIds = await soldOutRepo.liveStoreIds(tx, orgId);
  const done = await soldOutRepo.sweptStoreDates(tx, orgId, new Date(now.getTime() - 3 * 24 * 3_600_000));
  for (const storeId of storeIds) {
    try {
      await tx.transaction(async (sp) => {
        const inner = sp as Tx;
        const businessDate = await businessDateOf(inner, orgId, storeId, undefined, now);
        if (done.has(`${storeId}|${businessDate}`)) {
          skipped += 1;
          return;
        }
        if (!(await lowersStockAtEachSale(inner, orgId, storeId, businessDate))) return; // not recorded: the flag may turn on later today
        marked += await evaluateAutoSoldOut(inner, orgId, storeId, { trigger: 'day_start', at: now, businessDate, gateChecked: true });
        swept.push({ storeId, businessDate });
      });
    } catch (e) {
      failures.push({ storeId, reason: (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200) });
    }
  }
  return { stores: storeIds.length, marked, skipped, swept, failures };
}
