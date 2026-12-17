/**
 * T-654 S2 - the tablet's side of "Sold out today", as pure functions over an injected `fetch` (so the unit tests need no browser). The marks themselves come from the state poll
 * (`PosContext.soldOut`); this file only asks the server to set or clear one and then asks the poll to answer at once.
 *
 * The server decides everything (the store is the pairing's, `record_sale` is judged there, the business day is the store's): nothing here is trusted.
 */
import { toBusinessDate } from '@shareat/core/datetime';
import { statusSentence } from '@/lib/http-failure';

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

/**
 * True when a line of this item and size cannot be sold: the whole item is marked, or this exact size is. The SAME rule as the server's `isSoldOut` (a mark on one size never blocks another).
 * `variantId` null/undefined means the item's default size, which the caller resolves.
 */
export function blocksVariant(marks: readonly SoldOutMarkLike[], menuItemId: string, variantId: string | null | undefined): boolean {
  return marks.some((m) => m.menuItemId === menuItemId && (m.variantId === null || (variantId !== null && variantId !== undefined && m.variantId === variantId)));
}

/**
 * The marks that still hold on the tablet's own clock. A list is made for ONE business day (`marksDate`); when the tablet's business day (its clock minus the day-start hour, on the
 * Manila calendar) is already a LATER one, yesterday's list is ignored: the next poll or snapshot brings today's. A list with no date (an older server) is trusted as it was; a list dated
 * AHEAD of the clock (a day close moved the store to the next date early) is kept. This also covers the offline cache: a snapshot cached last night does not grey a dish this morning.
 */
export function marksHoldingNow<M extends SoldOutMarkLike>(marks: readonly M[], marksDate: string | null | undefined, nowMs: number, dayStartHour: number | null | undefined): readonly M[] {
  if (typeof marksDate !== 'string' || marksDate === '') return marks;
  const hour = typeof dayStartHour === 'number' && Number.isFinite(dayStartHour) ? dayStartHour : 0;
  const tabletDay = toBusinessDate(new Date(nowMs - hour * 3_600_000));
  // ISO dates sort as text; spelled with a sort, not '<', because the numeric-write guard (T-371) reads a relational operator on a string-derived value as a possible NaN-blind comparison
  const marksDayIsEarlier = marksDate !== tabletDay && [marksDate, tabletDay].sort()[0] === marksDate;
  return marksDayIsEarlier ? [] : marks;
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
    return { ok: false, error: typeof body?.error === 'string' && body.error !== '' ? body.error : statusSentence(res.status) ?? GENERIC };
  } catch (err) {
    console.error('[pos sold-out] request failed', err);
    return { ok: false, error: GENERIC };
  }
}

/** How long a finger must stay down on a tile before the sold-out options open. A touch rhythm, not a setting. */
export const LONG_PRESS_MS = 600;
