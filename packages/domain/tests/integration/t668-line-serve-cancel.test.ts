import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-668 S1 (TESTER + BUILDER) - a kitchen line is served and cancelled IN PARTS. Spec C:\shareat\668-spec.md; Ian, 30 Nov 2026: "when a card has 2 pork belly and 1 is served the
 * card will update to 1 pork belly"; kitchen cancel "Kitchen staff, reason required"; partial cancel "Charge only what was served".
 * Real Postgres, the real domain functions, the real migration 0302. Every rule here has a mutant that turns it red (see the T-668 report).
 *
 *   serveLine(qty?)           default = what is left; over-serving and qty < 1 refused in plain words; nothing left -> wrote:false
 *   cancelLineRemaining       serve_pos_ticket OR record_sale; reason required; the store's manager-PIN setting applies; cancels what is LEFT only
 *   billing                   every reader that prices a line goes through loadLiveLines: it charges qty - cancelled_qty
 *   guard (0302)              served_qty / cancelled_qty only go up; no cancel once the session is paid or voided
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { actorOf, asOrg, auditRows, closeAll, fixture, makeServer0240, newStand, nowIso, pinOf, sql, uuid, type Fx } from './_fixtures/t525-pos';
import { putRule } from './_fixtures/t512-rules';
import * as P from '../../src/pos';
import { grantLineApproval } from '../../src/pos/line-approval';
import { listKitchenQueue } from '../../src/pos/sale';

afterAll(closeAll);

const RATES = { readRules: async () => ({ vatPercentBasisPoints: 1200n, scPwdPercentBasisPoints: 2000n, businessDayStartHour: 4, tableWarnMinutes: 90, saleVarianceToleranceCentavos: 1n, requirePinLineActions: false }) };
const NEED_PIN = 'A manager PIN is needed for this. Ask a manager.';
const fmt = (c: number) => (c / 100).toFixed(2);
let seq = 9000;

/** An open dine-in table with ONE pork (250.00) line of `qty`. */
async function table(f: Fx, qty: number, o: { kind?: 'pork' | 'cola' } = {}) {
  const st = await newStand(f);
  const sessionId = uuid();
  const base = { storeId: f.storeId, pairingId: f.pairingId };
  const lineId = uuid();
  const item = o.kind === 'cola' ? f.menu.cola : f.menu.pork;
  await asOrg(f.orgId, async (tx) => {
    await P.openStand(tx, f.counter, { ...base, sessionId, mode: 'dine_in', standId: st.id, headsCashier: 2, openedAtDevice: nowIso() });
    await P.addLines(tx, f.counter, { ...base, sessionId, lines: [{ lineId, menuItemId: item.itemId, variantId: item.variantId, qty, addedAtDevice: nowIso() }] });
  });
  return { sessionId, lineId };
}
const row = async (lineId: string) =>
  (await sql<{ kitchen_status: string; served_qty: number; cancelled_qty: number; qty: number; served_at_device: Date | null; served_by: string | null }[]>`
    select kitchen_status, served_qty, cancelled_qty, qty, served_at_device, served_by from table_session_lines where id = ${lineId}`)[0]!;
const serve = (f: Fx, lineId: string, qty?: number, who = f.kitchen) =>
  asOrg(f.orgId, (tx) => P.serveLine(tx, who, { storeId: f.storeId, pairingId: null, lineId, servedAtDevice: nowIso(), ...(qty === undefined ? {} : { qty }) }));
const kitchenCancel = (f: Fx, lineId: string, extra: Record<string, unknown> = {}, who = f.kitchen, reason = 'Out of stock') =>
  asOrg(f.orgId, (tx) => P.cancelLineRemaining(tx, who, { storeId: f.storeId, pairingId: null, lineId, reason, ...extra }, RATES));
/** The refusal's plain sentence (what the person sees), or 'DID NOT REFUSE'. */
const refusal = async (p: Promise<unknown>) => p.then(() => 'DID NOT REFUSE', (e: Error & { userMessage?: string }) => e.userMessage ?? e.message);
const bill = (f: Fx, sessionId: string) =>
  asOrg(f.orgId, (tx) => P.getSessionBill(tx, f.counter, { storeId: f.storeId, sessionId }, RATES)) as Promise<{ lines: { id: string; qty: number }[]; pricing: { total: string } }>;
const queue = async (f: Fx) => (await asOrg(f.orgId, (tx) => listKitchenQueue(tx, f.kitchen, { storeId: f.storeId }))).tickets;

describe('T-668 serving in parts', () => {
  it('serving 1 of 3 leaves the line queued with 2 to serve; the ticket shows 2; serving the last 2 finishes it; a further serve changes nothing', async () => {
    const f = await fixture();
    const t = await table(f, 3);
    expect(await serve(f, t.lineId, 1)).toEqual({ wrote: true });
    expect(await row(t.lineId)).toMatchObject({ kitchen_status: 'queued', served_qty: 1, cancelled_qty: 0, served_by: f.kitchenId });
    expect((await row(t.lineId)).served_at_device).not.toBeNull();
    const ticket = (await queue(f)).find((x) => x.lineId === t.lineId)!;
    expect(ticket).toMatchObject({ qty: 2, orderedQty: 3, servedQty: 1 });
    expect(await serve(f, t.lineId)).toEqual({ wrote: true }); // default qty = what is left
    expect(await row(t.lineId)).toMatchObject({ kitchen_status: 'served', served_qty: 3, cancelled_qty: 0 });
    expect((await queue(f)).find((x) => x.lineId === t.lineId)).toBeUndefined();
    expect(await serve(f, t.lineId)).toEqual({ wrote: false });
    const audits = (await auditRows(f, 'pos.line_served')).filter((a) => a.entity_id === t.lineId);
    expect(audits.map((a) => a.after)).toMatchObject([{ qty: 1, servedQty: 1, status: 'queued' }, { qty: 2, servedQty: 3, status: 'served' }]);
  });

  it('serving more than is left is refused in plain words and writes nothing; so is serving 0', async () => {
    const f = await fixture();
    const t = await table(f, 3);
    await serve(f, t.lineId, 1);
    expect(await refusal(serve(f, t.lineId, 3))).toMatch(/Only 2 .* left to serve\./);
    expect(await refusal(serve(f, t.lineId, 0))).not.toBe('DID NOT REFUSE');
    expect(await row(t.lineId)).toMatchObject({ served_qty: 1, kitchen_status: 'queued' });
  });

  it('a person who may not serve a ticket cannot serve a part either', async () => {
    const f = await fixture();
    const server = await makeServer0240(f);
    const t = await table(f, 2);
    expect(await refusal(serve(f, t.lineId, 1, server))).not.toBe('DID NOT REFUSE');
    expect(await row(t.lineId)).toMatchObject({ served_qty: 0 });
  });
});

describe('T-668 money: a part-cancelled line is charged for what was not cancelled', () => {
  it('serve 1 of 3, cancel the rest: the line stays "served" with 2 cancelled, the bill and the receipt charge 1 x 250.00, and the sale completes', async () => {
    const f = await fixture();
    const t = await table(f, 3);
    expect((await bill(f, t.sessionId)).pricing.total).toBe('750.00');
    await serve(f, t.lineId, 1);
    expect(await kitchenCancel(f, t.lineId)).toEqual({ wrote: true });
    expect(await row(t.lineId)).toMatchObject({ kitchen_status: 'served', served_qty: 1, cancelled_qty: 2, qty: 3 });
    const b = await bill(f, t.sessionId);
    expect(b.lines.find((l) => l.id === t.lineId)!.qty).toBe(1);
    expect(b.pricing.total).toBe('250.00');
    const input = {
      storeId: f.storeId, pairingId: f.pairingId, sessionId: t.sessionId, receiptId: uuid(), terminalNo: 1, terminalSeq: ++seq, issuedAtDevice: nowIso(), offline: false,
      device: { subtotal: fmt(25000), discountTotal: '0.00', total: fmt(25000), lines: [{ lineId: t.lineId, gross: fmt(25000), discountTotal: '0.00', net: fmt(25000) }] },
      payments: [{ tenderId: f.cash, amount: fmt(25000), toCheck: false }], seniors: [],
    };
    expect(await asOrg(f.orgId, (tx) => P.completeSale(tx, f.counter, input, RATES))).toMatchObject({ wrote: true });
    const [receipt] = await sql<{ total: string; qty: number }[]>`
      select r.total::text total, l.qty from pos_sales_receipts r join pos_sales_receipt_lines l on l.receipt_id = r.id where r.table_session_id = ${t.sessionId}`;
    expect(receipt).toMatchObject({ total: '250.00', qty: 1 });
  });

  it('a line nothing was served on is cancelled whole, as before: status cancelled, off the bill', async () => {
    const f = await fixture();
    const t = await table(f, 2);
    expect(await kitchenCancel(f, t.lineId)).toEqual({ wrote: true });
    expect(await row(t.lineId)).toMatchObject({ kitchen_status: 'cancelled', served_qty: 0, cancelled_qty: 2 });
    const b = await bill(f, t.sessionId);
    expect(b.lines.find((l) => l.id === t.lineId)).toBeUndefined();
    expect(b.pricing.total).toBe('0.00');
    expect(await kitchenCancel(f, t.lineId)).toEqual({ wrote: false }); // a replay
  });

  it('a fully served line has nothing left to cancel; the cancel is refused', async () => {
    const f = await fixture();
    const t = await table(f, 2);
    await serve(f, t.lineId);
    expect(await refusal(kitchenCancel(f, t.lineId))).toContain('already served');
    expect(await row(t.lineId)).toMatchObject({ kitchen_status: 'served', cancelled_qty: 0 });
  });

  it('voiding the table cancels what was left on a part-served line and keeps what was served', async () => {
    const f = await fixture();
    const t = await table(f, 3);
    await serve(f, t.lineId, 1);
    await asOrg(f.orgId, (tx) => P.voidUnpaidSession(tx, f.admin, { storeId: f.storeId, pairingId: f.pairingId, sessionId: t.sessionId, reason: 'Walked out', voidedAtDevice: nowIso(), offline: false }));
    expect(await row(t.lineId)).toMatchObject({ kitchen_status: 'served', served_qty: 1, cancelled_qty: 2 });
  });

  it('a discount that covers more than the served part blocks the part-cancel (it would price a negative line)', async () => {
    const f = await fixture();
    const t = await table(f, 2);
    await asOrg(f.orgId, (tx) => P.addLineDiscount(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, lineId: t.lineId, discountId: uuid(), kind: 'preset', presetId: f.emp10, qty: 2, appliedAtDevice: nowIso() }, RATES));
    await serve(f, t.lineId, 1);
    expect(await refusal(kitchenCancel(f, t.lineId))).toContain('Remove the discount first');
    expect(await row(t.lineId)).toMatchObject({ cancelled_qty: 0 });
  });

  it('the till cancels what is left on a part-served line too (same rule, same bill)', async () => {
    const f = await fixture();
    const t = await table(f, 3);
    await serve(f, t.lineId, 2);
    await asOrg(f.orgId, (tx) => P.cancelLine(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, lineId: t.lineId, reason: 'Wrong item' }, RATES));
    expect(await row(t.lineId)).toMatchObject({ kitchen_status: 'served', served_qty: 2, cancelled_qty: 1 });
    expect((await bill(f, t.sessionId)).pricing.total).toBe('500.00');
  });
});

describe('T-668 kitchen cancel: who, why, and after the table is paid', () => {
  it('Kitchen Staff (serve_pos_ticket, no record_sale) may cancel; the audit row says how many, why and (rule off) nothing about approval', async () => {
    const f = await fixture();
    const t = await table(f, 2);
    expect(await kitchenCancel(f, t.lineId, {}, f.kitchen, 'Customer changed mind')).toEqual({ wrote: true });
    const [a] = (await auditRows(f, 'pos.line_cancelled')).filter((x) => x.entity_id === t.lineId);
    expect(a!.after).toEqual({ status: 'cancelled', reason: 'Customer changed mind', qty: 2, cancelledQty: 2 });
    expect(a!.actor_person_id).toBe(f.kitchenId);
  });

  it('a reason is required', async () => {
    const f = await fixture();
    const t = await table(f, 1);
    expect(await refusal(kitchenCancel(f, t.lineId, {}, f.kitchen, ''))).not.toBe('DID NOT REFUSE');
    expect(await row(t.lineId)).toMatchObject({ cancelled_qty: 0 });
  });

  it('✗ a person with neither serve_pos_ticket nor record_sale (a Server) is refused and nothing moves', async () => {
    const f = await fixture();
    const server = await makeServer0240(f);
    const t = await table(f, 2);
    expect(await refusal(kitchenCancel(f, t.lineId, {}, server))).toContain("can't record a sale");
    expect(await row(t.lineId)).toMatchObject({ kitchen_status: 'queued', cancelled_qty: 0 });
    expect((await auditRows(f, 'pos.line_cancelled')).filter((x) => x.entity_id === t.lineId)).toHaveLength(0);
  });

  it('✗ a manager of another store is refused', async () => {
    const f = await fixture();
    const t = await table(f, 2);
    expect(await refusal(kitchenCancel(f, t.lineId, {}, f.managerOther))).not.toBe('DID NOT REFUSE');
    expect(await row(t.lineId)).toMatchObject({ cancelled_qty: 0 });
  });

  it('a package is cancelled at the till, not in the kitchen', async () => {
    const f = await fixture();
    const st = await newStand(f);
    const sessionId = uuid();
    const base = { storeId: f.storeId, pairingId: f.pairingId };
    const lineId = uuid();
    await asOrg(f.orgId, async (tx) => {
      await P.openStand(tx, f.counter, { ...base, sessionId, mode: 'dine_in', standId: st.id, headsCashier: 2, openedAtDevice: nowIso() });
      await P.addLines(tx, f.counter, { ...base, sessionId, lines: [{ lineId, menuItemId: f.menu.unli.itemId, variantId: f.menu.unli.variantId, qty: 2, addedAtDevice: nowIso() }] });
    });
    expect(await refusal(kitchenCancel(f, lineId))).toContain('cancelled at the till');
    expect(await row(lineId)).toMatchObject({ cancelled_qty: 0 });
  });

  it('once the table is paid nothing is cancelled: the domain refuses it, and so does the database even for a direct write', async () => {
    const f = await fixture();
    const t = await table(f, 2);
    const input = {
      storeId: f.storeId, pairingId: f.pairingId, sessionId: t.sessionId, receiptId: uuid(), terminalNo: 1, terminalSeq: ++seq, issuedAtDevice: nowIso(), offline: false,
      device: { subtotal: fmt(50000), discountTotal: '0.00', total: fmt(50000), lines: [{ lineId: t.lineId, gross: fmt(50000), discountTotal: '0.00', net: fmt(50000) }] },
      payments: [{ tenderId: f.cash, amount: fmt(50000), toCheck: false }], seniors: [],
    };
    await asOrg(f.orgId, (tx) => P.completeSale(tx, f.counter, input, RATES));
    // T-671 S4: the payment itself marks the table's leftover ticket served, so nothing is left to cancel; a RECALL (the one way back) puts it on the board again on the paid table.
    expect(await row(t.lineId)).toMatchObject({ kitchen_status: 'served', served_qty: 2 });
    expect(await asOrg(f.orgId, (tx) => P.recallLine(tx, f.kitchen, { storeId: f.storeId, pairingId: null, lineId: t.lineId }))).toEqual({ wrote: true });
    expect(await refusal(kitchenCancel(f, t.lineId))).toContain('already paid');
    const err = await sql`update table_session_lines set cancelled_qty = 2, kitchen_status = 'cancelled' where id = ${t.lineId}`.then(() => null, (e: { code?: string }) => e);
    expect(err?.code).toBe('23001');
    // ...but a late serve after payment still works (the kitchen marks food out after the bill is paid).
    expect(await serve(f, t.lineId, 1)).toEqual({ wrote: true });
    expect(await row(t.lineId)).toMatchObject({ served_qty: 1, kitchen_status: 'queued' });
  });
});

describe('T-668 the store setting "a manager PIN for line actions" applies to the kitchen cancel exactly as at the till', () => {
  it('rule ON: no approval is refused; a manager\'s PIN grant (asked by the kitchen, no tablet) lets it through and the manager is recorded; a grant for another line does not', async () => {
    const f = await fixture();
    await putRule(sql, f.orgId, 'pos.require_pin_line_actions', '1.000000', '2000-01-01');
    const t = await table(f, 2);
    const other = await table(f, 1);
    expect(await refusal(asOrg(f.orgId, (tx) => P.cancelLineRemaining(tx, f.kitchen, { storeId: f.storeId, pairingId: null, lineId: t.lineId, reason: 'Out of stock' })))).toContain(NEED_PIN);
    expect(await row(t.lineId)).toMatchObject({ cancelled_qty: 0 });
    const pin = await pinOf(f, f.managerId);
    const grantFor = (lineId: string) => asOrg(f.orgId, (tx) => grantLineApproval(tx, f.kitchen, { storeId: f.storeId, pairingId: null, pin, action: 'line.cancelled', targetId: lineId }));
    const wrongLine = await grantFor(other.lineId);
    expect(await refusal(asOrg(f.orgId, (tx) => P.cancelLineRemaining(tx, f.kitchen, { storeId: f.storeId, pairingId: null, lineId: t.lineId, reason: 'Out of stock', approval: wrongLine })))).not.toBe('DID NOT REFUSE');
    const grant = await grantFor(t.lineId);
    expect(await asOrg(f.orgId, (tx) => P.cancelLineRemaining(tx, f.kitchen, { storeId: f.storeId, pairingId: null, lineId: t.lineId, reason: 'Out of stock', approval: grant }))).toEqual({ wrote: true });
    const [a] = (await auditRows(f, 'pos.line_cancelled')).filter((x) => x.entity_id === t.lineId);
    expect((a!.after as { approvedBy?: string }).approvedBy).toBe(f.managerId);
  });

  it('rule ON: a person holding approve_pos_correction (a manager) is the approval', async () => {
    const f = await fixture();
    await putRule(sql, f.orgId, 'pos.require_pin_line_actions', '1.000000', '2000-01-01');
    const t = await table(f, 1);
    expect(await asOrg(f.orgId, (tx) => P.cancelLineRemaining(tx, f.manager, { storeId: f.storeId, pairingId: null, lineId: t.lineId, reason: 'Out of stock' }))).toEqual({ wrote: true });
  });

  it('✗ the kitchen grant is for a kitchen CANCEL only: a Server cannot ask for one, and a kitchen person cannot ask for a discount approval without a tablet', async () => {
    const f = await fixture();
    const server = await makeServer0240(f);
    const t = await table(f, 1);
    const pin = await pinOf(f, f.managerId);
    const ask = (who: typeof f.kitchen, action: string) => asOrg(f.orgId, (tx) => grantLineApproval(tx, who, { storeId: f.storeId, pairingId: null, pin, action, targetId: t.lineId }));
    expect(await refusal(ask(server, 'line.cancelled'))).not.toBe('DID NOT REFUSE');
    expect(await refusal(ask(f.kitchen, 'discount.removed'))).not.toBe('DID NOT REFUSE');
  });
});

describe('T-668 audit - cancel locks the line before it reads the served part', () => {
  it('a serve that commits while the cancel waits is seen: the audit quantity is what was left AFTER it, not before', async () => {
    const f = await fixture();
    const t = await table(f, 3);
    await serve(f, t.lineId, 1);
    const held = await sql.reserve();
    try {
      await held`begin`;
      await held`select id from table_session_lines where id = ${t.lineId} for update`;
      const cancelling = kitchenCancel(f, t.lineId);
      let settled = false;
      void cancelling.then(() => { settled = true; }, () => { settled = true; });
      await new Promise((r) => setTimeout(r, 600));
      expect(settled).toBe(false); // the cancel is waiting on the line lock
      await held`update table_session_lines set served_qty = 2 where id = ${t.lineId}`; // a racing serve of one more
      await held`commit`;
      expect(await cancelling).toEqual({ wrote: true });
    } finally {
      await held`rollback`.catch(() => undefined);
      held.release();
    }
    expect(await row(t.lineId)).toMatchObject({ served_qty: 2, cancelled_qty: 1, kitchen_status: 'served' });
    const [a] = (await auditRows(f, 'pos.line_cancelled')).filter((x) => x.entity_id === t.lineId);
    expect(a!.before).toMatchObject({ servedQty: 2 });
    expect(a!.after).toMatchObject({ qty: 1, cancelledQty: 1 });
  });
});

describe('T-668 the database guard (migration 0302)', () => {
  it('served_qty and cancelled_qty only go up (23514); the served and cancelled quantities may not exceed qty (23514); the status must follow the quantities (23514)', async () => {
    const f = await fixture();
    const t = await table(f, 3);
    await serve(f, t.lineId, 2);
    const code = async (q: Promise<unknown>) => (await q.then(() => null, (e: { code?: string }) => e))?.code;
    expect(await code(sql`update table_session_lines set served_qty = 1 where id = ${t.lineId}`)).toBe('23514'); // a decrease
    expect(await code(sql`update table_session_lines set served_qty = 4 where id = ${t.lineId}`)).toBe('23514'); // over qty
    expect(await code(sql`update table_session_lines set served_qty = 3 where id = ${t.lineId}`)).toBe('23514'); // 3 served but still 'queued'
    expect(await code(sql`update table_session_lines set qty = 4 where id = ${t.lineId}`)).toBe('23001'); // qty stays frozen
    expect(await row(t.lineId)).toMatchObject({ served_qty: 2, cancelled_qty: 0, kitchen_status: 'queued' });
    await kitchenCancel(f, t.lineId);
    expect(await code(sql`update table_session_lines set cancelled_qty = 0, kitchen_status = 'queued' where id = ${t.lineId}`)).toBe('23514'); // an un-cancel
  });

  it('the backfill: a served row gets served_qty = qty, a cancelled row cancelled_qty = qty, a queued row neither (the migration\'s own UPDATE statements, run on rows shaped like the old table)', async () => {
    const text = readFileSync(join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', 'db', 'migrations', '0302_t668_line_served_cancelled_qty.sql'), 'utf8');
    const updates = text.split(/-->\s*statement-breakpoint/).map((s) => s.trim()).filter((s) => /^UPDATE "table_session_lines"/m.test(s.replace(/^--.*$/gm, '').trim()));
    expect(updates).toHaveLength(2);
    const conn = await sql.reserve();
    try {
      await conn`create temp table table_session_lines (id int, qty int, kitchen_status text, served_qty int not null default 0, cancelled_qty int not null default 0)`;
      await conn`insert into table_session_lines (id, qty, kitchen_status) values (1, 3, 'served'), (2, 2, 'cancelled'), (3, 4, 'queued')`;
      for (const u of updates) await conn.unsafe(u.replace(/^--.*$/gm, ''));
      const rows = await conn<{ id: number; served_qty: number; cancelled_qty: number }[]>`select id, served_qty, cancelled_qty from table_session_lines order by id`;
      expect(rows.map((r) => [r.id, r.served_qty, r.cancelled_qty])).toEqual([[1, 3, 0], [2, 0, 2], [3, 0, 0]]);
    } finally {
      await conn`drop table if exists pg_temp.table_session_lines`;
      conn.release();
    }
  });
});
