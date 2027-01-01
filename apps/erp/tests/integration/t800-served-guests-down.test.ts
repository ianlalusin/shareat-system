import { afterAll, describe, expect, it } from 'vitest';
import { RefusalError, withDinerPrincipal } from '@shareat/db';
import {
  addLineDiscount, addLines, completeSale, confirmHeads, correctHeads, decideChange, getSessionBill, listKitchenQueue, listRecentlyServed, openStand, pendingOrdersOf, previewChange, requestChange, serveLine, voidUnpaidSession,
} from '../../../../packages/domain/src';
import { issueDinerJoinCode, joinTableByCode, loadDinerBill } from '../../../../packages/domain/src/diner';
import {
  RATES, actorOf, asOrg, closeAll, fixture, makeServer0240, makeStaff, newStand, nowIso, pinOf, sql, uuid, type Fx,
} from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';
import { insRule, newItem } from '../../../../packages/db/tests/integration/_fixtures/t401-menu';

/**
 * T-800 on real PostgreSQL: a lower guest count after the package was served needs a manager and comes off the bill through `taken_off_qty`;
 * one group orders its package once (one board row, one serve, no second kitchen line).
 */
afterAll(closeAll);

const SERVED_SENTENCE = 'The package was already served. Void the table or keep the guest count.';
const NEEDS_PIN = 'A manager must approve this. Ask for a manager PIN.';
const DISCOUNT_SENTENCE = 'A discount covers more guests than would be left. Remove it first.';
const NOTE_MANAGER = 'The package was already served. A manager approves a lower guest count.';
const NOTE_DISCOUNT = 'Discounts on the package stay. If the guest who left had one, remove it.';

const refusal = async (p: Promise<unknown>): Promise<string> => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  expect(err).toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
};
const base = (f: Fx) => ({ storeId: f.storeId, pairingId: f.pairingId });

interface World {
  f: Fx;
  server: Awaited<ReturnType<typeof makeServer0240>>;
}
async function world(): Promise<World> {
  const f = await fixture();
  return { f, server: await makeServer0240(f) };
}

async function bundlePackage(f: Fx) {
  const it = await newItem(f, 'package', 'Family Pack');
  await insRule(f, it.variantId);
  await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by)
            values (${f.orgId}, ${f.storeId}, ${it.variantId}, 'store', ${null}, '1200.00', 6, '199.00', false, ${f.personId})`;
  await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.storeId}, ${it.itemId}, ${f.grill}, ${f.personId})`;
  await new Promise((r) => setTimeout(r, 60)); // offers start at the DB clock
  return it;
}

/** A counted dine-in table holding one package order for `heads` guests. */
async function table(w: World, heads = 3, pkg?: { itemId: string; variantId: string }) {
  const { f, server } = w;
  const stand = await newStand(f);
  const sessionId = uuid();
  const lineId = uuid();
  const item = pkg ?? f.menu.unli;
  await asOrg(f.orgId, async (tx) => {
    await openStand(tx, f.counter, { ...base(f), sessionId, mode: 'dine_in', standId: stand.id, headsCashier: heads, openedAtDevice: nowIso() });
    await addLines(tx, f.counter, { ...base(f), sessionId, lines: [{ lineId, menuItemId: item.itemId, variantId: item.variantId, qty: heads, addedAtDevice: nowIso() }] });
  });
  await asOrg(f.orgId, (tx) => confirmHeads(tx, server, { storeId: f.storeId, pairingId: null, sessionId, headsServer: heads }));
  return { sessionId, lineId, standId: stand.id };
}
const serve = (f: Fx, lineId: string, qty?: number) => asOrg(f.orgId, (tx) => serveLine(tx, f.kitchen, { storeId: f.storeId, pairingId: null, lineId, servedAtDevice: nowIso(), ...(qty === undefined ? {} : { qty }) }));
const ask = (w: World, sessionId: string, heads: number, who = w.server) =>
  asOrg(w.f.orgId, (tx) => requestChange(tx, who, { storeId: w.f.storeId, sessionId, kind: 'heads', heads, reasonKey: 'guest_request' })).then((r) => r.requestId);
const decide = (f: Fx, requestId: string, who = f.counter, pin?: string) =>
  asOrg(f.orgId, (tx) => decideChange(tx, who, { storeId: f.storeId, requestId, decision: 'approve', ...(pin === undefined ? {} : { approval: { pin } }) }));
const preview = (f: Fx, requestId: string, who = f.counter) => asOrg(f.orgId, (tx) => previewChange(tx, who, { storeId: f.storeId, requestId }));
/** Ask and approve: a manager's PIN is typed only when `manager` is set. */
async function change(w: World, sessionId: string, heads: number, manager = false) {
  const requestId = await ask(w, sessionId, heads);
  await decide(w.f, requestId, w.f.counter, manager ? await pinOf(w.f, w.f.managerId) : undefined);
  return requestId;
}
const bill = (f: Fx, sessionId: string) => asOrg(f.orgId, (tx) => getSessionBill(tx, f.counter, { storeId: f.storeId, sessionId }, RATES));
const billQty = async (f: Fx, sessionId: string) => (await bill(f, sessionId)).lines.filter((l) => l.kind === 'package').reduce((a, l) => a + l.qty, 0);
const queue = (f: Fx) => asOrg(f.orgId, (tx) => listKitchenQueue(tx, f.kitchen, { storeId: f.storeId })).then((r) => r.tickets);
const packageRows = (sessionId: string) =>
  sql<{ id: string; qty: number; served_qty: number; cancelled_qty: number; taken_off_qty: number; paid_cleared_qty: number; kitchen_status: string; served_by: string | null; same_time: boolean | null }[]>`
    select id, qty, served_qty, cancelled_qty, taken_off_qty, paid_cleared_qty, kitchen_status, served_by, served_at_device = added_at_device as same_time
      from table_session_lines where session_id = ${sessionId} and kind = 'package' order by added_at_device, added_at, id`;
const snapshot = (sessionId: string) =>
  sql`select (select json_agg(l order by l.id) from table_session_lines l where l.session_id = s.id) lines, s.heads_cashier, s.heads_server,
             (select json_agg(r.status order by r.id) from pos_change_requests r where r.session_id = s.id) requests from table_sessions s where s.id = ${sessionId}`;
const heads = async (sessionId: string) => (await sql<{ h: number }[]>`select greatest(heads_cashier, coalesce(heads_server, 0))::int h from table_sessions where id = ${sessionId}`)[0]!.h;
const audits = (action: string, entityId: string) => sql<{ after: Record<string, unknown> }[]>`select after from audit_log where action = ${action} and entity_id = ${entityId} order by id`;

async function pay(f: Fx, sessionId: string, seniors: unknown[] = []) {
  const b = await bill(f, sessionId);
  const device = {
    subtotal: String(b.pricing.subtotal), discountTotal: String(b.pricing.discountTotal), total: String(b.pricing.total),
    lines: b.pricing.lines.map((l) => ({ lineId: l.lineId, gross: String(l.gross), discountTotal: String(l.discountTotal), net: String(l.net) })),
  };
  return asOrg(f.orgId, (tx) =>
    completeSale(tx, f.counter, { ...base(f), sessionId, receiptId: uuid(), terminalNo: 1, terminalSeq: 1, issuedAtDevice: nowIso(), offline: false, device, payments: [{ tenderId: f.cash, amount: String(b.pricing.amountDue), toCheck: false }], seniors } as never, RATES),
  );
}

async function diner(f: Fx, sessionId: string) {
  await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values (${f.orgId}, 'customer.app_enabled', '1', '2000-01-01', 'T-800 test')`;
  await sql`update pos_stores set diner_app_enabled = true where org_id = ${f.orgId} and store_id = ${f.storeId}`;
  const issued = await asOrg(f.orgId, (tx) => issueDinerJoinCode(tx, f.counter, { storeId: f.storeId, sessionId, pairingId: null }, { secret: 'x'.repeat(40), baseUrl: 'https://diner.example.test' }));
  const j = await withDinerPrincipal(f.orgId, (tx) => joinTableByCode(tx, { orgId: f.orgId, deviceHash: `d-${sessionId}`, ipHash: 'ip' }, issued.code));
  return () => withDinerPrincipal(f.orgId, (tx) => loadDinerBill(tx, { orgId: f.orgId, sessionId, participantId: j.participantId, version: j.version }));
}

describe('a lower guest count after the package was served', () => {
  it('a cashier alone and a wrong passcode are refused and change nothing; a manager passcode takes the guest off the bill, the diner\'s bill, the sale and the receipt', async () => {
    const w = await world();
    const { f } = w;
    const t = await table(w, 3);
    const phone = await diner(f, t.sessionId);
    await serve(f, t.lineId);
    const requestId = await ask(w, t.sessionId, 2);
    const before = await snapshot(t.sessionId);
    expect(await refusal(decide(f, requestId))).toBe(NEEDS_PIN);
    await expect(decide(f, requestId, f.counter, '000000')).rejects.toThrow(/PIN/);
    expect(await snapshot(t.sessionId)).toEqual(before);

    expect(await decide(f, requestId, f.counter, await pinOf(f, f.managerId))).toEqual({ wrote: true });
    expect(await packageRows(t.sessionId)).toMatchObject([{ id: t.lineId, qty: 3, served_qty: 3, taken_off_qty: 1, cancelled_qty: 0, kitchen_status: 'served' }]);
    const b = await bill(f, t.sessionId);
    expect(b.lines.map((l) => [l.qty, l.servedQty])).toEqual([[2, 2]]);
    expect(String(b.pricing.subtotal)).toBe('898.00');
    const seen = await phone();
    expect(seen.lines.map((l) => l.qty)).toEqual([2]);
    expect(seen.subtotal).toBe('898.00');
    expect(await queue(f)).toEqual([]);
    const [changed] = await audits('pos.heads_changed', t.sessionId).then((r) => r.slice(-1));
    expect(changed!.after).toMatchObject({ billed: 2, approvedBy: f.managerId, takenOff: [{ lineId: t.lineId, qty: 1 }] });
    expect((await audits('pos.change_approved', requestId))[0]!.after).toMatchObject({ approvedBy: f.managerId, decidedBy: f.counterId });
    const [row] = await sql<{ decided_by: string }[]>`select decided_by from pos_change_requests where id = ${requestId}`;
    expect(row!.decided_by).toBe(f.counterId);

    await pay(f, t.sessionId);
    const receipt = await sql<{ qty: number; net: string }[]>`select l.qty, l.net::text from pos_sales_receipt_lines l join pos_sales_receipts r on r.id = l.receipt_id where r.table_session_id = ${t.sessionId}`;
    expect(receipt).toEqual([{ qty: 2, net: '898.00' }]);
  });

  it('a signed-in person holding approve_pos_correction approves with no passcode (the staff without it above is refused)', async () => {
    const w = await world();
    const { f } = w;
    const t = await table(w, 3);
    await serve(f, t.lineId);
    expect(await decide(f, await ask(w, t.sessionId, 2), f.manager)).toEqual({ wrote: true });
    expect(await billQty(f, t.sessionId)).toBe(2);
  });

  it('no record_sale, one\'s own request, a paid table, a discount on too many, more seniors than guests', async () => {
    const w = await world();
    const { f } = w;
    const pin = await pinOf(f, f.managerId);
    const t = await table(w, 3);
    await serve(f, t.lineId);
    const requestId = await ask(w, t.sessionId, 2);
    await expect(decide(f, requestId, w.server, pin)).rejects.toMatchObject({ name: 'AuthorizationError', capability: 'record_sale' });
    const both = actorOf(f.orgId, await makeStaff({ orgId: f.orgId, storeId: f.storeId, adminId: f.adminId }, 'Cass Both', ['record_sale', 'request_pos_refill']));
    const own = await table(w, 3);
    await serve(f, own.lineId);
    expect(await refusal(decide(f, await ask(w, own.sessionId, 2, both), both, pin))).toBe('You asked for this change. Another cashier or a manager approves it.');

    await pay(f, t.sessionId);
    expect(await refusal(decide(f, requestId, f.counter, pin))).toMatch(/already closed/);

    const d = await table(w, 3);
    await serve(f, d.lineId);
    await asOrg(f.orgId, (tx) => addLineDiscount(tx, f.counter, { ...base(f), discountId: uuid(), lineId: d.lineId, kind: 'preset', presetId: f.emp10, qty: 3, appliedAtDevice: nowIso() }, RATES));
    const covered = await ask(w, d.sessionId, 2);
    const before = await snapshot(d.sessionId);
    expect(await preview(f, covered)).toEqual({ blocked: DISCOUNT_SENTENCE, notes: [], needsManager: false });
    expect(await refusal(decide(f, covered, f.counter, pin))).toBe(DISCOUNT_SENTENCE);
    expect(await snapshot(d.sessionId)).toEqual(before);

    const s = await table(w, 3);
    await serve(f, s.lineId);
    for (const dinerNo of [1, 2, 3]) {
      await asOrg(f.orgId, (tx) => addLineDiscount(tx, f.counter, { ...base(f), discountId: uuid(), lineId: s.lineId, kind: 'senior', qty: 1, dinerNo, appliedAtDevice: nowIso() }, RATES));
    }
    expect(await refusal(decide(f, await ask(w, s.sessionId, 2), f.counter, pin))).toBe('Remove a senior/PWD discount first: there would be more senior/PWD guests than heads.');
  });

  it('a discount that fits stays, and the preview says so; only uncovered units come off', async () => {
    const w = await world();
    const { f } = w;
    const t = await table(w, 3);
    await serve(f, t.lineId);
    await asOrg(f.orgId, (tx) => addLineDiscount(tx, f.counter, { ...base(f), discountId: uuid(), lineId: t.lineId, kind: 'preset', presetId: f.emp10, qty: 2, appliedAtDevice: nowIso() }, RATES));
    const requestId = await ask(w, t.sessionId, 2);
    const before = await snapshot(t.sessionId);
    expect(await preview(f, requestId)).toEqual({ blocked: null, notes: [NOTE_MANAGER, NOTE_DISCOUNT], needsManager: true });
    expect(await preview(f, requestId, f.manager)).toEqual({ blocked: null, notes: [NOTE_MANAGER, NOTE_DISCOUNT], needsManager: false });
    expect(await snapshot(t.sessionId)).toEqual(before);
    await decide(f, requestId, f.counter, await pinOf(f, f.managerId));
    const b = await bill(f, t.sessionId);
    expect(b.lines.map((l) => [l.qty, l.discounts.map((d) => d.qty)])).toEqual([[2, [2]]]);
  });

  it('nothing served: the cashier approves alone and the line is re-made as before; the other callers still refuse a served one', async () => {
    const w = await world();
    const { f } = w;
    const t = await table(w, 3);
    const requestId = await ask(w, t.sessionId, 2);
    expect(await preview(f, requestId)).toEqual({ blocked: null, notes: [], needsManager: false });
    await decide(f, requestId);
    expect((await packageRows(t.sessionId)).map((r) => [r.qty, r.kitchen_status, r.taken_off_qty]).sort()).toEqual([[2, 'queued', 0], [3, 'cancelled', 0]]);

    const s = await table(w, 3);
    await serve(f, s.lineId);
    const direct = asOrg(f.orgId, (tx) => correctHeads(tx, f.manager, { ...base(f), sessionId: s.sessionId, heads: 2, reason: 'Server miscounted the group' }));
    expect(await refusal(direct)).toBe(SERVED_SENTENCE);
    expect(await billQty(f, s.sessionId)).toBe(3);
  });

  it('down twice, a whole line reaching zero, then up again', async () => {
    const w = await world();
    const { f } = w;
    const t = await table(w, 3);
    await serve(f, t.lineId);
    await change(w, t.sessionId, 5);
    await change(w, t.sessionId, 3, true);
    expect((await bill(f, t.sessionId)).lines.map((l) => [l.id, l.qty])).toEqual([[t.lineId, 3]]);
    await change(w, t.sessionId, 2, true);
    await change(w, t.sessionId, 1, true);
    expect(await billQty(f, t.sessionId)).toBe(1);
    await change(w, t.sessionId, 4);
    expect(await billQty(f, t.sessionId)).toBe(4);
    expect(await queue(f)).toEqual([]);
    expect((await packageRows(t.sessionId)).map((r) => [r.qty, r.served_qty, r.taken_off_qty])).toEqual([[3, 3, 2], [2, 2, 2], [3, 3, 0]]);
  });

  it('a bundle: inside its covered guests the count drops and the bill stays; served extra heads come off newest first', async () => {
    const w = await world();
    const { f } = w;
    const family = await bundlePackage(f);
    const inside = await table(w, 4, family);
    await serve(f, inside.lineId);
    await change(w, inside.sessionId, 3, true);
    expect(String((await bill(f, inside.sessionId)).pricing.subtotal)).toBe('1200.00');
    expect((await packageRows(inside.sessionId)).map((r) => [r.qty, r.taken_off_qty])).toEqual([[1, 0]]);

    const big = await table(w, 9, family);
    await serve(f, big.lineId);
    await change(w, big.sessionId, 7, true);
    expect(String((await bill(f, big.sessionId)).pricing.subtotal)).toBe('1399.00');
    await change(w, big.sessionId, 3, true);
    expect(String((await bill(f, big.sessionId)).pricing.subtotal)).toBe('1200.00');
    expect((await packageRows(big.sessionId)).map((r) => [r.qty, r.taken_off_qty])).toEqual([[1, 0], [3, 3]]);
  });

  it('a count going up inside a served bundle never needs a manager and leaves the bill and the kitchen as they are; down still does', async () => {
    const w = await world();
    const { f, server } = w;
    const family = await bundlePackage(f);
    const t = await table(w, 3, family);
    await serve(f, t.lineId);
    const lines = await packageRows(t.sessionId);
    const requestId = await ask(w, t.sessionId, 4);
    expect(await preview(f, requestId)).toEqual({ blocked: null, notes: [], needsManager: false });
    expect(await decide(f, requestId)).toEqual({ wrote: true });
    expect(await packageRows(t.sessionId)).toEqual(lines);
    expect(await heads(t.sessionId)).toBe(4);
    expect(String((await bill(f, t.sessionId)).pricing.subtotal)).toBe('1200.00');
    expect(await queue(f)).toEqual([]);
    const down = await ask(w, t.sessionId, 3);
    expect(await preview(f, down)).toMatchObject({ needsManager: true, notes: [NOTE_MANAGER] });
    expect(await refusal(decide(f, down))).toBe(NEEDS_PIN);

    const stand = await newStand(f);
    const sessionId = uuid();
    const lineId = uuid();
    await asOrg(f.orgId, (tx) => openStand(tx, f.counter, { ...base(f), sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 3, openedAtDevice: nowIso(), lines: [{ lineId, menuItemId: family.itemId, variantId: family.variantId, qty: 3, addedAtDevice: nowIso() }] }));
    await serve(f, lineId);
    expect(await asOrg(f.orgId, (tx) => confirmHeads(tx, server, { storeId: f.storeId, pairingId: null, sessionId, headsServer: 4 }))).toEqual({ wrote: true });
    expect((await packageRows(sessionId)).map((r) => [r.qty, r.taken_off_qty])).toEqual([[1, 0]]);
  });

  it('with served extra heads: up is the cashier alone, down needs the manager, and up again inside the bundle adds nothing', async () => {
    const w = await world();
    const { f } = w;
    const family = await bundlePackage(f);
    const t = await table(w, 8, family);
    await serve(f, t.lineId);
    await change(w, t.sessionId, 9);
    expect(String((await bill(f, t.sessionId)).pricing.subtotal)).toBe('1797.00');
    expect(await refusal(decide(f, await ask(w, t.sessionId, 8)))).toBe(NEEDS_PIN);
    const s = await table(w, 7, family);
    await serve(f, s.lineId);
    await change(w, s.sessionId, 4, true);
    await change(w, s.sessionId, 5);
    expect(await heads(s.sessionId)).toBe(5);
    expect(String((await bill(f, s.sessionId)).pricing.subtotal)).toBe('1200.00');
    expect((await packageRows(s.sessionId)).map((r) => [r.qty, r.taken_off_qty])).toEqual([[1, 0], [1, 1]]);
  });

  it('per-head lines covering more than is billed: a higher count changes the count only', async () => {
    const w = await world();
    const { f, server } = w;
    const stand = await newStand(f);
    const sessionId = uuid();
    const lineId = uuid();
    await asOrg(f.orgId, (tx) => openStand(tx, f.counter, { ...base(f), sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 3, openedAtDevice: nowIso(), lines: [{ lineId, menuItemId: f.menu.unli.itemId, variantId: f.menu.unli.variantId, qty: 5, addedAtDevice: nowIso() }] }));
    await asOrg(f.orgId, (tx) => confirmHeads(tx, server, { storeId: f.storeId, pairingId: null, sessionId, headsServer: 3 }));
    await serve(f, lineId);
    const requestId = await ask(w, sessionId, 4);
    expect(await preview(f, requestId)).toEqual({ blocked: null, notes: [], needsManager: false });
    await decide(f, requestId);
    expect(await heads(sessionId)).toBe(4);
    expect((await packageRows(sessionId)).map((r) => [r.qty, r.taken_off_qty])).toEqual([[5, 0]]);
  });

  it('an old part-served row: a change down or up leaves nothing waiting, by the person who approved', async () => {
    const w = await world();
    const { f } = w;
    for (const [to, manager] of [[4, true], [6, false]] as const) {
      const t = await table(w, 5);
      await sql`update table_session_lines set served_qty = 1, served_at_device = now(), served_by = ${f.kitchenId} where id = ${t.lineId}`;
      await change(w, t.sessionId, to, manager);
      const rows = await packageRows(t.sessionId);
      expect(rows.map((r) => r.kitchen_status)).not.toContain('queued');
      expect(rows[0]).toMatchObject({ served_qty: 5, paid_cleared_qty: 4, served_by: manager ? f.managerId : f.counterId });
      expect(await billQty(f, t.sessionId)).toBe(to);
      expect(await queue(f)).toEqual([]);
    }
  });
});

describe('one group orders its package once', () => {
  it('a count change while it waits keeps one ticket in the same place with the new guests; the key is the table and the variant', async () => {
    const w = await world();
    const { f } = w;
    const t = await table(w, 3);
    const [first] = await queue(f);
    expect(first).toMatchObject({ guests: 3, groupKey: `${t.sessionId}:${f.menu.unli.variantId}` });
    for (const n of [4, 2]) {
      await change(w, t.sessionId, n);
      const tickets = await queue(f);
      expect(tickets).toHaveLength(1);
      expect(tickets[0]).toMatchObject({ guests: n, groupKey: first!.groupKey, addedAtDevice: first!.addedAtDevice });
    }
  });

  it('one Serve serves every package line of the table and variant, ignoring qty: a bundle with extra heads', async () => {
    const w = await world();
    const { f } = w;
    const t = await table(w, 9, await bundlePackage(f));
    const tickets = await queue(f);
    expect(tickets.map((x) => x.groupKey)).toEqual([tickets[0]!.groupKey, tickets[0]!.groupKey]);
    expect(await serve(f, tickets[1]!.lineId, 1)).toEqual({ wrote: true });
    expect((await packageRows(t.sessionId)).map((r) => [r.kitchen_status, r.served_qty])).toEqual([['served', 1], ['served', 3]]);
    expect(await serve(f, t.lineId)).toEqual({ wrote: false });
    for (const x of tickets) expect(await audits('pos.line_served', x.lineId)).toHaveLength(1);
  });

  it('served, then up to 5: the bill says 5, the board stays empty, Recently served shows one entry and Pay is open', async () => {
    const w = await world();
    const { f } = w;
    const t = await table(w, 3);
    await serve(f, t.lineId, 1);
    expect((await packageRows(t.sessionId))[0]).toMatchObject({ served_qty: 3 });
    await change(w, t.sessionId, 5);
    expect(await billQty(f, t.sessionId)).toBe(5);
    expect((await packageRows(t.sessionId))[1]).toMatchObject({ qty: 2, served_qty: 2, paid_cleared_qty: 2, kitchen_status: 'served', served_by: f.counterId, same_time: true });
    expect(await queue(f)).toEqual([]);
    const recent = await asOrg(f.orgId, (tx) => listRecentlyServed(tx, f.kitchen, { storeId: f.storeId }));
    expect(recent.tickets.map((x) => x.lineId)).toEqual([t.lineId]);
    expect((await asOrg(f.orgId, (tx) => pendingOrdersOf(tx, f.counter, { storeId: f.storeId, sessionId: t.sessionId }))).lines).toEqual([]);
  });

  it('the server\'s first count above the cashier\'s after serving adds an already-served line', async () => {
    const w = await world();
    const { f, server } = w;
    const stand = await newStand(f);
    const sessionId = uuid();
    const lineId = uuid();
    await asOrg(f.orgId, (tx) => openStand(tx, f.counter, { ...base(f), sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: nowIso(), lines: [{ lineId, menuItemId: f.menu.unli.itemId, variantId: f.menu.unli.variantId, qty: 2, addedAtDevice: nowIso() }] }));
    await serve(f, lineId);
    await asOrg(f.orgId, (tx) => confirmHeads(tx, server, { storeId: f.storeId, pairingId: null, sessionId, headsServer: 3 }));
    expect(await queue(f)).toEqual([]);
    expect(await billQty(f, sessionId)).toBe(3);
  });

  it('a package swap is a new key; a take-out package is as before', async () => {
    const w = await world();
    const { f } = w;
    const other = await bundlePackage(f);
    const t = await table(w, 3);
    const old = (await queue(f))[0]!.groupKey;
    const requestId = await asOrg(f.orgId, (tx) => requestChange(tx, w.server, { storeId: f.storeId, sessionId: t.sessionId, kind: 'package', variantId: other.variantId, reasonKey: 'guest_request' })).then((r) => r.requestId);
    await decide(f, requestId);
    expect((await queue(f))[0]!.groupKey).not.toBe(old);

    const sessionId = uuid();
    const lineId = uuid();
    await asOrg(f.orgId, (tx) => openStand(tx, f.counter, { ...base(f), sessionId, mode: 'take_out', headsCashier: 0, openedAtDevice: nowIso() }));
    await sql`insert into table_session_lines (id, org_id, store_id, session_id, kind, menu_item_id, menu_item_variant_id, kitchen_station_id, name, qty, unit_price, added_by, added_at_device)
              values (${lineId}, ${f.orgId}, ${f.storeId}, ${sessionId}, 'package', ${f.menu.unli.itemId}, ${f.menu.unli.variantId}, ${f.grill}, 'Unli Grill', 3, 449, ${f.counterId}, now())`;
    const ticket = (await queue(f)).find((x) => x.lineId === lineId)!;
    expect(ticket).not.toHaveProperty('groupKey');
    expect(ticket).not.toHaveProperty('guests');
    await serve(f, lineId, 1);
    expect((await packageRows(sessionId))[0]).toMatchObject({ served_qty: 1, kitchen_status: 'queued' });
  });
});

type AppTx = Parameters<Parameters<typeof asOrg>[1]>[0];
/** Keeps `first` uncommitted on its own connection until `second` is seen waiting for a lock, then commits it. */
async function raced<T>(f: Fx, first: (tx: AppTx) => Promise<unknown>, second: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let done!: () => void;
  const wrote = new Promise<void>((r) => (done = r));
  const a = asOrg(f.orgId, async (tx) => {
    await first(tx);
    done();
    await held;
  });
  await Promise.race([wrote, a]);
  const b = second();
  let settled = false;
  void b.then(() => (settled = true), () => (settled = true));
  let waiting = 0;
  try {
    for (let i = 0; i < 250 && !settled && waiting === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
      waiting = (await sql`select pid from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`).length;
    }
    expect({ waiting, settled }).toEqual({ waiting: 1, settled: false });
  } finally {
    release();
  }
  await a;
  return b;
}
const approve = (f: Fx, requestId: string) => (tx: AppTx) => decideChange(tx, f.counter, { storeId: f.storeId, requestId, decision: 'approve' });

describe('a Serve while the table is being changed', () => {
  it('waits for a count change, then serves what now waits: nothing is lost and the bill and the count agree', async () => {
    const w = await world();
    const { f } = w;
    const t = await table(w, 3);
    const requestId = await ask(w, t.sessionId, 5);
    expect(await raced(f, approve(f, requestId), () => serve(f, t.lineId))).toEqual({ wrote: true });
    expect((await packageRows(t.sessionId)).map((r) => [r.qty, r.served_qty, r.kitchen_status]).sort()).toEqual([[3, 0, 'cancelled'], [5, 5, 'served']]);
    expect([await heads(t.sessionId), await billQty(f, t.sessionId)]).toEqual([5, 5]);
    expect(await queue(f)).toEqual([]);
  });

  it('waits for a package swap, then says the line was cancelled', async () => {
    const w = await world();
    const { f } = w;
    const other = await bundlePackage(f);
    const t = await table(w, 3);
    const requestId = await asOrg(f.orgId, (tx) => requestChange(tx, w.server, { storeId: f.storeId, sessionId: t.sessionId, kind: 'package', variantId: other.variantId, reasonKey: 'guest_request' })).then((r) => r.requestId);
    expect(await refusal(raced(f, approve(f, requestId), () => serve(f, t.lineId)))).toBe('That line was cancelled.');
    expect(await queue(f)).toHaveLength(1);
  });
});

describe('the database holds taken_off_qty', () => {
  it('only goes up, never above served_qty, only on a package line, never once the table is paid', async () => {
    const w = await world();
    const { f } = w;
    const t = await table(w, 3);
    const porkId = uuid();
    await asOrg(f.orgId, (tx) => addLines(tx, f.counter, { ...base(f), sessionId: t.sessionId, lines: [{ lineId: porkId, menuItemId: f.menu.pork.itemId, variantId: f.menu.pork.variantId, qty: 2, addedAtDevice: nowIso() }] }));
    await serve(f, t.lineId);
    await serve(f, porkId);
    const set = (id: string, n: number) => sql`update table_session_lines set taken_off_qty = ${n} where id = ${id}`;
    await expect(set(t.lineId, 4)).rejects.toThrow(/table_session_lines_taken_off_check/);
    await expect(set(porkId, 1)).rejects.toThrow(/table_session_lines_taken_off_check/);
    const refillId = uuid();
    await sql`insert into table_session_lines (id, org_id, store_id, session_id, kind, menu_item_id, name, qty, unit_price, added_by, added_at_device, served_qty, served_at_device, kitchen_status)
              values (${refillId}, ${f.orgId}, ${f.storeId}, ${t.sessionId}, 'refill', ${f.menu.refillRice.itemId}, 'Rice refill', 1, 0, ${f.counterId}, now(), 1, now(), 'served')`;
    await expect(set(refillId, 1)).rejects.toThrow(/table_session_lines_taken_off_check/);
    await set(t.lineId, 2);
    await expect(set(t.lineId, 1)).rejects.toThrow(/only goes up/);
    await pay(f, t.sessionId);
    await expect(set(t.lineId, 3)).rejects.toThrow(/paid table session/);

    const v = await table(w, 3);
    await serve(f, v.lineId);
    await asOrg(f.orgId, (tx) => voidUnpaidSession(tx, f.counter, { ...base(f), sessionId: v.sessionId, reason: 'The group left early', voidedAtDevice: nowIso(), offline: false }));
    await expect(set(v.lineId, 1)).rejects.toThrow(/paid table session or a voided one/);
  });
});
