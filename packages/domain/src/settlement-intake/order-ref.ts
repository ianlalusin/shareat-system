/**
 * T-716 - the one place an order reference is cleaned, so a payout file's reference (Grab "Short Order ID", Foodpanda "Order Code") and the one a person typed on a wastage
 * compare equal. Trimmed, no inner whitespace, upper case. Empty or over the limit is no reference (the safe side: the wastage is then matched by nothing and stays open).
 */
export const ORDER_REF_MAX = 40;

export function normaliseOrderRef(raw: string | null | undefined): string | null {
  const ref = (raw ?? '').replace(/\s+/g, '').toUpperCase();
  return ref.length === 0 || ref.length > ORDER_REF_MAX ? null : ref;
}
