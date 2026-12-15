/**
 * T-727 (migration 0324) - the only place SQL is written for `diner_banners`, the diner app's promo banners. docs/tasks/727-diner-erp-controls.md rule 5.
 *
 * Staff functions (list, insert, update) run as `shareat_app`. The diner role has NO grant on this table (nor on stored_files): the diner app reads banners through
 * `listActiveForStore`, called under the SYSTEM principal by the domain function `loadDinerBanners`, which returns only the storage path of each ACTIVE banner of ONE store.
 * No function deletes: a banner is set inactive and the row is kept. Every function filters by org explicitly as well as by RLS.
 */
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { dinerBanners, type DinerBannerClick, type DinerBannerRow } from '../../schema/diner-banners';
import { storedFiles } from '../../schema/stored-files';

export type { DinerBannerRow, DinerBannerClick };

/** Every banner of the store, active first, then by order and age. */
export async function listForStore(tx: Tx, orgId: string, storeId: string): Promise<DinerBannerRow[]> {
  return tx
    .select()
    .from(dinerBanners)
    .where(and(eq(dinerBanners.orgId, orgId), eq(dinerBanners.storeId, storeId)))
    .orderBy(sql`${dinerBanners.active} desc`, asc(dinerBanners.sortOrder), asc(dinerBanners.createdAt), asc(dinerBanners.id));
}

/** One banner of the store; `lock` takes it FOR UPDATE (an edit decides on the current row). */
export async function getForStore(tx: Tx, orgId: string, storeId: string, id: string, lock = false): Promise<DinerBannerRow | undefined> {
  const q = tx.select().from(dinerBanners).where(and(eq(dinerBanners.orgId, orgId), eq(dinerBanners.storeId, storeId), eq(dinerBanners.id, id)));
  const [row] = lock ? await q.for('update') : await q;
  return row;
}

export interface NewDinerBanner {
  readonly orgId: string;
  readonly storeId: string;
  readonly storedFileId: string;
  readonly clickBehavior: DinerBannerClick;
  readonly linkUrl: string | null;
  readonly active: boolean;
  readonly sortOrder: number;
  readonly by: string;
}

export async function insert(tx: Tx, input: NewDinerBanner): Promise<DinerBannerRow> {
  const [row] = await tx
    .insert(dinerBanners)
    .values({
      orgId: input.orgId,
      storeId: input.storeId,
      storedFileId: input.storedFileId,
      clickBehavior: input.clickBehavior,
      linkUrl: input.linkUrl,
      active: input.active,
      sortOrder: input.sortOrder,
      createdBy: input.by,
      updatedBy: input.by,
    })
    .returning();
  return row!;
}

export async function update(
  tx: Tx,
  orgId: string,
  storeId: string,
  id: string,
  set: { storedFileId?: string; clickBehavior?: DinerBannerClick; linkUrl?: string | null; active?: boolean; sortOrder?: number; by: string },
): Promise<void> {
  const { by, ...rest } = set;
  await tx
    .update(dinerBanners)
    .set({ ...rest, updatedBy: by, updatedAt: sql`now()` })
    .where(and(eq(dinerBanners.orgId, orgId), eq(dinerBanners.storeId, storeId), eq(dinerBanners.id, id)));
}

export interface ActiveBannerFile {
  readonly id: string;
  readonly clickBehavior: DinerBannerClick;
  readonly linkUrl: string | null;
  readonly storagePath: string;
  readonly contentType: string;
}

/**
 * The ACTIVE banners of ONE store with the storage path of each image, in order. Joins stored_files restricted to purpose `diner_banner` and to the same store, so no other
 * file of the org can ever be named here. Runs under the system principal (the diner role holds no grant on either table).
 */
export async function listActiveForStore(tx: Tx, orgId: string, storeId: string): Promise<ActiveBannerFile[]> {
  const rows = await tx
    .select({ id: dinerBanners.id, clickBehavior: dinerBanners.clickBehavior, linkUrl: dinerBanners.linkUrl, storagePath: storedFiles.storagePath, contentType: storedFiles.contentType })
    .from(dinerBanners)
    .innerJoin(storedFiles, and(eq(storedFiles.id, dinerBanners.storedFileId), eq(storedFiles.orgId, dinerBanners.orgId)))
    .where(and(eq(dinerBanners.orgId, orgId), eq(dinerBanners.storeId, storeId), eq(dinerBanners.active, true), eq(storedFiles.purpose, 'diner_banner'), eq(storedFiles.storeId, storeId)))
    .orderBy(asc(dinerBanners.sortOrder), asc(dinerBanners.createdAt), asc(dinerBanners.id));
  return rows;
}
