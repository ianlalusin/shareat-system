/**
 * T-722 (migration 0328) - the only place SQL is written for the diner's live menu data that the shared menu loader does not read: item photos and the package a table was sold.
 * docs/tasks/722-diner-live-menu.md.
 *
 * Three kinds of caller:
 *  - DINER functions (`photoVersions`, `packageVariantsOfSession`) run as `shareat_diner`, which holds column grants and one view only: they name their columns and read nothing else.
 *  - STAFF functions (`getPhoto`, `savePhoto`, `removePhoto`) run as `shareat_app` inside the ERP item editor, after the domain's authorize().
 *  - the SERVING function (`photoFileOfItem`) runs under the system principal for rows of `menu_item_photos` alone: the diner role has no grant on `stored_files`, and a photo's link is signed server-side.
 * Every function filters by org explicitly as well as by RLS. Nothing here authorizes.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { menuItemPhotos } from '../../schema/menu-item-photos';
import { storedFiles } from '../../schema/stored-files';

/** Item id -> the moment its photo last changed (the phone's cache-buster). One read per menu. */
export async function photoVersions(tx: Tx, orgId: string): Promise<Map<string, Date>> {
  const rows = await tx.select({ itemId: menuItemPhotos.itemId, updatedAt: menuItemPhotos.updatedAt }).from(menuItemPhotos).where(eq(menuItemPhotos.orgId, orgId));
  return new Map(rows.map((r) => [r.itemId, r.updatedAt]));
}

/** The package variant(s) a table was sold (a live package line: not cancelled). Empty = the table is a la carte only. Read through the view, never the lines. */
export async function packageVariantsOfSession(tx: Tx, orgId: string, sessionId: string): Promise<string[]> {
  const rows = (await tx.execute(sql`select variant_id::text as variant_id from diner_session_package where org_id = ${orgId} and session_id = ${sessionId} order by variant_id`)) as unknown as { variant_id: string }[]; // the view has no order of its own: a fixed one keeps the menu hash stable
  return rows.map((r) => r.variant_id);
}

export interface PhotoRow {
  readonly id: string;
  readonly itemId: string;
  readonly storedFileId: string;
  readonly updatedAt: Date;
}

export async function getPhoto(tx: Tx, orgId: string, itemId: string): Promise<PhotoRow | undefined> {
  const [row] = await tx
    .select({ id: menuItemPhotos.id, itemId: menuItemPhotos.itemId, storedFileId: menuItemPhotos.storedFileId, updatedAt: menuItemPhotos.updatedAt })
    .from(menuItemPhotos)
    .where(and(eq(menuItemPhotos.orgId, orgId), eq(menuItemPhotos.itemId, itemId)));
  return row;
}

/** Sets the item's photo (one per item): inserts, or points the existing row at the new file. Returns the file it replaced, if any. */
export async function savePhoto(tx: Tx, input: { orgId: string; itemId: string; storedFileId: string; updatedBy: string }): Promise<{ replacedFileId: string | null }> {
  const before = await getPhoto(tx, input.orgId, input.itemId);
  if (before) {
    await tx
      .update(menuItemPhotos)
      .set({ storedFileId: input.storedFileId, updatedBy: input.updatedBy, updatedAt: sql`now()` })
      .where(and(eq(menuItemPhotos.orgId, input.orgId), eq(menuItemPhotos.itemId, input.itemId)));
    return { replacedFileId: before.storedFileId };
  }
  await tx.insert(menuItemPhotos).values({ orgId: input.orgId, itemId: input.itemId, storedFileId: input.storedFileId, updatedBy: input.updatedBy });
  return { replacedFileId: null };
}

/** Removes the item's photo row; returns the file it pointed at, or null when there was none. */
export async function removePhoto(tx: Tx, orgId: string, itemId: string): Promise<{ storedFileId: string } | null> {
  const rows = await tx.delete(menuItemPhotos).where(and(eq(menuItemPhotos.orgId, orgId), eq(menuItemPhotos.itemId, itemId))).returning({ storedFileId: menuItemPhotos.storedFileId });
  return rows[0] ?? null;
}

/** The file behind an item's photo: its path and type, for signing. Joins ONLY through `menu_item_photos`, so no other stored file is ever reachable from here. */
export async function photoFileOfItem(tx: Tx, orgId: string, itemId: string): Promise<{ storagePath: string; contentType: string } | undefined> {
  const [row] = await tx
    .select({ storagePath: storedFiles.storagePath, contentType: storedFiles.contentType })
    .from(menuItemPhotos)
    .innerJoin(storedFiles, and(eq(storedFiles.id, menuItemPhotos.storedFileId), eq(storedFiles.orgId, menuItemPhotos.orgId), eq(storedFiles.purpose, 'menu_item_photo')))
    .where(and(eq(menuItemPhotos.orgId, orgId), eq(menuItemPhotos.itemId, itemId)));
  return row;
}
