// Client-side cart for the SharEat storefront. Lives in localStorage only — the
// server (placeOrder) is the price authority, so stored prices are display-only.

import { cartSubtotalCentavos, formatPesoCentavos } from "../lib/shop-data";

export type CartModifier = {
  groupId: string;
  groupName: string;
  valueId: string;
  valueName: string;
  priceDelta: number;
  priceDeltaText?: string;
};

export type CartItem = {
  key: string;
  productId: string;
  variantId: string | null;
  name: string;
  unitPrice: number; // base + variant; display only
  unitPriceText?: string;
  qty: number;
  modifiers: CartModifier[];
  modifiersTotal: number;
  note?: string;
  imageUrl?: string | null;
};

export type Cart = {
  items: CartItem[];
  backend?: "v1" | "v2";
  storeId?: string;
};

const KEY = "shareat_cart_v1";
const listeners = new Set<() => void>();

export function lineKey(productId: string, variantId: string | null, modifiers: CartModifier[]): string {
  const mod = [...modifiers]
    .map((m) => `${m.groupId}:${m.valueId}`)
    .sort()
    .join(",");
  return `${productId}|${variantId || ""}|${mod}`;
}

export function getCart(): Cart {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { items: [] };
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) return { items: [] };
    return parsed as Cart;
  } catch {
    return { items: [] };
  }
}

function save(cart: Cart) {
  try {
    localStorage.setItem(KEY, JSON.stringify(cart));
  } catch {
    /* storage full / disabled — ignore */
  }
  listeners.forEach((fn) => fn());
}

export function onCartChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function addItem(
  item: Omit<CartItem, "key">,
  qty = 1,
  owner?: { backend: "v1" | "v2"; storeId: string },
) {
  const cart = getCart();
  if (owner) {
    cart.backend = owner.backend;
    cart.storeId = owner.storeId;
  }
  const key = lineKey(item.productId, item.variantId, item.modifiers);
  const existing = cart.items.find((i) => i.key === key);
  if (existing) existing.qty = Math.min(99, existing.qty + qty);
  else cart.items.push({ ...item, key, qty: Math.min(99, Math.max(1, qty)) });
  save(cart);
}

export function setQty(key: string, qty: number) {
  const cart = getCart();
  const it = cart.items.find((i) => i.key === key);
  if (!it) return;
  if (qty <= 0) cart.items = cart.items.filter((i) => i.key !== key);
  else it.qty = Math.min(99, qty);
  save(cart);
}

export function removeItem(key: string) {
  setQty(key, 0);
}

export function clearCart() {
  save({ items: [] });
}

export function cartCount(): number {
  return getCart().items.reduce((n, i) => n + i.qty, 0);
}

export function cartSubtotal(): number {
  return Number(cartSubtotalCentavos(getCart().items)) / 100;
}

export function cartSubtotalCents(): bigint {
  return cartSubtotalCentavos(getCart().items);
}

export function peso(n: number): string {
  return `₱${Number(n || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function pesoCents(c: bigint): string {
  return formatPesoCentavos(c);
}
