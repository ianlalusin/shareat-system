/** Server-only helpers for the item master. T-145. */
import {
  commissaryCatalogueRepo,
  expensesRepo,
  itemsRepo,
  type AliasRow,
  type DismissalRow,
  type DuplicateCandidate,
  type ItemKind,
  type ItemRequestRow,
  type ItemRow,
  type Paged,
  type PriceObservation,
  type PriceMonth,
  type RetireReadout,
  type ResolvedSellability,
  type StoreSellabilityOverrideRow,
  type SupplierPrice,
} from '@shareat/db';
import { type Actor, can } from '@shareat/auth';
import { priceToStores, suggestItemCode, type ItemCodeSuggestion, type PriceToStores } from '@shareat/domain';
import { listStores, withOrgPrincipal } from '../expenses/lib';
import { findExactItem } from './scan';

export { peso } from '../../lib/format';
export { withOrgPrincipal };

/** One store's view of an item — the RESOLVED answer, and the raw override behind it if any. */
export interface StoreSellabilityView {
  storeId: string;
  storeName: string;
  storeCode: string;
  resolved: ResolvedSellability;
  /** `null` when the store has said nothing and simply follows the organisation. */
  override: StoreSellabilityOverrideRow | null;
}

/**
 * ⭐ DEF-130. What each store does with this item. T-149's bulgogi case rendered: Lipa makes the
 * sauce and sells it wholesale; another branch buys it in. The override table stays EMPTY for a
 * store that agrees with the org, so most rows here carry `override: null`.
 */
export async function sellabilityByStore(orgId: string, itemId: string): Promise<StoreSellabilityView[]> {
  const stores = await listStores(orgId);
  return withOrgPrincipal(orgId, async (tx) => {
    const overrides = await itemsRepo.listStoreSellabilityOverrides(tx, orgId, itemId);
    const byStore = new Map(overrides.map((o) => [o.storeId, o]));
    const out: StoreSellabilityView[] = [];
    for (const s of stores) {
      const resolved = await itemsRepo.sellabilityAt(tx, orgId, itemId, s.id);
      if (!resolved) continue;
      out.push({ storeId: s.id, storeName: s.name, storeCode: s.code, resolved, override: byStore.get(s.id) ?? null });
    }
    return out;
  });
}

/** "Retail · Wholesale", "Wholesale", or "—", plus "Made, not bought" when nobody bills us for it. */
export function soldAsLabel(item: Pick<ItemRow, 'isPurchasable' | 'sellableRetail' | 'sellableWholesale'>): string {
  const sold = [item.sellableRetail && 'Retail', item.sellableWholesale && 'Wholesale'].filter(Boolean).join(' · ');
  const made = item.isPurchasable ? '' : 'Made, not bought';
  return [sold || '—', made].filter(Boolean).join(' · ');
}

/** `stockedOnly` (T-502 S1): leave out service items (rent, power...), for a picker of things that are stocked or sold. */
export async function listItems(orgId: string, includeInactive = true, kind?: ItemKind, stockedOnly = false): Promise<ItemRow[]> {
  return withOrgPrincipal(orgId, (tx) => itemsRepo.listItems(tx, orgId, { includeInactive, ...(kind ? { kind } : {}), ...(stockedOnly ? { stockedOnly } : {}) }));
}

/** T-737 S1: one page of the catalogue, filtered and searched in the database (name, code, barcode; kind; expense category). */
export async function listItemsPage(
  orgId: string,
  filter: { kind?: ItemKind; categoryId?: string; q?: string; page?: number },
): Promise<Paged<ItemRow>> {
  return withOrgPrincipal(orgId, (tx) => itemsRepo.listItemsPage(tx, orgId, { includeInactive: true, ...filter }));
}

/** T-728 S3 / T-737: the one item whose barcode or code equals what a scanner typed (any kind, any status), or undefined. */
export async function lookupExactItem(orgId: string, q: string): Promise<ItemRow | undefined> {
  const hits = await withOrgPrincipal(orgId, (tx) => itemsRepo.listItemsByCodeOrBarcode(tx, orgId, q));
  return findExactItem(hits, q);
}

export { parseKindFilter } from './family';
export { findExactItem } from './scan'; // T-728 S3

/** T-728 S4: one label sheet holds at most this many labels. A print-layout limit (file format), not a business setting. */
export const MAX_LABELS = 200;

/** T-443 R3. Per-kind counts over the same rows the table lists, for the filter chips. */
export async function itemKindCounts(orgId: string, includeInactive = true): Promise<Record<string, number>> {
  return withOrgPrincipal(orgId, (tx) => itemsRepo.countItemsByKind(tx, orgId, { includeInactive }));
}

/** T-443 R2. The pairs a super-admin said are different items (for the collapsed list with Undo). */
export async function dismissedPairs(orgId: string): Promise<DismissalRow[]> {
  return withOrgPrincipal(orgId, (tx) => itemsRepo.listDismissals(tx, orgId));
}

/** T-443 R1. Top-level, live (not merged) items: what a "Variation of" select offers. */
export async function variationParentOptions(orgId: string): Promise<Pick<ItemRow, 'id' | 'name' | 'code' | 'kind' | 'status'>[]> {
  const rows = await listItems(orgId, true);
  return rows
    .filter((i) => i.variantOfItemId === null && i.status !== 'merged' && i.kind !== 'service') // T-502 A6: a service is never a variation parent
    .map((i) => ({ id: i.id, name: i.name, code: i.code, kind: i.kind, status: i.status }));
}

/** T-443 R1. The variations of one item (any status), for its page. */
export async function variationsOf(orgId: string, itemId: string): Promise<ItemRow[]> {
  return withOrgPrincipal(orgId, (tx) => itemsRepo.listVariationsOf(tx, orgId, itemId));
}

/** T-378 R2: the page's courtesy read of the database's one definition of "has history". */
export async function unitHistoryExists(orgId: string, itemId: string): Promise<boolean> {
  return withOrgPrincipal(orgId, (tx) => itemsRepo.unitHistoryExists(tx, itemId));
}

/** T-383 R5: the retire readout (advisory). The page reads it for an active or retired item, never a merged one. */
export async function retireReadout(orgId: string, itemId: string): Promise<RetireReadout> {
  return withOrgPrincipal(orgId, (tx) => itemsRepo.retireReadout(tx, orgId, itemId));
}

export async function getItem(orgId: string, id: string): Promise<ItemRow | undefined> {
  return withOrgPrincipal(orgId, (tx) => itemsRepo.getItemById(tx, orgId, id));
}

export async function itemPrices(
  orgId: string,
  itemId: string,
): Promise<{ history: PriceObservation[]; movement: PriceMonth[]; bySupplier: SupplierPrice[] }> {
  return withOrgPrincipal(orgId, async (tx) => ({
    history: await itemsRepo.priceHistory(tx, orgId, itemId),
    movement: await itemsRepo.priceMovement(tx, orgId, itemId),
    bySupplier: await itemsRepo.priceBySupplier(tx, orgId, itemId),
  }));
}

/** T-502. The active expense categories a request / approval / item page offers, grouped as "Group - Category". Retired ones are never offered for a NEW choice. */
export async function expenseCategoryOptions(orgId: string): Promise<{ id: string; label: string }[]> {
  return withOrgPrincipal(orgId, async (tx) => {
    const rows = await expensesRepo.listCategories(tx, orgId, { activeOnly: true });
    return rows.map((c) => ({ id: c.id, label: `${c.group} · ${c.category}` }));
  });
}

/** T-502 section 11. Every ACTIVE sub-category with its category, for the filtered sub-category select on the item forms. */
export async function expenseSubcategoryOptions(orgId: string): Promise<{ id: string; categoryId: string; name: string }[]> {
  return withOrgPrincipal(orgId, async (tx) => {
    const rows = await expensesRepo.listSubcategories(tx, orgId, { activeOnly: true });
    return rows.map((s) => ({ id: s.id, categoryId: s.categoryId, name: s.name }));
  });
}

/** T-502. The other names of one item, for its page. */
export async function aliasesOf(orgId: string, itemId: string): Promise<AliasRow[]> {
  return withOrgPrincipal(orgId, (tx) => itemsRepo.listAliasesForItem(tx, orgId, itemId));
}

/** T-502 S2. Presentation aid only (the domain stays the enforcement): may this person decide item requests and keep names and categories? */
export async function mayDecideItemRequests(actor: Actor): Promise<boolean> {
  return withOrgPrincipal(actor.orgId, (tx) => can(tx, actor, 'approve_item_request', {}));
}

/** Requests waiting for an admin (T-502 S2). Everyone with manage_items may LOOK; an admin decides. */
export async function pendingRequests(orgId: string): Promise<ItemRequestRow[]> {
  return withOrgPrincipal(orgId, (tx) => itemsRepo.listItemRequests(tx, orgId, { status: "requested" }));
}

/** The standing near-duplicate alert — a query, so it can never go stale. */
export async function duplicateCandidates(orgId: string): Promise<DuplicateCandidate[]> {
  return withOrgPrincipal(orgId, (tx) => itemsRepo.findDuplicateCandidates(tx, orgId));
}

/**
 * T-386 R6/R10. For each pending request, what it would be coded RIGHT NOW if approved, and the items that already share its letters,
 * computed at render (the request's stored code is only the requester's frozen preview and is never shown as the code). A viewer
 * without `manage_items` gets no entries: the list simply shows nothing extra.
 */
export async function pendingRequestCodes(
  actor: Actor,
  requests: { id: string; name: string }[],
): Promise<Map<string, ItemCodeSuggestion>> {
  const out = new Map<string, ItemCodeSuggestion>();
  if (requests.length === 0) return out;
  return withOrgPrincipal(actor.orgId, async (tx) => {
    if (!(await can(tx, actor, 'manage_items', {}))) return out; // A2: non-logging; no manage_items -> no entries
    for (const r of requests) out.set(r.id, await suggestItemCode(tx, actor, { name: r.name }));
    return out;
  });
}

/** Presentation aid only (the domain stays the enforcement): may this person decide on items, so the override inputs are drawn? */
export async function mayApproveItem(actor: Actor): Promise<boolean> {
  return withOrgPrincipal(actor.orgId, (tx) => can(tx, actor, 'approve_item', {}));
}

/**
 * ⭐ T-638. The price to stores shown on /items/[id]: the rule-and-history price (what the orders charge when no manual
 * cost is involved) and, only when that cannot price the item, each commissary whose own manual cost does.
 */
export async function itemPriceToStores(
  orgId: string,
  itemId: string,
): Promise<{ base: PriceToStores; basis: string | null; viaManual: { storeName: string; view: PriceToStores }[] }> {
  return withOrgPrincipal(orgId, async (tx) => {
    const base = await priceToStores(tx, orgId, null, itemId);
    // The cost a markup rule would add to, whether or not a rule exists yet (the edit form's preview line names it).
    const basis = (await itemsRepo.costBasisFor(tx, orgId, itemId))?.basis ?? null;
    const viaManual: { storeName: string; view: PriceToStores }[] = [];
    if (base.price === null) {
      for (const o of await commissaryCatalogueRepo.activeOfferingsForItem(tx, orgId, itemId)) {
        const view = await priceToStores(tx, orgId, o.commissaryStoreId, itemId);
        if (view.price !== null) viaManual.push({ storeName: o.storeName, view });
      }
    }
    return { base, basis, viaManual };
  });
}
