/**
 * T-722 rule 6 - a menu photo for a diner's phone: a short-lived signed link, minted per request. docs/tasks/722-diner-live-menu.md.
 *
 * The diner role holds NO grant on `stored_files` (it holds staff face photos, T-659). So the check and the signing are two steps with two principals:
 *  1. as the diner: the phone is still a live participant of an open table and the item is in THIS diner's own loaded menu (`loadDinerMenu`: items, and the table's package refills) with a photo
 *     row (`menu_item_photos`, readable by the role: id and date only). An item the diner is not shown (another store's, inactive, a package, a refill of a package the table was not sold) gets no link;
 *  2. as the system principal of the org, for rows of `menu_item_photos` ALONE: the file behind that row (its purpose must be `menu_item_photo`), then the storage driver signs a link good for
 *     `DINER_PHOTO_LINK_SECONDS`. The link is never stored and never logged; no bucket listing is ever offered.
 * Anything short of a full yes answers null, and the route says one uniform "no photo": a probe learns nothing about which items or files exist.
 */
import { dinerMenuRepo, UUID_SHAPE, withDinerPrincipal, withSystemOrgPrincipal } from '@shareat/db';
import { resolveStorageDriver } from '../files/driver';
import { loadDinerMenu } from './menu';

/** A photo link lives this long: long enough to load one image, too short to share. */
export const DINER_PHOTO_LINK_SECONDS = 120;

/** Shared signing half for menu item photos: system principal reads `menu_item_photos` alone and signs for 120s. */
export async function signItemPhotoFile(orgId: string, itemId: string): Promise<{ url: string; expiresInSeconds: number } | null> {
  const file = await withSystemOrgPrincipal(orgId, (tx) => dinerMenuRepo.photoFileOfItem(tx, orgId, itemId));
  if (!file) return null;
  const url = await resolveStorageDriver().signedUrl(file.storagePath, DINER_PHOTO_LINK_SECONDS);
  return { url, expiresInSeconds: DINER_PHOTO_LINK_SECONDS };
}

export async function signDinerMenuPhoto(
  a: { orgId: string; sessionId: string; participantId: string; version: number },
  itemId: string,
): Promise<{ url: string; expiresInSeconds: number } | null> {
  if (!UUID_SHAPE.test(itemId)) return null;
  const hasPhoto = await withDinerPrincipal(a.orgId, async (tx) => {
    const menu = await loadDinerMenu(tx, a); // checks the participant first: a refusal (ended, revoked, app off) propagates, the route answers it like every other diner call
    return [...menu.items, ...menu.refills].some((i) => i.id === itemId && i.photoVersion !== null);
  });
  if (!hasPhoto) return null;
  return signItemPhotoFile(a.orgId, itemId);
}
