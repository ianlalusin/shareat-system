/**
 * T-778 WO-9b — a dish photo for the public online shop: a short-lived signed link minted per request.
 *
 * The item must be in THIS store's own online shop menu (which excludes packages, refills, non-a-la-carte items,
 * items with no kitchen station, items not offered online, and closed stores) and have a photo row; then the shared
 * `signItemPhotoFile` signs that `menu_item_photos` file alone for 120 seconds as the system principal.
 * Anything short of a full yes returns null, and the route answers one uniform 404.
 */
import { UUID_SHAPE, type SiteLiveStoreRow } from '@shareat/db';
import { signItemPhotoFile } from '../diner/menu-photo';
import { siteShopMenuAt, type SiteMenuSource } from './shop-menu';

export async function signSiteMenuPhoto(
  orgId: string,
  store: SiteLiveStoreRow,
  itemId: string,
  loadMenu: () => Promise<SiteMenuSource>,
  opts?: { readonly now?: Date },
): Promise<{ url: string; expiresInSeconds: number } | null> {
  if (!UUID_SHAPE.test(itemId)) return null;
  const menu = await siteShopMenuAt(store, opts?.now ?? new Date(), loadMenu);
  const hasPhoto = menu.items.some((i) => i.id === itemId && i.photoVersion !== null);
  if (!hasPhoto) return null;
  return signItemPhotoFile(orgId, itemId);
}
