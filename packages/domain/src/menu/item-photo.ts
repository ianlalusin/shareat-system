/**
 * T-722 rule 6 - the optional photo of a menu item, set and removed from the ERP item editor. docs/tasks/722-diner-live-menu.md.
 *
 * Upload-on-pick, claim-on-save, the pattern every ERP photo uses: the browser sends the image through the file broker first (`/files/upload`, purpose `menu_item_photo`, image only, the
 * app-wide image ceiling and the purpose cap), then Save calls `setMenuItemPhoto` with the file id; `claimUpload` links the file to the item in the same transaction. Capability: `manage_menu`,
 * the one that edits a menu item, checked FIRST. One photo per item: setting again replaces it (the old file is released to the orphan sweep). Every change writes one audit row (ids only).
 */
import { authorize, type Actor } from '@shareat/auth';
import { dinerMenuRepo, filesRepo, menuRepo, type Tx } from '@shareat/db';
import { gone } from '../shared/refusal';
import { claimUpload } from '../files';
import { audit, inTx } from './shared';

export async function setMenuItemPhoto(actor: Actor, input: { itemId: string; fileId: string }, tx?: Tx): Promise<{ itemId: string }> {
  return inTx(tx, actor.orgId, async (trx) => {
    await authorize(trx, actor, 'manage_menu', {});
    const item = await menuRepo.getItem(trx, actor.orgId, input.itemId, true);
    if (!item) throw gone(`setMenuItemPhoto: item ${input.itemId} does not exist.`, 'menu item');
    await claimUpload(trx, actor, { fileId: input.fileId, purpose: 'menu_item_photo', storeId: null, linkTo: item.id });
    const { replacedFileId } = await dinerMenuRepo.savePhoto(trx, { orgId: actor.orgId, itemId: item.id, storedFileId: input.fileId, updatedBy: actor.personId });
    if (replacedFileId) await filesRepo.releaseFile(trx, actor.orgId, replacedFileId);
    await audit(trx, actor, 'menu_item.photo_set', null, item.id, replacedFileId ? { fileId: replacedFileId } : null, { fileId: input.fileId });
    return { itemId: item.id };
  });
}

/** Removes the photo; an item with none is left alone (nothing written, nothing audited). */
export async function removeMenuItemPhoto(actor: Actor, input: { itemId: string }, tx?: Tx): Promise<{ itemId: string; removed: boolean }> {
  return inTx(tx, actor.orgId, async (trx) => {
    await authorize(trx, actor, 'manage_menu', {});
    const item = await menuRepo.getItem(trx, actor.orgId, input.itemId, true);
    if (!item) throw gone(`removeMenuItemPhoto: item ${input.itemId} does not exist.`, 'menu item');
    const gonePhoto = await dinerMenuRepo.removePhoto(trx, actor.orgId, item.id);
    if (!gonePhoto) return { itemId: item.id, removed: false };
    await filesRepo.releaseFile(trx, actor.orgId, gonePhoto.storedFileId);
    await audit(trx, actor, 'menu_item.photo_removed', null, item.id, { fileId: gonePhoto.storedFileId }, null);
    return { itemId: item.id, removed: true };
  });
}

/** The item's photo for the editor (a thumbnail through `/files/[fileId]`), or null. Plain read, no authorization: the page gates the menu screen. */
export async function getMenuItemPhoto(tx: Tx, orgId: string, itemId: string): Promise<{ fileId: string } | null> {
  const row = await dinerMenuRepo.getPhoto(tx, orgId, itemId);
  return row ? { fileId: row.storedFileId } : null;
}
