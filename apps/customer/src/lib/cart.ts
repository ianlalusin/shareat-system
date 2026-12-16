import type { OrderLine } from '@/data/types';

/** A cart is item ids and quantities only (plus the size and choices picked on the option sheet, T-722). No price ever lives on the phone. Helpers never mutate their input. */
export interface Cart {
  lines: OrderLine[];
}

/** What the option sheet picked for one line: a size and choices, by id. Absent = a plain add (the item's only size, no choices). */
export interface Pick {
  variantId?: string;
  optionIds?: readonly string[];
}

export const MAX_QTY = 20;

export function emptyCart(): Cart {
  return { lines: [] };
}

/** Two lines are the same line only when item, size and choices all match (the choices in any order). */
const sameLine = (l: OrderLine, itemId: string, pick?: Pick): boolean =>
  l.itemId === itemId && (l.variantId ?? '') === (pick?.variantId ?? '') && [...(l.optionIds ?? [])].sort().join(',') === [...(pick?.optionIds ?? [])].sort().join(',');

export function setQty(cart: Cart, itemId: string, qty: number, pick?: Pick): Cart {
  const rest = cart.lines.filter((l) => !sameLine(l, itemId, pick));
  if (!Number.isFinite(qty) || qty <= 0) return { lines: rest };
  const next: OrderLine = { itemId, qty: Math.min(Math.floor(qty), MAX_QTY), ...(pick?.variantId ? { variantId: pick.variantId } : {}), ...(pick?.optionIds && pick.optionIds.length > 0 ? { optionIds: [...pick.optionIds].sort() } : {}) };
  const at = cart.lines.findIndex((l) => sameLine(l, itemId, pick));
  if (at === -1) return { lines: [...rest, next] };
  const lines = cart.lines.slice();
  lines[at] = next;
  return { lines };
}

export function addItem(cart: Cart, itemId: string, pick?: Pick): Cart {
  const have = cart.lines.find((l) => sameLine(l, itemId, pick))?.qty ?? 0;
  return setQty(cart, itemId, have + 1, pick);
}

export function removeItem(cart: Cart, itemId: string, pick?: Pick): Cart {
  return { lines: cart.lines.filter((l) => !sameLine(l, itemId, pick)) };
}

export function cartCount(cart: Cart): number {
  return cart.lines.reduce((sum, l) => sum + l.qty, 0);
}

export function toOrderLines(cart: Cart): OrderLine[] {
  return cart.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, ...(l.variantId ? { variantId: l.variantId } : {}), ...(l.optionIds ? { optionIds: [...l.optionIds] } : {}) }));
}

/** A stable key for one cart line (React keys, tests). */
export const lineKey = (l: OrderLine): string => `${l.itemId}|${l.variantId ?? ''}|${[...(l.optionIds ?? [])].sort().join(',')}`;
