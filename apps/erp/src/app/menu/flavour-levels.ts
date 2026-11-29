/**
 * T-653: at which level(s) the item page shows a flavour card. A flavour link sits on the ITEM (the T-643 setup links packages and refills there: it applies to every variant) or on a
 * VARIANT (per variant). The card must edit the level that really exists, or saving would write a second link at the other level and leave the real one in place.
 *   - a link on the item  -> the item card (saving it changes every variant);
 *   - links on variants   -> one card per variant;
 *   - none yet            -> a package is set per variant, a refill on the item.
 * Both can show when both levels hold a link, so nothing that exists is hidden.
 */
export function flavourCardLevels(itemType: 'package' | 'refill', onItem: boolean, variantLinked: boolean): { item: boolean; variants: boolean } {
  const isRefill = itemType === 'refill';
  return { item: onItem || (isRefill && !variantLinked), variants: variantLinked || (!isRefill && !onItem) };
}

/**
 * Both levels hold a link (a package with an item link AND some variant links): a variant with no link of its own INHERITS the item's (project.ts rule I9), so its card is read-only
 * and says so, and the item card says which variants saving it changes. Returns the variants (in order) that inherit; empty unless the item itself is linked.
 */
export function inheritingVariants<T extends { id: string }>(onItem: boolean, variants: readonly T[], linkedVariantIds: ReadonlySet<string>): T[] {
  return onItem ? variants.filter((v) => !linkedVariantIds.has(v.id)) : [];
}

/**
 * T-653 follow-up (audit): the starting values and choices of a package card's "Guests pick at least / at most" selects. The server refuses a most (or fewest) above the number of
 * flavours ticked, so the card starts at min(stored most, ticked) - a package with 2 ticked flavours no longer opens at 3 and fails on Save - keeps fewest <= most, and offers 0..n /
 * 1..n only. The ticks change in the browser without a reload, so these are the choices for the flavours ticked WHEN THE PAGE LOADED (the card says so): tick more, Save, then raise the most.
 * With nothing ticked there is nothing to limit (an empty list removes the link): the usual 1 to 3.
 */
export function flavourPickChoices(stored: { min: number | null; max: number | null } | null, tickedCount: number, fallback: { min: number; max: number }): { min: number; max: number; minChoices: number[]; maxChoices: number[] } {
  const n = tickedCount > 0 ? tickedCount : fallback.max;
  const max = Math.max(1, Math.min(stored?.max ?? fallback.max, n));
  const min = Math.min(stored?.min ?? fallback.min, max);
  return { min, max, minChoices: Array.from({ length: n + 1 }, (_, i) => i), maxChoices: Array.from({ length: n }, (_, i) => i + 1) };
}
