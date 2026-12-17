import { roomStockKey } from '../commissary/room-stock-key';
import { fromThousandths, toThousandths, type Quantity } from '../stock/quantity';

/**
 * The plain-words list of items the commissary cannot cover on a dispatch.
 *
 * ⭐ Stock is drawn per ITEM + SOURCE ROOM (DEF-1034), so the quantity is summed per item + room before it
 * meets that room's balance — a room can be short while the store total is enough, and the room is named.
 * Service lines are left out: they are not stock. A stock item with no balance in its room is listed, so
 * staff are told to set the commissary's inventory first.
 */
export function dispatchShortfall(
  lines: { itemId: string; itemKind: string; sourceLocationId: string; sourceLocationName?: string; fulfilledQuantity: Quantity }[],
  onHandByItemRoom: Record<string, Quantity>,
  itemNames: Map<string, string>,
): string[] {
  const needed = new Map<string, { itemId: string; room: string; total: bigint }>();
  for (const l of lines) {
    if (l.itemKind === 'service') continue;
    const key = roomStockKey(l.itemId, l.sourceLocationId);
    const seen = needed.get(key);
    needed.set(key, {
      itemId: l.itemId,
      room: l.sourceLocationName ?? l.sourceLocationId,
      total: (seen?.total ?? 0n) + toThousandths(l.fulfilledQuantity),
    });
  }
  const short: string[] = [];
  for (const [key, { itemId, room, total }] of needed) {
    const name = `${itemNames.get(itemId) ?? 'an item on this order'} in ${room}`;
    const held = onHandByItemRoom[key];
    if (held === undefined) {
      short.push(`${name} (no stock record yet — set the commissary's inventory first)`);
    } else if (total > toThousandths(held)) {
      short.push(`${name} (needs ${fromThousandths(total)}, has ${held})`);
    }
  }
  return short;
}
