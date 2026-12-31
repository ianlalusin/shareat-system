/**
 * T-797 - what a Prices cell shows for a channel an a la carte item is not on sale in, when it has a price (`loadOffPrices`). The same
 * figure starts the cell's price form. Null = draw the cell as usual.
 */
import type { ChannelPrices } from '@shareat/domain';

export interface OffCell {
  readonly price: string;
  readonly label: 'Off' | 'Not online';
}

export function offCellOf(input: {
  itemType: 'a_la_carte' | 'package' | 'refill';
  channel: 'store' | 'online';
  variantId: string;
  /** Every offer row in force at the store. */
  slots: readonly { variantId: string; channel: 'store' | 'online'; withdrawn: boolean }[];
  offPrices: ReadonlyMap<string, ChannelPrices>;
}): OffCell | null {
  const { itemType, channel, variantId, slots, offPrices } = input;
  if (itemType !== 'a_la_carte' || slots.some((r) => r.variantId === variantId && r.channel === channel && !r.withdrawn)) return null;
  const price = offPrices.get(variantId)?.[channel];
  return price == null ? null : { price, label: channel === 'store' ? 'Off' : 'Not online' };
}
