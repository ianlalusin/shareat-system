/**
 * T-673 S1 (Ian, 3 Dec 2026: "Count each sale live"): a paid sale lowers stock at once.
 *
 * `lowerStockForSale` runs inside `completeSale`'s own transaction, after the receipt is written. For every receipt line that came from an
 * à la carte / add-on session line (`kind = 'item'`) with a direct or recipe rule in force at the sale's time, it takes the stock off:
 * the rule is exploded with the pull's own maths (`plan.ts`), and each (receipt line, item) becomes one `usage` movement (source
 * `pos_sale_line`, source id = the receipt line id) through `consume()` - layers relieved oldest first - and the same consumption journal entry
 * a posted usage record makes (Dr COGS · Cr inventory, `postConsumption`, source `pos_sale_usage`), so the subledger still ties to the GL.
 *
 * ⛔ A SALE IS NEVER REFUSED OR ROLLED BACK FOR STOCK (BOSS ruling, 3 Dec). Three consequences:
 *  - CLAMP: it takes at most what is on hand in the store's default room (and in the layers), never below zero (the ledger forbids it and FIFO
 *    layers depend on it). The shortfall is audited (`pos.sale_stock_short`, sold vs taken) and the Findings screen derives
 *    "<item>: sold more than the stock at <store> - receive the delivery or count it", once per item per day.
 *  - SAVEPOINT: everything stock does for a sale runs in a nested transaction. Any error (a room under count, a closed period, a bad recipe)
 *    rolls back ONLY the stock work, the sale commits, and `pos.sale_stock_failed` is audited (a finding: "Could not lower stock for <item> on receipt <n>: <reason>").
 *  - IDEMPOTENT: a line that already has its movement is skipped, and the unique `stock_movements_source_pair_key` backs it; a replay writes nothing twice.
 *
 * A recipe line whose unit cannot be converted (only g<->kg, ml<->L) takes nothing off and is audited once per sale as `pos.sale_stock_needs_setup`
 * (the finding is one per store and item, however many sales).
 *
 * Applies only where `lowersStockAtEachSale` says so: the org flag `stock.lower_at_each_sale` on the sale's business date, the store's usage source
 * is the menu rules, and the store's new POS is live. The daily pull and the auto-post leave those store-days alone (usage-pull.ts, usage-auto-post.ts).
 *
 * NOT exported from the domain barrel: it has no `authorize` (the sale's own `record_sale` gate stands for it), so it must not be reachable from an app.
 */
import { can, type Actor } from '@shareat/auth';
import { posMappingRepo, posV2Repo, storesRepo, stockLayersRepo, stockLedgerRepo, stockLocationsRepo, itemsRepo, type Tx } from '@shareat/db';
import { businessDayRange, toBusinessDate, type BusinessDate } from '@shareat/core/datetime';
import { add, isZero, ZERO } from '@shareat/core/money';
import { readPosRules } from '../business-rules/pos-rules';
import { audit, businessDateOf } from './shared';
import { consume } from '../stock/consume';
import { postConsumption } from '../stock/consumption-posting';
import { closedStockPeriodSentence } from '../stock/period-guard';
import { INVENTORY_ACCOUNT_BY_ITEM_KIND } from '../stock/receipt-posting';
import { cogsCategoryForItemKind } from '../stock/usage-records';
import type { ConsumedLine } from '../stock/layers';
import { addQuantity, compareQuantity, quantity, ZERO_QUANTITY, type Quantity } from '../stock/quantity';
import { ruleValue } from '../business-rules/rules';
import { ruleInForceAtSale, storeReadsMenuRules } from './depletion-source';
import { lowersStockAtEachSale } from './per-sale-gate';
import { explodePosSales, type MapLookup, type RecipeLookup } from './plan';

export const SALE_STOCK_SOURCE_TYPE = 'pos_sale_line';
export const SALE_STOCK_JOURNAL_SOURCE_TYPE = 'pos_sale_usage';

// `lowersStockAtEachSale` lives in the leaf `per-sale-gate.ts` (T-673 S2: the stock ledger's hook asks it too); re-exported here so every existing caller is unchanged.
export { lowersStockAtEachSale };

/**
 * T-673 S1 fix: the FACT the pull and the auto-post go by. A store-day is left alone iff at least one per-sale stock movement exists for the store
 * on that business date, whatever the flag or the usage source say today. (Read as of NOW the flag got it wrong both ways: switched Off today, the
 * day's sales had already come off per sale and the pull took them again; switched on today, yesterday's pull was refused though nothing had been
 * taken.) If per-sale ran for only part of the day the whole day is still refused: count to correct the gap.
 */
export async function stockLoweredAtSaleOnDay(tx: Tx, orgId: string, storeId: string, businessDate: string): Promise<boolean> {
  // The business day does NOT start at midnight: a sale at 02:10 belongs to the day before (`startHourDate`, hour = `pos.business_day_start_hour`).
  // Window the day the same way, or a 02:10 sale lands in the NEXT calendar day's window and the pull of its own day counts the same sales again.
  const { businessDayStartHour } = await readPosRules(tx, orgId, businessDate);
  const range = businessDayRange(businessDate as BusinessDate);
  const shift = businessDayStartHour * 3_600_000;
  const start = new Date(range.start.getTime() + shift);
  const end = new Date(range.end.getTime() + shift);
  return stockLedgerRepo.anyMovementOfSourceInRange(tx, storeId, SALE_STOCK_SOURCE_TYPE, start, end);
}

/** For the usage screen: does this store lower stock at each sale today? (A person who may not record stock movements here is simply told no.) */
export async function storeLowersStockToday(tx: Tx, actor: Actor, storeId: string): Promise<boolean> {
  if (!(await can(tx, actor, 'record_stock_movement', { storeId }))) return false;
  return lowersStockAtEachSale(tx, actor.orgId, storeId, await businessDateOf(tx, actor.orgId, storeId, undefined));
}

/** T-673 S3: why a store does or does not lower stock at each sale today, in the three answers a screen can give. */
export interface SaleStockStatus {
  /** The org-wide "Lower stock at each sale" setting is On today. */
  readonly orgFlagOn: boolean;
  /** This store lowers stock at each sale today (the setting is On AND its usage source is the menu rules AND its new POS is live). */
  readonly lowers: boolean;
  /** When the setting is On but this store is not covered: the one thing missing. Null when it lowers, or the setting is Off. */
  readonly whyNot: 'usage_source' | 'pos_not_live' | null;
}

/** For the menu page: the store's answer to "does a sale lower stock itself?" and, when not, why. Read-only; the page gate is the control. */
export async function saleStockStatus(tx: Tx, orgId: string, storeId: string): Promise<SaleStockStatus> {
  const businessDate = await businessDateOf(tx, orgId, storeId, undefined);
  const orgFlagOn = (await ruleValue(tx, orgId, 'stock.lower_at_each_sale', businessDate)).flag();
  if (!orgFlagOn) return { orgFlagOn: false, lowers: false, whyNot: null };
  if (!(await storeReadsMenuRules(tx, storeId))) return { orgFlagOn, lowers: false, whyNot: 'usage_source' };
  const lowers = await lowersStockAtEachSale(tx, orgId, storeId, businessDate);
  return { orgFlagOn, lowers, whyNot: lowers ? null : 'pos_not_live' };
}

/**
 * For Settings > Business rules: the stores the setting applies to today, plus the org-wide setting's On/Off word, both read on each ACTIVE store's own business date (pos.business_day_start_hour), so the word
 * and the list can never disagree about which day "today" is. `flagOn` is true when the setting is On at any active store. A closed store is left out of both.
 */
export async function stockLoweringToday(tx: Tx, actor: Actor): Promise<{ stores: { id: string; name: string }[]; flagOn: boolean }> {
  if (!(await can(tx, actor, 'manage_business_rules', {}))) return { stores: [], flagOn: false };
  const all = (await storesRepo.listForOrg(tx, actor.orgId)).filter((s) => s.isActive);
  const stores: { id: string; name: string }[] = [];
  let flagOn = false;
  for (const s of all) {
    const day = await businessDateOf(tx, actor.orgId, s.id, undefined);
    if ((await ruleValue(tx, actor.orgId, 'stock.lower_at_each_sale', day)).flag()) flagOn = true;
    if (await lowersStockAtEachSale(tx, actor.orgId, s.id, day)) stores.push({ id: s.id, name: s.name });
  }
  return { stores, flagOn };
}

export interface SaleStockInput {
  readonly storeId: string;
  readonly pairingId: string | null;
  readonly sessionId: string;
  readonly receiptId: string;
  /** The printed number, for words. */
  readonly receiptNo: string;
  readonly businessDate: string;
  /** The sale's own time (device time): the rule in force then, and the movement's time. */
  readonly at: Date;
  /** The receipt's lines just written. `qty` is what was charged. */
  readonly lines: readonly { readonly receiptLineId: string; readonly sessionLineId: string; readonly qty: number }[];
}

interface Wanted {
  readonly receiptLineId: string;
  readonly itemId: string;
  readonly locationId: string;
  quantity: Quantity;
}

/** Thrown inside the savepoint so the audit can name what was being taken. */
class SaleStockError extends Error {
  constructor(readonly itemName: string, readonly reason: string) {
    super(reason);
  }
}

const short = (e: unknown): string => {
  const text = e instanceof Error ? e.message : String(e);
  return (text.split('\n')[0] ?? text).slice(0, 200);
};

export async function lowerStockForSale(tx: Tx, actor: Actor, input: SaleStockInput): Promise<void> {
  const { storeId } = input;
  if (input.lines.length === 0) return;
  if (!(await lowersStockAtEachSale(tx, actor.orgId, storeId, input.businessDate))) return;

  const shortfalls: { itemId: string; itemName: string; sold: Quantity; taken: Quantity; unit: string }[] = [];
  const needsSetup: { variantId: string; itemName: string; reason: string }[] = [];
  let current = 'stock';
  let lateReplay: string | null = null;
  try {
    await tx.transaction(async (sp) => {
      const inner = sp as Tx;
      const sessionLines = new Map((await posV2Repo.listSessionLines(inner, actor.orgId, storeId, input.sessionId)).map((l) => [l.id, l]));
      const sold = input.lines
        .map((l) => ({ ...l, variantId: sessionLines.get(l.sessionLineId)?.kind === 'item' ? sessionLines.get(l.sessionLineId)?.menuItemVariantId ?? null : null }))
        .filter((l): l is typeof l & { variantId: string } => l.variantId !== null && l.qty > 0);
      if (sold.length === 0) return;
      const rules = await ruleInForceAtSale(inner, actor.orgId, [...new Set(sold.map((l) => l.variantId))], input.at);
      const room = await stockLocationsRepo.defaultLocationFor(inner, storeId);

      // The pull's own maths: one "POS item" per receipt line, keyed by the receipt line id, mapped by the variant's rule.
      const maps = new Map<string, MapLookup>();
      const posItems: { posItemKey: string; posItemName: string; physicalQty: string }[] = [];
      const variantOf = new Map<string, string>();
      for (const l of sold) {
        const rule = rules.get(l.variantId);
        if (!rule || rule.mode === 'no_stock') continue;
        maps.set(l.receiptLineId, { mode: rule.mode, itemId: rule.itemId, recipeId: rule.recipeId, quantityPerSale: rule.quantityPerSale, locationId: null });
        posItems.push({ posItemKey: l.receiptLineId, posItemName: sessionLines.get(l.sessionLineId)!.name, physicalQty: String(l.qty) });
        variantOf.set(l.receiptLineId, l.variantId);
      }
      if (posItems.length === 0) return;
      if (!room) throw new SaleStockError([...new Set(posItems.map((i) => i.posItemName))].join(', '), 'the store has no default stock room to take it from');
      const recipeIds = [...new Set([...maps.values()].filter((m) => m.mode === 'recipe' && m.recipeId).map((m) => m.recipeId!))];
      const recipes = new Map<string, RecipeLookup>(
        (await posMappingRepo.getRecipesForExplosion(inner, actor.orgId, recipeIds)).filter((r) => r.status === 'active').map((r) => [r.id, { outputQuantity: r.outputQuantity, lines: r.lines }]),
      );
      const plan = explodePosSales({ posItems, mapsByPosItemKey: maps, recipesById: recipes, defaultLocationId: room.id });

      // One wanted quantity per (receipt line, item): a recipe naming an item twice must not collide on the movement's unique source pair.
      const wanted = new Map<string, Wanted>();
      for (const p of plan) {
        if (p.blocked) {
          needsSetup.push({ variantId: variantOf.get(p.posItemKey) ?? '', itemName: p.posItemName, reason: p.blockReason ?? 'it cannot be worked out' });
          continue;
        }
        if (!p.itemId || !p.locationId || !p.quantity) continue;
        const key = `${p.posItemKey}:${p.itemId}`;
        const have = wanted.get(key);
        if (have) have.quantity = addQuantity(have.quantity, p.quantity);
        else wanted.set(key, { receiptLineId: p.posItemKey, itemId: p.itemId, locationId: p.locationId, quantity: p.quantity });
      }

      // A closed stock month cannot take the movement on the sale's day: it posts today instead (a late replay).
      const closedSentence = await closedStockPeriodSentence(inner, actor.orgId, input.businessDate, 'used');
      const day = closedSentence ? toBusinessDate() : input.businessDate;
      lateReplay = closedSentence ? input.businessDate : null;
      const movedAt = day === input.businessDate ? input.at : new Date();

      const itemCache = new Map<string, NonNullable<Awaited<ReturnType<typeof itemsRepo.getItemById>>>>();
      const byGroup = new Map<string, { account: string; category: string; lines: ConsumedLine[] }>();
      // Sorted, so two sales taking the same items lock them in the same order.
      for (const w of [...wanted.values()].sort((a, b) => (a.itemId + a.receiptLineId).localeCompare(b.itemId + b.receiptLineId))) {
        const item = itemCache.get(w.itemId) ?? (await itemsRepo.getItemById(inner, actor.orgId, w.itemId));
        if (!item) throw new SaleStockError('an item', `item ${w.itemId} does not exist`);
        itemCache.set(w.itemId, item);
        current = item.name;
        // Idempotent: this line already has its movement for the item (a replay or a retry).
        if ((await stockLedgerRepo.movementsBySource(inner, SALE_STOCK_SOURCE_TYPE, w.receiptLineId)).some((m) => m.itemId === w.itemId)) continue;

        const onHand = quantity(await stockLedgerRepo.onHandForUpdate(inner, w.itemId, w.locationId));
        const layerTotal = addQuantity(ZERO_QUANTITY, ...(await stockLayersRepo.openLayersForUpdate(inner, w.itemId, storeId)).map((l) => quantity(l.remainingQuantity)));
        // CLAMP: never more than is on hand in the room, never more than the layers hold.
        let take = compareQuantity(w.quantity, onHand) > 0 ? onHand : w.quantity;
        if (compareQuantity(take, layerTotal) > 0) take = layerTotal;
        if (compareQuantity(take, ZERO_QUANTITY) < 0) take = ZERO_QUANTITY;
        if (compareQuantity(take, w.quantity) < 0) shortfalls.push({ itemId: w.itemId, itemName: item.name, sold: w.quantity, taken: take, unit: item.baseUnit });
        if (compareQuantity(take, ZERO_QUANTITY) === 0) continue;

        const result = await consume(inner, {
          orgId: actor.orgId, storeId, locationId: w.locationId, itemId: w.itemId, quantity: take, movedAt, kind: 'usage',
          sourceType: SALE_STOCK_SOURCE_TYPE, sourceId: w.receiptLineId, createdBy: actor.personId,
        });
        if (!result.ok) throw new SaleStockError(item.name, result.reason);
        const account = INVENTORY_ACCOUNT_BY_ITEM_KIND[item.kind];
        if (!account) throw new SaleStockError(item.name, `item kind "${item.kind}" has no inventory account`);
        const category = cogsCategoryForItemKind(item.kind);
        const gk = `${account}:${category}`;
        const group = byGroup.get(gk) ?? { account, category, lines: [] };
        group.lines.push(...result.lines);
        byGroup.set(gk, group);
      }

      // The books: one consumption entry per (inventory account, COGS category) for the receipt, exactly the FIFO cost relieved.
      for (const g of byGroup.values()) {
        current = 'the books';
        if (isZero(add(...g.lines.map((l) => l.cost), ZERO))) continue; // a free layer: the movement stands, there is no entry to write
        const posted = await postConsumption(inner, {
          orgId: actor.orgId, storeId, inventoryAccount: g.account, movedOn: day, sourceType: SALE_STOCK_JOURNAL_SOURCE_TYPE,
          sourceId: `${input.receiptId}:${g.account}:${g.category}`, costLines: g.lines, cogsCategory: g.category, postedBy: actor.personId,
        });
        if (!posted.ok) throw new SaleStockError('the books', posted.reason);
      }
    });
  } catch (err) {
    // The stock work rolled back; the sale stands. Said, never thrown.
    const itemName = err instanceof SaleStockError ? err.itemName : current;
    const reason = err instanceof SaleStockError ? err.reason : short(err);
    await audit(tx, actor, 'pos.sale_stock_failed', {
      storeId, entityId: input.receiptId, pairingId: input.pairingId, at: input.at,
      after: { receiptNo: input.receiptNo, businessDate: input.businessDate, itemName, reason },
    });
    return;
  }
  if (lateReplay) {
    await audit(tx, actor, 'pos.sale_stock_late_replay', {
      storeId, entityId: input.receiptId, pairingId: input.pairingId, at: input.at,
      after: { receiptNo: input.receiptNo, businessDate: input.businessDate, note: `Posted today: ${lateReplay} stock month is closed` },
    });
  }
  for (const s of shortfalls) {
    await audit(tx, actor, 'pos.sale_stock_short', {
      storeId, entityId: input.receiptId, pairingId: input.pairingId, at: input.at,
      after: { receiptNo: input.receiptNo, businessDate: input.businessDate, itemId: s.itemId, itemName: s.itemName, sold: String(s.sold), taken: String(s.taken), unit: s.unit },
    });
  }
  for (const n of needsSetup) {
    await audit(tx, actor, 'pos.sale_stock_needs_setup', {
      storeId, entityId: input.receiptId, pairingId: input.pairingId, at: input.at,
      after: { receiptNo: input.receiptNo, businessDate: input.businessDate, variantId: n.variantId, itemName: n.itemName, reason: n.reason },
    });
  }
}
