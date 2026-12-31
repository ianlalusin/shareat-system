/**
 * DEF-1111 - what the Prices table shows about "copies the main item's price", by the same rule the save uses (`sizeFollowsMain`).
 * Reads `slots` (every offer row in force) and not the "live right now" rows, so a menu-hour price never reads as a plain one.
 */
import { counterPriceOf, sizeFollowsMain, sizeLinkInput } from '@shareat/domain';
import type { VariantPricingRuleRow } from '@shareat/db';
import type { PricesPageData } from '../menu/lib';

type Item = Pick<PricesPageData['items'][number], 'name' | 'variants'>;

export interface SizeLinkView {
  /** A size: it copies the main item's price now. Always false for the main item. */
  readonly followsMain: boolean;
  /** The main item: the labels of the sizes a new price updates. Empty for a size. */
  readonly followingSizes: readonly string[];
}

export function sizeLinkOf(
  slots: PricesPageData['slots'],
  rules: ReadonlyMap<string, Pick<VariantPricingRuleRow, 'inheritMainPrice'> & { keptStorePrice?: string | null }>,
  item: Item,
  v: Item['variants'][number],
): SizeLinkView {
  const main = item.variants.find((x) => x.isDefault);
  const mainPrice = main ? counterPriceOf(slots, main.id).amount : null;
  const follows = (id: string) => sizeFollowsMain(sizeLinkInput(rules.get(id), counterPriceOf(slots, id)), mainPrice);
  return v.isDefault
    ? { followsMain: false, followingSizes: item.variants.filter((s) => !s.isDefault && follows(s.id)).map((s) => s.label ?? item.name) }
    : { followsMain: follows(v.id), followingSizes: [] };
}
