import { fromThousandths, toThousandths, type Quantity } from '../stock/quantity';

/**
 * The plain-words list of items the commissary cannot cover on a dispatch.
 *
 * ⭐ Stock is drawn per ITEM, so the quantity is summed per item before it meets what is on hand —
 * an item that fits on each line alone but not in total is listed, and each short item once.
 * Service lines and untracked items (no on-hand figure) are left out: they are not stock shortfalls.
 */
export function dispatchShortfall(
  lines: { itemId: string; itemKind: string; fulfilledQuantity: Quantity }[],
  onHandByItem: Record<string, Quantity>,
  itemNames: Map<string, string>,
): string[] {
  const needed = new Map<string, bigint>();
  for (const l of lines) {
    if (l.itemKind === 'service' || onHandByItem[l.itemId] === undefined) continue;
    needed.set(l.itemId, (needed.get(l.itemId) ?? 0n) + toThousandths(l.fulfilledQuantity));
  }
  const short: string[] = [];
  for (const [itemId, total] of needed) {
    const held = onHandByItem[itemId]!;
    if (total > toThousandths(held)) {
      const name = itemNames.get(itemId) ?? 'an item on this order';
      short.push(`${name} (needs ${fromThousandths(total)}, has ${held})`);
    }
  }
  return short;
}
