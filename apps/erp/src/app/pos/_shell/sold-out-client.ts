/**
 * T-654 S2 - the tablet's side of "Sold out today", as pure functions over an injected `fetch` (so the unit tests need no browser). The marks themselves come from the state poll
 * (`PosContext.soldOut`); this file only asks the server to set or clear one and then asks the poll to answer at once.
 *
 * The server decides everything (the store is the pairing's, `record_sale` is judged there, the business day is the store's): nothing here is trusted.
 */
export interface SoldOutMarkLike {
  readonly menuItemId: string;
  /** null = the whole item. */
  readonly variantId: string | null;
}

/** 'whole' when the item is marked sold out whole; 'size' when this size is (or only some sizes are, `variantId` null); 'none' otherwise. */
export function markState(marks: readonly SoldOutMarkLike[], menuItemId: string, variantId: string | null): 'whole' | 'size' | 'none' {
  if (marks.some((m) => m.menuItemId === menuItemId && m.variantId === null)) return 'whole';
  if (variantId === null) return marks.some((m) => m.menuItemId === menuItemId) ? 'size' : 'none';
  return marks.some((m) => m.menuItemId === menuItemId && m.variantId === variantId) ? 'size' : 'none';
}

export type SoldOutResult = { readonly ok: true; readonly wrote: boolean } | { readonly ok: false; readonly error: string };

const GENERIC = 'That did not go through. Check the connection and try again.';

export async function postSoldOut(fetchFn: typeof fetch, input: { menuItemId: string; variantId: string | null; soldOut: boolean }): Promise<SoldOutResult> {
  try {
    const res = await fetchFn('/api/pos/sold-out', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ menuItemId: input.menuItemId, variantId: input.variantId, soldOut: input.soldOut }),
    });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; wrote?: boolean; error?: string } | null;
    if (res.ok && body?.ok === true) return { ok: true, wrote: body.wrote === true };
    return { ok: false, error: typeof body?.error === 'string' && body.error !== '' ? body.error : GENERIC };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/** How long a finger must stay down on a tile before the sold-out options open. A touch rhythm, not a setting. */
export const LONG_PRESS_MS = 600;
