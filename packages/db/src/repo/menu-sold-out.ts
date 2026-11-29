/**
 * "Sold out today": the per-store, per-business-day marks. T-654 S2 (docs/tasks/654-social-inbox-and-sold-out.md, migration 0294).
 *
 * SQL only, every read and write filtered by `org_id` (RLS backstops it). The domain (`packages/domain/src/pos/sold-out.ts`) owns the rules, the capability, the business date, the sentences
 * and the audit rows. Nothing here authorizes.
 */
import { and, asc, eq, isNull, lte, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { menuItemVariants, menuItems } from '../../schema/menu';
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

export async function findActive(tx: Tx, orgId: string, storeId: string, menuItemId: string, variantId: string | null, businessDate: string): Promise<SoldOutMark | null> {
  const [row] = await tx
    .select({ id: menuSoldOut.id, storeId: menuSoldOut.storeId, menuItemId: menuSoldOut.menuItemId, variantId: menuSoldOut.variantId, businessDate: menuSoldOut.businessDate })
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
export async function insertMark(tx: Tx, input: { orgId: string; storeId: string; menuItemId: string; variantId: string | null; businessDate: string; setByPersonId: string }): Promise<{ id: string } | null> {
  const rows = await tx.execute(sql`
    insert into menu_sold_out (org_id, store_id, menu_item_id, variant_id, business_date, set_by_person_id)
    values (${input.orgId}, ${input.storeId}, ${input.menuItemId}, ${input.variantId}, ${input.businessDate}, ${input.setByPersonId})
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
