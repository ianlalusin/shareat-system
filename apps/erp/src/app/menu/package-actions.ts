'use server';

/**
 * T-672 S2 - the server actions of the one-page menu's Packages tab. Thin adapters, as `stores/[storeId]/actions.ts`: the gate lives INSIDE the domain functions
 * (`set_menu_price` / `manage_store_settings` at the store, `manage_menu`), so a row control and the older page refuse exactly the same people.
 *
 * Each returns a result the row shows in words instead of redirecting: an inline edit must keep the person where they are. `revalidatePath` redraws the page.
 */
import { revalidatePath } from 'next/cache';
import { editMenuItem, listKitchenSetup, reorderMenuItems, setAllowedFlavours, switchVariantOff, switchVariantOn, setKitchenRoute } from '@shareat/domain';
import { movedWords } from './hours-kitchen-helpers';
import { compareMenuOrder } from '@shareat/domain/menu/order';
import { authorize } from '@shareat/auth';
import { menuRepo, refuse, type Tx } from '@shareat/db';
import { requireActor } from '../../lib/session';
import { isUuid, menuErrorMessage, withOrgPrincipal } from './lib';
import { checkPricesAfterGate, field, packageSetupFromForm, pricesFromForm, savePackageSetup, type SetupSection } from './package-save';

export type RowResult = { ok: true; message: string; note?: string } | { ok: false; error: string };

const PATH = '/menu';
const fail = (err: unknown): RowResult => ({ ok: false, error: menuErrorMessage(err) });
const done = (message: string, note?: string): RowResult => {
  revalidatePath(PATH);
  return { ok: true, message, ...(note ? { note } : {}) };
};
const needId = (v: string): string => {
  if (!isUuid(v)) throw refuse('menuOnePage: an id is not an id.', 'Reload the page and try again.');
  return v;
};

/** The inline price cell (Enter saves): the package's price rows, the edited one changed, every other row as it was. */
export async function quickPriceAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  try {
    const storeId = needId(field(fd, 'storeId'));
    const variantId = needId(field(fd, 'variantId'));
    const prices = pricesFromForm(fd);
    await withOrgPrincipal(actor.orgId, async (tx) => {
      // The gate first, then the field check (T-440 S9 iii): a person who may not price here is refused by the capability, not by a typo message.
      await checkPricesAfterGate(tx, actor, storeId, prices);
      return switchVariantOn(actor, { storeId, variantId, prices }, tx);
    });
  } catch (err) {
    return fail(err);
  }
  return done('Price saved. The tablets show it within a minute.');
}

/** Every active variant of the refill this variant belongs to (the row names one; the switch is for the refill). */
async function refillVariantIds(tx: Tx, orgId: string, variantId: string): Promise<string[]> {
  const variant = await menuRepo.getVariant(tx, orgId, variantId);
  const item = variant ? await menuRepo.getItem(tx, orgId, variant.menuItemId) : undefined;
  if (!item || item.itemType !== 'refill') throw refuse('menuOnePage: not a refill.', 'This is not a refill. Reload the page and try again.');
  const all = await menuRepo.variantsOfItem(tx, orgId, item.id);
  return all.filter((v) => v.status === 'active').map((v) => v.id);
}

/** The on/off switch of a row. `mode` = on (with the prices it already has) or off. */
export async function quickSwitchAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  const on = field(fd, 'mode') === 'on';
  try {
    const storeId = needId(field(fd, 'storeId'));
    const variantId = needId(field(fd, 'variantId'));
    const free = field(fd, 'free') === '1';
    await withOrgPrincipal(actor.orgId, async (tx) => {
      // A refill is free and may have several variants: the switch acts on ALL of them at this store (on = all on, off = all off), never just the one the row names.
      const variantIds = free ? await refillVariantIds(tx, actor.orgId, variantId) : [variantId];
      if (!on) {
        for (const id of variantIds) await switchVariantOff(actor, { storeId, variantId: id }, tx);
        return;
      }
      // A refill switches on with no price row (the same blank all-day row the older page sends). It still takes the gate-then-field-check path every price write takes.
      const prices = free ? [{ daypartId: null }] : pricesFromForm(fd);
      await checkPricesAfterGate(tx, actor, storeId, prices);
      for (const id of variantIds) await switchVariantOn(actor, { storeId, variantId: id, prices }, tx);
    });
  } catch (err) {
    return fail(err);
  }
  return done(on ? 'Switched on. The tablets show it within a minute.' : 'Switched off. Past sales are kept.');
}

/** The kitchen select of a row. */
export async function quickKitchenAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  try {
    const storeId = needId(field(fd, 'storeId'));
    const menuItemId = needId(field(fd, 'itemId'));
    const stationId = needId(field(fd, 'stationId'));
    await withOrgPrincipal(actor.orgId, (tx) => setKitchenRoute(tx, actor, { storeId, menuItemId, stationId }));
  } catch (err) {
    return fail(err);
  }
  return done('Kitchen station saved.');
}

/** The Edit package window's Save: every changed section, in ONE transaction. */
export async function savePackageSetupAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  let sections: SetupSection[];
  let notes: string[];
  try {
    const input = packageSetupFromForm(fd);
    ({ sections, notes } = await withOrgPrincipal(actor.orgId, (tx) => savePackageSetup(tx, actor, input)));
  } catch (err) {
    return fail(err);
  }
  const note = notes.join('. ');
  return done(sections.length === 0 ? 'Nothing was changed.' : `Saved. The tablets show it within a minute.${note ? ` ${note}.` : ''}`, note || undefined);
}

/**
 * "Copy price to <other store>" (the row's ⋯ menu): this package's price rows, written to the other store through the same `switchVariantOn` the older page uses,
 * so the same capability (`set_menu_price` AT THE OTHER STORE) decides. The other store's own menu hours are the domain's to accept or refuse in words.
 */
export async function copyPriceToStoreAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  try {
    const storeId = needId(field(fd, 'storeId'));
    const variantId = needId(field(fd, 'variantId'));
    const prices = pricesFromForm(fd);
    if (prices.every((p) => p.amount === undefined)) throw refuse('menuOnePage: nothing to copy.', 'Give this package a price here first, then copy it.');
    await withOrgPrincipal(actor.orgId, async (tx) => {
      await checkPricesAfterGate(tx, actor, storeId, prices);
      return switchVariantOn(actor, { storeId, variantId, prices }, tx);
    });
  } catch (err) {
    return fail(err);
  }
  return done(`Price copied. The tablets there show it within a minute.`);
}

/** Move a package one place up or down among its category's items (the arranged order every tablet shows), through `reorderMenuItems`: the same function `reorderItemsAction` calls. */
export async function movePackageAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  const dir = field(fd, 'direction') === 'up' ? -1 : 1;
  try {
    const itemId = needId(field(fd, 'itemId'));
    await withOrgPrincipal(actor.orgId, async (tx) => {
      const item = await menuRepo.getItem(tx, actor.orgId, itemId);
      if (!item) throw refuse('menuOnePage: item not found.', 'This item is gone. Reload the page.');
      const catalog = await menuRepo.catalogOfOrg(tx, actor.orgId);
      const peers = catalog.items.filter((i) => i.categoryId === item.categoryId && i.status === 'active').sort(compareMenuOrder);
      const at = peers.findIndex((i) => i.id === item.id);
      const to = at + dir;
      if (at < 0 || to < 0 || to >= peers.length) throw refuse('menuOnePage: already at the end.', dir < 0 ? 'It is already first in its category.' : 'It is already last in its category.');
      const ids = peers.map((i) => i.id);
      [ids[at], ids[to]] = [ids[to]!, ids[at]!];
      return reorderMenuItems(actor, { categoryId: item.categoryId, ids }, tx);
    });
  } catch (err) {
    return fail(err);
  }
  return done(dir < 0 ? 'Moved up. The tablets show it within a minute.' : 'Moved down. The tablets show it within a minute.');
}

/** Reorder active packages via drag-and-drop, preserving any non-package items in each category at their existing positions. */
export async function reorderPackagesAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  try {
    let parsed: unknown;
    try {
      parsed = JSON.parse(field(fd, 'ids'));
    } catch {
      throw refuse('menuOnePage: ids is not valid JSON.', 'Reload the page and try again.');
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw refuse('menuOnePage: ids must be a non-empty array.', 'Reload the page and try again.');
    }
    const ids = parsed.map((v) => {
      if (typeof v !== 'string') throw refuse('menuOnePage: an id is not a string.', 'Reload the page and try again.');
      return needId(v);
    });
    if (new Set(ids).size !== ids.length) {
      throw refuse('menuOnePage: duplicate ids.', 'Reload the page and try again.');
    }
    await withOrgPrincipal(actor.orgId, async (tx) => {
      await authorize(tx, actor, 'manage_menu', {});
      const catalog = await menuRepo.catalogOfOrg(tx, actor.orgId);
      const activeById = new Map(catalog.items.filter((i) => i.status === 'active').map((i) => [i.id, i]));
      const categoryIds = new Set<string>();
      for (const id of ids) {
        const item = activeById.get(id);
        if (item) categoryIds.add(item.categoryId);
      }
      for (const categoryId of categoryIds) {
        const peers = catalog.items.filter((i) => i.categoryId === categoryId && i.status === 'active').sort(compareMenuOrder);
        const wantedOrder = ids.filter((id) => activeById.get(id)?.categoryId === categoryId);
        const wantedSet = new Set(wantedOrder);
        let cursor = 0;
        const mergedIds = peers.map((peer) => {
          if (!wantedSet.has(peer.id)) return peer.id;
          const next = wantedOrder[cursor]!;
          cursor += 1;
          return next;
        });
        await reorderMenuItems(actor, { categoryId, ids: mergedIds }, tx);
      }
    });
  } catch (err) {
    return fail(err);
  }
  return done('Order saved. The tablets show it within a minute.');
}

/** A refill's Other refill tick (isSide in the data): the same `editMenuItem` (manage_menu) the item page's box calls, with only that flag. */
export async function quickRefillKindAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  const isSide = field(fd, 'kind') === 'side';
  try {
    const id = needId(field(fd, 'itemId'));
    await withOrgPrincipal(actor.orgId, async (tx) => {
      const item = await menuRepo.getItem(tx, actor.orgId, id);
      if (!item || item.itemType !== 'refill') throw refuse('menuOnePage: not a refill.', 'This is not a refill. Reload the page and try again.');
      await editMenuItem(actor, { id, refillIsSide: isSide }, tx);
      // A side has no flavours: the stale link a meat carried goes in the SAME transaction (each write is audited), or the tablet would still ask "which flavour?" for rice.
      if (isSide) await setAllowedFlavours(actor, { menuItemId: id, optionValueIds: [] }, tx);
    });
  } catch (err) {
    return fail(err);
  }
  return done(isSide ? 'Now an other refill. The tablets show it within a minute.' : 'Now a meat. The tablets show it within a minute.');
}

/** The Edit refill window's Save: the flavours this refill offers, through the same `setAllowedFlavours` (manage_menu) the item page calls. None ticked removes the link (plain refill). */
export async function saveRefillFlavoursAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  try {
    const menuItemId = needId(field(fd, 'itemId'));
    const optionValueIds = fd.getAll('flavourIds').filter((v): v is string => typeof v === 'string' && v !== '');
    await withOrgPrincipal(actor.orgId, async (tx) => {
      const item = await menuRepo.getItem(tx, actor.orgId, menuItemId);
      if (!item || item.itemType !== 'refill') throw refuse('menuOnePage: not a refill.', 'This is not a refill. Reload the page and try again.');
      return setAllowedFlavours(actor, { menuItemId, optionValueIds }, tx);
    });
  } catch (err) {
    return fail(err);
  }
  return done('Flavours saved. The tablets show it within a minute.');
}

const MAX_BULK_KITCHEN = 500;

/** T-672 S5 - "Move N items to <station>" on the Kitchen stations tab: every ticked item in ONE transaction (all or nothing), each through the same domain gate as the row select. */
export async function bulkKitchenAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  let moved = 0;
  let station = 'that station';
  try {
    const storeId = needId(field(fd, 'storeId'));
    const stationId = needId(field(fd, 'stationId'));
    const ids = fd.getAll('itemId').filter((v): v is string => typeof v === 'string').map(needId);
    if (ids.length === 0) throw refuse('menuOnePage: nothing ticked.', 'Tick the items to move first.');
    if (ids.length > MAX_BULK_KITCHEN) throw refuse('menuOnePage: too many ticked.', `Too many items ticked at once. Move up to ${MAX_BULK_KITCHEN} at a time.`);
    await withOrgPrincipal(actor.orgId, async (tx) => {
      // The gate runs first, so an item already at the station (the no-op below) cannot tell a caller without the right where it is.
      await authorize(tx, actor, 'manage_store_settings', { storeId });
      const setup = await listKitchenSetup(tx, actor, { storeId });
      station = setup.stations.find((s) => s.id === stationId)?.name ?? station;
      const current = new Map(setup.offeredItems.map((i) => [i.itemId, i.stationId]));
      for (const menuItemId of [...new Set(ids)]) {
        if (!current.has(menuItemId)) throw refuse('menuOnePage: item not sold here.', 'One of the ticked items is not sold at this store any more. Reload the page.');
        if (current.get(menuItemId) === stationId) continue;
        const { wrote } = await setKitchenRoute(tx, actor, { storeId, menuItemId, stationId });
        if (wrote) moved++;
      }
    });
  } catch (err) {
    return fail(err);
  }
  return done(movedWords(moved, station));
}
