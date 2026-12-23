/**
 * T-775 - seating details (counts, note, take-out name, customer name/TIN/address) on the POS. docs/tasks/775-pos-seating-details.md. Real Postgres, the real inbox.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { pgMessageOf } from '@shareat/db/pg-error';
import { applyPosEvents } from '../../src/pos/inbox';
import { createReasonOption, updateReasonOption } from '../../src/pos/reason-options';
import { listKitchenQueue, listOpenStands, receiptPaperOf } from '../../src/pos';
import {
  asOrg, auditRows, closeAll, eventsOf, ev, fixture, linesAddedPayload, newStand, salePayload, signedIn, sql, standOpenedPayload, uuid,
  type Ev, type Fx,
} from './_fixtures/t525-pos';

afterAll(closeAll);

const sessionRow = async (id: string) => (await sql`select * from table_sessions where id = ${id}`)[0]!;
const send = (f: Fx, events: Ev[]) => applyPosEvents({ pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }, events });
const statuses = async (f: Fx, events: Ev[]) => (await send(f, events)).results.map((r) => r.status);

const COUNTS = [{ label: 'Rice', qty: 4 }, { label: 'Cheese', qty: 3 }];
const DETAILS = { seatingNote: 'No onions', seatingCounts: COUNTS, customerName: 'Acme Trading', customerTin: '123-456-789-000', customerAddress: '12 Mabini St, Lipa City' };
const EDIT = { seatingNote: 'No onions, baby chair', customerName: 'Acme Corp', customerTin: '999-999-999-000', customerAddress: '1 New Road' };

async function ready(mode: 'test' = 'test') {
  const f = await fixture(mode);
  await signedIn(f, f.counterId, f.kitchenId);
  return f;
}
const open = (f: Fx, seq: number, sessionId: string, extra: Record<string, unknown> = {}) =>
  ev(seq, 'stand.opened', f.counterId, { ...standOpenedPayload(sessionId, f.stand7, 4), ...extra });
const edit = (f: Fx, seq: number, sessionId: string, o: Record<string, unknown> = EDIT, who = f.counterId) =>
  ev(seq, 'session.details_set', who, { sessionId, ...o, atDevice: new Date().toISOString() });

async function paidTable(f: Fx, extra: Record<string, unknown>) {
  const sessionId = uuid();
  const porkLineId = uuid();
  const sale = salePayload(f, { sessionId, porkLineId });
  const out = await send(f, [
    open(f, 1, sessionId, extra),
    ev(2, 'lines.added', f.counterId, linesAddedPayload(sessionId, [{ lineId: porkLineId, item: f.menu.pork, qty: 2 }])),
    ev(3, 'sale.completed', f.counterId, sale),
  ]);
  expect(out.results.map((r) => r.status)).toEqual(['applied', 'applied', 'applied']);
  return { sessionId, receiptId: sale.receiptId as string };
}
const receiptRow = async (receiptId: string) => (await sql`select customer_name, customer_tin, customer_address from pos_sales_receipts where id = ${receiptId}`)[0]!;

describe('seat, pay and print', () => {
  it('stores the fields on the table and copies the customer onto the receipt', async () => {
    const f = await ready();
    const { sessionId, receiptId } = await paidTable(f, DETAILS);
    expect(await sessionRow(sessionId)).toMatchObject({ seating_note: 'No onions', seating_counts: COUNTS, customer_name: 'Acme Trading', customer_tin: '123-456-789-000', customer_address: '12 Mabini St, Lipa City' });
    expect(await receiptRow(receiptId)).toMatchObject({ customer_name: 'Acme Trading', customer_tin: '123-456-789-000', customer_address: '12 Mabini St, Lipa City' });
    const paper = await asOrg(f.orgId, (tx) => receiptPaperOf(tx, f.counter, { storeId: f.storeId, receiptId }));
    expect(paper.customer).toEqual({ name: 'Acme Trading', tin: '123-456-789-000', address: '12 Mabini St, Lipa City' });
  });

  it('accepts a real old-shape event: a dine-in and a nameless take-out queued by the old app are not lost', async () => {
    const f = await ready();
    const dineIn = uuid();
    const takeOut = uuid();
    const at = new Date().toISOString();
    const lineId = uuid();
    // exactly the keys the old app sent (payloads.ts before T-775)
    expect(await statuses(f, [
      ev(1, 'stand.opened', f.counterId, { sessionId: dineIn, mode: 'dine_in', standId: f.stand7, headsCashier: 2, openedAtDevice: at, lines: [] }),
      ev(2, 'stand.opened', f.counterId, { sessionId: takeOut, mode: 'take_out', headsCashier: 0, openedAtDevice: at, lines: [{ lineId, menuItemId: f.menu.cola.itemId, variantId: f.menu.cola.variantId, qty: 1, addedAtDevice: at }] }),
    ])).toEqual(['applied', 'applied']);
    for (const id of [dineIn, takeOut]) expect(await sessionRow(id)).toMatchObject({ seating_note: null, seating_counts: null, customer_name: null, customer_tin: null, customer_address: null });
  });

  it('a blank field is stored as nothing', async () => {
    const f = await ready();
    const sessionId = uuid();
    expect(await statuses(f, [open(f, 1, sessionId, { seatingNote: '   ', customerName: '  Ana  ', seatingCounts: [] })])).toEqual(['applied']);
    expect(await sessionRow(sessionId)).toMatchObject({ seating_note: null, seating_counts: null, customer_name: 'Ana' });
  });

  it('a queued seat sent twice writes once', async () => {
    const f = await ready();
    const sessionId = uuid();
    const e = open(f, 1, sessionId, DETAILS);
    expect(await statuses(f, [e])).toEqual(['applied']);
    expect(await statuses(f, [e])).toEqual(['duplicate']);
    expect(await sql`select id from table_sessions where id = ${sessionId}`).toHaveLength(1);
  });
});

describe('editing the details', () => {
  it('changes the note and the customer while the table is open, audited without the values, and leaves the counts', async () => {
    const f = await ready();
    const sessionId = uuid();
    await send(f, [open(f, 1, sessionId, DETAILS)]);
    const e = edit(f, 2, sessionId);
    expect(await statuses(f, [e])).toEqual(['applied']);
    expect(await statuses(f, [e])).toEqual(['duplicate']);
    expect(await sessionRow(sessionId)).toMatchObject({ seating_note: EDIT.seatingNote, customer_name: EDIT.customerName, customer_tin: EDIT.customerTin, customer_address: EDIT.customerAddress, seating_counts: COUNTS });
    const rows = await auditRows(f, 'pos.session_details_set');
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).not.toContain('Acme');
    expect(JSON.stringify(rows[0])).not.toContain('999-999');
  });

  it('writes nothing when nothing changes', async () => {
    const f = await ready();
    const sessionId = uuid();
    await send(f, [open(f, 1, sessionId, DETAILS)]);
    const same = { seatingNote: DETAILS.seatingNote, customerName: DETAILS.customerName, customerTin: DETAILS.customerTin, customerAddress: DETAILS.customerAddress };
    expect(await statuses(f, [edit(f, 2, sessionId, same)])).toEqual(['applied']);
    expect(await auditRows(f, 'pos.session_details_set')).toHaveLength(0);
  });

  it('leaves alone a key that is absent, clears one sent empty, and does nothing with no key', async () => {
    const f = await ready();
    const sessionId = uuid();
    await send(f, [open(f, 1, sessionId, DETAILS)]);
    expect(await statuses(f, [edit(f, 2, sessionId, { seatingNote: 'Baby chair' })])).toEqual(['applied']);
    expect(await sessionRow(sessionId)).toMatchObject({ seating_note: 'Baby chair', customer_name: 'Acme Trading', customer_tin: '123-456-789-000', customer_address: '12 Mabini St, Lipa City' });
    expect(await statuses(f, [edit(f, 3, sessionId, { customerTin: '' })])).toEqual(['applied']);
    expect(await sessionRow(sessionId)).toMatchObject({ seating_note: 'Baby chair', customer_name: 'Acme Trading', customer_tin: null });
    expect(await statuses(f, [edit(f, 4, sessionId, {})])).toEqual(['applied']);
    expect(await auditRows(f, 'pos.session_details_set')).toHaveLength(2);
  });

  it('is refused after payment', async () => {
    const f = await ready();
    const { sessionId, receiptId } = await paidTable(f, DETAILS);
    const out = await send(f, [edit(f, 4, sessionId)]);
    expect(out.results[0]!.status).toBe('quarantined');
    expect(out.results[0]!.error).toContain('already paid');
    expect(await sessionRow(sessionId)).toMatchObject({ customer_name: 'Acme Trading' });
    expect(await receiptRow(receiptId)).toMatchObject({ customer_name: 'Acme Trading' });
  });

  it('is refused for a person without record_sale', async () => {
    const f = await ready();
    const sessionId = uuid();
    await send(f, [open(f, 1, sessionId)]);
    const out = await send(f, [edit(f, 2, sessionId, EDIT, f.kitchenId)]);
    expect(out.results[0]!.status).toBe('quarantined');
    expect(out.results[0]!.error).toContain('POS_EVENT_NOT_ALLOWED');
    expect(await sessionRow(sessionId)).toMatchObject({ customer_name: null });
    expect((await eventsOf(f)).at(-1)!.status).toBe('quarantined');
  });
});

describe('the database holds the line', () => {
  const session = async () => {
    const f = await ready();
    const sessionId = uuid();
    await send(f, [open(f, 1, sessionId)]);
    return { f, sessionId };
  };
  const refuses = async (q: PromiseLike<unknown>) => await expect(Promise.resolve(q)).rejects.toThrow();
  const violates = async (q: PromiseLike<unknown>, constraint: string) => {
    const error = await Promise.resolve(q).then(() => null, (e: unknown) => e);
    expect(pgMessageOf(error)).toContain(constraint);
  };

  it('CHECKs refuse an oversize, blank or padded text and a bad count list', async () => {
    const { sessionId } = await session();
    const set = (column: string, value: string) => sql.unsafe(`update table_sessions set ${column} = $1 where id = $2`, [value, sessionId]);
    for (const [column, max] of [['seating_note', 200], ['customer_name', 60], ['customer_tin', 20], ['customer_address', 200]] as const) {
      await set(column, 'x'.repeat(max));
      await violates(set(column, 'x'.repeat(max + 1)), `table_sessions_${column}_check`);
    }
    await violates(set('seating_note', '  '), 'table_sessions_seating_note_check');
    await violates(set('customer_name', ' Ana'), 'table_sessions_customer_name_check');
    const insert = (counts: string) =>
      sql.unsafe(`insert into table_sessions (id, org_id, store_id, stand_id, mode, heads_cashier, opened_by, opened_at_device, opened_on_pairing_id, seating_counts)
        select '${uuid()}', org_id, store_id, null, 'take_out', 0, opened_by, now(), opened_on_pairing_id, '${counts}'::jsonb from table_sessions where id = '${sessionId}'`);
    await insert('[{"label":"Rice","qty":999}]');
    for (const counts of ['{"label":"Rice","qty":1}', '[{"label":"Rice","qty":1000}]', '[{"label":"Rice","qty":-1}]', '[{"label":"Rice","qty":1.5}]', '[{"label":" ","qty":1}]', '[{"qty":1}]', '[1]', JSON.stringify(Array.from({ length: 5 }, (_, i) => ({ label: `c${i}`, qty: 1 })))]) {
      await violates(insert(counts), 'table_sessions_seating_counts_check');
    }
  });

  it('the counts never change once written, and a paid table keeps its text', async () => {
    const f = await ready();
    const { sessionId } = await paidTable(f, DETAILS);
    await refuses(sql`update table_sessions set customer_name = 'Other' where id = ${sessionId}`);
    await refuses(sql`update table_sessions set seating_note = null where id = ${sessionId}`);
    const open2 = await session();
    await refuses(sql`update table_sessions set seating_counts = '[{"label":"Rice","qty":9}]'::jsonb where id = ${open2.sessionId}`);
  });
});

describe('what the kitchen and the till see', () => {
  it('flags the seating on the table\'s first ticket only', async () => {
    const f = await ready();
    const sessionId = uuid();
    const first = uuid();
    await send(f, [open(f, 1, sessionId, DETAILS), ev(2, 'lines.added', f.counterId, linesAddedPayload(sessionId, [{ lineId: first, item: f.menu.pork, qty: 1 }]))]);
    await new Promise((r) => setTimeout(r, 15));
    const second = uuid();
    await send(f, [ev(3, 'lines.added', f.counterId, linesAddedPayload(sessionId, [{ lineId: second, item: f.menu.cola, qty: 1 }]))]);
    const { tickets } = await asOrg(f.orgId, (tx) => listKitchenQueue(tx, f.kitchen, { storeId: f.storeId }));
    expect(tickets.find((t) => t.lineId === first)!.seating).toEqual({ counts: COUNTS, note: 'No onions' });
    expect(tickets.find((t) => t.lineId === second)!.seating).toBeNull();
  });

  it('a first order cancelled whole leaves the counts and note to the next order', async () => {
    const f = await ready();
    const sessionId = uuid();
    const first = uuid();
    await send(f, [open(f, 1, sessionId, DETAILS), ev(2, 'lines.added', f.counterId, linesAddedPayload(sessionId, [{ lineId: first, item: f.menu.pork, qty: 1 }]))]);
    await new Promise((r) => setTimeout(r, 15));
    const second = uuid();
    expect(await statuses(f, [ev(3, 'lines.added', f.counterId, linesAddedPayload(sessionId, [{ lineId: second, item: f.menu.cola, qty: 1 }])), ev(4, 'line.cancelled', f.counterId, { lineId: first, reason: 'Wrong order' })])).toEqual(['applied', 'applied']);
    const { tickets } = await asOrg(f.orgId, (tx) => listKitchenQueue(tx, f.kitchen, { storeId: f.storeId }));
    expect(tickets.find((t) => t.lineId === second)!.seating).toEqual({ counts: COUNTS, note: 'No onions' });
  });

  it('the open list carries the customer to the cashier and not to the kitchen', async () => {
    const f = await ready();
    const sessionId = uuid();
    await send(f, [open(f, 1, sessionId, DETAILS)]);
    const read = (who: Fx['counter']) => asOrg(f.orgId, async (tx) => (await listOpenStands(tx, who, { storeId: f.storeId })).stands.find((s) => s.sessionId === sessionId)!);
    expect(await read(f.counter)).toMatchObject({ seatingNote: 'No onions', seatingCounts: COUNTS, customerName: 'Acme Trading', customerTin: '123-456-789-000', customerAddress: '12 Mabini St, Lipa City' });
    expect(await read(f.kitchen)).toMatchObject({ seatingNote: 'No onions', customerName: null, customerTin: null, customerAddress: null });
  });
});

describe('the Seating counts list', () => {
  it('takes at most four counts that are on', async () => {
    const f = await ready();
    const make = (label: string) => asOrg(f.orgId, (tx) => createReasonOption(tx, f.admin, { kind: 'seating_count', label }));
    const ids: string[] = [];
    for (const l of ['Rice', 'Cheese', 'Kimchi', 'Sauce']) ids.push((await make(l)).id);
    await expect(make('Lettuce')).rejects.toThrow();
    await asOrg(f.orgId, (tx) => updateReasonOption(tx, f.admin, { id: ids[0]!, active: false }));
    await make('Lettuce');
    await expect(asOrg(f.orgId, (tx) => updateReasonOption(tx, f.admin, { id: ids[0]!, active: true }))).rejects.toThrow();
  });
});
