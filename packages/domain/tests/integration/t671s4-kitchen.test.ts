import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-671 S4 - the kitchen works like v1. Spec C:\shareat\671-spec.md (S4); Ian, 2 Dec 2026: "everything v1 does is how we run the resto, copy it and improve it".
 * Real Postgres, the real domain, the real migration 0308. Every rule has a mutant that turns it red (see the T-671 S4 report).
 *
 *   payment clears the board   completeSale (online AND the inbox replay) marks every still-queued line of the paid table served, audited like a tap (`pos.line_served`, via payment)
 *   no recall                  a served line never goes back (Ian, 3 Dec 2026: the cashier voids the item); the database refuses served -> queued
 *   recently served            the last 2 hours at this store, newest first, who served; not queued, voided or older lines; cancelled ones are listed, labelled (read-only)
 *   guard (0308)               paid_cleared_qty only goes up, never above served_qty
 */
import { actorOf, asOrg, auditRows, closeAll, fixture, makeServer0240, newStand, nowIso, plainDay, RATES, signedIn, sql, uuid, type Fx } from './_fixtures/t525-pos';
import * as P from '../../src/pos';
import { applyPosEvents } from '../../src/pos/inbox';
import { listKitchenQueue, listRecentlyServed } from '../../src/pos/sale';

afterAll(closeAll);

const fmt = (c: number) => (c / 100).toFixed(2);
let seq = 7000;
const HOUR = 3_600_000;

/** An open dine-in table with the given pork (250.00) lines; returns the ids. */
async function table(f: Fx, qtys: number[]) {
  const st = await newStand(f);
  const sessionId = uuid();
  const base = { storeId: f.storeId, pairingId: f.pairingId };
  const lineIds = qtys.map(() => uuid());
  await asOrg(f.orgId, async (tx) => {
    await P.openStand(tx, f.counter, { ...base, sessionId, mode: 'dine_in', standId: st.id, headsCashier: 2, openedAtDevice: nowIso() });
    await P.addLines(tx, f.counter, { ...base, sessionId, lines: qtys.map((qty, i) => ({ lineId: lineIds[i]!, menuItemId: f.menu.pork.itemId, variantId: f.menu.pork.variantId, qty, addedAtDevice: nowIso() })) });
  });
  return { sessionId, lineIds };
}
const row = async (lineId: string) =>
  (await sql<{ kitchen_status: string; served_qty: number; cancelled_qty: number; qty: number; served_at_device: Date | null; served_by: string | null }[]>`
    select kitchen_status, served_qty, cancelled_qty, qty, served_at_device, served_by from table_session_lines where id = ${lineId}`)[0]!;
const serve = (f: Fx, lineId: string, qty?: number, who = f.kitchen) =>
  asOrg(f.orgId, (tx) => P.serveLine(tx, who, { storeId: f.storeId, pairingId: null, lineId, servedAtDevice: nowIso(), ...(qty === undefined ? {} : { qty }) }));
const refusal = async (p: Promise<unknown>) => p.then(() => 'DID NOT REFUSE', (e: Error & { userMessage?: string }) => e.userMessage ?? e.message);
const queue = async (f: Fx) => (await asOrg(f.orgId, (tx) => listKitchenQueue(tx, f.kitchen, { storeId: f.storeId }))).tickets;
const recent = async (f: Fx, now?: Date) => (await asOrg(f.orgId, (tx) => listRecentlyServed(tx, f.kitchen, { storeId: f.storeId, ...(now ? { now } : {}) }))).tickets;
const pay = (f: Fx, sessionId: string, lines: { id: string; net: number }[], o: { tenderId?: string; issuedAt?: string } = {}) => {
  const total = lines.reduce((a, l) => a + l.net, 0);
  return asOrg(f.orgId, (tx) =>
    P.completeSale(tx, f.counter, {
      storeId: f.storeId, pairingId: f.pairingId, sessionId, receiptId: uuid(), terminalNo: 1, terminalSeq: ++seq, issuedAtDevice: o.issuedAt ?? nowIso(), offline: false,
      device: { subtotal: fmt(total), discountTotal: '0.00', total: fmt(total), lines: lines.map((l) => ({ lineId: l.id, gross: fmt(l.net), discountTotal: '0.00', net: fmt(l.net) })) },
      payments: [{ tenderId: o.tenderId ?? f.cash, amount: fmt(total), toCheck: false }], seniors: [],
    }, RATES),
  );
};

describe('T-671 S4 payment clears the table\'s kitchen lines', () => {
  it('paying marks every still-queued line served (a part-served one for what is left); a line cancelled before stays cancelled; the board is empty for that table', async () => {
    const f = await fixture();
    const t = await table(f, [2, 1, 1]);
    const [a, b, c] = t.lineIds as [string, string, string];
    await serve(f, a, 1); // 1 of 2 served by the kitchen
    await asOrg(f.orgId, (tx) => P.cancelLineRemaining(tx, f.kitchen, { storeId: f.storeId, pairingId: null, lineId: c, reason: 'Out of stock' }, RATES));
    expect((await queue(f)).filter((x) => x.sessionId === t.sessionId).map((x) => x.lineId).sort()).toEqual([a, b].sort());
    const issuedAt = new Date().toISOString();
    expect(await pay(f, t.sessionId, [{ id: a, net: 50000 }, { id: b, net: 25000 }], { issuedAt })).toMatchObject({ wrote: true });
    expect((await queue(f)).filter((x) => x.sessionId === t.sessionId)).toEqual([]);
    expect(await row(a)).toMatchObject({ kitchen_status: 'served', served_qty: 2, cancelled_qty: 0, served_by: f.counterId });
    expect(await row(b)).toMatchObject({ kitchen_status: 'served', served_qty: 1, served_by: f.counterId });
    expect(await row(c)).toMatchObject({ kitchen_status: 'cancelled', served_qty: 0, cancelled_qty: 1 });
    expect((await row(a)).served_at_device!.toISOString(), 'served at the time of the sale').toBe(issuedAt);
  });

  it('each line served at payment leaves the same pos.line_served audit as a tap, by the cashier, marked via payment; a tap has no via', async () => {
    const f = await fixture();
    const t = await table(f, [2, 1]);
    const [a, b] = t.lineIds as [string, string];
    await serve(f, a, 1);
    await pay(f, t.sessionId, [{ id: a, net: 50000 }, { id: b, net: 25000 }]);
    const rows = await auditRows(f, 'pos.line_served');
    const of = (id: string) => rows.filter((r) => r.entity_id === id);
    expect(of(a), 'one tap by the kitchen + one at payment').toHaveLength(2);
    expect(of(b)).toHaveLength(1);
    const tap = of(a).find((r) => r.actor_person_id === f.kitchenId)!;
    expect((tap.after as Record<string, unknown>).via).toBeUndefined();
    const paid = of(a).find((r) => r.actor_person_id === f.counterId)!;
    expect(paid.after).toMatchObject({ via: 'payment', qty: 1, servedQty: 2, status: 'served', name: expect.any(String) });
    expect(paid.before).toMatchObject({ status: 'queued', servedQty: 1 });
    expect(of(b)[0]!.after).toMatchObject({ via: 'payment', qty: 1, servedQty: 1 });
    expect(of(b)[0]!.actor_person_id).toBe(f.counterId);
  });

  it('a sale that is refused (a way of paying the store does not offer) rolls back: the lines are still queued', async () => {
    const f = await fixture();
    const t = await table(f, [1]);
    const msg = await refusal(pay(f, t.sessionId, [{ id: t.lineIds[0]!, net: 25000 }], { tenderId: f.cashB }));
    expect(msg).not.toBe('DID NOT REFUSE');
    expect(await row(t.lineIds[0]!)).toMatchObject({ kitchen_status: 'queued', served_qty: 0 });
  });

  it('a replay of a sale already recorded serves nothing twice (no new audit rows)', async () => {
    const f = await fixture();
    const t = await table(f, [1]);
    const input = {
      storeId: f.storeId, pairingId: f.pairingId, sessionId: t.sessionId, receiptId: uuid(), terminalNo: 1, terminalSeq: ++seq, issuedAtDevice: nowIso(), offline: false,
      device: { subtotal: '250.00', discountTotal: '0.00', total: '250.00', lines: [{ lineId: t.lineIds[0]!, gross: '250.00', discountTotal: '0.00', net: '250.00' }] },
      payments: [{ tenderId: f.cash, amount: '250.00', toCheck: false }], seniors: [],
    };
    expect(await asOrg(f.orgId, (tx) => P.completeSale(tx, f.counter, input, RATES))).toMatchObject({ wrote: true });
    const n = (await auditRows(f, 'pos.line_served')).length;
    expect(await asOrg(f.orgId, (tx) => P.completeSale(tx, f.counter, input, RATES))).toMatchObject({ wrote: false });
    expect((await auditRows(f, 'pos.line_served')).length).toBe(n);
    expect(n).toBe(1);
  });

  it('the inbox replay (sale.completed from the tablet outbox) clears the table\'s lines the same way', async () => {
    const f = await fixture();
    await signedIn(f, f.counterId);
    const day = plainDay(f);
    const r = await applyPosEvents({ pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }, events: day.events }, RATES);
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'applied', 'applied']);
    expect((await queue(f)).filter((x) => x.sessionId === day.sessionId)).toEqual([]);
    expect(await row(day.porkLineId)).toMatchObject({ kitchen_status: 'served', served_qty: 2, served_by: f.counterId });
    const served = (await auditRows(f, 'pos.line_served')).filter((x) => x.entity_id === day.porkLineId);
    expect(served).toHaveLength(1);
    expect(served[0]!.after).toMatchObject({ via: 'payment' });
  });
});

describe('T-671 S4 audit fix: a kitchen Serve tap concurrent with a payment never fails the sale', () => {
  it('the kitchen serves a line fully and another in part while the payment waits on them: the sale succeeds, each unit is served once, one audit per serve', async () => {
    const f = await fixture();
    const t = await table(f, [1, 2]);
    const [a, b] = t.lineIds as [string, string];
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    let kitchenWrote: () => void = () => undefined;
    const wrote = new Promise<void>((r) => (kitchenWrote = r));
    // The kitchen's transaction has served a (all) and b (1 of 2) but has NOT committed: it holds both rows.
    const kitchen = asOrg(f.orgId, async (tx) => {
      const base = { storeId: f.storeId, pairingId: null, servedAtDevice: nowIso() };
      await P.serveLine(tx, f.kitchen, { ...base, lineId: a });
      await P.serveLine(tx, f.kitchen, { ...base, lineId: b, qty: 1 });
      kitchenWrote();
      await held;
    });
    await wrote;
    const sale = pay(f, t.sessionId, [{ id: a, net: 25000 }, { id: b, net: 50000 }]);
    await new Promise((r) => setTimeout(r, 700)); // the payment reaches the lines and waits for the kitchen's commit
    release();
    await kitchen;
    expect(await sale, 'the sale is not rolled back by the tap').toMatchObject({ wrote: true });
    expect(await row(a)).toMatchObject({ kitchen_status: 'served', served_qty: 1, served_by: f.kitchenId });
    expect(await row(b), 'the payment served only what the kitchen had not').toMatchObject({ kitchen_status: 'served', served_qty: 2 });
    const rows = await auditRows(f, 'pos.line_served');
    expect(rows.filter((r) => r.entity_id === a), 'a: the tap only').toHaveLength(1);
    expect(rows.filter((r) => r.entity_id === b).map((r) => (r.after as { qty: number }).qty).sort(), 'b: the tap (1) then the payment (1)').toEqual([1, 1]);
    expect(rows.filter((r) => r.entity_id === b && r.actor_person_id === f.counterId)).toHaveLength(1);
    expect((await sql<{ paid_cleared_qty: number }[]>`select paid_cleared_qty from table_session_lines where id = ${b}`)[0]!.paid_cleared_qty).toBe(1);
    expect((await sql<{ status: string }[]>`select status from table_sessions where id = ${t.sessionId}`)[0]!.status).toBe('paid');
  }, 30_000);
});

describe('T-671 S4 payment clearing: the polling counter and the refill report', () => {
  it('a payment that clears three tickets is ONE bump of the polling counter (the sale itself), not four', async () => {
    const f = await fixture();
    const t = await table(f, [1, 1, 1]);
    const version = async () => Number((await sql<{ v: string }[]>`select state_version::text v from pos_stores where store_id = ${f.storeId}`)[0]!.v);
    const v = await version();
    await pay(f, t.sessionId, t.lineIds.map((id) => ({ id, net: 25000 })));
    expect(await version()).toBe(v + 1);
  });

  it('what a payment cleared is remembered (paid_cleared_qty) apart from what the kitchen served', async () => {
    const f = await fixture();
    const t = await table(f, [3]);
    const id = t.lineIds[0]!;
    await serve(f, id, 1);
    await pay(f, t.sessionId, [{ id, net: 75000 }]);
    const cleared = async () => (await sql<{ served_qty: number; paid_cleared_qty: number }[]>`select served_qty, paid_cleared_qty from table_session_lines where id = ${id}`)[0]!;
    expect(await cleared()).toEqual({ served_qty: 3, paid_cleared_qty: 2 });
    const lower = await sql`update table_session_lines set paid_cleared_qty = 0 where id = ${id}`.then(() => 'DID NOT REFUSE', (e: Error) => e.message);
    expect(lower, 'paid_cleared_qty only goes up').toMatch(/only go up/);
    expect(await cleared()).toEqual({ served_qty: 3, paid_cleared_qty: 2 });
  });
});

describe('T-671 S4 no recall (Ian, 3 Dec 2026: "Server cant undo that, cashier voids item if needed")', () => {
  it('a served line can never go back to queued: the database refuses the move, with or without anything else changed', async () => {
    const f = await fixture();
    const t = await table(f, [2]);
    const id = t.lineIds[0]!;
    await serve(f, id);
    const back = await sql`update table_session_lines set kitchen_status = 'queued', served_qty = 0, served_at_device = null, served_by = null where id = ${id}`.then(() => 'DID NOT REFUSE', (e: Error) => e.message);
    expect(back).toMatch(/only moves queued -> served|only go up|frozen/);
    const lower = await sql`update table_session_lines set served_qty = 1 where id = ${id}`.then(() => 'DID NOT REFUSE', (e: Error) => e.message);
    expect(lower).toMatch(/only go up|frozen|check/);
    expect(await row(id)).toMatchObject({ kitchen_status: 'served', served_qty: 2 });
  });

  it('the table has no recall columns and the domain has no recallLine', async () => {
    const cols = await sql<{ column_name: string }[]>`select column_name from information_schema.columns where table_name = 'table_session_lines' and column_name like 'recalled%'`;
    expect(cols).toEqual([]);
    expect(typeof (P as Record<string, unknown>).recallLine).toBe('undefined');
  });
});

describe('T-671 S4 recently served', () => {
  it('lists the last 2 hours at this store, newest serve first, with who served it; queued, voided-table and older lines are not listed; cancelled lines are, labelled', async () => {
    const f = await fixture();
    const t = await table(f, [1, 2, 1, 1]);
    const [a, b, c, d] = t.lineIds as [string, string, string, string];
    await serve(f, a);
    await new Promise((r) => setTimeout(r, 15));
    await serve(f, b);
    await asOrg(f.orgId, (tx) => P.cancelLineRemaining(tx, f.kitchen, { storeId: f.storeId, pairingId: null, lineId: c, reason: 'Out of stock' }, RATES));
    // d stays queued
    const list = await recent(f);
    // v1's history shows cancelled lines too, labelled; c was cancelled last
    expect(list.map((x) => x.lineId)).toEqual([c, b, a]);
    expect(list.map((x) => x.status)).toEqual(['cancelled', 'served', 'served']);
    expect(list[0]).toMatchObject({ servedBy: 'Kit Kitchen', qty: 1 });
    expect(list[1]).toMatchObject({ name: expect.any(String), qty: 2, servedBy: 'Kit Kitchen', sessionId: t.sessionId });
    expect(list.map((x) => x.lineId)).not.toContain(d);
    expect((await recent(f, new Date(Date.now() + 2 * HOUR + 60_000))), 'two hours and a minute later nothing is recent').toEqual([]);
    const v = await table(f, [1]);
    await serve(f, v.lineIds[0]!);
    expect((await recent(f)).map((x) => x.lineId)).toContain(v.lineIds[0]);
    await asOrg(f.orgId, (tx) => P.voidUnpaidSession(tx, f.admin, { storeId: f.storeId, pairingId: f.pairingId, sessionId: v.sessionId, reason: 'Walked out', voidedAtDevice: nowIso(), offline: false }));
    expect((await recent(f)).map((x) => x.lineId)).not.toContain(v.lineIds[0]);
  });

  it('is this store only: another store is refused', async () => {
    const f = await fixture();
    const [other] = await sql<{ id: string }[]>`select id from stores where org_id = ${f.orgId} and id <> ${f.storeId} limit 1`;
    expect(await refusal(asOrg(f.orgId, (tx) => listRecentlyServed(tx, f.kitchen, { storeId: other!.id })))).not.toBe('DID NOT REFUSE');
    const t = await table(f, [1]);
    await serve(f, t.lineIds[0]!);
    expect((await recent(f)).map((x) => x.lineId)).toContain(t.lineIds[0]);
    void actorOf;
  });
});
