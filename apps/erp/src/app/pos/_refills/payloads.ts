/**
 * T-529 R2 - what the Refills tab sends. The tablet's refill is the outbox kind `refill.requested` (T-525); a phone's is the Server Action's input. Both
 * carry the same lines, and NEVER a price (a refill is a price-0 line the server writes). `newId` is the caller's: a line id only makes a resend harmless
 * ("already recorded") when the SAME request is sent with the SAME ids, so the Refills tab keeps one cart's ids until the send succeeds or the cart
 * changes, and hands them back here. Rows with a quantity of 0 are left out; an all-zero cart is refused in one sentence.
 *
 * T-670 S1 (Ian, 1 Dec 2026: "refills are always 1 per order take out the qty", "Meats 1, sides keep a quantity"): a MEAT row is selected or not and always
 * goes with qty 1; a SIDE row keeps its quantity. A meat and a side are never in the same request (v1): `splitCart` makes two.
 */
import type { NewPosEvent } from '@/lib/pos-device';

export const PICK_A_MEAT = 'Pick at least one meat or other refill.';

/** A side's number, kept between 0 and the business rule `pos.refill_side_max` (the caller passes the store's value). */
export const stepQty = (qty: number, delta: 1 | -1, max: number): number => Math.min(max, Math.max(0, qty + delta));

/** `optionValueId`: the one flavour chosen for the meat (T-566), if any. `isSide`: a side keeps `qty`; a meat is always one. `note`: the optional per-meat note. */
export type CartRow = { itemId: string; qty: number; optionValueId?: string | null; isSide?: boolean; note?: string | null };
type Cart = readonly CartRow[];

/** The meats and the sides of a cart as two requests (never mixed), meats first. An empty half is left out. */
export function splitCart(cart: Cart): Cart[] {
  const live = cart.filter((c) => c.qty > 0);
  return [live.filter((c) => c.isSide !== true), live.filter((c) => c.isSide === true)].filter((c) => c.length > 0);
}

const pick = (cart: Cart, newId: () => string) => {
  const rows = cart.filter((c) => c.qty > 0);
  if (rows.length === 0) throw new Error(PICK_A_MEAT);
  return rows.map((c) => ({
    lineId: newId(),
    menuItemId: c.itemId,
    qty: c.isSide === true ? c.qty : 1,
    ...(c.optionValueId ? { optionValueIds: [c.optionValueId] } : {}),
    ...(c.note && c.note.trim() !== '' ? { note: c.note.trim() } : {}),
  }));
};

export function refillEvent(i: { personId: string; sessionId: string; cart: Cart; now: Date; newId: () => string }): NewPosEvent {
  const at = i.now.toISOString();
  return {
    kind: 'refill.requested',
    personId: i.personId,
    occurredAtDevice: at,
    payload: { sessionId: i.sessionId, lines: pick(i.cart, i.newId).map((l) => ({ ...l, addedAtDevice: at })) },
  };
}

export function refillRequestInput(i: { sessionId: string; cart: Cart; newId: () => string; now?: Date }): { sessionId: string; lines: { lineId: string; menuItemId: string; qty: number; optionValueIds?: string[]; note?: string }[] } {
  return { sessionId: i.sessionId, lines: pick(i.cart, i.newId) };
}
