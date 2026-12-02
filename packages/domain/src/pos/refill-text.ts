/**
 * T-670 S1 - how a refill reads, in ONE place (the stored line name, the refill queue, the kitchen card and the outage slip all use it).
 * Ian, 1 Dec 2026: "refills are always 1 per order take out the qty" (a meat), "Meats 1, sides keep a quantity".
 * v1 kitchen card title: "Pork - Bulgogi"; a side reads "Rice 3". Pure, DB-free (the tablet imports it).
 */

/** The name stored on a refill line: the item, then its one flavour after " - " (never the "+" a dish uses for options). */
export const refillLineName = (itemName: string, flavourNames: readonly string[]): string => (flavourNames.length ? `${itemName} - ${flavourNames.join(', ')}` : itemName);

/**
 * How a refill line reads on a card, a queue row or a slip. A SIDE keeps its quantity ("Rice 3"). A MEAT is one per request, so it carries none ("Pork - Bulgogi") -
 * except an old meat refill written before T-670 with a quantity above 1, which keeps its number so nobody under-cooks.
 */
export function refillText(l: { name: string; qty: number; isSide: boolean }): string {
  return l.isSide || l.qty > 1 ? `${l.name} ${l.qty}` : l.name;
}
