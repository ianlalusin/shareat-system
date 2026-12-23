/** T-775 - a seat queued offline by the tablet's own builders lands on the server exactly as typed, and so does the queued edit after it. */
import { afterAll, describe, expect, it } from 'vitest';
import { applyPosEvents } from '../../../../packages/domain/src/pos/inbox';
import { seatEvent, sessionDetailsEvent } from '../../src/app/pos/_orders/payloads';
import { closeAll, fixture, signedIn, sql, uuid } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';

afterAll(closeAll);

describe('offline round trip', () => {
  it('syncs the counts and details identically', async () => {
    const f = await fixture('test');
    await signedIn(f, f.counterId);
    const counts = [{ label: 'Rice', qty: 4 }, { label: 'Cheese', qty: 0 }];
    const queued = seatEvent({
      personId: f.counterId, standId: f.stand7, heads: 4, cart: [], menu: { items: [] } as never, now: new Date(), newId: uuid,
      seating: { counts, note: 'No onions', name: 'Acme', tin: '123', address: 'Lipa' },
    });
    const sessionId = (queued.payload as { sessionId: string }).sessionId;
    const edit = sessionDetailsEvent({ personId: f.counterId, sessionId, note: 'No onions', name: 'Acme Corp', tin: '', address: 'Lipa', now: new Date() });
    const out = await applyPosEvents({ pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }, events: [{ ...queued, seq: 1 }, { ...edit, seq: 2 }] as never });
    expect(out.results.map((r) => r.status)).toEqual(['applied', 'applied']);
    const [row] = await sql`select seating_counts, seating_note, customer_name, customer_tin, customer_address from table_sessions where id = ${sessionId}`;
    expect(row).toEqual({ seating_counts: counts, seating_note: 'No onions', customer_name: 'Acme Corp', customer_tin: null, customer_address: 'Lipa' });
  });
});
