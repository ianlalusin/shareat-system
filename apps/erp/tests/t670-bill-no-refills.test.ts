import { describe, expect, it } from 'vitest';
import { projectOrders } from '@/app/pos/_orders/project';

/**
 * T-670 S2 - refills are never on the bill (Ian, 1 Dec 2026: "dont add the free refill lines onto the bill"). The server stopped sending them; a session body
 * the tablet cached BEFORE that may still hold one, and the sale the tablet then builds would not match the server's. The tablet drops them itself.
 */
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const line = (n: number, o: Record<string, unknown>) => ({ id: id(n), kind: 'item', name: 'X', qty: 1, unitPrice: '100.00', kitchenStatus: 'queued', servedQty: 0, bundleHeads: null, menuItemId: null, note: null, addedAtDevice: '2026-12-01T10:00:00.000Z', discounts: [], ...o });

describe('T-670 S2 - the tablet bill holds no refill line', () => {
  it('a cached session body with a refill line projects the package and the dish only', () => {
    const body = {
      session: { id: id(1), mode: 'dine_in', standId: id(2), status: 'open', headsCashier: 2, headsServer: null },
      lines: [line(11, { kind: 'package', name: 'Unli', qty: 2, unitPrice: '449.00' }), line(12, { name: 'Iced tea' }), line(13, { kind: 'refill', name: 'Pork - Bulgogi', unitPrice: '0.00' })],
    };
    const out = projectOrders(
      { openStands: [{ sessionId: id(1), standId: id(2), standNumber: 7, mode: 'dine_in', headsCashier: 2, headsServer: null, openedAtDevice: '2026-12-01T10:00:00.000Z' }], sessions: { [id(1)]: body as never } } as never,
      [],
      null,
    );
    expect(out.sessions[id(1)]!.lines.map((l) => l.name)).toEqual(['Unli', 'Iced tea']);
  });
});
