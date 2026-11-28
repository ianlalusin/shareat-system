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
