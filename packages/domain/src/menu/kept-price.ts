/**
 * T-797 - the price of a channel an a la carte item is not on sale in. docs/tasks/797-price-fill.md. Nothing that sells reads a kept price.
 *
 * `offPriceOf` is the one meaning of "has a price": the kept one, else the last all-day plain amount that was live there. The first price of
 * one channel is copied once into the other (`fillOtherChannel`); the two are never linked afterwards.
 */
import { authorize, type Actor } from '@shareat/auth';
import { listPricingRulesForStore, menuRepo, setKeptPrice, type Tx } from '@shareat/db';
import { MENU_CHANNELS, type MenuChannel, type MenuPricingMode } from '@shareat/db/schema';
import type { Decimal } from '@shareat/core/money';
import { gone, refuse } from '../shared/refusal';
import { audit, inTx, parseMenuAmount } from './shared';

export type ChannelPrices = Record<MenuChannel, string | null>;

export function offPriceOf(
  kept: string | null | undefined,
  lastLive: { pricingMode: MenuPricingMode; amount: string | null; bundleHeads: number | null } | undefined,
): string | null {
  if (kept != null) return kept;
  return lastLive && lastLive.pricingMode === 'fixed' && lastLive.bundleHeads === null ? lastLive.amount : null;
}

/** `offPriceOf` for both channels of each variant. It means something only for a channel the variant is not on sale in. */
export async function loadOffPrices(tx: Tx, orgId: string, storeId: string, variantIds: readonly string[]): Promise<Map<string, ChannelPrices>> {
  const rules = await listPricingRulesForStore(tx, orgId, storeId, variantIds);
  const lastLive = new Map((await menuRepo.lastAllDayLiveOffers(tx, storeId, variantIds)).map((r) => [`${r.variantId}|${r.channel}`, r]));
  return new Map(
    variantIds.map((id) => [
      id,
      {
        store: offPriceOf(rules.get(id)?.keptStorePrice, lastLive.get(`${id}|store`)),
        online: offPriceOf(rules.get(id)?.keptOnlinePrice, lastLive.get(`${id}|online`)),
      },
    ]),
  );
}

/** Copies `amount`, just saved for `channel`, to the other channel when that one has no price at all. Call under the variant's lock. */
export async function fillOtherChannel(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; variantId: string; channel: MenuChannel; amount: Decimal<'14,2'> },
): Promise<{ channel: MenuChannel; amount: string } | null> {
  const { storeId, variantId, amount } = input;
  const other: MenuChannel = input.channel === 'store' ? 'online' : 'store';
  const state = await menuRepo.channelState(tx, storeId, variantId, other);
  if (state.live || state.scheduled) return null;
  if ((await loadOffPrices(tx, actor.orgId, storeId, [variantId])).get(variantId)![other] !== null) return null;
  await setKeptPrice(tx, actor.orgId, { storeId, variantId, channel: other, amount, updatedBy: actor.personId });
  return { channel: other, amount };
}

/** Sets (blank: clears) the price of a channel the item is not on sale in. It writes no offer, so nothing goes on sale. */
export async function keepMenuPrice(
  actor: Actor,
  input: { storeId: string; variantId: string; channel: MenuChannel; amount: string | null },
  tx?: Tx,
): Promise<{ filled: MenuChannel | null }> {
  return inTx(tx, actor.orgId, async (trx) => {
    await authorize(trx, actor, 'set_menu_price', { storeId: input.storeId });
    const { storeId, variantId, channel } = input;
    if (!(MENU_CHANNELS as readonly unknown[]).includes(channel)) {
      throw refuse('keepMenuPrice: channel must be store or online.', 'Choose the store (counter and tables) or online.');
    }
    const variant = await menuRepo.getVariant(trx, actor.orgId, variantId);
    if (!variant) throw gone(`keepMenuPrice: variant ${variantId} does not exist.`, 'variant');
    await menuRepo.lockKey(trx, variantId);
    if ((await menuRepo.getItem(trx, actor.orgId, variant.menuItemId))?.itemType !== 'a_la_carte') {
      throw refuse('keepMenuPrice: only an a la carte item keeps a price.', 'Only an à la carte item can have a price saved while it is off.');
    }
    const state = await menuRepo.channelState(trx, storeId, variantId, channel);
    if (state.live) {
      throw refuse('keepMenuPrice: the channel is on sale.', 'This item is on sale there now. Change its price instead.');
    }
    const counter = channel === 'store' ? state : await menuRepo.channelState(trx, storeId, variantId, 'store');
    if (counter.byHourOrBundle) {
      throw refuse('keepMenuPrice: the counter price is by hour or a bundle.', 'This item is priced by menu hour or as a bundle, so it has no single price to save.');
    }
    const amount = input.amount == null || input.amount.trim() === '' ? null : parseMenuAmount(input.amount, 'keepMenuPrice: the price', 'The price', false);
    const snapshot = async () => {
      const rule = (await listPricingRulesForStore(trx, actor.orgId, storeId, [variantId])).get(variantId);
      return { keptStorePrice: rule?.keptStorePrice ?? null, keptOnlinePrice: rule?.keptOnlinePrice ?? null };
    };
    const before = await snapshot();
    await setKeptPrice(trx, actor.orgId, { storeId, variantId, channel, amount, updatedBy: actor.personId });
    const filled = amount === null ? null : await fillOtherChannel(trx, actor, { storeId, variantId, channel, amount });
    await audit(trx, actor, 'menu_offer_set', storeId, variantId, before, await snapshot());
    return { filled: filled?.channel ?? null };
  });
}
