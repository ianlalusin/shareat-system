/**
 * T-401 S2 - the only place SQL is written for the ERP menu and catalog master. docs/tasks/401-erp-menu-catalog-master.md.
 *
 * Plain reads and writes on the ten tables of migration 0196 (`packages/db/schema/menu.ts`). No rule lives here: the domain
 * (`packages/domain/src/menu`) authorizes, validates, audits and decides; the database's triggers refuse what must never
 * happen (back-dating, UPDATE of history, an offer with no depletion rule). Every function takes the caller's transaction
 * first, so the audit row and the write commit or roll back together.
 *
 * "In force at t" is written ONCE, in SQL (K2): `menu_offer_in_force` / `menu_option_offer_in_force`. `offersInForce` and
 * `optionOffersInForce` call those functions; nothing here re-states the rule.
 *
 * Money is `numeric(14,2)` and travels as a string (bible section 6).
 */
import { and, asc, desc, eq, inArray, sql, isNull, isNotNull } from 'drizzle-orm';
import {
  menuCategories,
  menuDepletionRules,
  menuItems,
  menuItemVariants,
  menuOffers,
  menuOptionGroupLinks,
  menuOptionLinkValues,
  menuOptionGroups,
  menuOptionOffers,
  menuOptionValues,
  menuPackageRefills,
  menuItemRequests,
  menuPosV1Links,
  menuUsageSourceSwitches,
} from '../../schema/menu';
import type {
  MenuChannel,
  MenuDepletionMode,
  MenuItemType,
  MenuPricingMode,
  MenuOptionGroupRole,
  MenuRequestStatus,
  MenuSelectionMode,
  MenuStatus,
  MenuUsageSource,
} from '../../schema/menu';
import type { Decimal } from '@shareat/core/money';
import type { Tx } from '../client';

export type MenuCategoryRow = typeof menuCategories.$inferSelect;
export type MenuItemRow = typeof menuItems.$inferSelect;
export type MenuVariantRow = typeof menuItemVariants.$inferSelect;
export type MenuOptionGroupRow = typeof menuOptionGroups.$inferSelect;
export type MenuOptionValueRow = typeof menuOptionValues.$inferSelect;
export type MenuOptionGroupLinkRow = typeof menuOptionGroupLinks.$inferSelect;
export type MenuPackageRefillRow = typeof menuPackageRefills.$inferSelect;
export type MenuDepletionRuleRow = typeof menuDepletionRules.$inferSelect;
export type MenuOfferRow = typeof menuOffers.$inferSelect;
export type MenuOptionOfferRow = typeof menuOptionOffers.$inferSelect;
export type MenuItemRequestRow = typeof menuItemRequests.$inferSelect;
export type MenuPosV1LinkRow = typeof menuPosV1Links.$inferSelect;

/**
 * An instant that survives a JavaScript `Date` round trip. `now()` carries microseconds, a `Date` carries milliseconds, so a
 * "from now" row read back as a `Date` would sit up to 1 ms BEFORE the database's own value and compare as not yet in force.
 * Rounding UP to the millisecond keeps the row at or after `now()` (the back-dating guard accepts it) and makes the stored
 * value exactly representable. Used only when the caller gave no `effectiveFrom`.
 */
const NOW_MS = sql`date_trunc('milliseconds', now() + interval '999 microseconds')`;

/** The database's clock. Rounded UP (`NOW_MS`): a cut-down Date misses a row stamped earlier in the same millisecond. */
export async function dbNow(tx: Tx): Promise<Date> {
  const rows = (await tx.execute(sql`select ${NOW_MS} as t`)) as unknown as { t: string | Date }[];
  return new Date(rows[0]!.t);
}

/**
 * T-672 S3: was this item a SIDE until an edit recorded in the last `seconds`? Read from the audit row of the edit (its `before` still says side), so an item that was never
 * a side, or was flipped long ago, answers no. The kind of an item is a plain column, not versioned by time, so this is how an offline request can be judged by what it was when queued.
 */
export async function wasSideWithin(tx: Tx, orgId: string, itemId: string, seconds: number): Promise<boolean> {
  const rows = (await tx.execute(sql`
    select 1 from audit_log
    where org_id = ${orgId} and entity_id = ${itemId} and action = 'menu_item_edit'
      and recorded_at > now() - make_interval(secs => ${seconds})
      and coalesce(before->>'refillIsSide', before->>'refill_is_side') = 'true'
    limit 1`)) as unknown as unknown[];
  return rows.length > 0;
}

/** Takes the per-id menu advisory lock (the one the database guards take), so a pre-check and the insert it guards cannot race. */
export async function lockKey(tx: Tx, id: string): Promise<void> {
  await tx.execute(sql`select menu_lock_key(${id}::uuid)`);
}

export type HistoryKey =
  | { kind: 'offer'; storeId: string; variantId: string; channel: MenuChannel; daypartId?: string | null }
  | { kind: 'option'; storeId: string; optionValueId: string; channel: MenuChannel }
  | { kind: 'rule'; variantId: string };

/**
 * Would a new row at `at` (omitted = "from now") break the history of its key? `same`: a row already sits at that exact instant;
 * `later`: a row is already scheduled after it (history is monotonic: it would never take effect). Call under `lockKey`.
 *
 * T-510 S1b: the database's monotonic guard is daypart-BLIND (a new row may not be earlier than ANY stored row of the same store,
 * variant and channel), so `later` looks at every daypart. `same` follows the UNIQUE slot key (store, variant, channel, daypart,
 * effective_from): only a row of the SAME daypart (`daypartId` omitted or null = all day) at that exact instant counts, so Lunch and
 * Dinner may start together.
 */
export async function historyClash(tx: Tx, key: HistoryKey, at?: Date): Promise<'same' | 'later' | null> {
  const x = at ? sql`${at.toISOString()}::timestamptz` : NOW_MS;
  const where =
    key.kind === 'offer'
      ? sql`from menu_offers where store_id = ${key.storeId} and variant_id = ${key.variantId} and channel = ${key.channel}`
      : key.kind === 'option'
        ? sql`from menu_option_offers where store_id = ${key.storeId} and option_value_id = ${key.optionValueId} and channel = ${key.channel}`
        : sql`from menu_depletion_rules where variant_id = ${key.variantId}`;
  const sameSlot = key.kind === 'offer' ? sql` and daypart_id is not distinct from ${key.daypartId ?? null}` : sql``;
  const rows = (await tx.execute(
    sql`select count(*) filter (where effective_from = ${x}${sameSlot})::int as same, count(*) filter (where effective_from > ${x})::int as later ${where}`,
  )) as unknown as { same: number; later: number }[];
  const r = rows[0]!;
  return r.same > 0 ? 'same' : r.later > 0 ? 'later' : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------------------------------------------------
export async function getCategory(tx: Tx, orgId: string, id: string): Promise<MenuCategoryRow | undefined> {
  const [row] = await tx.select().from(menuCategories).where(and(eq(menuCategories.id, id), eq(menuCategories.orgId, orgId)));
  return row;
}

export async function findCategoryByName(tx: Tx, orgId: string, name: string): Promise<MenuCategoryRow | undefined> {
  const [row] = await tx
    .select()
    .from(menuCategories)
    .where(and(eq(menuCategories.orgId, orgId), sql`lower(${menuCategories.name}) = lower(${name})`));
  return row;
}

/** Every category of the org, any status (the built-in lookup reads names). */
export async function listCategoriesOfOrg(tx: Tx, orgId: string): Promise<MenuCategoryRow[]> {
  return tx.select().from(menuCategories).where(eq(menuCategories.orgId, orgId));
}

export async function insertCategory(
  tx: Tx,
  input: { orgId: string; name: string; parentId?: string | null; sortOrder?: number; createdBy: string },
): Promise<MenuCategoryRow> {
  const [row] = await tx.insert(menuCategories).values(input).returning();
  return row!;
}

export async function updateCategory(
  tx: Tx,
  id: string,
  patch: { name?: string; parentId?: string | null; sortOrder?: number; status?: MenuStatus },
): Promise<MenuCategoryRow> {
  const [row] = await tx
    .update(menuCategories)
    .set({ ...patch, updatedAt: sql`now()` })
    .where(eq(menuCategories.id, id))
    .returning();
  return row!;
}

// ---------------------------------------------------------------------------------------------------------------------
// Items and variants
// ---------------------------------------------------------------------------------------------------------------------
/** `forUpdate` locks the row, so a check that reads its variants cannot interleave with another edit of the same item. */
export async function getItem(tx: Tx, orgId: string, id: string, forUpdate = false): Promise<MenuItemRow | undefined> {
  const q = tx.select().from(menuItems).where(and(eq(menuItems.id, id), eq(menuItems.orgId, orgId)));
  const [row] = forUpdate ? await q.for('update') : await q;
  return row;
}

export async function findItemByTypeAndName(
  tx: Tx,
  orgId: string,
  itemType: MenuItemType,
  name: string,
): Promise<MenuItemRow | undefined> {
  const [row] = await tx
    .select()
    .from(menuItems)
    .where(and(eq(menuItems.orgId, orgId), eq(menuItems.itemType, itemType), sql`lower(${menuItems.name}) = lower(${name})`));
  return row;
}

export interface InsertItemInput {
  orgId: string;
  categoryId: string;
  name: string;
  description?: string | null;
  itemType: MenuItemType;
  soldALaCarte: boolean;
  soldInPackageSession: boolean;
  dinerOrderable: boolean;
  refillIsSide?: boolean;
  sortOrder?: number;
  createdBy: string;
}

export async function insertItem(tx: Tx, input: InsertItemInput): Promise<MenuItemRow> {
  const [row] = await tx.insert(menuItems).values(input).returning();
  return row!;
}

export interface ItemPatch {
  categoryId?: string;
  name?: string;
  description?: string | null;
  itemType?: MenuItemType;
  soldALaCarte?: boolean;
  soldInPackageSession?: boolean;
  dinerOrderable?: boolean;
  refillIsSide?: boolean;
  sortOrder?: number;
  status?: MenuStatus;
}

export async function updateItem(tx: Tx, id: string, patch: ItemPatch): Promise<MenuItemRow> {
  const [row] = await tx
    .update(menuItems)
    .set({ ...patch, updatedAt: sql`now()` })
    .where(eq(menuItems.id, id))
    .returning();
  return row!;
}

export async function getVariant(tx: Tx, orgId: string, id: string): Promise<MenuVariantRow | undefined> {
  const [row] = await tx.select().from(menuItemVariants).where(and(eq(menuItemVariants.id, id), eq(menuItemVariants.orgId, orgId)));
  return row;
}

export async function variantsOfItem(tx: Tx, orgId: string, menuItemId: string): Promise<MenuVariantRow[]> {
  return tx
    .select()
    .from(menuItemVariants)
    .where(and(eq(menuItemVariants.menuItemId, menuItemId), eq(menuItemVariants.orgId, orgId)))
    .orderBy(desc(menuItemVariants.isDefault), asc(menuItemVariants.sortOrder), asc(sql`lower(coalesce(${menuItemVariants.label}, ''))`), asc(menuItemVariants.id));
}

export async function insertVariant(
  tx: Tx,
  input: { orgId: string; menuItemId: string; label: string | null; isDefault: boolean; sortOrder?: number; createdBy: string },
): Promise<MenuVariantRow> {
  const [row] = await tx.insert(menuItemVariants).values(input).returning();
  return row!;
}

export async function updateVariant(
  tx: Tx,
  id: string,
  patch: { label?: string | null; sortOrder?: number; status?: MenuStatus },
): Promise<MenuVariantRow> {
  const [row] = await tx
    .update(menuItemVariants)
    .set({ ...patch, updatedAt: sql`now()` })
    .where(eq(menuItemVariants.id, id))
    .returning();
  return row!;
}

// ---------------------------------------------------------------------------------------------------------------------
// Option groups, values, links
// ---------------------------------------------------------------------------------------------------------------------
export async function getOptionGroup(tx: Tx, orgId: string, id: string): Promise<MenuOptionGroupRow | undefined> {
  const [row] = await tx.select().from(menuOptionGroups).where(and(eq(menuOptionGroups.id, id), eq(menuOptionGroups.orgId, orgId)));
  return row;
}

export async function insertOptionGroup(
  tx: Tx,
  input: {
    orgId: string;
    name: string;
    selectionMode: MenuSelectionMode;
    minSelections: number;
    maxSelections: number;
    /** T-653: 'flavours' for THE org's one flavour list; omitted = a 'choice' group. */
    role?: MenuOptionGroupRole;
    createdBy: string;
  },
): Promise<MenuOptionGroupRow> {
  const [row] = await tx.insert(menuOptionGroups).values(input).returning();
  return row!;
}

export async function updateOptionGroup(
  tx: Tx,
  id: string,
  patch: { name?: string; selectionMode?: MenuSelectionMode; minSelections?: number; maxSelections?: number; status?: MenuStatus },
): Promise<MenuOptionGroupRow> {
  const [row] = await tx
    .update(menuOptionGroups)
    .set({ ...patch, updatedAt: sql`now()` })
    .where(eq(menuOptionGroups.id, id))
    .returning();
  return row!;
}

export async function getOptionValue(tx: Tx, orgId: string, id: string): Promise<MenuOptionValueRow | undefined> {
  const [row] = await tx.select().from(menuOptionValues).where(and(eq(menuOptionValues.id, id), eq(menuOptionValues.orgId, orgId)));
  return row;
}

export async function insertOptionValue(
  tx: Tx,
  input: { orgId: string; optionGroupId: string; name: string; sortOrder?: number; createdBy: string },
): Promise<MenuOptionValueRow> {
  const [row] = await tx.insert(menuOptionValues).values(input).returning();
  return row!;
}

export async function updateOptionValue(
  tx: Tx,
  id: string,
  patch: { name?: string; sortOrder?: number; status?: MenuStatus },
): Promise<MenuOptionValueRow> {
  const [row] = await tx
    .update(menuOptionValues)
    .set({ ...patch, updatedAt: sql`now()` })
    .where(eq(menuOptionValues.id, id))
    .returning();
  return row!;
}

export async function getLink(tx: Tx, orgId: string, id: string): Promise<MenuOptionGroupLinkRow | undefined> {
  const [row] = await tx
    .select()
    .from(menuOptionGroupLinks)
    .where(and(eq(menuOptionGroupLinks.id, id), eq(menuOptionGroupLinks.orgId, orgId)));
  return row;
}

export async function insertLink(
  tx: Tx,
  input: { orgId: string; optionGroupId: string; menuItemId: string | null; variantId: string | null; sortOrder?: number; createdBy: string },
): Promise<MenuOptionGroupLinkRow> {
  const [row] = await tx.insert(menuOptionGroupLinks).values(input).returning();
  return row!;
}

export async function deleteLink(tx: Tx, id: string): Promise<void> {
  await tx.delete(menuOptionGroupLinks).where(eq(menuOptionGroupLinks.id, id));
}

// ---------------------------------------------------------------------------------------------------------------------
// T-653 - one flavour list; a link allows a subset of it and may override the group's min/max
// ---------------------------------------------------------------------------------------------------------------------
/** THE org's flavour list: its one active group with role 'flavours'. */
export async function getFlavoursGroup(tx: Tx, orgId: string): Promise<MenuOptionGroupRow | undefined> {
  const [row] = await tx
    .select()
    .from(menuOptionGroups)
    .where(and(eq(menuOptionGroups.orgId, orgId), eq(menuOptionGroups.role, 'flavours'), eq(menuOptionGroups.status, 'active')));
  return row;
}

/** Every active-or-retired link of one group onto an item or a variant (the flavour screens' own read). */
export async function linkOfTarget(
  tx: Tx,
  orgId: string,
  groupId: string,
  target: { menuItemId?: string | undefined; variantId?: string | undefined },
): Promise<MenuOptionGroupLinkRow | undefined> {
  const [row] = await tx
    .select()
    .from(menuOptionGroupLinks)
    .where(
      and(
        eq(menuOptionGroupLinks.orgId, orgId),
        eq(menuOptionGroupLinks.optionGroupId, groupId),
        target.menuItemId ? eq(menuOptionGroupLinks.menuItemId, target.menuItemId) : eq(menuOptionGroupLinks.variantId, target.variantId ?? ''),
      ),
    );
  return row;
}

/** The value ids a link is limited to (empty = every active value of its group). */
export async function linkValueIds(tx: Tx, orgId: string, linkId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: menuOptionLinkValues.optionValueId })
    .from(menuOptionLinkValues)
    .where(and(eq(menuOptionLinkValues.orgId, orgId), eq(menuOptionLinkValues.linkId, linkId)));
  return rows.map((r) => r.id).sort();
}

/** Replaces a link's allowed set (delete + insert; the caller's transaction makes it one step). The group id rides on each row: the database refuses a value of another group. */
export async function replaceLinkValues(tx: Tx, orgId: string, link: { id: string; optionGroupId: string }, valueIds: readonly string[]): Promise<void> {
  await tx.delete(menuOptionLinkValues).where(and(eq(menuOptionLinkValues.orgId, orgId), eq(menuOptionLinkValues.linkId, link.id)));
  const unique = [...new Set(valueIds)];
  if (unique.length === 0) return;
  await tx.insert(menuOptionLinkValues).values(unique.map((optionValueId) => ({ orgId, linkId: link.id, optionGroupId: link.optionGroupId, optionValueId })));
}

/** The only two columns of a link that can change. null = use the group's own. */
export async function updateLinkLimits(tx: Tx, id: string, limits: { minSelections: number | null; maxSelections: number | null }): Promise<MenuOptionGroupLinkRow> {
  const [row] = await tx.update(menuOptionGroupLinks).set(limits).where(eq(menuOptionGroupLinks.id, id)).returning();
  return row!;
}

/** Every link of the org to one group (both statuses), for the merge preview. */
export async function linksOfGroup(tx: Tx, orgId: string, groupId: string): Promise<MenuOptionGroupLinkRow[]> {
  return tx
    .select()
    .from(menuOptionGroupLinks)
    .where(and(eq(menuOptionGroupLinks.orgId, orgId), eq(menuOptionGroupLinks.optionGroupId, groupId)))
    .orderBy(menuOptionGroupLinks.id);
}

/** Active-or-retired values of a group, in screen order. */
export async function valuesOfGroup(tx: Tx, orgId: string, groupId: string): Promise<MenuOptionValueRow[]> {
  return tx
    .select()
    .from(menuOptionValues)
    .where(and(eq(menuOptionValues.orgId, orgId), eq(menuOptionValues.optionGroupId, groupId)))
    .orderBy(menuOptionValues.sortOrder, menuOptionValues.id);
}

/** Option groups of the org, with a name match (trimmed, case ignored) and a role filter. */
export async function optionGroupsOfOrg(tx: Tx, orgId: string): Promise<MenuOptionGroupRow[]> {
  return tx.select().from(menuOptionGroups).where(eq(menuOptionGroups.orgId, orgId)).orderBy(menuOptionGroups.name, menuOptionGroups.id);
}

/** These option values with their group's name and role, and whether any store has ever priced them, whatever their status (a sold line keeps the ids of retired options). */
export async function optionValuesWithGroup(tx: Tx, orgId: string, valueIds: readonly string[]): Promise<{ id: string; name: string; groupName: string; role: string; priced: boolean }[]> {
  if (valueIds.length === 0) return [];
  return tx
    .select({ id: menuOptionValues.id, name: menuOptionValues.name, groupName: menuOptionGroups.name, role: menuOptionGroups.role, priced: sql<boolean>`exists (select 1 from ${menuOptionOffers} where ${menuOptionOffers.optionValueId} = ${menuOptionValues.id} and ${menuOptionOffers.orgId} = ${menuOptionValues.orgId} and ${menuOptionOffers.priceDelta} <> 0)` })
    .from(menuOptionValues)
    .innerJoin(menuOptionGroups, and(eq(menuOptionGroups.id, menuOptionValues.optionGroupId), eq(menuOptionGroups.orgId, menuOptionValues.orgId)))
    .where(and(eq(menuOptionValues.orgId, orgId), inArray(menuOptionValues.id, [...valueIds])));
}

// ---------------------------------------------------------------------------------------------------------------------
// Package refills
// ---------------------------------------------------------------------------------------------------------------------
export async function refillItemIdsOfPackage(tx: Tx, orgId: string, packageVariantId: string): Promise<string[]> {
  const rows = await tx
    .select({ refillItemId: menuPackageRefills.refillItemId })
    .from(menuPackageRefills)
    .where(and(eq(menuPackageRefills.packageVariantId, packageVariantId), eq(menuPackageRefills.orgId, orgId)))
    .orderBy(asc(menuPackageRefills.refillItemId));
  return rows.map((r) => r.refillItemId);
}

export async function insertPackageRefills(
  tx: Tx,
  input: { orgId: string; packageVariantId: string; refillItemIds: string[]; createdBy: string },
): Promise<void> {
  if (input.refillItemIds.length === 0) return;
  await tx.insert(menuPackageRefills).values(
    input.refillItemIds.map((refillItemId) => ({
      orgId: input.orgId,
      packageVariantId: input.packageVariantId,
      refillItemId,
      createdBy: input.createdBy,
    })),
  );
}

export async function deletePackageRefills(tx: Tx, packageVariantId: string, refillItemIds: string[]): Promise<void> {
  if (refillItemIds.length === 0) return;
  await tx
    .delete(menuPackageRefills)
    .where(and(eq(menuPackageRefills.packageVariantId, packageVariantId), inArray(menuPackageRefills.refillItemId, refillItemIds)));
}

// ---------------------------------------------------------------------------------------------------------------------
// Depletion rules (history: insert, and delete of a scheduled one only)
// ---------------------------------------------------------------------------------------------------------------------
export interface InsertRuleInput {
  orgId: string;
  variantId: string;
  /** Omitted = "from now" (rounded up to the millisecond, see NOW_MS). */
  effectiveFrom?: Date;
  mode: MenuDepletionMode;
  itemId: string | null;
  recipeId: string | null;
  /** `numeric(14,6)` as text, or null. */
  quantityPerSale: Decimal<'14,6'> | null;
  createdBy: string;
}

export async function insertRule(tx: Tx, input: InsertRuleInput): Promise<MenuDepletionRuleRow> {
  const [row] = await tx
    .insert(menuDepletionRules)
    .values({
      orgId: input.orgId,
      variantId: input.variantId,
      effectiveFrom: input.effectiveFrom ?? NOW_MS,
      mode: input.mode,
      itemId: input.itemId,
      recipeId: input.recipeId,
      quantityPerSale: input.quantityPerSale,
      createdBy: input.createdBy,
    })
    .returning();
  return row!;
}

export async function getRule(tx: Tx, orgId: string, id: string): Promise<MenuDepletionRuleRow | undefined> {
  const [row] = await tx.select().from(menuDepletionRules).where(and(eq(menuDepletionRules.id, id), eq(menuDepletionRules.orgId, orgId)));
  return row;
}

export async function deleteRule(tx: Tx, id: string): Promise<void> {
  await tx.delete(menuDepletionRules).where(eq(menuDepletionRules.id, id));
}

// ---------------------------------------------------------------------------------------------------------------------
// Offers and option offers (history: insert, and delete of a scheduled one only)
// ---------------------------------------------------------------------------------------------------------------------
export interface InsertOfferInput {
  orgId: string;
  storeId: string;
  variantId: string;
  channel: MenuChannel;
  /** T-510: the daypart this offer is tied to (same store); null or omitted = all day. */
  daypartId?: string | null;
  /** Omitted = "from now" (rounded up to the millisecond, see NOW_MS). */
  effectiveFrom?: Date;
  /** `numeric(14,2)` as text; null on a withdrawn row or a refill. */
  amount: Decimal<'14,2'> | null;
  bundleHeads: number | null;
  extraHeadAmount: Decimal<'14,2'> | null;
  withdrawn: boolean;
  /** R15: `fixed` (default) or an online rule; a rule row carries `markupPercent` / `fixedMarkupAmount` and no amount. */
  pricingMode?: MenuPricingMode;
  /** `numeric(8,4)` as text, signed, above -100. */
  markupPercent?: Decimal<'8,4'> | null;
  /** `numeric(14,2)` as text, signed. */
  fixedMarkupAmount?: Decimal<'14,2'> | null;
  createdBy: string;
}

export async function insertOffer(tx: Tx, input: InsertOfferInput): Promise<MenuOfferRow> {
  const [row] = await tx
    .insert(menuOffers)
    .values({
      orgId: input.orgId,
      storeId: input.storeId,
      variantId: input.variantId,
      channel: input.channel,
      daypartId: input.daypartId ?? null,
      effectiveFrom: input.effectiveFrom ?? NOW_MS,
      amount: input.amount,
      bundleHeads: input.bundleHeads,
      extraHeadAmount: input.extraHeadAmount,
      withdrawn: input.withdrawn,
      pricingMode: input.pricingMode,
      markupPercent: input.markupPercent,
      fixedMarkupAmount: input.fixedMarkupAmount,
      createdBy: input.createdBy,
    })
    .returning();
  return row!;
}

export interface OfferStructure {
  /** The exact slot (store, variant, channel, daypart; null = all day) is live: live now, or a non-withdrawn row is scheduled later. */
  slotLive: boolean;
  /** Some dayparted slot of the variant and channel is live (same meaning). */
  daypartedLive: boolean;
  /** Some row of the variant and channel names a daypart, live or not. */
  hasDayparted: boolean;
}

/** T-510 S2: the facts `pair_menu_dayparts` turns on (does this write create, switch or remove a pairing?). Call under `lockKey` of the variant. */
export async function offerStructure(
  tx: Tx,
  key: { storeId: string; variantId: string; channel: MenuChannel; daypartId?: string | null },
): Promise<OfferStructure> {
  const rows = (await tx.execute(sql`
    with s as (
      select o.daypart_id,
             (bool_or(not o.withdrawn and o.effective_from > now())
              or coalesce((select not x.withdrawn from menu_offers x
                            where x.store_id = o.store_id and x.variant_id = o.variant_id and x.channel = o.channel
                              and x.daypart_id is not distinct from o.daypart_id and x.effective_from <= now()
                            order by x.effective_from desc limit 1), false)) as live
        from menu_offers o
       where o.store_id = ${key.storeId}::uuid and o.variant_id = ${key.variantId}::uuid and o.channel = ${key.channel}
       group by o.store_id, o.variant_id, o.channel, o.daypart_id)
    select coalesce(bool_or(live) filter (where daypart_id is not distinct from ${key.daypartId ?? null}::uuid), false) as "slotLive",
           coalesce(bool_or(live) filter (where daypart_id is not null), false) as "daypartedLive",
           coalesce(bool_or(true) filter (where daypart_id is not null), false) as "hasDayparted"
      from s`)) as unknown as OfferStructure[];
  return rows[0]!;
}

export type OfferSlotConflict = 'mixed_all_day_and_daypart' | 'overlapping_dayparts';

/**
 * T-510 S2: would storing a LIVE offer for (store, variant, channel, daypart) at `at` (omitted = "from now") leave a live all-day offer next to a
 * live dayparted one, or two live dayparted offers whose windows overlap? The SAME SQL function the 0233 insert guard calls with the same
 * arguments (`menu_offer_slot_conflict`), so the domain can say it in a sentence before the guard raises. Call under `lockKey`; the guard stays
 * the authority.
 */
export async function offerSlotConflict(
  tx: Tx,
  key: { storeId: string; variantId: string; channel: MenuChannel; daypartId?: string | null },
  at?: Date,
): Promise<OfferSlotConflict | null> {
  const from = at ? sql`${at.toISOString()}::timestamptz` : NOW_MS;
  const rows = (await tx.execute(
    sql`select menu_offer_slot_conflict(${key.storeId}::uuid, ${key.variantId}::uuid, ${key.channel}, true, ${key.daypartId ?? null}::uuid, ${from}, false,
        null::uuid, null::smallint[], null::time, null::time, null::uuid) as c`,
  )) as unknown as { c: OfferSlotConflict | null }[];
  return rows[0]!.c;
}

export interface ChannelState {
  /** A row in force right now is not withdrawn. */
  live: boolean;
  /** A later, not withdrawn row is waiting. */
  scheduled: boolean;
  /** A live or waiting row is priced by menu hour or as a bundle. */
  byHourOrBundle: boolean;
}

/**
 * T-797: one variant's channel at one store, read by the clock at this statement and not the transaction's start, so a writer that waited on
 * the variant's lock sees the price the one before it saved. Call under `lockKey` of the variant.
 */
export async function channelState(tx: Tx, storeId: string, variantId: string, channel: MenuChannel): Promise<ChannelState> {
  const rows = (await tx.execute(sql`
    with t as materialized (select date_trunc('milliseconds', clock_timestamp() + interval '999 microseconds') as at),
    mine as (
      select daypart_id, effective_from, created_at, withdrawn, bundle_heads from menu_offers
       where store_id = ${storeId}::uuid and variant_id = ${variantId}::uuid and channel = ${channel}),
    in_force as (
      select distinct on (m.daypart_id) m.daypart_id, m.withdrawn, m.bundle_heads from mine m, t
       where m.effective_from <= t.at order by m.daypart_id, m.effective_from desc, m.created_at desc),
    waiting as (select m.daypart_id, m.bundle_heads from mine m, t where m.effective_from > t.at and not m.withdrawn),
    sold as (select daypart_id, bundle_heads from in_force where not withdrawn union all select daypart_id, bundle_heads from waiting)
    select exists (select 1 from in_force where not withdrawn) as "live",
           exists (select 1 from waiting) as "scheduled",
           exists (select 1 from sold where daypart_id is not null or bundle_heads is not null) as "byHourOrBundle"`)) as unknown as ChannelState[];
  return rows[0]!;
}

export interface LastLiveOffer {
  variantId: string;
  channel: MenuChannel;
  daypartId: string | null;
  pricingMode: MenuPricingMode;
  amount: string | null;
  bundleHeads: number | null;
}

/** T-797: per variant and channel, the newest row of any menu hour that was ever live at the store (withdrawals and waiting rows skipped). */
export async function lastLiveOffers(tx: Tx, storeId: string, variantIds: readonly string[]): Promise<LastLiveOffer[]> {
  if (variantIds.length === 0) return [];
  return tx
    .selectDistinctOn([menuOffers.variantId, menuOffers.channel], {
      variantId: menuOffers.variantId,
      channel: menuOffers.channel,
      daypartId: menuOffers.daypartId,
      pricingMode: menuOffers.pricingMode,
      amount: menuOffers.amount,
      bundleHeads: menuOffers.bundleHeads,
    })
    .from(menuOffers)
    .where(
      and(
        eq(menuOffers.storeId, storeId),
        inArray(menuOffers.variantId, [...variantIds]),
        eq(menuOffers.withdrawn, false),
        sql`${menuOffers.effectiveFrom} <= date_trunc('milliseconds', clock_timestamp() + interval '999 microseconds')`,
      ),
    )
    .orderBy(menuOffers.variantId, menuOffers.channel, desc(menuOffers.effectiveFrom), desc(menuOffers.createdAt));
}

/** T-794: the prices waiting to take effect at the store (not withdrawals), the soonest first. */
export async function scheduledOffers(tx: Tx, storeId: string, variantIds: readonly string[]) {
  if (variantIds.length === 0) return [];
  return tx
    .select({
      variantId: menuOffers.variantId,
      channel: menuOffers.channel,
      daypartId: menuOffers.daypartId,
      pricingMode: menuOffers.pricingMode,
      amount: menuOffers.amount,
      bundleHeads: menuOffers.bundleHeads,
      markupPercent: menuOffers.markupPercent,
      fixedMarkupAmount: menuOffers.fixedMarkupAmount,
      effectiveFrom: menuOffers.effectiveFrom,
    })
    .from(menuOffers)
    .where(
      and(
        eq(menuOffers.storeId, storeId),
        inArray(menuOffers.variantId, [...variantIds]),
        eq(menuOffers.withdrawn, false),
        sql`${menuOffers.effectiveFrom} > date_trunc('milliseconds', clock_timestamp() + interval '999 microseconds')`,
      ),
    )
    .orderBy(menuOffers.effectiveFrom);
}

/** T-797: the variants that have ever had a price by menu hour at the store. */
export async function variantsPricedByHour(tx: Tx, storeId: string): Promise<Set<string>> {
  const rows = await tx.selectDistinct({ variantId: menuOffers.variantId }).from(menuOffers).where(and(eq(menuOffers.storeId, storeId), isNotNull(menuOffers.daypartId)));
  return new Set(rows.map((r) => r.variantId));
}

export async function getOffer(tx: Tx, orgId: string, id: string): Promise<MenuOfferRow | undefined> {
  const [row] = await tx.select().from(menuOffers).where(and(eq(menuOffers.id, id), eq(menuOffers.orgId, orgId)));
  return row;
}

export async function deleteOffer(tx: Tx, id: string): Promise<void> {
  await tx.delete(menuOffers).where(eq(menuOffers.id, id));
}

export interface InsertOptionOfferInput {
  orgId: string;
  storeId: string;
  optionValueId: string;
  channel: MenuChannel;
  effectiveFrom?: Date;
  /** Signed `numeric(14,2)` as text; null only on a withdrawn row. */
  priceDelta: Decimal<'14,2'> | null;
  withdrawn: boolean;
  createdBy: string;
}

export async function insertOptionOffer(tx: Tx, input: InsertOptionOfferInput): Promise<MenuOptionOfferRow> {
  const [row] = await tx
    .insert(menuOptionOffers)
    .values({
      orgId: input.orgId,
      storeId: input.storeId,
      optionValueId: input.optionValueId,
      channel: input.channel,
      effectiveFrom: input.effectiveFrom ?? NOW_MS,
      priceDelta: input.priceDelta,
      withdrawn: input.withdrawn,
      createdBy: input.createdBy,
    })
    .returning();
  return row!;
}

export async function getOptionOffer(tx: Tx, orgId: string, id: string): Promise<MenuOptionOfferRow | undefined> {
  const [row] = await tx.select().from(menuOptionOffers).where(and(eq(menuOptionOffers.id, id), eq(menuOptionOffers.orgId, orgId)));
  return row;
}

/** T-632: the option-offer rows of one value at one store that start after `at` (scheduled, not yet in force), newest first. */
export async function scheduledOptionOffers(tx: Tx, storeId: string, optionValueId: string, at: Date): Promise<MenuOptionOfferRow[]> {
  return tx
    .select()
    .from(menuOptionOffers)
    .where(and(eq(menuOptionOffers.storeId, storeId), eq(menuOptionOffers.optionValueId, optionValueId), sql`${menuOptionOffers.effectiveFrom} > ${at.toISOString()}::timestamptz`))
    .orderBy(desc(menuOptionOffers.effectiveFrom));
}

export async function deleteOptionOffer(tx: Tx, id: string): Promise<void> {
  await tx.delete(menuOptionOffers).where(eq(menuOptionOffers.id, id));
}

// ---------------------------------------------------------------------------------------------------------------------
// Reads: what is offered, and the history
// ---------------------------------------------------------------------------------------------------------------------
/** A price row as stored, in the shape `resolveOfferPrice` reads. Money is 2-decimal text, the percent 4-decimal text. */
export interface OfferPriceFields {
  readonly withdrawn: boolean;
  readonly pricingMode: MenuPricingMode;
  /** Unit price, per-head price, or bundle price; null on a refill, a withdrawn row, or a rule row. */
  readonly amount: string | null;
  readonly bundleHeads: number | null;
  readonly extraHeadAmount: string | null;
  readonly markupPercent: string | null;
  readonly fixedMarkupAmount: string | null;
}

/**
 * The row in force for one variant and channel, withdrawn rows INCLUDED (`withdrawn` says so). An ONLINE row carries `basis`: the
 * STORE-channel row in force at the SAME `at` (null when the store has none), which a rule is computed from (R15).
 *
 * T-510 S1b: a variant and channel may now have several live rows at once, one per daypart (`daypartId`, null = all day), so these
 * are RAW rows. `basis` is matched on the same daypart only to keep the join from fanning out; it is not "the store price right now".
 * Production code asks the domain (`loadLiveStoreOffers`) which row is live right now; it never reads these raw.
 */
export interface OfferInForce extends OfferPriceFields {
  readonly id: string;
  readonly variantId: string;
  readonly channel: MenuChannel;
  readonly daypartId: string | null;
  readonly effectiveFrom: Date;
  readonly basis: OfferPriceFields | null;
}

export interface OptionOfferInForce {
  readonly id: string;
  readonly optionValueId: string;
  readonly channel: MenuChannel;
  /** Signed 2-decimal text. */
  readonly priceDelta: string;
  readonly effectiveFrom: Date;
}

type Raw = Record<string, unknown>;

const priceFields = (r: Raw, p: string): OfferPriceFields => ({
  withdrawn: Boolean(r[`${p}withdrawn`]),
  pricingMode: r[`${p}pricing_mode`] as MenuPricingMode,
  amount: r[`${p}amount`] == null ? null : String(r[`${p}amount`]),
  bundleHeads: r[`${p}bundle_heads`] == null ? null : Number(r[`${p}bundle_heads`]),
  extraHeadAmount: r[`${p}extra_head_amount`] == null ? null : String(r[`${p}extra_head_amount`]),
  markupPercent: r[`${p}markup_percent`] == null ? null : String(r[`${p}markup_percent`]),
  fixedMarkupAmount: r[`${p}fixed_markup_amount`] == null ? null : String(r[`${p}fixed_markup_amount`]),
});

/**
 * The RAW rows in force at `at` for each variant and channel of a store (via `menu_offer_in_force`): per daypart slot the newest row at or
 * before `at` (several live rows when a variant has dayparts), or one withdrawn row; a variant with no row at all is absent.
 * Production readers use the domain's `loadLiveStoreOffers` instead, which picks the slot whose window is open. An online row comes with its store basis from the same function at the same `at`.
 * Whether a row means "offered", and at what price, is `resolveOfferPrice`'s decision in the domain.
 */
export async function offersInForce(tx: Tx, storeId: string, at: Date): Promise<OfferInForce[]> {
  const when = at.toISOString();
  const rows = (await tx.execute(sql`
    select f.id, f.variant_id, f.channel, f.daypart_id, f.effective_from, f.withdrawn, f.pricing_mode, f.amount::text as amount, f.bundle_heads,
           f.extra_head_amount::text as extra_head_amount, f.markup_percent::text as markup_percent,
           f.fixed_markup_amount::text as fixed_markup_amount,
           b.id as b_id, b.withdrawn as b_withdrawn, b.pricing_mode as b_pricing_mode, b.amount::text as b_amount,
           b.bundle_heads as b_bundle_heads, b.extra_head_amount::text as b_extra_head_amount,
           b.markup_percent::text as b_markup_percent, b.fixed_markup_amount::text as b_fixed_markup_amount
      from (select distinct variant_id, channel from menu_offers where store_id = ${storeId} and effective_from <= ${when}::timestamptz) k
     cross join lateral menu_offer_in_force(${storeId}, k.variant_id, k.channel, ${when}::timestamptz) f
      left join lateral menu_offer_in_force(${storeId}, k.variant_id, 'store', ${when}::timestamptz) b
        on k.channel = 'online' and b.daypart_id is not distinct from f.daypart_id
     order by f.variant_id, f.channel, f.daypart_id nulls first, f.id
  `)) as unknown as Raw[];
  return rows.map((r) => ({
    id: String(r.id),
    variantId: String(r.variant_id),
    channel: r.channel as MenuChannel,
    daypartId: r.daypart_id == null ? null : String(r.daypart_id),
    effectiveFrom: new Date(r.effective_from as string),
    ...priceFields(r, ''),
    basis: r.b_id == null ? null : priceFields(r, 'b_'),
  }));
}

/** Same rule for option-value deltas, per channel: no row in force, or a withdrawn one, means not offered there. */
export async function optionOffersInForce(tx: Tx, storeId: string, at: Date): Promise<OptionOfferInForce[]> {
  const rows = (await tx.execute(sql`
    select f.id, f.option_value_id, f.channel, f.price_delta::text as price_delta, f.effective_from
      from (select distinct option_value_id, channel from menu_option_offers where store_id = ${storeId} and effective_from <= ${at.toISOString()}::timestamptz) k
     cross join lateral menu_option_offer_in_force(${storeId}, k.option_value_id, k.channel, ${at.toISOString()}::timestamptz) f
     where not f.withdrawn
     order by f.option_value_id, f.channel
  `)) as unknown as Raw[];
  return rows.map((r) => ({
    id: String(r.id),
    optionValueId: String(r.option_value_id),
    channel: r.channel as MenuChannel,
    priceDelta: String(r.price_delta),
    effectiveFrom: new Date(r.effective_from as string),
  }));
}

/**
 * T-653: the live (non-withdrawn) option offers in force at `at` for the given values, at EVERY store and channel (via `menu_option_offer_in_force`), so a merge can copy what the
 * old flavour values were offered at onto the one list.
 */
export async function optionOffersInForceOfValues(tx: Tx, orgId: string, valueIds: readonly string[], at: Date): Promise<(OptionOfferInForce & { storeId: string })[]> {
  if (valueIds.length === 0) return [];
  const when = at.toISOString();
  const ids = sql.join(valueIds.map((v) => sql`${v}::uuid`), sql`, `);
  const rows = (await tx.execute(sql`
    select k.store_id, f.id, f.option_value_id, f.channel, f.price_delta::text as price_delta, f.effective_from
      from (select distinct store_id, option_value_id, channel from menu_option_offers
             where org_id = ${orgId} and option_value_id in (${ids}) and effective_from <= ${when}::timestamptz) k
     cross join lateral menu_option_offer_in_force(k.store_id, k.option_value_id, k.channel, ${when}::timestamptz) f
     where not f.withdrawn
     order by k.store_id, f.option_value_id, f.channel
  `)) as unknown as Raw[];
  return rows.map((r) => ({
    storeId: String(r.store_id),
    id: String(r.id),
    optionValueId: String(r.option_value_id),
    channel: r.channel as MenuChannel,
    priceDelta: String(r.price_delta),
    effectiveFrom: new Date(r.effective_from as string),
  }));
}

/** T-626: the option values whose STORE-channel row in force at `at` is a withdrawal (someone switched the option off here), so a load never switches it back on. */
export async function withdrawnOptionValueIds(tx: Tx, storeId: string, at: Date): Promise<Set<string>> {
  const rows = (await tx.execute(sql`
    select f.option_value_id
      from (select distinct option_value_id from menu_option_offers where store_id = ${storeId} and channel = 'store' and effective_from <= ${at.toISOString()}::timestamptz) k
     cross join lateral menu_option_offer_in_force(${storeId}, k.option_value_id, 'store', ${at.toISOString()}::timestamptz) f
     where f.withdrawn
  `)) as unknown as { option_value_id: string }[];
  return new Set(rows.map((r) => r.option_value_id));
}

/** effective_from of every offer and option-offer row of a store later than `at`, both channels (the projection's `upcoming`). */
export async function upcomingOfferDates(tx: Tx, storeId: string, at: Date): Promise<Date[]> {
  const when = at.toISOString();
  const rows = (await tx.execute(sql`
    select effective_from from menu_offers where store_id = ${storeId} and effective_from > ${when}::timestamptz
    union all
    select effective_from from menu_option_offers where store_id = ${storeId} and effective_from > ${when}::timestamptz
  `)) as unknown as { effective_from: string | Date }[];
  return rows.map((r) => new Date(r.effective_from));
}

/** The whole catalog of an org (all statuses; the projection decides what appears). Plain reads for the projection's snapshot. */
export async function catalogOfOrg(tx: Tx, orgId: string) {
  const [categories, items, variants, optionGroups, optionValues, optionGroupLinks, optionLinkValues, packageRefills] = await Promise.all([
    tx.select().from(menuCategories).where(eq(menuCategories.orgId, orgId)),
    tx.select().from(menuItems).where(eq(menuItems.orgId, orgId)),
    tx.select().from(menuItemVariants).where(eq(menuItemVariants.orgId, orgId)),
    tx.select().from(menuOptionGroups).where(eq(menuOptionGroups.orgId, orgId)),
    tx.select().from(menuOptionValues).where(eq(menuOptionValues.orgId, orgId)),
    tx.select().from(menuOptionGroupLinks).where(eq(menuOptionGroupLinks.orgId, orgId)),
    tx.select({ linkId: menuOptionLinkValues.linkId, optionValueId: menuOptionLinkValues.optionValueId }).from(menuOptionLinkValues).where(eq(menuOptionLinkValues.orgId, orgId)),
    tx.select().from(menuPackageRefills).where(eq(menuPackageRefills.orgId, orgId)),
  ]);
  return { categories, items, variants, optionGroups, optionValues, optionGroupLinks, optionLinkValues, packageRefills };
}

/**
 * T-722f - the catalog as the DINER role may read it: the same eight reads as `catalogOfOrg`, naming only the columns migration 0333 grants `shareat_diner` (not who created a row, not
 * when it was edited). The shape is exactly the projection's `MenuSnapshot` input; anything wider than this fails for the diner with 42501, which is the point.
 */
export async function catalogOfOrgForDiner(tx: Tx, orgId: string) {
  const [categories, items, variants, optionGroups, optionValues, optionGroupLinks, optionLinkValues, packageRefills] = await Promise.all([
    tx.select({ id: menuCategories.id, name: menuCategories.name, parentId: menuCategories.parentId, sortOrder: menuCategories.sortOrder, status: menuCategories.status }).from(menuCategories).where(eq(menuCategories.orgId, orgId)),
    tx
      .select({
        id: menuItems.id, categoryId: menuItems.categoryId, name: menuItems.name, description: menuItems.description, itemType: menuItems.itemType, soldALaCarte: menuItems.soldALaCarte,
        soldInPackageSession: menuItems.soldInPackageSession, dinerOrderable: menuItems.dinerOrderable, sortOrder: menuItems.sortOrder, status: menuItems.status, refillIsSide: menuItems.refillIsSide,
      })
      .from(menuItems)
      .where(eq(menuItems.orgId, orgId)),
    tx.select({ id: menuItemVariants.id, menuItemId: menuItemVariants.menuItemId, label: menuItemVariants.label, isDefault: menuItemVariants.isDefault, sortOrder: menuItemVariants.sortOrder, status: menuItemVariants.status }).from(menuItemVariants).where(eq(menuItemVariants.orgId, orgId)),
    tx
      .select({ id: menuOptionGroups.id, name: menuOptionGroups.name, selectionMode: menuOptionGroups.selectionMode, minSelections: menuOptionGroups.minSelections, maxSelections: menuOptionGroups.maxSelections, status: menuOptionGroups.status })
      .from(menuOptionGroups)
      .where(eq(menuOptionGroups.orgId, orgId)),
    tx.select({ id: menuOptionValues.id, optionGroupId: menuOptionValues.optionGroupId, name: menuOptionValues.name, sortOrder: menuOptionValues.sortOrder, status: menuOptionValues.status }).from(menuOptionValues).where(eq(menuOptionValues.orgId, orgId)),
    tx
      .select({
        id: menuOptionGroupLinks.id, optionGroupId: menuOptionGroupLinks.optionGroupId, menuItemId: menuOptionGroupLinks.menuItemId, variantId: menuOptionGroupLinks.variantId,
        sortOrder: menuOptionGroupLinks.sortOrder, status: menuOptionGroupLinks.status, minSelections: menuOptionGroupLinks.minSelections, maxSelections: menuOptionGroupLinks.maxSelections,
      })
      .from(menuOptionGroupLinks)
      .where(eq(menuOptionGroupLinks.orgId, orgId)),
    tx.select({ linkId: menuOptionLinkValues.linkId, optionValueId: menuOptionLinkValues.optionValueId }).from(menuOptionLinkValues).where(eq(menuOptionLinkValues.orgId, orgId)),
    tx.select({ packageVariantId: menuPackageRefills.packageVariantId, refillItemId: menuPackageRefills.refillItemId, status: menuPackageRefills.status }).from(menuPackageRefills).where(eq(menuPackageRefills.orgId, orgId)),
  ]);
  return { categories, items, variants, optionGroups, optionValues, optionGroupLinks, optionLinkValues, packageRefills };
}

/**
 * T-632: the newest STORE-channel fixed price this store ever had per variant and daypart (withdrawn rows skipped), so a switched-off item can be
 * offered again at the price it last had. A suggestion only; nothing here says the price is live.
 */
export async function lastStorePrices(tx: Tx, storeId: string, at: Date): Promise<{ variantId: string; daypartId: string | null; amount: string; bundleHeads: number | null; extraHeadAmount: string | null }[]> {
  const rows = await tx
    .select()
    .from(menuOffers)
    .where(and(eq(menuOffers.storeId, storeId), eq(menuOffers.channel, 'store'), eq(menuOffers.withdrawn, false), eq(menuOffers.pricingMode, 'fixed'), sql`${menuOffers.amount} is not null`, sql`${menuOffers.effectiveFrom} <= ${at.toISOString()}::timestamptz`))
    .orderBy(desc(menuOffers.effectiveFrom), desc(menuOffers.createdAt));
  const seen = new Set<string>();
  const out: { variantId: string; daypartId: string | null; amount: string; bundleHeads: number | null; extraHeadAmount: string | null }[] = [];
  for (const r of rows) {
    const k = `${r.variantId}|${r.daypartId ?? ''}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ variantId: r.variantId, daypartId: r.daypartId, amount: String(r.amount), bundleHeads: r.bundleHeads, extraHeadAmount: r.extraHeadAmount == null ? null : String(r.extraHeadAmount) });
  }
  return out;
}

/** Every offer row for one variant at one store (both channels, withdrawals and scheduled changes included), newest first. */
export async function offerHistory(tx: Tx, storeId: string, variantId: string): Promise<MenuOfferRow[]> {
  return tx
    .select()
    .from(menuOffers)
    .where(and(eq(menuOffers.storeId, storeId), eq(menuOffers.variantId, variantId)))
    .orderBy(desc(menuOffers.effectiveFrom), asc(menuOffers.channel));
}

// ---------------------------------------------------------------------------------------------------------------------
// Item requests (R14): a manager asks for an item; a super admin resolves it once
// ---------------------------------------------------------------------------------------------------------------------
export async function getRequest(tx: Tx, orgId: string, id: string, forUpdate = false): Promise<MenuItemRequestRow | undefined> {
  const q = tx.select().from(menuItemRequests).where(and(eq(menuItemRequests.id, id), eq(menuItemRequests.orgId, orgId)));
  const [row] = forUpdate ? await q.for('update') : await q;
  return row;
}

export async function insertRequest(
  tx: Tx,
  input: { orgId: string; storeId: string; requestedBy: string; name: string; itemType: MenuItemType; categoryId: string | null; note: string | null },
): Promise<MenuItemRequestRow> {
  const [row] = await tx
    .insert(menuItemRequests)
    .values({ ...input, createdBy: input.requestedBy })
    .returning();
  return row!;
}

/** The one status move a request makes (open -> approved | duplicate | rejected | withdrawn); the trigger refuses a second. */
export async function resolveRequest(
  tx: Tx,
  id: string,
  patch: { status: Exclude<MenuRequestStatus, 'open'>; resolvedBy: string; resolvedItemId?: string | null; resolutionNote?: string | null },
): Promise<MenuItemRequestRow> {
  const [row] = await tx
    .update(menuItemRequests)
    .set({
      status: patch.status,
      resolvedBy: patch.resolvedBy,
      resolvedItemId: patch.resolvedItemId ?? null,
      resolutionNote: patch.resolutionNote ?? null,
      resolvedAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(eq(menuItemRequests.id, id))
    .returning();
  return row!;
}

export interface SimilarMenuItem {
  readonly id: string;
  readonly name: string;
  readonly itemType: MenuItemType;
  /** 1 for a normalised exact-name match, else the pg_trgm similarity (at least 0.4). */
  readonly similarity: number;
}

/**
 * The duplicate check (R14c), deterministic: a normalised exact name (case and whitespace) first, then `pg_trgm` similarity at
 * or above 0.4. Active and retired items both count (a retired one is still the thing being asked for). Best match first.
 */
export function similarMenuItemsSql(orgId: string, name: string, limit = 5) {
  return sql`
    select id, name, item_type,
           case when regexp_replace(lower(trim(name)), '[[:space:]]+', ' ', 'g') = regexp_replace(lower(trim(${name}::text)), '[[:space:]]+', ' ', 'g')
                then 1.0 else similarity(lower(name), lower(${name}::text)) end as score
      from menu_items
     where org_id = ${orgId}
       -- T-737: the % operator (menu_items_name_trgm_idx, default threshold 0.3) is the index-served test; 0.4 is then an exact recheck of those rows.
       -- A name that equals another after trim/case/space folding has the same trigrams, so it scores 1.0 and is found here too
       -- (shortcut: a name with no letter or digit has no trigrams and is not matched; upgrade if such names are ever allowed).
       and lower(name) % lower(${name}::text)
       and similarity(lower(name), lower(${name}::text)) >= 0.4
     order by score desc, name
     limit ${limit}
  `;
}

export async function similarMenuItems(tx: Tx, orgId: string, name: string, limit = 5): Promise<SimilarMenuItem[]> {
  const rows = (await tx.execute(similarMenuItemsSql(orgId, name, limit))) as unknown as Raw[];
  return rows.map((r) => ({ id: String(r.id), name: String(r.name), itemType: r.item_type as MenuItemType, similarity: Number(r.score) }));
}

export interface SimilarOpenRequest {
  readonly id: string;
  readonly name: string;
  readonly itemType: MenuItemType;
}

/**
 * Open (not yet decided) item requests whose name looks like `name`: the same normalised-exact-or-trigram test as
 * `similarMenuItems`, so a second manager does not file what a first already asked for.
 */
export async function similarOpenRequests(tx: Tx, orgId: string, name: string, limit = 5): Promise<SimilarOpenRequest[]> {
  const rows = (await tx.execute(sql`
    select id, name, item_type,
           case when regexp_replace(lower(trim(name)), '[[:space:]]+', ' ', 'g') = regexp_replace(lower(trim(${name}::text)), '[[:space:]]+', ' ', 'g')
                then 1.0 else similarity(lower(name), lower(${name}::text)) end as score
      from menu_item_requests
     where org_id = ${orgId} and status = 'open'
       and (regexp_replace(lower(trim(name)), '[[:space:]]+', ' ', 'g') = regexp_replace(lower(trim(${name}::text)), '[[:space:]]+', ' ', 'g')
            or similarity(lower(name), lower(${name}::text)) >= 0.4)
     order by score desc, name
     limit ${limit}
  `)) as unknown as Raw[];
  return rows.map((r) => ({ id: String(r.id), name: String(r.name), itemType: r.item_type as MenuItemType }));
}

// ---------------------------------------------------------------------------------------------------------------------
// S5 (Q3): the v1 POS links (read only since T-685: no new link, no usage-source switch) and the rule in force at "plan time"
// ---------------------------------------------------------------------------------------------------------------------
export async function listActiveLinks(tx: Tx, storeId: string): Promise<MenuPosV1LinkRow[]> {
  return tx
    .select()
    .from(menuPosV1Links)
    .where(and(eq(menuPosV1Links.storeId, storeId), eq(menuPosV1Links.status, 'active')))
    .orderBy(asc(menuPosV1Links.posItemKey), asc(menuPosV1Links.id));
}

export interface RuleInForce {
  variantId: string;
  mode: MenuDepletionMode;
  itemId: string | null;
  recipeId: string | null;
  quantityPerSale: string | null;
}

/** For each variant, the newest rule at or before `asOf` (default: the database's now()): the same "current at plan time" meaning a v1 map has. */
export async function rulesInForce(tx: Tx, orgId: string, variantIds: readonly string[], asOf?: Date): Promise<Map<string, RuleInForce>> {
  const out = new Map<string, RuleInForce>();
  if (variantIds.length === 0) return out;
  const rows = await tx
    .select({
      variantId: menuDepletionRules.variantId,
      mode: menuDepletionRules.mode,
      itemId: menuDepletionRules.itemId,
      recipeId: menuDepletionRules.recipeId,
      quantityPerSale: menuDepletionRules.quantityPerSale,
    })
    .from(menuDepletionRules)
    .where(and(eq(menuDepletionRules.orgId, orgId), inArray(menuDepletionRules.variantId, [...variantIds]), (asOf ? sql`${menuDepletionRules.effectiveFrom} <= ${asOf.toISOString()}::timestamptz` : sql`${menuDepletionRules.effectiveFrom} <= now()`)))
    .orderBy(desc(menuDepletionRules.effectiveFrom), desc(menuDepletionRules.createdAt), desc(menuDepletionRules.id));
  for (const r of rows) if (!out.has(r.variantId)) out.set(r.variantId, r);
  return out;
}

/**
 * T-648: active variants of active package and refill items whose rule in force now is missing or is not `no_stock`.
 * One definition, read by both the /menu count and `setNoStockForPackagesAndRefills`.
 */
export async function packageRefillVariantsNeedingNoStock(tx: Tx, orgId: string): Promise<{ variantId: string; itemName: string }[]> {
  const rows = await tx
    .select({ variantId: menuItemVariants.id, itemName: menuItems.name })
    .from(menuItemVariants)
    .innerJoin(menuItems, eq(menuItems.id, menuItemVariants.menuItemId))
    .where(and(eq(menuItemVariants.orgId, orgId), eq(menuItemVariants.status, 'active'), eq(menuItems.status, 'active'), inArray(menuItems.itemType, ['package', 'refill'])))
    .orderBy(asc(menuItems.name), asc(menuItemVariants.id));
  const inForce = await rulesInForce(tx, orgId, rows.map((r) => r.variantId));
  return rows.filter((r) => inForce.get(r.variantId)?.mode !== 'no_stock');
}

/** Of these variants, the ones on an à la carte item (a package or refill line lowers no stock, bible row 514). */
export async function aLaCarteVariantIds(tx: Tx, orgId: string, variantIds: readonly string[]): Promise<string[]> {
  if (variantIds.length === 0) return [];
  const rows = await tx
    .select({ id: menuItemVariants.id })
    .from(menuItemVariants)
    .innerJoin(menuItems, eq(menuItems.id, menuItemVariants.menuItemId))
    .where(and(eq(menuItemVariants.orgId, orgId), inArray(menuItemVariants.id, [...variantIds]), eq(menuItems.itemType, 'a_la_carte')));
  return rows.map((r) => r.id);
}

/** The database's wall clock right now (not the transaction's start), rounded up to the millisecond: the instant a usage plan is built "as of". */
export async function clockNow(tx: Tx): Promise<Date> {
  const rows = (await tx.execute(sql`select date_trunc('milliseconds', clock_timestamp() + interval '999 microseconds') as t`)) as unknown as { t: string | Date }[];
  return new Date(rows[0]!.t);
}

// ---------------------------------------------------------------------------------------------------------------------
// T-651: order. One list = the categories of an org, the items of a category, the variants of an item or the values of an option group.
// ---------------------------------------------------------------------------------------------------------------------
export type OrderList =
  | { kind: 'categories'; orgId: string }
  | { kind: 'items'; orgId: string; categoryId: string }
  | { kind: 'variants'; orgId: string; menuItemId: string }
  | { kind: 'optionValues'; orgId: string; optionGroupId: string };

/** The table and filter of a list. `lower(name)` ties go to the id, the same rule as `compareMenuOrder`. */
function orderTarget(list: OrderList) {
  switch (list.kind) {
    case 'categories':
      return { t: menuCategories, scope: eq(menuCategories.orgId, list.orgId), name: sql`lower(${menuCategories.name})`, label: sql<string>`${menuCategories.name}`, isDefault: sql<boolean>`false`, first: undefined };
    case 'items':
      return {
        t: menuItems,
        scope: and(eq(menuItems.orgId, list.orgId), eq(menuItems.categoryId, list.categoryId)),
        name: sql`lower(${menuItems.name})`,
        label: sql<string>`${menuItems.name}`,
        isDefault: sql<boolean>`false`,
        first: undefined,
      };
    case 'variants':
      return {
        t: menuItemVariants,
        scope: and(eq(menuItemVariants.orgId, list.orgId), eq(menuItemVariants.menuItemId, list.menuItemId)),
        name: sql`lower(coalesce(${menuItemVariants.label}, ''))`,
        label: sql<string>`coalesce(${menuItemVariants.label}, '')`,
        isDefault: sql<boolean>`${menuItemVariants.isDefault}`,
        first: desc(menuItemVariants.isDefault), // the default size is always first
      };
    case 'optionValues':
      return {
        t: menuOptionValues,
        scope: and(eq(menuOptionValues.orgId, list.orgId), eq(menuOptionValues.optionGroupId, list.optionGroupId)),
        name: sql`lower(${menuOptionValues.name})`,
        label: sql<string>`${menuOptionValues.name}`,
        isDefault: sql<boolean>`false`,
        first: undefined,
      };
  }
}

export interface OrderRow {
  id: string;
  sortOrder: number;
  /** The name shown for the row (a variant's label; '' for the unlabelled default). */
  label: string;
  isDefault: boolean;
}

/** The ACTIVE rows of a list in the arranged order. `lock` (the writer) takes `for update`, so two people saving one list take turns. */
export async function orderedRows(tx: Tx, list: OrderList, lock = false): Promise<OrderRow[]> {
  const { t, scope, name, label, isDefault, first } = orderTarget(list);
  const q = tx
    .select({ id: t.id, sortOrder: t.sortOrder, label, isDefault })
    .from(t)
    .where(and(scope, eq(t.status, 'active')))
    .orderBy(...(first ? [first] : []), asc(t.sortOrder), asc(name), asc(t.id));
  return lock ? q.for('update') : q;
}

/** Sets `sort_order` to `step`, `2 * step`, ... in the given order, for the rows that differ. Returns how many rows changed. */
export async function setSortOrders(tx: Tx, list: OrderList, ids: readonly string[], step: number): Promise<number> {
  const { t } = orderTarget(list);
  const current = new Map((await tx.select({ id: t.id, sortOrder: t.sortOrder }).from(t).where(inArray(t.id, [...ids]))).map((r) => [r.id, r.sortOrder]));
  let changed = 0;
  for (const [i, id] of ids.entries()) {
    const want = (i + 1) * step;
    if (current.get(id) === want) continue;
    // One literal `.update(<table>)` per kind (not a union-typed `t`), so the T-371 write guard can name every target.
    switch (list.kind) {
      case 'categories':
        await tx.update(menuCategories).set({ sortOrder: want, updatedAt: sql`now()` }).where(eq(menuCategories.id, id));
        break;
      case 'items':
        await tx.update(menuItems).set({ sortOrder: want, updatedAt: sql`now()` }).where(eq(menuItems.id, id));
        break;
      case 'variants':
        await tx.update(menuItemVariants).set({ sortOrder: want, updatedAt: sql`now()` }).where(eq(menuItemVariants.id, id));
        break;
      case 'optionValues':
        await tx.update(menuOptionValues).set({ sortOrder: want, updatedAt: sql`now()` }).where(eq(menuOptionValues.id, id));
        break;
    }
    changed++;
  }
  return changed;
}

/** Where a new row lands: past the end of its list (largest sort order of ANY status, plus `step`), never at the top. */
export async function nextSortOrder(tx: Tx, list: OrderList, step: number): Promise<number> {
  const { t, scope } = orderTarget(list);
  const [row] = await tx.select({ m: sql<number>`coalesce(max(${t.sortOrder}), 0)::int` }).from(t).where(scope);
  return (row?.m ?? 0) + step;
}

// ---------------------------------------------------------------------------------------------------------------------
// T-696: the a la carte tick reaches the menu through the stock item a variant depletes
// ---------------------------------------------------------------------------------------------------------------------
export interface VariantUsingStockItem {
  variantId: string;
  menuItemId: string;
  menuItemName: string;
  /** `direct` = the variant IS this stock item; `recipe` = it only uses it as an ingredient of its recipe. */
  how: 'direct' | 'recipe';
}

/**
 * ACTIVE variants of ACTIVE menu items whose depletion rule IN FORCE now (the newest at or before now(), the same meaning as `rulesInForce`)
 * points at `itemId`: directly, or through a recipe whose lines contain it. Retired items and variants are not "on the menu" and are left out.
 */
export async function variantsUsingStockItem(tx: Tx, orgId: string, itemId: string): Promise<VariantUsingStockItem[]> {
  const rows = (await tx.execute(sql`
    with r as (
      select distinct on (d.variant_id) d.variant_id, d.mode, d.item_id, d.recipe_id
      from menu_depletion_rules d
      where d.org_id = ${orgId} and d.effective_from <= now()
      order by d.variant_id, d.effective_from desc, d.created_at desc, d.id desc
    )
    select v.id::text as variant_id, mi.id::text as menu_item_id, mi.name as menu_item_name, r.mode as mode
    from r
    join menu_item_variants v on v.id = r.variant_id and v.org_id = ${orgId} and v.status = 'active'
    join menu_items mi on mi.id = v.menu_item_id and mi.org_id = ${orgId} and mi.status = 'active'
    where (r.mode = 'direct' and r.item_id = ${itemId})
       or (r.mode = 'recipe' and exists (
            select 1 from production_recipe_lines l where l.recipe_id = r.recipe_id and l.item_id = ${itemId}))
    order by mi.name, v.id
  `)) as unknown as { variant_id: string; menu_item_id: string; menu_item_name: string; mode: string }[];
  return rows.map((r) => ({ variantId: r.variant_id, menuItemId: r.menu_item_id, menuItemName: r.menu_item_name, how: r.mode === 'direct' ? 'direct' : 'recipe' }));
}

export interface RetailItemWithoutMenuRow {
  id: string;
  name: string;
  code: string | null;
  baseUnit: string;
}

/**
 * Active, non-service stock items sold a la carte AT THIS STORE (store override over the org default) that no active variant depletes directly
 * (org-wide: a menu row for the item exists somewhere, so this is not "not on the menu yet"). The Menu loader shows them as "Not on the menu yet".
 */
export async function retailItemsWithoutDirectVariant(tx: Tx, orgId: string, storeId: string): Promise<RetailItemWithoutMenuRow[]> {
  const rows = (await tx.execute(sql`
    select i.id::text as id, i.name as name, i.code as code, i.base_unit as base_unit
    from items i
    left join store_item_sellability o on o.item_id = i.id and o.store_id = ${storeId} and o.org_id = ${orgId}
    where i.org_id = ${orgId} and i.status = 'active' and i.kind <> 'service'
      and coalesce(o.sellable_retail, i.sellable_retail)
      and not exists (
        select 1
        from (
          select distinct on (d.variant_id) d.variant_id, d.mode, d.item_id
          from menu_depletion_rules d
          where d.org_id = ${orgId} and d.effective_from <= now()
          order by d.variant_id, d.effective_from desc, d.created_at desc, d.id desc
        ) r
        join menu_item_variants v on v.id = r.variant_id and v.status = 'active'
        join menu_items mi on mi.id = v.menu_item_id and mi.status = 'active'
        where r.mode = 'direct' and r.item_id = i.id)
    order by i.name, i.id
  `)) as unknown as { id: string; name: string; code: string | null; base_unit: string }[];
  return rows.map((r) => ({ id: r.id, name: r.name, code: r.code, baseUnit: r.base_unit }));
}
