/**
 * T-778 WO-3 — server-authoritative online order price quote (`POST /api/site/quote`).
 *
 * Exported ONCE here and reused by WO-4 (`placeSiteOrder`) so quotes and placed orders always
 * run the exact same pricing, option-group, sold-out, open-hours, minimum-order, and delivery-radius
 * checks. Never trusts any client-sent price; every amount comes from the `online` channel projection
 * and `site_store_settings`, computed in exact centavos via `@shareat/core/money`.
 */
import { toBusinessDate } from '@shareat/core/datetime';
import { add as addMoney, compare as compareMoney, fromCentavos, money, toCentavos, type Money } from '@shareat/core/money';
import { SITE_MAX_LINE_QTY, SITE_MAX_LINES } from '@shareat/core/site-limits';
import { menuRepo, type SiteLiveStoreRow, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { haversineKm, isWithinRadiusKm } from './hours';
import { loadSiteShopMenu, type SiteShopItem, type SiteShopMenu, type SiteShopVariant } from './shop-menu';
import { isStoreLiveOnDate } from './stores';

export type SiteFulfilment = 'pickup' | 'delivery';

export interface SiteQuoteLineInput {
  readonly menuItemId: string;
  readonly variantId: string;
  readonly quantity: number;
  readonly optionValueIds?: readonly string[];
}

export interface SiteQuoteInput {
  readonly fulfilment: SiteFulfilment;
  readonly lines: readonly SiteQuoteLineInput[];
  readonly geoLat?: number | null;
  readonly geoLng?: number | null;
}

export interface SitePricedOption {
  readonly optionGroupId: string;
  readonly optionGroupName: string;
  readonly optionValueId: string;
  readonly optionValueName: string;
  readonly priceDelta: Money;
}

export interface SitePricedLine {
  readonly menuItemId: string;
  readonly itemName: string;
  readonly variantId: string;
  readonly variantLabel: string | null;
  readonly quantity: number;
  readonly basePrice: Money;
  readonly unitPrice: Money;
  readonly lineTotal: Money;
  readonly options: readonly SitePricedOption[];
}

export interface SiteQuoteResult {
  readonly ok: true;
  readonly storeId: string;
  readonly storeCode: string;
  readonly storeName: string;
  readonly fulfilment: SiteFulfilment;
  readonly currency: 'PHP';
  readonly lines: readonly SitePricedLine[];
  readonly subtotal: Money;
  readonly deliveryFee: Money;
  readonly total: Money;
  readonly prepEtaMinutes: number;
  readonly distanceKm: number | null;
}

export interface StoreCoordinates {
  readonly lat: number;
  readonly lng: number;
}

export function siteStoreCoords(store: SiteLiveStoreRow): StoreCoordinates | null {
  if (store.lat === null || store.lng === null) return null;
  const lat = Number(store.lat);
  const lng = Number(store.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

/**
 * Pure: validate and price a cart against a store's live online shop menu and settings.
 * Refuses with a plain-word `RefusalError` if closed, fulfilment disabled, item missing/sold out,
 * required options missing, below minimum order, or outside delivery radius (or missing pin when
 * a radius is configured).
 */
export function priceQuoteFromShopMenu(
  menu: SiteShopMenu,
  storeCoords: StoreCoordinates | null,
  input: SiteQuoteInput,
): SiteQuoteResult {
  if (!menu.open) {
    throw refuse(`quoteSiteOrder: store ${menu.storeId} is closed`, `${menu.storeName} is closed for online orders right now.`);
  }

  if (input.fulfilment !== 'pickup' && input.fulfilment !== 'delivery') {
    throw refuse(`quoteSiteOrder: bad fulfilment of type ${typeof input.fulfilment}`, 'Choose pickup or delivery.');
  }
  if (input.fulfilment === 'pickup' && !menu.config.pickupEnabled) {
    throw refuse(`quoteSiteOrder: pickup off at ${menu.storeId}`, 'Pickup is not available at this branch right now.');
  }
  if (input.fulfilment === 'delivery' && (!menu.config.deliveryEnabled || menu.config.deliveryFee === null)) {
    throw refuse(`quoteSiteOrder: delivery off at ${menu.storeId}`, 'Delivery is not available at this branch right now.');
  }

  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw refuse('quoteSiteOrder: empty cart', 'Add at least one item to your order.');
  }
  if (input.lines.length > SITE_MAX_LINES) {
    throw refuse(`quoteSiteOrder: ${input.lines.length} lines exceeds max ${SITE_MAX_LINES}`, `An online order can hold at most ${SITE_MAX_LINES} lines.`);
  }

  const itemById = new Map<string, SiteShopItem>(menu.items.map((i) => [i.id, i]));
  const pricedLines: SitePricedLine[] = [];
  let subtotal: Money = money('0.00');

  for (const rawLine of input.lines) {
    if (!rawLine || typeof rawLine !== 'object') {
      throw refuse('quoteSiteOrder: line is not an object', 'Please check your order details and try again.');
    }
    const qty = rawLine.quantity;
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > SITE_MAX_LINE_QTY) {
      throw refuse(`quoteSiteOrder: bad qty of type ${typeof qty}`, `Quantity must be a whole number from 1 to ${SITE_MAX_LINE_QTY}.`);
    }

    const item = itemById.get(rawLine.menuItemId);
    if (!item) {
      throw refuse(
        `quoteSiteOrder: item ${rawLine.menuItemId} not on online shop menu for ${menu.storeId}`,
        'One of the items in your cart is not available for online ordering.',
      );
    }
    const variant: SiteShopVariant | undefined = item.variants.find((v) => v.id === rawLine.variantId);
    if (!variant) {
      throw refuse(
        `quoteSiteOrder: variant ${rawLine.variantId} not on online shop menu for item ${item.id}`,
        `${item.name} is not available in that size for online ordering.`,
      );
    }
    if (item.soldOut || variant.soldOut) {
      throw refuse(`quoteSiteOrder: variant ${variant.id} sold out`, `${item.name} is sold out today.`);
    }

    const chosenIds = rawLine.optionValueIds ?? [];
    if (!Array.isArray(chosenIds)) {
      throw refuse('quoteSiteOrder: optionValueIds not an array', `Please check the choices for ${item.name}.`);
    }
    const seenOptionIds = new Set<string>();
    for (const id of chosenIds) {
      if (typeof id !== 'string' || seenOptionIds.has(id)) {
        throw refuse(`quoteSiteOrder: duplicate or invalid option value on item ${item.id}`, `Please check the choices for ${item.name}.`);
      }
      seenOptionIds.add(id);
    }

    // Index all online-orderable option values of this variant by optionValueId.
    const valueLookup = new Map<string, { groupId: string; groupName: string; name: string; priceDelta: Money }>();
    for (const g of variant.optionGroups) {
      for (const val of g.values) {
        valueLookup.set(val.id, {
          groupId: g.id,
          groupName: g.name,
          name: val.name,
          priceDelta: money(val.priceDelta),
        });
      }
    }

    const countByGroup = new Map<string, number>();
    const pricedOptions: SitePricedOption[] = [];
    let unitPrice: Money = money(variant.price);

    for (const optId of chosenIds) {
      const found = valueLookup.get(optId);
      if (!found) {
        throw refuse(
          `quoteSiteOrder: option ${optId} not available online for variant ${variant.id}`,
          `One of the options chosen for ${item.name} is not available online.`,
        );
      }
      countByGroup.set(found.groupId, (countByGroup.get(found.groupId) ?? 0) + 1);
      unitPrice = addMoney(unitPrice, found.priceDelta);
      pricedOptions.push({
        optionGroupId: found.groupId,
        optionGroupName: found.groupName,
        optionValueId: optId,
        optionValueName: found.name,
        priceDelta: found.priceDelta,
      });
    }

    for (const g of variant.optionGroups) {
      const chosenCount = countByGroup.get(g.id) ?? 0;
      if (chosenCount < g.min) {
        throw refuse(
          `quoteSiteOrder: group ${g.id} on variant ${variant.id} needs at least ${g.min}, got ${chosenCount}`,
          `Choose ${g.min === 1 ? 'an option' : `at least ${g.min} options`} for ${g.name} on ${item.name}.`,
        );
      }
      if (chosenCount > g.max) {
        throw refuse(
          `quoteSiteOrder: group ${g.id} on variant ${variant.id} allows at most ${g.max}, got ${chosenCount}`,
          `Choose at most ${g.max} ${g.max === 1 ? 'option' : 'options'} for ${g.name} on ${item.name}.`,
        );
      }
    }

    if (toCentavos(unitPrice) < 0n) {
      throw refuse(`quoteSiteOrder: negative unit price for variant ${variant.id}`, `${item.name} cannot be priced right now.`);
    }

    const lineTotal = fromCentavos(toCentavos(unitPrice) * BigInt(qty));
    subtotal = addMoney(subtotal, lineTotal);
    pricedLines.push({
      menuItemId: item.id,
      itemName: item.name,
      variantId: variant.id,
      variantLabel: variant.label,
      quantity: qty,
      basePrice: money(variant.price),
      unitPrice,
      lineTotal,
      options: pricedOptions,
    });
  }

  // Minimum order check (optional: null means no limit).
  if (menu.config.minOrder !== null) {
    const minAmount = money(menu.config.minOrder);
    if (compareMoney(subtotal, minAmount) < 0) {
      throw refuse(
        `quoteSiteOrder: subtotal ${subtotal} below minOrder ${minAmount}`,
        `Minimum order is ₱${minAmount}. Add more items to continue.`,
      );
    }
  }

  // Delivery radius check (optional: null means no limit). When set, customer must drop a map pin.
  let distanceKm: number | null = null;
  if (input.fulfilment === 'delivery' && menu.config.deliveryRadiusKm !== null) {
    const lat = input.geoLat;
    const lng = input.geoLng;
    if (
      typeof lat !== 'number' ||
      typeof lng !== 'number' ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      throw refuse(
        `quoteSiteOrder: delivery radius ${menu.config.deliveryRadiusKm}km requires customer map pin`,
        'Drop a delivery pin on the map so we can check if your address is within our delivery area.',
      );
    }
    if (!storeCoords) {
      throw refuse(
        `quoteSiteOrder: store ${menu.storeId} has radius but no coordinates`,
        'Delivery is not available at this branch right now.',
      );
    }
    const exactKm = haversineKm(storeCoords, { lat, lng });
    distanceKm = Math.round(exactKm * 100) / 100;
    if (!isWithinRadiusKm(exactKm, menu.config.deliveryRadiusKm)) {
      throw refuse(
        `quoteSiteOrder: distance ${distanceKm}km exceeds radius ${menu.config.deliveryRadiusKm}km`,
        `Your pin is outside our ${menu.config.deliveryRadiusKm} km delivery area. Switch to pickup or choose a closer branch.`,
      );
    }
  }

  const deliveryFee: Money = input.fulfilment === 'delivery' ? money(menu.config.deliveryFee!) : money('0.00');
  const total: Money = addMoney(subtotal, deliveryFee);

  return {
    ok: true,
    storeId: menu.storeId,
    storeCode: menu.storeCode,
    storeName: menu.storeName,
    fulfilment: input.fulfilment,
    currency: 'PHP',
    lines: pricedLines,
    subtotal,
    deliveryFee,
    total,
    prepEtaMinutes: menu.config.prepEtaMinutes,
    distanceKm,
  };
}

/**
 * Quote an online order for one live store using live server prices and store settings.
 * Must run inside `withSitePrincipal(orgId, { storeId: store.storeId })`.
 */
export async function quoteSiteOrder(
  tx: Tx,
  orgId: string,
  store: SiteLiveStoreRow,
  input: SiteQuoteInput,
  opts?: { readonly now?: Date },
): Promise<SiteQuoteResult> {
  const at = opts?.now ?? (await menuRepo.dbNow(tx));
  const today = toBusinessDate(at);
  if (!isStoreLiveOnDate(store.liveFrom, today)) {
    throw refuse(`quoteSiteOrder: store ${store.storeId} not live on ${today}`, 'Online ordering is not open at this branch yet.');
  }
  const shopMenu = await loadSiteShopMenu(tx, orgId, store, { now: at });
  return priceQuoteFromShopMenu(shopMenu, siteStoreCoords(store), input);
}
