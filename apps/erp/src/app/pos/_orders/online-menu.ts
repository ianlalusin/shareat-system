/**
 * T-778 WO-7b - the price list of a website order's table: the items sold online, each with its online offer in the `store` place, so the picker,
 * the pending lines and the bill read it like any other menu. Which items those are is the server's rule (`rules-leaf`).
 */
import type { StoreMenuV2 } from '@shareat/domain';
import { onlineChoicesSuffice, soldOnlineItem, soldOnlineOffer } from '@shareat/domain/pos/rules-leaf';
import { asStoreMenu, type MenuLike, type Variant } from './menu-filter';

function onlineVariant(v: Variant): Variant | null {
  const sold = soldOnlineOffer(v.channels.online) || (v.slots ?? []).some((s) => soldOnlineOffer(s.online));
  if (!sold || !onlineChoicesSuffice(v.optionGroups)) return null;
  return {
    ...v,
    channels: { store: v.channels.online, online: v.channels.online },
    optionGroups: v.optionGroups.map((g) => ({ ...g, values: g.values.filter((o) => o.channels.online.orderable).map((o) => ({ ...o, channels: { store: o.channels.online, online: o.channels.online } })) })),
    ...(v.slots ? { slots: v.slots.map((s) => ({ ...s, store: s.online })) } : {}),
  };
}

/** Null for a price list cached before it carried online prices. */
export function onlineMenu(menu: MenuLike): StoreMenuV2 | null {
  const m = asStoreMenu(menu);
  if (!m.items.some((i) => i.variants.some((v) => v.channels.online !== undefined))) return null;
  return {
    ...m,
    items: m.items.flatMap((item) => {
      // an item with no kitchen station is refused by the server
      if (!soldOnlineItem(item) || item.stationId === null) return [];
      const variants = item.variants.flatMap((v) => (v.channels.online ? [onlineVariant(v)].filter((x): x is Variant => x !== null) : []));
      return variants.length > 0 ? [{ ...item, variants }] : [];
    }),
  };
}
