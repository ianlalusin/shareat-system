/**
 * The menu's depletion rules, read for stock. T-401 S5 made this the seam between the live v1 usage pull and the menu rules; T-685 (Ian, 5 Dec 2026:
 * "no store will run ERP v2 with POS v1") retired the pull, the v1 item maps, the usage-source switch and the v1 links' writers, so what is left is the
 * two reads the v2 path still makes: the rule in force at a sale's own time (the per-sale writer, `sale-usage.ts`) and the stock items the menu rules
 * cover (the usage tolerance check). The usage source is ALWAYS the menu rules; there is no switch to read.
 *
 * This is the only file under `pos/**` that may name the menu (guard `tests/unit/t401-v1-feed-untouched.test.ts`).
 */
import { menuRepo, posMappingRepo, type Tx } from '@shareat/db';
import { lowersStockAtEachSale } from './per-sale-gate';

/** T-673 S1: each variant's rule in force at a sale's own time (a plain read; the per-sale writer explodes it with plan.ts). */
export async function ruleInForceAtSale(tx: Tx, orgId: string, variantIds: readonly string[], at: Date): Promise<Map<string, menuRepo.RuleInForce>> {
  return menuRepo.rulesInForce(tx, orgId, variantIds, at);
}

/**
 * T-401 S6: the stock items a store's MENU RULES cover right now, for the usage tolerance check. A direct rule covers its item, a recipe rule the
 * items of the recipe's active lines, `no_stock` nothing. COVERED means the store really lowers stock at each sale ON THAT DATE (`lowersStockAtEachSale`:
 * org flag on + POS v2 live from a date on or before it); a store not switched over has nothing covered, links or no links. Read through the store's active v1 links (T-685 left the links table as it was: no new link
 * can be made, a link already there still counts). A plain read: no lock, nothing written.
 * DEF-1105 (BOSS, 26 Dec 2026): never widen this to every offered variant. A meat sold on its own is also used by packages, whose use staff record by
 * hand; covering it would refuse each such record until a manager types a reason.
 */
export async function menuRuleCoveredItemIds(tx: Tx, orgId: string, storeId: string, businessDate: string): Promise<Set<string>> {
  if (!(await lowersStockAtEachSale(tx, orgId, storeId, businessDate))) return new Set();
  const links = await menuRepo.listActiveLinks(tx, storeId);
  return itemsOfRules(tx, orgId, links.map((l) => l.variantId), await menuRepo.clockNow(tx));
}

/**
 * T-785 S4: the stock items a paid sale at this store lowers by itself: the rules of the à la carte variants the store offers now. Empty where sales do not
 * lower stock. Read from the store's offers, not the v1 links above.
 */
export async function itemsSalesTake(tx: Tx, orgId: string, storeId: string, businessDate: string): Promise<Set<string>> {
  if (!(await lowersStockAtEachSale(tx, orgId, storeId, businessDate))) return new Set();
  const now = await menuRepo.clockNow(tx);
  const offered = (await menuRepo.offersInForce(tx, storeId, now)).filter((o) => !o.withdrawn).map((o) => o.variantId);
  return itemsOfRules(tx, orgId, await menuRepo.aLaCarteVariantIds(tx, orgId, [...new Set(offered)]), now);
}

async function itemsOfRules(tx: Tx, orgId: string, variantIds: readonly string[], at: Date): Promise<Set<string>> {
  const covered = new Set<string>();
  const rules = await menuRepo.rulesInForce(tx, orgId, variantIds, at);
  const recipeIds = new Set<string>();
  for (const rule of rules.values()) {
    if (rule.mode === 'direct' && rule.itemId) covered.add(rule.itemId);
    else if (rule.mode === 'recipe' && rule.recipeId) recipeIds.add(rule.recipeId);
  }
  if (recipeIds.size > 0) {
    for (const r of await posMappingRepo.getRecipesForExplosion(tx, orgId, [...recipeIds])) {
      if (r.status === 'active') for (const l of r.lines) covered.add(l.itemId);
    }
  }
  return covered;
}
