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
