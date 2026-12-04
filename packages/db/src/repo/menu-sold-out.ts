/**
 * "Sold out today": the per-store, per-business-day marks. T-654 S2 (docs/tasks/654-social-inbox-and-sold-out.md, migration 0297).
 *
 * SQL only, every read and write filtered by `org_id` (RLS backstops it). The domain (`packages/domain/src/pos/sold-out.ts`) owns the rules, the capability, the business date, the sentences
 * and the audit rows. Nothing here authorizes.
 */
import { and, asc, desc, eq, isNull, lte, ne, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { menuDepletionRules, menuItemVariants, menuItems, menuOffers } from '../../schema/menu';
import { posStores } from '../../schema/pos-v2';
import { menuSoldOut } from '../../schema/menu-sold-out';
import { stores } from '../../schema/stores';

export interface SoldOutMark {
  id: string;
  storeId: string;
  menuItemId: string;
  /** NULL = the whole item. */
  variantId: string | null;
  businessDate: string;
}

export interface SoldOutView extends SoldOutMark {
  itemName: string;
  variantLabel: string | null;
  storeName: string;
  setAt: Date;
}

/**
 * The ACTIVE marks of one store on one business day (the keys the order check and the tablet need). With `at`, only the marks already set by that instant: an offline sale made at
 * 19:00 and replayed at 21:00 is judged by what was marked at 19:00, not by a mark made at 20:00.
 */
export async function activeMarks(tx: Tx, orgId: string, storeId: string, businessDate: string, at?: Date): Promise<SoldOutMark[]> {
  return tx
    .select({ id: menuSoldOut.id, storeId: menuSoldOut.storeId, menuItemId: menuSoldOut.menuItemId, variantId: menuSoldOut.variantId, businessDate: menuSoldOut.businessDate })
    .from(menuSoldOut)
    .where(and(eq(menuSoldOut.orgId, orgId), eq(menuSoldOut.storeId, storeId), eq(menuSoldOut.businessDate, businessDate), isNull(menuSoldOut.clearedAt), ...(at ? [lte(menuSoldOut.setAt, at)] : [])));
}

/** The same, with the names for a screen. */
export async function activeViews(tx: Tx, orgId: string, storeId: string, businessDate: string): Promise<SoldOutView[]> {
  return tx
    .select({
      id: menuSoldOut.id,
      storeId: menuSoldOut.storeId,
      menuItemId: menuSoldOut.menuItemId,
      variantId: menuSoldOut.variantId,
      businessDate: menuSoldOut.businessDate,
      itemName: menuItems.name,
      variantLabel: menuItemVariants.label,
      storeName: stores.name,
      setAt: menuSoldOut.setAt,
    })
    .from(menuSoldOut)
    .innerJoin(menuItems, eq(menuItems.id, menuSoldOut.menuItemId))
    .innerJoin(stores, eq(stores.id, menuSoldOut.storeId))
    .leftJoin(menuItemVariants, eq(menuItemVariants.id, menuSoldOut.variantId))
    .where(and(eq(menuSoldOut.orgId, orgId), eq(menuSoldOut.storeId, storeId), eq(menuSoldOut.businessDate, businessDate), isNull(menuSoldOut.clearedAt)))
    .orderBy(asc(menuItems.name), asc(menuSoldOut.setAt));
}

export async function findActive(tx: Tx, orgId: string, storeId: string, menuItemId: string, variantId: string | null, businessDate: string): Promise<(SoldOutMark & { reason: string }) | null> {
  const [row] = await tx
    .select({ id: menuSoldOut.id, reason: menuSoldOut.reason, storeId: menuSoldOut.storeId, menuItemId: menuSoldOut.menuItemId, variantId: menuSoldOut.variantId, businessDate: menuSoldOut.businessDate })
    .from(menuSoldOut)
    .where(
      and(
        eq(menuSoldOut.orgId, orgId),
        eq(menuSoldOut.storeId, storeId),
        eq(menuSoldOut.menuItemId, menuItemId),
        variantId === null ? isNull(menuSoldOut.variantId) : eq(menuSoldOut.variantId, variantId),
        eq(menuSoldOut.businessDate, businessDate),
        isNull(menuSoldOut.clearedAt),
      ),
    );
  return row ?? null;
}

/**
 * Inserts the mark, or answers null when an ACTIVE mark of the same store, item, size and day already exists (two tablets pressing at once): the partial unique index
 * `menu_sold_out_active_unique` decides it, with ON CONFLICT DO NOTHING, so the loser is a plain "already marked" and not a database error.
 */
export async function insertMark(tx: Tx, input: { orgId: string; storeId: string; menuItemId: string; variantId: string | null; businessDate: string; setByPersonId: string; reason?: 'manual' | 'auto_stock' }): Promise<{ id: string } | null> {
  const rows = await tx.execute(sql`
    insert into menu_sold_out (org_id, store_id, menu_item_id, variant_id, business_date, set_by_person_id, reason)
    values (${input.orgId}, ${input.storeId}, ${input.menuItemId}, ${input.variantId}, ${input.businessDate}, ${input.setByPersonId}, ${input.reason ?? 'manual'})
    on conflict (store_id, menu_item_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), business_date) where cleared_at is null do nothing
    returning id`);
  const row = rows[0] as { id: string } | undefined;
  return row ? { id: row.id } : null;
}

export async function clearMark(tx: Tx, orgId: string, id: string, personId: string): Promise<boolean> {
  const rows = await tx
    .update(menuSoldOut)
    .set({ clearedByPersonId: personId, clearedAt: sql`now()` })
    .where(and(eq(menuSoldOut.orgId, orgId), eq(menuSoldOut.id, id), isNull(menuSoldOut.clearedAt)))
    .returning({ id: menuSoldOut.id });
  return rows.length > 0;
}

/** The menu item (of this org) a mark would name, with its type and name. */
export async function itemOf(tx: Tx, orgId: string, menuItemId: string): Promise<{ id: string; name: string; itemType: string } | null> {
  const [row] = await tx
    .select({ id: menuItems.id, name: menuItems.name, itemType: menuItems.itemType })
    .from(menuItems)
    .where(and(eq(menuItems.orgId, orgId), eq(menuItems.id, menuItemId)));
  return row ?? null;
}

/** The size (variant) of this org: its item and label. */
export async function variantOf(tx: Tx, orgId: string, variantId: string): Promise<{ id: string; menuItemId: string; label: string | null } | null> {
  const [row] = await tx
    .select({ id: menuItemVariants.id, menuItemId: menuItemVariants.menuItemId, label: menuItemVariants.label })
    .from(menuItemVariants)
    .where(and(eq(menuItemVariants.orgId, orgId), eq(menuItemVariants.id, variantId)));
  return row ?? null;
}

// ---------------------------------------------------------------------------------------------------------------------
// T-673 S2: sold out by itself at zero stock (migration 0309, `reason`)
// ---------------------------------------------------------------------------------------------------------------------

export interface AutoSoldOutCandidate {
  variantId: string;
  menuItemId: string;
  itemName: string;
  variantLabel: string | null;
}

/**
 * Every active size of an active à-la-carte item that this store offers (any offer row at the store). Whether it depletes anything is the rule in force
 * (`rulesInForce`), read by the caller. Add-ons are à-la-carte items too (`item_type`), so one query covers both.
 */
export async function autoSoldOutCandidates(tx: Tx, orgId: string, storeId: string, onlyUsingItemIds?: readonly string[]): Promise<AutoSoldOutCandidate[]> {
  // T-673 S2 fix: a stock-out of some items only needs the sizes whose rule names one of them (direct item, or an ingredient of its recipe), never the whole store menu.
  if (onlyUsingItemIds && onlyUsingItemIds.length === 0) return [];
  const ids = onlyUsingItemIds ? sql.join(onlyUsingItemIds.map((i) => sql`${i}::uuid`), sql`, `) : null;
  return tx
    .select({ variantId: menuItemVariants.id, menuItemId: menuItems.id, itemName: menuItems.name, variantLabel: menuItemVariants.label })
    .from(menuItemVariants)
    .innerJoin(menuItems, eq(menuItems.id, menuItemVariants.menuItemId))
    .where(
      and(
        eq(menuItemVariants.orgId, orgId),
        eq(menuItemVariants.status, 'active'),
        eq(menuItems.status, 'active'),
        eq(menuItems.itemType, 'a_la_carte'),
        sql`exists (select 1 from ${menuOffers} o where o.variant_id = ${menuItemVariants.id} and o.store_id = ${storeId})`,
        sql`exists (select 1 from ${menuDepletionRules} r where r.variant_id = ${menuItemVariants.id} and r.mode in ('direct','recipe'))`,
        ids
          ? sql`exists (select 1 from ${menuDepletionRules} r where r.variant_id = ${menuItemVariants.id} and ((r.mode = 'direct' and r.item_id in (${ids})) or (r.mode = 'recipe' and exists (select 1 from production_recipe_lines l where l.recipe_id = r.recipe_id and l.item_id in (${ids})))))`
          : undefined,
      ),
    )
    .orderBy(asc(menuItems.name), asc(menuItemVariants.id));
}

/** The stores of the org whose new POS is live (the day-start sweep's list; each is then gated by `lowersStockAtEachSale`). */
export async function liveStoreIds(tx: Tx, orgId: string): Promise<string[]> {
  const rows = await tx.select({ storeId: posStores.storeId }).from(posStores).where(and(eq(posStores.orgId, orgId), eq(posStores.mode, 'live')));
  return rows.map((r) => r.storeId);
}

export interface ActiveAutoMark {
  id: string;
  menuItemId: string;
  variantId: string | null;
  itemName: string;
}

/** The ACTIVE rows the system itself made (`auto_stock`) at the store for the business day. Manual rows are never in this list. */
export async function activeAutoMarks(tx: Tx, orgId: string, storeId: string, businessDate: string): Promise<ActiveAutoMark[]> {
  return tx
    .select({ id: menuSoldOut.id, menuItemId: menuSoldOut.menuItemId, variantId: menuSoldOut.variantId, itemName: menuItems.name })
    .from(menuSoldOut)
    .innerJoin(menuItems, eq(menuItems.id, menuSoldOut.menuItemId))
    .where(and(eq(menuSoldOut.orgId, orgId), eq(menuSoldOut.storeId, storeId), eq(menuSoldOut.businessDate, businessDate), eq(menuSoldOut.reason, 'auto_stock'), isNull(menuSoldOut.clearedAt)));
}

/** Clears one auto row (system actor). Refuses (false) a row that is not `auto_stock` or is already cleared: a manual row is never touched. */
export async function clearAutoMark(tx: Tx, orgId: string, id: string, systemPersonId: string): Promise<boolean> {
  const rows = await tx
    .update(menuSoldOut)
    .set({ clearedByPersonId: systemPersonId, clearedAt: sql`now()` })
    .where(and(eq(menuSoldOut.orgId, orgId), eq(menuSoldOut.id, id), eq(menuSoldOut.reason, 'auto_stock'), isNull(menuSoldOut.clearedAt)))
    .returning({ id: menuSoldOut.id });
  return rows.length > 0;
}

/**
 * Rule 7: the moment a PERSON last pressed "Available again" on this item and size for this business day (any reason: a person's clear of a manual mark counts too),
 * or null. A clear made by the system actor is not an override.
 */
export async function lastPersonClearAt(tx: Tx, orgId: string, storeId: string, menuItemId: string, variantId: string | null, businessDate: string, systemPersonId: string): Promise<Date | null> {
  const [row] = await tx
    .select({ clearedAt: menuSoldOut.clearedAt })
    .from(menuSoldOut)
    .where(
      and(
        eq(menuSoldOut.orgId, orgId),
        eq(menuSoldOut.storeId, storeId),
        eq(menuSoldOut.menuItemId, menuItemId),
        variantId === null ? isNull(menuSoldOut.variantId) : eq(menuSoldOut.variantId, variantId),
        eq(menuSoldOut.businessDate, businessDate),
        ne(menuSoldOut.clearedByPersonId, systemPersonId),
      ),
    )
    .orderBy(desc(menuSoldOut.clearedAt))
    .limit(1);
  return row?.clearedAt ?? null;
}

/**
 * The (store, business date) pairs the day-start sweep already finished: read back from the sweep's own `scheduler_runs` rows (a `notice` line per swept store, subject = the store,
 * name = the business date) since `since`. A store that failed has no line, so the next hourly run tries it again.
 */
export async function sweptStoreDates(tx: Tx, orgId: string, since: Date): Promise<Set<string>> {
  const rows = await tx.execute(sql`
    select f->>'subjectId' as store_id, f->>'subjectName' as business_date
    from scheduler_runs r, jsonb_array_elements(coalesce(r.failures, '[]'::jsonb)) f
    where r.org_id = ${orgId} and r.job = 'sold_out_day_start' and r.finished_at is not null and r.started_at >= ${since.toISOString()}::timestamptz
      and f->>'kind' = 'notice' and f->>'reason' = 'swept'`);
  return new Set((rows as unknown as { store_id: string; business_date: string }[]).map((r) => `${r.store_id}|${r.business_date}`));
}

// ---------------------------------------------------------------------------------------------
// T-673 S3: why an item is sold out (the menu page's badge)
// ---------------------------------------------------------------------------------------------
export interface SoldOutWhy {
  menuItemId: string;
  /** NULL = the whole item. */
  variantId: string | null;
  reason: string;
  setAt: Date;
  /** The person who set it; for an automatic mark this is the system actor. */
  setByName: string;
}

/** The active marks of one store and day with the reason and who set them: a plain read for the menu page. */
export async function activeWhy(tx: Tx, orgId: string, storeId: string, businessDate: string): Promise<SoldOutWhy[]> {
  const rows = (await tx.execute(sql`
    select m.menu_item_id::text as menu_item_id, m.variant_id::text as variant_id, m.reason, m.set_at, p.display_name as set_by_name
      from menu_sold_out m
      join persons p on p.org_id = m.org_id and p.id = m.set_by_person_id
     where m.org_id = ${orgId} and m.store_id = ${storeId} and m.business_date = ${businessDate} and m.cleared_at is null
  `)) as unknown as { menu_item_id: string; variant_id: string | null; reason: string; set_at: Date | string; set_by_name: string }[];
  return rows.map((r) => ({ menuItemId: r.menu_item_id, variantId: r.variant_id, reason: r.reason, setAt: new Date(r.set_at), setByName: r.set_by_name }));
}
