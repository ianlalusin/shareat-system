import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-787 - a dine-in table with a pending order cannot be voided, and a sale that still had leftovers leaves a trace. docs/tasks/787-no-pending-orders-at-bill-out.md.
 * Real Postgres, the real domain.
 */
import { asOrg, auditRows, closeAll, fixture, newStand, nowIso, RATES, sql, uuid, type Fx } from './_fixtures/t525-pos';
import { issueDinerJoinCode, joinTableByCode } from '../../src/diner';
import { withDinerPrincipal } from '@shareat/db';
import * as P from '../../src/pos';

afterAll(closeAll);

const fmt = (c: number) => (c / 100).toFixed(2);
let seq = 8700;

const refusal = async (p: Promise<unknown>) => p.then(() => 'DID NOT REFUSE', (e: Error & { userMessage?: string }) => e.userMessage ?? e.message);
const base = (f: Fx) => ({ storeId: f.storeId, pairingId: f.pairingId });

async function table(f: Fx, qtys: number[] = [], o: { mode?: 'dine_in' | 'take_out' } = {}) {
  const mode = o.mode ?? 'dine_in';
  const sessionId = uuid();
  const lineIds = qtys.map(() => uuid());
  const standId = mode === 'dine_in' ? (await newStand(f)).id : undefined;
  await asOrg(f.orgId, async (tx) => {
    await P.openStand(tx, f.counter, { ...base(f), sessionId, mode, ...(standId ? { standId } : {}), headsCashier: mode === 'dine_in' ? 2 : 0, openedAtDevice: nowIso() });
    if (qtys.length) await P.addLines(tx, f.counter, { ...base(f), sessionId, lines: qtys.map((qty, i) => ({ lineId: lineIds[i]!, menuItemId: f.menu.pork.itemId, variantId: f.menu.pork.variantId, qty, addedAtDevice: nowIso() })) });
  });
  return { sessionId, lineIds };
}
/** A package table with one queued refill and its package line already served. */
async function refillTable(f: Fx) {
  const sessionId = uuid();
  const packageId = uuid();
  const refillId = uuid();
  const standId = (await newStand(f)).id;
  await asOrg(f.orgId, async (tx) => {
    await P.openStand(tx, f.counter, { ...base(f), sessionId, mode: 'dine_in', standId, headsCashier: 2, openedAtDevice: nowIso() });
    await P.addLines(tx, f.counter, { ...base(f), sessionId, lines: [{ lineId: packageId, menuItemId: f.menu.unli.itemId, variantId: f.menu.unli.variantId, qty: 2, addedAtDevice: nowIso() }] });
    await P.requestRefill(tx, f.kitchen, { ...base(f), sessionId, lines: [{ lineId: refillId, menuItemId: f.menu.refillRice.itemId, qty: 1, addedAtDevice: nowIso() }] });
  });
  await serve(f, packageId);
  return { sessionId, packageId, refillId };
}
const serve = (f: Fx, lineId: string, qty?: number) =>
  asOrg(f.orgId, (tx) => P.serveLine(tx, f.kitchen, { storeId: f.storeId, pairingId: null, lineId, servedAtDevice: nowIso(), ...(qty === undefined ? {} : { qty }) }));
const cancel = (f: Fx, lineId: string) => asOrg(f.orgId, (tx) => P.cancelLine(tx, f.counter, { ...base(f), lineId, reason: 'Customer changed their mind' }));
const read = (f: Fx, sessionId: string, storeId = f.storeId, who = f.counter) => asOrg(f.orgId, (tx) => P.pendingOrdersOf(tx, who, { storeId, sessionId }));
const doVoid = (f: Fx, sessionId: string, offline = false) =>
  asOrg(f.orgId, (tx) => P.voidUnpaidSession(tx, f.counter, { ...base(f), sessionId, reason: 'Customer left', voidedAtDevice: nowIso(), offline }));
const statusOf = async (sessionId: string) => (await sql<{ status: string }[]>`select status from table_sessions where id = ${sessionId}`)[0]!.status;
const lineStatus = async (lineId: string) => (await sql<{ kitchen_status: string }[]>`select kitchen_status from table_session_lines where id = ${lineId}`)[0]!.kitchen_status;
const nameOf = async (lineId: string) => (await sql<{ name: string }[]>`select name from table_session_lines where id = ${lineId}`)[0]!.name;
const auditFor = async (f: Fx, action: string, entityId: string) => (await auditRows(f, action)).filter((r) => r.entity_id === entityId);

/** A diner joins the table by its code and leaves one phone order waiting. */
async function phoneOrder(f: Fx, sessionId: string, minutes = 5): Promise<string> {
  await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values (${f.orgId}, 'customer.app_enabled', '1', '2000-01-01', 't787') on conflict do nothing`;
  await sql`update pos_stores set diner_app_enabled = true where org_id = ${f.orgId} and store_id = ${f.storeId}`;
  const issued = await asOrg(f.orgId, (tx) => issueDinerJoinCode(tx, f.counter, { storeId: f.storeId, sessionId, pairingId: null }, { secret: 'x'.repeat(40), baseUrl: 'https://diner.example.test' }));
  const joined = await withDinerPrincipal(f.orgId, (tx) => joinTableByCode(tx, { orgId: f.orgId, deviceHash: `dev-${sessionId}`, ipHash: 'ip' }, issued.code));
  const [r] = await sql<{ id: string }[]>`
    insert into diner_order_requests (org_id, store_id, session_id, participant_id, kind, status, lines, created_at, expires_at)
    values (${f.orgId}, ${f.storeId}, ${sessionId}, ${joined.participantId}, 'addon', 'pending', '[{}]'::jsonb, now() - interval '10 minutes', now() + make_interval(mins => ${minutes})) returning id`;
  return r!.id;
}

const PHONE = 'A phone order is waiting. Confirm or decline it first.';

describe('T-787 pendingOrdersOf', () => {
  it('returns a queued line, a part-served line (still queued), and nothing once all are served or cancelled', async () => {
    const f = await fixture();
    const t = await table(f, [1, 3]);
    await serve(f, t.lineIds[1]!, 1);
    const got = await read(f, t.sessionId);
    expect(got.phoneOrders).toBe(0);
    expect(got.lines.map((l) => l.id).sort()).toEqual([...t.lineIds].sort());
    expect(got.lines[0]!.name).toBe(await nameOf(got.lines[0]!.id));
    await serve(f, t.lineIds[1]!);
    await cancel(f, t.lineIds[0]!);
    expect(await read(f, t.sessionId)).toEqual({ lines: [], phoneOrders: 0 });
  });

  it('returns a queued refill', async () => {
    const f = await fixture();
    const t = await refillTable(f);
    expect((await read(f, t.sessionId)).lines.map((l) => l.id)).toEqual([t.refillId]);
  });

  it('counts a waiting phone order, not an expired one', async () => {
    const f = await fixture();
    const t = await table(f);
    await phoneOrder(f, t.sessionId, -1);
    expect((await read(f, t.sessionId)).phoneOrders).toBe(0);
    const t2 = await table(f);
    await phoneOrder(f, t2.sessionId);
    expect(await read(f, t2.sessionId)).toEqual({ lines: [], phoneOrders: 1 });
  });

  it('is empty for take-out and for another store', async () => {
    const f = await fixture();
    const takeOut = await table(f, [1], { mode: 'take_out' });
    expect(await read(f, takeOut.sessionId)).toEqual({ lines: [], phoneOrders: 0 });
    const t = await table(f, [1]);
    expect(await read(f, t.sessionId, f.store2Id, f.admin)).toEqual({ lines: [], phoneOrders: 0 });
  });

  it('the sentence: one, two, more than three names, a phone order, nothing', () => {
    const l = (...names: string[]) => names.map((name, i) => ({ id: String(i), name }));
    expect(P.pendingOrdersSentence({ lines: [], phoneOrders: 0 })).toBeNull();
    expect(P.pendingOrdersSentence({ lines: l('Pork'), phoneOrders: 0 })).toBe('1 order is not served yet: Pork. Serve or cancel it first.');
    expect(P.pendingOrdersSentence({ lines: l('Pork', 'Kimchi'), phoneOrders: 0 })).toBe('2 orders are not served yet: Pork, Kimchi. Serve or cancel them first.');
    expect(P.pendingOrdersSentence({ lines: l('A', 'B', 'C', 'D', 'E'), phoneOrders: 0 })).toBe('5 orders are not served yet: A, B, C and 2 more. Serve or cancel them first.');
    expect(P.pendingOrdersSentence({ lines: [], phoneOrders: 2 })).toBe(PHONE);
    expect(P.pendingOrdersSentence({ lines: l('Pork'), phoneOrders: 1 })).toBe(`1 order is not served yet: Pork. Serve or cancel it first. ${PHONE}`);
  });
});

describe('T-787 voidUnpaidSession', () => {
  const expectRefused = async (f: Fx, sessionId: string, sentence: string) => {
    expect(await refusal(doVoid(f, sessionId))).toBe(sentence);
    expect(await statusOf(sessionId)).toBe('open');
    expect(await auditFor(f, 'pos.session_voided', sessionId)).toEqual([]);
  };

  it('refuses a queued line and a part-served line, and writes nothing', async () => {
    const f = await fixture();
    const t = await table(f, [2]);
    const sentence = `1 order is not served yet: ${await nameOf(t.lineIds[0]!)}. Serve or cancel it first.`;
    await expectRefused(f, t.sessionId, sentence);
    expect(await lineStatus(t.lineIds[0]!)).toBe('queued');
    await serve(f, t.lineIds[0]!, 1);
    await expectRefused(f, t.sessionId, sentence);
  });

  it('refuses a queued refill', async () => {
    const f = await fixture();
    const t = await refillTable(f);
    await expectRefused(f, t.sessionId, `1 order is not served yet: ${await nameOf(t.refillId)}. Serve or cancel it first.`);
  });

  it('refuses a waiting phone order', async () => {
    const f = await fixture();
    const t = await table(f);
    await phoneOrder(f, t.sessionId);
    await expectRefused(f, t.sessionId, PHONE);
  });

  it('allows a table whose lines are all served, all cancelled, or that has none; a replay is still answered', async () => {
    const f = await fixture();
    const served = await table(f, [1]);
    await serve(f, served.lineIds[0]!);
    const cancelled = await table(f, [1]);
    await cancel(f, cancelled.lineIds[0]!);
    const empty = await table(f);
    for (const t of [served, cancelled, empty]) {
      expect(await doVoid(f, t.sessionId)).toEqual({ wrote: true });
      expect(await statusOf(t.sessionId)).toBe('voided');
      expect(await doVoid(f, t.sessionId)).toEqual({ wrote: false });
    }
  });

  it('records an offline void with lines still queued, as before', async () => {
    const f = await fixture();
    const t = await table(f, [1]);
    expect(await doVoid(f, t.sessionId, true)).toEqual({ wrote: true });
    expect(await statusOf(t.sessionId)).toBe('voided');
    expect(await lineStatus(t.lineIds[0]!)).toBe('cancelled');
  });

  it('the audit row of a void that skipped the check says it was offline and how many lines were not served', async () => {
    const f = await fixture();
    const t = await table(f, [1, 3, 1]);
    await serve(f, t.lineIds[1]!, 1);
    await serve(f, t.lineIds[2]!);
    await doVoid(f, t.sessionId, true);
    const withRefill = await refillTable(f);
    await doVoid(f, withRefill.sessionId, true);
    for (const [sessionId, unserved] of [[t.sessionId, 2], [withRefill.sessionId, 1]] as const) {
      const rows = await auditFor(f, 'pos.session_voided', sessionId);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.before).toMatchObject({ linesCancelled: unserved });
      expect(rows[0]!.after).toMatchObject({ offline: true });
    }
  });

  it('a take-out order with queued lines is voided as before', async () => {
    const f = await fixture();
    const t = await table(f, [1], { mode: 'take_out' });
    expect(await doVoid(f, t.sessionId)).toEqual({ wrote: true });
    expect(await lineStatus(t.lineIds[0]!)).toBe('cancelled');
  });

  it('a Serve racing the Void in two real transactions: the void waits for the serve and then goes through', async () => {
    const f = await fixture();
    const t = await table(f, [1]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let served!: () => void;
    const didServe = new Promise<void>((r) => (served = r));
    const serving = asOrg(f.orgId, async (tx) => {
      await P.serveLine(tx, f.kitchen, { storeId: f.storeId, pairingId: null, lineId: t.lineIds[0]!, servedAtDevice: nowIso() });
      served();
      await gate;
    });
    await didServe;
    let settled = false;
    const voiding = doVoid(f, t.sessionId).finally(() => (settled = true));
    await new Promise((r) => setTimeout(r, 400));
    expect(settled, 'the void is waiting on the line the kitchen holds').toBe(false);
    release();
    await serving;
    expect(await voiding).toEqual({ wrote: true });
    expect(await lineStatus(t.lineIds[0]!)).toBe('served');
  });
});

describe('T-787 completeSale with leftovers', () => {
  const ACTION = 'pos.paid_with_pending_orders';
  const sale = (f: Fx, sessionId: string, lines: { id: string; net: number }[], offline: boolean, receiptId = uuid(), terminalSeq = ++seq, issuedAtDevice = nowIso()) => {
    const total = lines.reduce((a, l) => a + l.net, 0);
    return asOrg(f.orgId, (tx) =>
      P.completeSale(tx, f.counter, {
        ...base(f), sessionId, receiptId, terminalNo: 1, terminalSeq, issuedAtDevice, offline,
        device: { subtotal: fmt(total), discountTotal: '0.00', total: fmt(total), lines: lines.map((l) => ({ lineId: l.id, gross: fmt(l.net), discountTotal: '0.00', net: fmt(l.net) })) },
        payments: [{ tenderId: f.cash, amount: fmt(total), toCheck: false }], seniors: [],
      }, RATES),
    );
  };

  it.each([false, true])('records the sale, never refuses it, and writes ONE audit row (offline %s); a replay writes nothing twice', async (offline) => {
    const f = await fixture();
    const t = await table(f, [2, 1]);
    await serve(f, t.lineIds[1]!);
    const lines = [{ id: t.lineIds[0]!, net: 50000 }, { id: t.lineIds[1]!, net: 25000 }];
    const receiptId = uuid();
    const terminalSeq = ++seq;
    const at = nowIso();
    expect(await sale(f, t.sessionId, lines, offline, receiptId, terminalSeq, at)).toMatchObject({ wrote: true });
    expect(await sale(f, t.sessionId, lines, offline, receiptId, terminalSeq, at)).toMatchObject({ wrote: false });
    expect(await statusOf(t.sessionId)).toBe('paid');
    const rows = await auditFor(f, ACTION, t.sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toEqual({ lines: [{ lineId: t.lineIds[0], name: await nameOf(t.lineIds[0]!), qty: 2 }], offline, receiptId });
    expect(await lineStatus(t.lineIds[0]!)).toBe('served');
  });

  it('writes no row when nothing was left, and none for take-out', async () => {
    const f = await fixture();
    const t = await table(f, [1]);
    await serve(f, t.lineIds[0]!);
    await sale(f, t.sessionId, [{ id: t.lineIds[0]!, net: 25000 }], false);
    const takeOut = await table(f, [1], { mode: 'take_out' });
    await sale(f, takeOut.sessionId, [{ id: takeOut.lineIds[0]!, net: 25000 }], false);
    expect(await auditRows(f, ACTION)).toEqual([]);
  });
});
