/**
 * T-722 - the diner's live menu: the SAME store-menu projection POS uses (`loadStoreMenu`), filtered for a phone. docs/tasks/722-diner-live-menu.md rules 1-8.
 * Runs on the transaction of `withDinerPrincipal` (the NOLOGIN role `shareat_diner`, migrations 0323, 0324 and 0328): it reads the menu catalogue, the live offers, today's sold-out marks, the
 * photo versions and the package view; never a line, a person, a file or the books. Display only: a price here is what the phone shows, C3 prices on the server (rule 8).
 *
 * What a diner is shown (rule 3, 4, 5):
 *  - items that are `diner_orderable`, active, orderable on the STORE channel right now (a closed daypart or a withdrawn price hides the size), routed to a station (the projection drops the rest),
 *    in ERP category order. A package is never shown: it is sold at the till (a phone adds add-ons only, the POS rule). Refill items are shown only to a table sold a package, and only that package's.
 *  - a size marked sold out today (`menu_sold_out`, the store's business day) is kept in the list and flagged `soldOut`; an item with every shown size sold out is `soldOut` and the phone greys it and refuses the add.
 *  - sizes and option groups with their min/max and price changes, exactly as projected.
 * The content hash is over exactly what this returns, so a sold-out mark, an offer, a photo or a package change moves it and the phone re-reads (rule 7).
 */
import { createHash } from 'node:crypto';
import { dinerMenuRepo, menuRepo, soldOutRepo, type Tx } from '@shareat/db';
import { loadStoreMenu } from '../menu/load-store-menu';
import { canonicalJson, type ProjectedItem, type ProjectedOptionGroup, type ProjectedVariant } from '../menu/project';
import { businessDateOf } from '../pos/shared';
import { packageAllows, packageFlavours, type FlavourRef } from '../pos/refill-flavours';
import { checkDinerParticipant } from './join';

export interface DinerMenuOption {
  readonly id: string;
  readonly name: string;
  /** Signed text with two decimals ('0.00' for none). */
  readonly priceDelta: string;
}
export interface DinerMenuOptionGroup {
  readonly id: string;
  readonly name: string;
  readonly mode: 'single' | 'multi';
  readonly min: number;
  readonly max: number;
  readonly values: readonly DinerMenuOption[];
}
export interface DinerMenuVariant {
  readonly id: string;
  readonly label: string | null;
  readonly isDefault: boolean;
  /** Text, two decimals; null for a refill (included in the package). */
  readonly price: string | null;
  readonly soldOut: boolean;
  readonly optionGroups: readonly DinerMenuOptionGroup[];
}
export interface DinerMenuItem {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly categoryId: string;
  readonly kind: 'addon' | 'refill';
  /** A side refill (rice, cheese) keeps a quantity; a meat refill is always one. */
  readonly side: boolean;
  readonly soldOut: boolean;
  /** Milliseconds since the epoch, as text, of the photo's last change; null = no photo (a clean text card). The phone builds the picture's address from the id and this. */
  readonly photoVersion: string | null;
  readonly variants: readonly DinerMenuVariant[];
}
export interface DinerMenu {
  readonly storeId: string;
  readonly storeName: string;
  readonly tableLabel: string;
  /** Hash of everything below; the phone compares it to the hash route's answer. */
  readonly hash: string;
  /** Categories that hold a shown item, in ERP order. */
  readonly categories: readonly { id: string; name: string }[];
  readonly items: readonly DinerMenuItem[];
  /** The Refills section: the table's package's refills. Empty for an a la carte table. */
  readonly refills: readonly DinerMenuItem[];
  /** The ordered package name for this table (e.g. "Unli Samgyup"); null for an a la carte table. */
  readonly packageName: string | null;
}

const hashOf = (body: unknown): string => createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');

function groupsOf(v: ProjectedVariant, allowedFlavours?: readonly FlavourRef[]): DinerMenuOptionGroup[] {
  const out: DinerMenuOptionGroup[] = [];
  for (const g of v.optionGroups as readonly ProjectedOptionGroup[]) {
    const values: DinerMenuOption[] = [];
    for (const val of g.values) {
      if (!val.channels.store.orderable) continue;
      if (allowedFlavours && !packageAllows(allowedFlavours, val)) continue;
      values.push({ id: val.id, name: val.name, priceDelta: val.channels.store.priceDelta });
    }
    if (values.length > 0) out.push({ id: g.id, name: g.name, mode: g.selectionMode, min: Math.min(g.minSelections, values.length), max: Math.min(g.maxSelections, values.length), values });
  }
  return out;
}

/** Pure: the phone's menu from a projection, today's marks, the photo versions and the refill scope. */
function dinerItemsFrom(
  items: readonly ProjectedItem[],
  marks: readonly { menuItemId: string; variantId: string | null }[],
  photos: ReadonlyMap<string, Date>,
  refillFlavours: ReadonlyMap<string, readonly FlavourRef[]>,
  hasPackage: boolean,
): { items: DinerMenuItem[]; refills: DinerMenuItem[] } {
  const out: DinerMenuItem[] = [];
  const refills: DinerMenuItem[] = [];
  for (const i of items) {
    if (!i.dinerOrderable || i.itemType === 'package' || i.stationId === null) continue;
    // T-722f: a table with NO package is an a la carte table: only a la carte items the store sells (T-730: sold_in_package_session = item_type = 'a_la_carte'), never an item switched off for a la carte.
    if (!hasPackage && !(i.itemType === 'a_la_carte' && i.soldALaCarte)) continue;
    const isRefill = i.itemType === 'refill';
    if (isRefill && !refillFlavours.has(i.id)) continue; // a refill is shown only inside the table's own package
    const variants: DinerMenuVariant[] = [];
    for (const v of i.variants) {
      const offer = v.channels.store;
      if (!offer.orderable) continue; // not on the store channel now: closed daypart, withdrawn, no offer
      const soldOut = marks.some((m) => m.menuItemId === i.id && (m.variantId === null || m.variantId === v.id));
      variants.push({ id: v.id, label: v.label, isDefault: v.isDefault, price: isRefill ? null : offer.amount, soldOut, optionGroups: groupsOf(v, isRefill ? refillFlavours.get(i.id) : undefined) });
    }
    if (variants.length === 0) continue;
    const taken = photos.get(i.id);
    const card: DinerMenuItem = {
      id: i.id,
      name: i.name,
      description: i.description,
      categoryId: i.categoryId,
      kind: isRefill ? 'refill' : 'addon',
      side: i.refillIsSide === true,
      soldOut: variants.every((v) => v.soldOut),
      photoVersion: taken ? String(taken.getTime()) : null,
      variants,
    };
    (isRefill ? refills : out).push(card);
  }
  return { items: out, refills };
}

/**
 * The menu of the joined table. `checkDinerParticipant` first: a revoked or stale phone, a closed table, an ended code, or the app switched off all end the call with the join
 * screen's sentence, before any menu is read.
 */
export async function loadDinerMenu(tx: Tx, a: { orgId: string; sessionId: string; participantId: string; version: number }): Promise<DinerMenu> {
  const who = await checkDinerParticipant(tx, a);
  const at = await menuRepo.dbNow(tx);
  const projected = await loadStoreMenu(tx, a.orgId, who.storeId, at, { forDiner: true }); // the one source; showWithdrawnStore stays off: a withdrawn size is not offered to a diner. forDiner = named columns only (migration 0335)
  const businessDate = await businessDateOf(tx, a.orgId, who.storeId, undefined, at);
  const [marks, photos, packageVariantIds] = await Promise.all([
    soldOutRepo.activeMarks(tx, a.orgId, who.storeId, businessDate),
    dinerMenuRepo.photoVersions(tx, a.orgId),
    dinerMenuRepo.packageVariantsOfSession(tx, a.orgId, a.sessionId),
  ]);
  // As POS requestRefill (T-670 S4): a refill's flavours are narrowed by the FIRST held package that lists that meat; a package with no flavour links is no limit.
  const packageVariants = new Map<string, { itemName: string; variant: ProjectedVariant }>();
  for (const i of projected.menu.items) {
    if (i.itemType !== 'package') continue;
    for (const v of i.variants) packageVariants.set(v.id, { itemName: i.name, variant: v });
  }
  const refillFlavours = new Map<string, FlavourRef[]>();
  let packageName: string | null = null;
  for (const id of packageVariantIds) {
    const entry = packageVariants.get(id);
    if (!entry) continue;
    if (packageName === null) {
      const label = entry.variant.label?.trim();
      packageName = label && label !== entry.itemName ? `${entry.itemName} · ${label}` : entry.itemName;
    }
    for (const r of entry.variant.refillItemIds) if (!refillFlavours.has(r)) refillFlavours.set(r, packageFlavours(entry.variant));
  }

  const { items, refills } = dinerItemsFrom(projected.menu.items, marks, photos, refillFlavours, packageVariantIds.length > 0);
  const shown = new Set(items.map((i) => i.categoryId)); // the Refills section is its own, not a category tab
  const categories = projected.menu.categories.filter((c) => shown.has(c.id)).map((c) => ({ id: c.id, name: c.name }));
  const body = { storeId: who.storeId, categories, items, refills, packageName };
  return { ...body, storeName: who.storeName, tableLabel: who.tableLabel, hash: hashOf(body) };
}

/** Just the hash (the 30-second poll). It runs the same read, so it is exactly the hash `loadDinerMenu` would carry. */
export async function loadDinerMenuHash(tx: Tx, a: { orgId: string; sessionId: string; participantId: string; version: number }): Promise<string> {
  return (await loadDinerMenu(tx, a)).hash;
}
