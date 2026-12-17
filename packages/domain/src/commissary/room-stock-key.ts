/** DEF-1034: the key of `DispatchInput.onHandByItemRoom` — stock is drawn per ROOM, so the gate reads per item + room. Zero-import leaf: pure unit tests use it without loading the database layer. */
export const roomStockKey = (itemId: string, locationId: string): string => `${itemId}:${locationId}`;
