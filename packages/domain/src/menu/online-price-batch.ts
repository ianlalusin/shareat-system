/**
 * T-672 S4b - set the ONLINE price of many menu variants at one store in one go ("mark items, then Store price + ₱5").
 *
 * A la carte items only (T-778): a package, refill or flavour has no online price. Nothing new is stored: each variant gets the online row `setMenuOffer` already writes (a `fixed_markup` / `percent_markup` rule that follows the store price), one
 * per menu hour the store sells it in (an `own` price: one `fixed` row, only where the counter price is one plain amount), and "not online" is the existing `withdrawMenuOffer`. All in ONE transaction: a refusal on any variant undoes every other,
 * and the sentence names the first item that failed. `set_menu_price` at the store is checked first (`setMenuOffer` checks it again per row), and each row keeps its
 * own audit entry exactly as when set one at a time.
 */
import { authorize, type Actor } from '@shareat/auth';
import { menuRepo, RefusalError, type Tx } from '@shareat/db';
import { isZero } from '@shareat/core/money';
import { refuse } from '../shared/refusal';
import { inTx, parseMarkupPercent, parseMenuAmount } from './shared';
import { setMenuOffer, withdrawMenuOffer } from './pricing';
import { previewOnlinePrice, ruleToOffer, type OnlineRule } from './online-price-rule';

export const ONLINE_BATCH_MAX = 200;

export interface OnlinePriceBatchInput {
  storeId: string;
  variantIds: string[];
  rule: OnlineRule;
  /** The caller edits a price it saw as live: refuse, rather than put the item online, when it no longer is. Ignored for not_online. */
  onlyIfOnline?: boolean;
}

const slotKey = (d: string | null): string => d ?? '';

/** Wraps a refusal so it names the item it stopped on; anything that is not a refusal (a fault) passes through untouched. */
function naming(itemName: string, err: unknown): unknown {
  if (err instanceof RefusalError) return refuse(`setOnlinePriceRuleBatch: ${itemName}: ${err.message}`, `${itemName}: ${err.userMessage} Nothing was changed.`);
  return err;
}

export async function setOnlinePriceRuleBatch(actor: Actor, input: OnlinePriceBatchInput, tx?: Tx): Promise<{ changed: number; unchanged: number }> {
  return inTx(tx, actor.orgId, async (trx) => {
    await authorize(trx, actor, 'set_menu_price', { storeId: input.storeId });
    if (input.variantIds.length === 0) throw refuse('setOnlinePriceRuleBatch: no items.', 'Tick at least one item first.');
    if (input.variantIds.length > ONLINE_BATCH_MAX) throw refuse('setOnlinePriceRuleBatch: too many.', `Set at most ${ONLINE_BATCH_MAX} items at a time.`);
    if (new Set(input.variantIds).size !== input.variantIds.length) throw refuse('setOnlinePriceRuleBatch: an item is listed twice.', 'An item is listed twice. Reload the page and try again.');
    const own = input.rule.kind === 'own' ? parseMenuAmount(input.rule.amount, 'setOnlinePriceRuleBatch: the online price', 'The online price', false) : null;
    // Zero would sell it for nothing online.
    if (own !== null && isZero(own)) throw refuse('setOnlinePriceRuleBatch: the own price is zero.', 'The price must be greater than ₱0.');
    const typed: OnlineRule = own !== null ? { kind: 'own', amount: own } : input.rule;
    const offer = ruleToOffer(typed);
    // The figure is checked once, up front, in plain words (setMenuOffer parses it again per row).
    if (input.rule.kind === 'pesos') parseMenuAmount(input.rule.amount, 'setOnlinePriceRuleBatch: the peso figure', 'The peso figure', true);
    if (input.rule.kind === 'percent') parseMarkupPercent(input.rule.percent, 'setOnlinePriceRuleBatch: the percent', 'The percent');

    const now = await menuRepo.dbNow(trx);
    const live = await menuRepo.offersInForce(trx, input.storeId, now);
    let changed = 0;
    let unchanged = 0;
    for (const variantId of input.variantIds) {
      const variant = await menuRepo.getVariant(trx, actor.orgId, variantId);
      const item = variant ? await menuRepo.getItem(trx, actor.orgId, variant.menuItemId) : undefined;
      if (!variant || !item) throw refuse('setOnlinePriceRuleBatch: variant not found.', 'An item in the list is gone. Reload the page and try again.');
      const name = variant.label ? `${item.name} (${variant.label})` : item.name;
      if (item.itemType !== 'a_la_carte') throw refuse('setOnlinePriceRuleBatch: not an a la carte item.', `${name}: Only a la carte items have an online price. Nothing was changed.`);
      const mine = live.filter((r) => r.variantId === variantId && !r.withdrawn);
      const storeRows = mine.filter((r) => r.channel === 'store');
      const onlineRows = mine.filter((r) => r.channel === 'online');
      if (input.onlyIfOnline && offer !== null && onlineRows.length === 0) {
        throw refuse('setOnlinePriceRuleBatch: not online any more.', 'This item is not online now. Reload the page.');
      }
      try {
        if (offer === null) {
          if (onlineRows.length === 0) unchanged += 1;
          for (const r of onlineRows) {
            await withdrawMenuOffer(actor, { storeId: input.storeId, variantId, channel: 'online', daypartId: r.daypartId }, trx);
            changed += 1;
          }
          continue;
        }
        if (storeRows.length === 0) {
          throw refuse('setOnlinePriceRuleBatch: no store price.', 'It has no store price here, so its online price has nothing to follow. Give it a store price first.');
        }
        if (offer.pricingMode === 'fixed' && storeRows.some((s) => s.daypartId !== null || s.bundleHeads !== null)) {
          throw refuse('setOnlinePriceRuleBatch: own price on a menu-hour or bundle price.', 'It is priced by menu hour or as a bundle, so it cannot have one online price of its own.');
        }
        // A rule that would take the price below zero makes the item vanish online (resolveOfferPrice: rule_below_zero); say so now, naming it, instead of writing it.
        for (const s of storeRows) {
          if (s.amount !== null && previewOnlinePrice(s.amount, typed, s.extraHeadAmount) === null) {
            throw refuse('setOnlinePriceRuleBatch: the rule goes below zero.', `That would take the online price of ${name} below zero (the main price or the extra-guest price).`);
          }
        }
        let wrote = 0;
        for (const s of storeRows) {
          const have = onlineRows.find((o) => slotKey(o.daypartId) === slotKey(s.daypartId));
          const same =
            have !== undefined &&
            have.pricingMode === offer.pricingMode &&
            (offer.pricingMode === 'fixed'
              ? Number(have.amount) === Number(offer.amount)
              : offer.pricingMode === 'fixed_markup'
                ? Number(have.fixedMarkupAmount) === Number(offer.fixedMarkupAmount)
                : Number(have.markupPercent) === Number(offer.markupPercent));
          if (same) continue;
          await setMenuOffer(actor, { storeId: input.storeId, variantId, channel: 'online', daypartId: s.daypartId, ...offer }, trx);
          wrote += 1;
        }
        if (wrote === 0) unchanged += 1;
        changed += wrote;
      } catch (err) {
        throw naming(name, err);
      }
    }
    return { changed, unchanged };
  });
}
