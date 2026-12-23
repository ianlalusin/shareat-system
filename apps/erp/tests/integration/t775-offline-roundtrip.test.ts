/** T-775 - a seat queued offline by the tablet's own builders lands on the server exactly as typed, and so does the queued edit after it. */
import { afterAll, describe, expect, it } from 'vitest';
import { applyPosEvents } from '../../../../packages/domain/src/pos/inbox';
import { seatEvent, sessionDetailsEvent } from '../../src/app/pos/_orders/payloads';
import { seatTableEvent } from '../../src/app/pos/_reservations/logic';
import { closeAll, fixture, signedIn, sql, uuid, type Fx } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';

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

  it('a cashier whose cached list had no customer saves a note: the stored name, TIN and address stay', async () => {
    const f = await fixture('test');
    await signedIn(f, f.counterId);
    const queued = seatEvent({ personId: f.counterId, standId: f.stand7, heads: 2, cart: [], menu: { items: [] } as never, now: new Date(), newId: uuid, seating: { name: 'Acme', tin: '123', address: 'Lipa' } });
    const sessionId = (queued.payload as { sessionId: string }).sessionId;
    const edit = sessionDetailsEvent({ personId: f.counterId, sessionId, note: 'Baby chair', now: new Date() });
    const none = sessionDetailsEvent({ personId: f.counterId, sessionId, now: new Date() });
    const out = await applyPosEvents({ pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }, events: [{ ...queued, seq: 1 }, { ...edit, seq: 2 }, { ...none, seq: 3 }] as never });
    expect(out.results.map((r) => r.status)).toEqual(['applied', 'applied', 'applied']);
    const [row] = await sql`select seating_note, customer_name, customer_tin, customer_address from table_sessions where id = ${sessionId}`;
    expect(row).toEqual({ seating_note: 'Baby chair', customer_name: 'Acme', customer_tin: '123', customer_address: 'Lipa' });
  });

  it.each([
    ['seat', (f: Fx, over: (max: number) => string) => [seatEvent({ personId: f.counterId, standId: f.stand7, heads: 2, cart: [], menu: { items: [] } as never, now: new Date(), newId: uuid, seating: { note: over(200), name: over(60), tin: over(20), address: over(200) } })]],
    ['reservation seat', (f: Fx, over: (max: number) => string) => [seatTableEvent({ personId: f.counterId, now: new Date(), sessionId: uuid(), standId: f.stand7, heads: 2, customerName: over(60) })]],
  ])('the server accepts a %s with texts cut beside an emoji, and the edit after it', async (_name, make) => {
    const f = await fixture('test');
    await signedIn(f, f.counterId);
    const over = (max: number) => 'x'.repeat(max - 1) + '\u{1F600}';
    const [queued] = make(f, over);
    const sessionId = (queued!.payload as { sessionId: string }).sessionId;
    const edit = sessionDetailsEvent({ personId: f.counterId, sessionId, note: 'n' + over(199), name: 'n' + over(59), now: new Date() });
    const out = await applyPosEvents({ pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }, events: [{ ...queued, seq: 1 }, { ...edit, seq: 2 }] as never });
    expect(out.results.map((r) => [r.status, r.error ?? null])).toEqual([['applied', null], ['applied', null]]);
  });
});
