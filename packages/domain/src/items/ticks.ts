/**
 * T-696 - the three ticks of "Items at this store": Bought from supplier, Sold a la carte, Sold to other stores.
 *
 * `setItemTickAtStore` is ONE tick at ONE store. It writes ONLY through the existing writers (`setStoreSellability`,
 * `clearStoreSellability`, `switchVariantOff`), so every write is audited and every gate that guards them still fires:
 *  - R2: only the store's override is written, and only the column that differs from the org default (equal -> NULL; all NULL -> row deleted).
 *  - R5: unticking a la carte also switches off, at THIS store only, every variant that IS this stock item (direct rule); recipe variants are
 *    left alone and named. It needs `set_menu_price` at the store as well as `manage_items`; BOTH are checked before any write.
 *  - R6: re-ticking switches nothing back on.
 *  - R7: unticking buy / other stores only sets the flag.
 *  - R9: the actor must hold the store.
 * Runs in the caller's transaction: a throw anywhere rolls the whole tick back.
 */
import { authorize, can, type Actor } from '@shareat/auth';
import { itemsRepo, lobbyRepo, menuRepo, type Tx } from '@shareat/db';
import { gone, refuse } from '../shared/refusal';
import { notActiveItemSentence } from './not-active';
import { assertHoldsStore } from './held-store';
import { clearStoreSellability, setStoreSellability } from './index';
import { switchVariantOff } from '../menu/store-menu';

export type TickFlag = 'purchasable' | 'retail' | 'wholesale';

export interface TickResult {
  /** False when the store already answered this way: nothing was written. */
  changed: boolean;
  /** One plain line to show after the tick, or null. */
  message: string | null;
  /** Variants switched off at this store (retail untick). */
  switchedOff: number;
  /** Menu items that still use the item inside a recipe (retail untick). */
  stillUsedIn: string[];
}

const COLUMN = { purchasable: 'isPurchasable', retail: 'sellableRetail', wholesale: 'sellableWholesale' } as const;
const NOTHING: TickResult = { changed: false, message: null, switchedOff: 0, stillUsedIn: [] };

export async function setItemTickAtStore(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; itemId: string; flag: TickFlag; on: boolean },
): Promise<TickResult> {
  await authorize(tx, actor, 'manage_items', {});
  await assertHoldsStore(tx, actor, input.storeId, 'setItemTickAtStore');

  const item = await itemsRepo.getItemById(tx, actor.orgId, input.itemId);
  if (!item) throw gone(`setItemTickAtStore: item ${input.itemId} does not exist.`, 'item');
  if (item.status === 'merged') throw refuse(`setItemTickAtStore: ${item.id} is merged.`, notActiveItemSentence('merged', 'ticked'));
  if (item.kind === 'service') {
    if (input.flag === 'purchasable' && input.on) return { ...NOTHING };
    throw refuse(
      `setItemTickAtStore: ${item.id} is a service.`,
      input.flag === 'purchasable' ? 'Services are always bought.' : 'Services are never sold.',
    );
  }

  // R5: BOTH gates before any write.
  const unticksMenu = input.flag === 'retail' && !input.on;
  if (unticksMenu && !(await can(tx, actor, 'set_menu_price', { storeId: input.storeId }))) {
    const store = (await lobbyRepo.getStoreName(tx, actor.orgId, input.storeId)) ?? 'this store';
    throw refuse(
      `setItemTickAtStore: ${actor.personId} lacks set_menu_price at ${input.storeId}.`,
      `You can untick this, but switching it off the menu needs the menu prices permission at ${store}.`,
    );
  }

  const rows = await itemsRepo.listStoreSellabilityOverrides(tx, actor.orgId, input.itemId);
  const row = rows.find((o) => o.storeId === input.storeId);
  const current = {
    isPurchasable: row?.isPurchasable ?? null,
    sellableRetail: row?.sellableRetail ?? null,
    sellableWholesale: row?.sellableWholesale ?? null,
  };
  const col = COLUMN[input.flag];
  const next = { ...current };
  // R2: equal to the org default -> follow the org (NULL); otherwise store the opinion.
  next[col] = input.on === item[col] ? null : input.on;

  const changed = (current[col] ?? item[col]) !== input.on;
  const sameOverride =
    next.isPurchasable === current.isPurchasable && next.sellableRetail === current.sellableRetail && next.sellableWholesale === current.sellableWholesale;
  if (!sameOverride) {
    if (next.isPurchasable === null && next.sellableRetail === null && next.sellableWholesale === null) {
      await clearStoreSellability(tx, actor, { storeId: input.storeId, itemId: input.itemId });
    } else {
      // Pass the note along: setStoreSellability would otherwise wipe it.
      await setStoreSellability(tx, actor, { storeId: input.storeId, itemId: input.itemId, ...next, note: row?.note ?? null });
    }
  }

  if (unticksMenu) {
    if (!changed) return { ...NOTHING };
    const using = await menuRepo.variantsUsingStockItem(tx, actor.orgId, input.itemId);
    let switchedOff = 0;
    for (const v of using.filter((u) => u.how === 'direct')) {
      await switchVariantOff(actor, { storeId: input.storeId, variantId: v.variantId }, tx);
      switchedOff += 1;
    }
    const stillUsedIn = [...new Set(using.filter((u) => u.how === 'recipe').map((u) => u.menuItemName))];
    const message =
      stillUsedIn.length === 0
        ? null
        : `Still used in ${stillUsedIn.length} recipe${stillUsedIn.length === 1 ? '' : 's'} on the menu: ${stillUsedIn.join(', ')}`;
    return { changed, message, switchedOff, stillUsedIn };
  }

  if (!input.on && changed && (input.flag === 'purchasable' || input.flag === 'wholesale')) {
    return { changed, message: 'Open drafts that use this item will be refused when posted.', switchedOff: 0, stillUsedIn: [] };
  }
  return { changed, message: null, switchedOff: 0, stillUsedIn: [] };
}
