import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * T-733 (diner app C4) - order status, the running bill, Call staff and Add griller. On real PostgreSQL. docs/tasks/733-diner-status-bill-requests.md "Tests".
 * Every test names the rule it kills. MUTANT INDEX: loadDinerBill pricing by its own arithmetic / listing refills / not folding cancels; the diner views losing the participant or org filter;
 * the one-open-call index dropped; acknowledge / confirm / decline authorized by request_pos_refill instead of record_sale | confirm_pos_heads; the griller charge written by anything but writeCharge;
 * the griller price taken from the phone; confirm not idempotent; decline without a reason; the progress view counting unconfirmed lines.
 */
import { AuthorizationError } from '@shareat/auth';
import { RefusalError, withDinerPrincipal } from '@shareat/db';
import {
  DinerRefusal,
  acknowledgeDinerCall,
  confirmDinerGriller,
  confirmDinerRequest,
  declineDinerGriller,
  dinerGrillerChargeId,
  dinerServiceCounts,
  issueDinerJoinCode,
  joinTableByCode,
  listDinerRequests,
  listDinerService,
  listDinerServiceForPos,
  loadDinerBill,
  submitDinerCall,
  submitDinerGriller,
  submitDinerRequest,
} from '../../src/diner';
import { addCharge } from '../../src/pos/charges';
import { createChargeOption, setStoreCharge, updateChargeOption } from '../../src/pos/charge-options';
import { addLineDiscount } from '../../src/pos/discounts';
import { addLines, serveLine } from '../../src/pos/order';
import { getSessionBill, openStand } from '../../src/pos';
import { asOrg, closeAll, fixture, makeServer0240, makeStaff, newStand, nowIso, sql, stateVersionOf, uuid, type Fx } from './_fixtures/t525-pos';

afterAll(closeAll);

const LINK = { secret: 'x'.repeat(40), baseUrl: 'https://diner.example.test' };
interface Seat {
  sessionId: string;
  participantId: string;
  version: number;
}

let f: Fx;
let ruleDay = 2;
async function setRule(key: string, value: string): Promise<void> {
  await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values (${f.orgId}, ${key}, ${value}, ${`2000-01-${String(ruleDay++).padStart(2, '0')}`}, 'T-733 test')`;
}
async function openTable(o: { package?: boolean } = {}): Promise<{ sessionId: string; code: string; packageLineId: string | null }> {
  const stand = await newStand(f);
  const sessionId = uuid();
  await asOrg(f.orgId, (tx) => openStand(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: nowIso(), lines: [] } as never));
  let packageLineId: string | null = null;
  if (o.package) {
    packageLineId = uuid();
    await sql`insert into table_session_lines (id, org_id, store_id, session_id, kind, menu_item_id, menu_item_variant_id, name, qty, unit_price, added_by, added_at_device, served_qty, served_at_device, kitchen_status)
              values (${packageLineId}, ${f.orgId}, ${f.storeId}, ${sessionId}, 'package', ${f.menu.unli.itemId}, ${f.menu.unli.variantId}, 'Unli Grill', 2, 449, ${f.counterId}, now() - interval '2 hours', 2, now() - interval '1 hour', 'served')`;
  }
  const issued = await asOrg(f.orgId, (tx) => issueDinerJoinCode(tx, f.counter, { storeId: f.storeId, sessionId, pairingId: null }, LINK));
  return { sessionId, code: issued.code, packageLineId };
}
async function join(sessionId: string, code: string, device: string): Promise<Seat> {
  const j = await withDinerPrincipal(f.orgId, (tx) => joinTableByCode(tx, { orgId: f.orgId, deviceHash: `${device}-${sessionId}`, ipHash: 'ip' }, code));
  return { sessionId, participantId: j.participantId, version: j.version };
}
const acc = (s: Seat) => ({ orgId: f.orgId, ...s });
const call = (s: Seat, reason: string | null = null, requestId = uuid()) => withDinerPrincipal(f.orgId, (tx) => submitDinerCall(tx, acc(s), { requestId, reason }));
const griller = (s: Seat, requestId = uuid()) => withDinerPrincipal(f.orgId, (tx) => submitDinerGriller(tx, acc(s), { requestId }));
const refused = async (p: Promise<unknown>): Promise<DinerRefusal> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(DinerRefusal);
    return e as DinerRefusal;
  }
  throw new Error('expected a refusal');
};
const ctx = (extra: object = {}) => ({ storeId: f.storeId, pairingId: f.pairingId, ...extra }) as { storeId: string; pairingId: string | null; requestId: string; reason: string; sessionId: string };
const staff = <T>(fn: (tx: Parameters<Parameters<typeof asOrg>[1]>[0]) => Promise<T>) => asOrg(f.orgId, fn);
const chargesOf = (sessionId: string) => sql<{ id: string; name: string; unit_amount: string; qty: number; status: string; added_by: string }[]>`select id, name, unit_amount::text, qty, status, added_by from table_session_charges where session_id = ${sessionId} order by added_at_device, id`;
const auditCount = async (action: string) => (await sql<{ n: number }[]>`select count(*)::int n from audit_log where org_id = ${f.orgId} and action = ${action}`)[0]!.n;
let grillerOptionId = '';
let serverActor: Awaited<ReturnType<typeof makeServer0240>> | undefined;
/** makeServer0240 inserts the org's Server position: once per fixture. */
const theServer = async () => (serverActor ??= await makeServer0240(f));

beforeAll(async () => {
  f = await fixture();
  await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values (${f.orgId}, 'customer.app_enabled', '1', '2000-01-01', 'T-733 test')`;
  await sql`update pos_stores set diner_app_enabled = true where org_id = ${f.orgId} and store_id = ${f.storeId}`;
});

describe('T-733 rule 2 - the running bill is the till\'s figure', () => {
  it('✅ the phone\'s bill equals getSessionBill for package + a la carte + a discount + a charge, and a refill is not on it [kills: a second calculation, refills billed]', async () => {
    const x = await openTable({ package: true });
    const s = await join(x.sessionId, x.code, 'a');
    const porkLine = uuid();
    await staff((tx) => addLines(tx, f.counter, { ...ctx(), sessionId: x.sessionId, lines: [{ lineId: porkLine, menuItemId: f.menu.pork.itemId, variantId: f.menu.pork.variantId, qty: 3, addedAtDevice: nowIso() }] } as never));
    await staff((tx) => addLineDiscount(tx, f.counter, { ...ctx(), discountId: uuid(), lineId: porkLine, kind: 'preset', presetId: f.emp10, qty: 2, appliedAtDevice: nowIso() } as never));
    await staff((tx) => addCharge(tx, f.counter, { ...ctx(), chargeId: uuid(), sessionId: x.sessionId, name: 'Leftover', unitAmount: '35.50', qty: 1, addedAtDevice: nowIso() }));
    // a refill line (free) is never part of a bill
    await sql`insert into table_session_lines (id, org_id, store_id, session_id, kind, menu_item_id, name, qty, unit_price, added_by, added_at_device) values (${uuid()}, ${f.orgId}, ${f.storeId}, ${x.sessionId}, 'refill', ${f.menu.refillRice.itemId}, 'Rice refill', 1, 0, ${f.counterId}, now())`;

    const till = await staff((tx) => getSessionBill(tx, f.counter, { storeId: f.storeId, sessionId: x.sessionId }));
    const phone = await withDinerPrincipal(f.orgId, (tx) => loadDinerBill(tx, acc(s)));
    expect(phone.subtotal).toBe(String(till.pricing.subtotal));
    expect(phone.discountTotal).toBe(String(till.pricing.discountTotal));
    expect(phone.total).toBe(String(till.pricing.total));
    expect(phone.vatAmount).toBe(String(till.pricing.vat.vatAmount));
    expect(phone.chargeTotal).toBe(String(till.pricing.chargeTotal));
    expect(phone.amountDue).toBe(String(till.pricing.amountDue));
    expect(Number(phone.discountTotal)).toBeGreaterThan(0);
    expect(phone.charges).toEqual([{ name: 'Leftover', qty: 1, amount: '35.50' }]);
    expect(phone.lines.map((l) => l.name)).toEqual(['Unli Grill', 'Pork belly']);
    expect(phone.lines.find((l) => l.name === 'Unli Grill')).toMatchObject({ qty: 2, isPackage: true, gross: '898.00' });
    expect(phone.lines.find((l) => l.name === 'Pork belly')).toMatchObject({ qty: 3, gross: '750.00' });
    expect(phone.lines.map((l) => l.net)).toEqual(till.pricing.lines.map((l) => String(l.net)));
  });

  it('✅ T-776: a percent charge shows on the phone with its percent and the till\'s peso amount', async () => {
    const x = await openTable({ package: true });
    const s = await join(x.sessionId, x.code, 'a');
    const chargeId = uuid();
    await sql`insert into table_session_charges (id, org_id, store_id, session_id, name, unit_amount, value_type, percent, qty, added_by, added_at_device)
              values (${chargeId}, ${f.orgId}, ${f.storeId}, ${x.sessionId}, 'Service charge', 0, 'percent', 10, 1, ${f.counterId}, now())`;
    const till = await staff((tx) => getSessionBill(tx, f.counter, { storeId: f.storeId, sessionId: x.sessionId }));
    const phone = await withDinerPrincipal(f.orgId, (tx) => loadDinerBill(tx, acc(s)));
    expect(phone.charges).toEqual([{ name: 'Service charge 10%', qty: 1, amount: '89.80' }]);
    expect(phone.amountDue).toBe(String(till.pricing.amountDue));
  });

  it('✗ a phone cannot reach another table\'s bill, an unbound phone sees nothing, a revoked phone sees nothing [kills: views losing the participant / org filter]', async () => {
    const a = await openTable({ package: true });
    const b = await openTable({ package: true });
    const sa = await join(a.sessionId, a.code, 'a');
    await join(b.sessionId, b.code, 'a');
    const rows = (view: string, session: string, participant: string | null) =>
      withDinerPrincipal(f.orgId, async (tx) => {
        if (participant) await tx.execute(`select set_config('app.diner_participant', '${participant}', true)` as never);
        return ((await tx.execute(`select 1 from ${view} where session_id = '${session}'` as never)) as unknown as unknown[]).length;
      });
    for (const view of ['diner_bill_lines', 'diner_bill_context', 'diner_bill_charges', 'diner_bill_discounts']) {
      expect(await rows(view, b.sessionId, sa.participantId), `${view}: another table`).toBe(0);
      expect(await rows(view, a.sessionId, null), `${view}: no participant bound`).toBe(0);
    }
    expect(await rows('diner_bill_lines', a.sessionId, sa.participantId), 'own table').toBe(1);
    await sql`update diner_participants set revoked_at = now() where id = ${sa.participantId}`;
    expect(await rows('diner_bill_lines', a.sessionId, sa.participantId), 'revoked phone').toBe(0);
    await expect(withDinerPrincipal(f.orgId, (tx) => loadDinerBill(tx, acc(sa)))).rejects.toMatchObject({ code: 'DINER_ENDED' });
  });
});

describe('T-733 rule 3 - Call staff', () => {
  it('✅ one open call per table: a second phone\'s tap writes nothing and answers "Staff has been called." [kills: the one-open-call index]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const b = await join(x.sessionId, x.code, 'b');
    const before = await stateVersionOf(f);
    const first = await call(a, 'water');
    expect(first).toMatchObject({ replay: false, alreadyCalled: false, request: { kind: 'call_staff', reason: 'water', status: 'open' } });
    expect(await stateVersionOf(f), 'the POS polls state_version: a call bumps it').toBeGreaterThan(before);
    const second = await call(b, 'utensils');
    expect(second).toMatchObject({ alreadyCalled: true, request: { id: first.request.id } });
    const [n] = await sql<{ n: number }[]>`select count(*)::int n from diner_service_requests where session_id = ${x.sessionId} and kind = 'call_staff'`;
    expect(n!.n).toBe(1);
    expect((await withDinerPrincipal(f.orgId, (tx) => listDinerService(tx, acc(b)))).callOpen, 'the second phone sees the table\'s call').toBe(true);
  });

  it('✅ the same id again is a replay; the same id with another reason is refused; an unknown reason is refused; another table is independent [kills: idempotency, free-text reasons]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const id = uuid();
    const sent = await call(a, 'water', id);
    expect(await call(a, 'water', id)).toMatchObject({ replay: true, request: { id: sent.request.id } });
    expect((await refused(call(a, 'utensils', id))).code).toBe('DINER_REQUEST_CHANGED');
    expect((await refused(call(a, 'bring me a pony'))).userMessage).toMatch(/Pick one of the reasons/);
    const y = await openTable();
    const b = await join(y.sessionId, y.code, 'a');
    expect(await call(b), 'a table\'s call does not block another table').toMatchObject({ alreadyCalled: false });
  });

  it('✅ staff acknowledge: it closes, is audited, and the table can call again; a second acknowledge is a no-op [kills: ack not closing, unaudited]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const { request } = await call(a, 'water');
    const q = await staff((tx) => listDinerServiceForPos(tx, f.counter, ctx({ sessionId: x.sessionId })));
    expect(q.rows).toEqual([expect.objectContaining({ id: request.id, kind: 'call_staff', reasonLabel: 'Water', sessionId: x.sessionId })]);
    expect((await staff((tx) => dinerServiceCounts(tx, f.counter, { storeId: f.storeId })))[x.sessionId]).toBe(1);
    const before = await auditCount('pos.diner_call_acknowledged');
    expect(await staff((tx) => acknowledgeDinerCall(tx, f.counter, ctx({ requestId: request.id })))).toEqual({ wrote: true });
    expect(await staff((tx) => acknowledgeDinerCall(tx, f.counter, ctx({ requestId: request.id })))).toEqual({ wrote: false });
    expect(await auditCount('pos.diner_call_acknowledged')).toBe(before + 1);
    const [row] = await sql<{ status: string; handled_by: string }[]>`select status, handled_by from diner_service_requests where id = ${request.id}`;
    expect(row).toEqual({ status: 'acknowledged', handled_by: f.counterId });
    expect((await staff((tx) => dinerServiceCounts(tx, f.counter, { storeId: f.storeId })))[x.sessionId]).toBeUndefined();
    expect(await call(a, 'water'), 'after the ack a new call opens').toMatchObject({ alreadyCalled: false });
  });

  it('✗ who may answer: cashier, server and manager yes; kitchen, a person with neither right, another store\'s manager no [kills: capability = request_pos_refill]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const { request } = await call(a);
    const nobodyId = await makeStaff({ orgId: f.orgId, storeId: f.storeId, adminId: f.adminId }, 'Nina Nobody', ['serve_pos_ticket']);
    const nobody = { personId: nobodyId, orgId: f.orgId };
    const ack = (who: typeof f.counter) => staff((tx) => acknowledgeDinerCall(tx, who, ctx({ requestId: request.id })));
    for (const who of [f.kitchen, nobody, f.managerOther]) {
      await expect(ack(who)).rejects.toBeInstanceOf(AuthorizationError);
      await expect(staff((tx) => listDinerServiceForPos(tx, who, ctx()))).rejects.toBeInstanceOf(AuthorizationError);
      await expect(staff((tx) => dinerServiceCounts(tx, who, { storeId: f.storeId }))).rejects.toBeInstanceOf(AuthorizationError);
    }
    expect((await sql<{ status: string }[]>`select status from diner_service_requests where id = ${request.id}`)[0]!.status, 'the refusals wrote nothing').toBe('open');
    const server = await theServer();
    expect(await ack(server), 'the Server position (confirm_pos_heads)').toEqual({ wrote: true });
    const y = await openTable();
    const b = await join(y.sessionId, y.code, 'a');
    const second = await call(b);
    expect(await staff((tx) => acknowledgeDinerCall(tx, f.manager, ctx({ requestId: second.request.id })))).toEqual({ wrote: true });
  });
});

describe('T-733 rule 4 - Add griller', () => {
  it('✗ with no griller charge switched on at the store the phone is refused and shows no offer [kills: button without a configured price]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    expect((await withDinerPrincipal(f.orgId, (tx) => listDinerService(tx, acc(a)))).griller).toBeNull();
    expect((await refused(griller(a))).userMessage).toMatch(/not offered at this store/);
  });

  it('✅ the offer shows the configured price; confirm adds the SAME charge staff add today, once, at that price, audited [kills: griller priced by the phone, a second writer, non-idempotent confirm]', async () => {
    const opt = (await staff((tx) => createChargeOption(tx, f.admin, { name: 'Extra griller', amount: '150.00', perUnit: false }))) as unknown as { id: string };
    grillerOptionId = opt.id;
    await staff((tx) => updateChargeOption(tx, f.admin, { chargeOptionId: opt.id, amount: '150.00', isGriller: true }));
    await staff((tx) => setStoreCharge(tx, f.admin, { storeId: f.storeId, chargeOptionId: opt.id, on: true }));

    const x = await openTable({ package: true });
    const a = await join(x.sessionId, x.code, 'a');
    expect((await withDinerPrincipal(f.orgId, (tx) => listDinerService(tx, acc(a)))).griller).toEqual({ name: 'Extra griller', amount: '150.00' });
    const billBefore = await withDinerPrincipal(f.orgId, (tx) => loadDinerBill(tx, acc(a)));
    const { request } = await griller(a);
    expect(request).toMatchObject({ kind: 'griller', status: 'open' });
    const [stored] = await sql<{ reason: string | null }[]>`select reason from diner_service_requests where id = ${request.id}`;
    expect(stored!.reason, 'the request carries no reason and no price').toBeNull();

    const q = await staff((tx) => listDinerServiceForPos(tx, f.counter, ctx({ sessionId: x.sessionId })));
    expect(q).toMatchObject({ grillerAmount: '150.00', rows: [{ id: request.id, kind: 'griller' }] });

    const audited = await auditCount('pos.diner_griller_confirmed');
    const res = await staff((tx) => confirmDinerGriller(tx, f.counter, ctx({ requestId: request.id })));
    expect(res).toEqual({ wrote: true, chargeId: dinerGrillerChargeId(request.id) });
    expect(await staff((tx) => confirmDinerGriller(tx, f.counter, ctx({ requestId: request.id }))), 'a double tap').toMatchObject({ wrote: false });
    const charges = await chargesOf(x.sessionId);
    expect(charges).toEqual([expect.objectContaining({ id: res.chargeId, name: 'Extra griller', unit_amount: '150.00', qty: 1, status: 'active', added_by: f.counterId })]);
    expect(await auditCount('pos.diner_griller_confirmed')).toBe(audited + 1);

    // the same line staff add by hand today (addCharge with the store's griller preset) has the same shape
    const y = await openTable();
    const [preset] = await sql<{ id: string }[]>`select id from pos_charge_presets where store_id = ${f.storeId} and charge_option_id = ${opt.id} and status = 'active'`;
    await staff((tx) => addCharge(tx, f.counter, { ...ctx(), chargeId: uuid(), sessionId: y.sessionId, presetId: preset!.id, qty: 1, addedAtDevice: nowIso() }));
    const byHand = await chargesOf(y.sessionId);
    expect({ name: byHand[0]!.name, unit_amount: byHand[0]!.unit_amount, qty: byHand[0]!.qty }).toEqual({ name: charges[0]!.name, unit_amount: charges[0]!.unit_amount, qty: charges[0]!.qty });

    const billAfter = await withDinerPrincipal(f.orgId, (tx) => loadDinerBill(tx, acc(a)));
    expect(billAfter.charges).toEqual([{ name: 'Extra griller', qty: 1, amount: '150.00' }]);
    expect(Number(billAfter.amountDue) - Number(billBefore.amountDue)).toBe(150);
    expect((await withDinerPrincipal(f.orgId, (tx) => listDinerService(tx, acc(a)))).requests[0]).toMatchObject({ id: request.id, status: 'confirmed' });
  });

  it('✅ changing the griller price changes the next confirm, never a charge already on a table [kills: price copied from a stale source]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    await staff((tx) => updateChargeOption(tx, f.admin, { chargeOptionId: grillerOptionId, amount: '175.00', isGriller: true }));
    const { request } = await griller(a);
    await staff((tx) => confirmDinerGriller(tx, f.counter, ctx({ requestId: request.id })));
    expect((await chargesOf(x.sessionId))[0]!.unit_amount).toBe('175.00');
    await staff((tx) => updateChargeOption(tx, f.admin, { chargeOptionId: grillerOptionId, amount: '150.00', isGriller: true }));
    expect((await chargesOf(x.sessionId))[0]!.unit_amount, 'the charge already on the table keeps its amount').toBe('175.00');
  });

  it('✅ decline needs a reason, the diner reads it, nothing is billed, and a declined request cannot be confirmed [kills: decline without reason, confirm after decline]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const { request } = await griller(a);
    await expect(staff((tx) => declineDinerGriller(tx, f.counter, ctx({ requestId: request.id, reason: '   ' })))).rejects.toBeInstanceOf(RefusalError);
    expect(await staff((tx) => declineDinerGriller(tx, f.counter, ctx({ requestId: request.id, reason: 'No griller free right now' })))).toEqual({ wrote: true });
    expect(await staff((tx) => declineDinerGriller(tx, f.counter, ctx({ requestId: request.id, reason: 'No griller free right now' })))).toEqual({ wrote: false });
    expect(await chargesOf(x.sessionId)).toEqual([]);
    expect((await withDinerPrincipal(f.orgId, (tx) => listDinerService(tx, acc(a)))).requests[0]).toMatchObject({ status: 'declined', declineReason: 'No griller free right now' });
    await expect(staff((tx) => confirmDinerGriller(tx, f.counter, ctx({ requestId: request.id })))).rejects.toMatchObject({ userMessage: expect.stringMatching(/already declined/) });
    const { request: r2 } = await griller(a);
    await staff((tx) => confirmDinerGriller(tx, f.counter, ctx({ requestId: r2.id })));
    await expect(staff((tx) => declineDinerGriller(tx, f.counter, ctx({ requestId: r2.id, reason: 'too late' })))).rejects.toMatchObject({ userMessage: expect.stringMatching(/already added/) });
  });

  it('✗ confirm on a paid or voided table is refused and writes nothing [kills: charge on a closed table]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const { request } = await griller(a);
    await sql`update table_sessions set status = 'voided', voided_by = ${f.counterId}, void_reason = 'test', voided_at_device = now() where id = ${x.sessionId}`;
    await expect(staff((tx) => confirmDinerGriller(tx, f.counter, ctx({ requestId: request.id })))).rejects.toMatchObject({ userMessage: expect.stringMatching(/voided/) });
    expect(await chargesOf(x.sessionId)).toEqual([]);
  });

  it('✗ a phone may have customer.max_pending_requests griller requests open [kills: flooding]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    await setRule('customer.max_pending_requests', '1');
    await griller(a);
    expect((await refused(griller(a))).userMessage).toMatch(/already have 1 griller request waiting/);
    await setRule('customer.max_pending_requests', '5');
  });

  it('✗ four griller asks at the same moment from one phone at limit 2: exactly two land [kills: race between the open-griller count and the insert]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    await setRule('customer.max_pending_requests', '2');
    await Promise.all([1, 2, 3, 4, 5, 6].map(() => withDinerPrincipal(f.orgId, async (tx) => tx.execute('select pg_sleep(0.2)' as never))));
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => griller(a)));
    expect(results.filter((r) => r.status === 'fulfilled'), 'exactly the limit lands').toHaveLength(2);
    expect((await sql`select 1 from diner_service_requests where participant_id = ${a.participantId} and kind = 'griller' and status = 'open'`).length, 'never more than the limit').toBe(2);
    await setRule('customer.max_pending_requests', '5');
  });

  it('✗ who may confirm: kitchen, nobody and another store\'s manager no; a Server and a manager yes [kills: griller confirm by request_pos_refill]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const { request } = await griller(a);
    for (const who of [f.kitchen, f.managerOther]) {
      await expect(staff((tx) => confirmDinerGriller(tx, who, ctx({ requestId: request.id })))).rejects.toBeInstanceOf(AuthorizationError);
      await expect(staff((tx) => declineDinerGriller(tx, who, ctx({ requestId: request.id, reason: 'no' })))).rejects.toBeInstanceOf(AuthorizationError);
    }
    expect(await chargesOf(x.sessionId)).toEqual([]);
    const server = await theServer();
    expect((await staff((tx) => confirmDinerGriller(tx, server, ctx({ requestId: request.id })))).wrote, 'a Server confirms although the Server holds no record_sale').toBe(true);
    expect((await chargesOf(x.sessionId))[0]).toMatchObject({ added_by: server.personId });
  });
});

describe('T-733 rule 1 - order status moves from sent to served', () => {
  it('✅ pending -> confirmed (preparing) -> partly served -> served, read through the diner views only [kills: serving read wrong, a grant on lines]', async () => {
    const x = await openTable({ package: false });
    const a = await join(x.sessionId, x.code, 'a');
    const { request } = await withDinerPrincipal(f.orgId, (tx) => submitDinerRequest(tx, acc(a), { requestId: uuid(), kind: 'addon', lines: [{ variantId: f.menu.pork.variantId, qty: 2 }] }));
    const view = async () => (await withDinerPrincipal(f.orgId, (tx) => listDinerRequests(tx, acc(a)))).find((r) => r.id === request.id)!;
    expect(await view()).toMatchObject({ status: 'pending', serving: null });
    await staff((tx) => confirmDinerRequest(tx, f.counter, ctx({ requestId: request.id })));
    expect(await view()).toMatchObject({ status: 'confirmed', serving: 'preparing' });
    const [line] = await sql<{ id: string }[]>`select id from table_session_lines where session_id = ${x.sessionId} and kind = 'item'`;
    await staff((tx) => serveLine(tx, f.kitchen, { ...ctx(), lineId: line!.id, servedAtDevice: nowIso(), qty: 1 }));
    expect(await view()).toMatchObject({ status: 'confirmed', serving: 'partly' });
    await staff((tx) => serveLine(tx, f.kitchen, { ...ctx(), lineId: line!.id, servedAtDevice: nowIso(), qty: 1 }));
    expect(await view()).toMatchObject({ status: 'confirmed', serving: 'served' });
  });

  it('✗ another phone\'s order progress and another table\'s service requests are invisible [kills: RLS own participant / own table]', async () => {
    const x = await openTable();
    const y = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const b = await join(y.sessionId, y.code, 'a');
    await call(a, 'water');
    const rows = (s: Seat, table: string, session: string) =>
      withDinerPrincipal(f.orgId, async (tx) => {
        await tx.execute(`select set_config('app.diner_participant', '${s.participantId}', true)` as never);
        return ((await tx.execute(`select id from ${table} where session_id = '${session}'` as never)) as unknown as unknown[]).length;
      });
    expect(await rows(a, 'diner_service_requests', x.sessionId)).toBe(1);
    expect(await rows(b, 'diner_service_requests', x.sessionId), 'another table cannot read this table\'s calls').toBe(0);
    const unbound = await withDinerPrincipal(f.orgId, async (tx) => ((await tx.execute('select id from diner_service_requests' as never)) as unknown as unknown[]).length);
    expect(unbound).toBe(0);
  });

  it('✗ the diner role cannot decide, delete, insert for another participant, or insert as acknowledged [kills: grants and policies widened]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const b = await join(x.sessionId, x.code, 'b');
    const { request } = await call(a);
    const as = (participantId: string, statement: string) =>
      withDinerPrincipal(f.orgId, async (tx) => {
        await tx.execute(`select set_config('app.diner_participant', '${participantId}', true)` as never);
        await tx.execute(statement as never);
      });
    // T-738 0347: the diner may update ONLY its own open bill request (to cancelled). A call is not one: the update policy admits no row, so nothing changes (and a status it may not set is refused, see t738-s3).
    await as(a.participantId, `update diner_service_requests set status = 'acknowledged' where id = '${request.id}'`);
    expect((await sql<{ status: string }[]>`select status from diner_service_requests where id = ${request.id}`)[0]!.status, 'a call cannot be decided by the phone').toBe('open');
    await expect(as(a.participantId, `delete from diner_service_requests where id = '${request.id}'`)).rejects.toThrow();
    const ins = (participant: string, status: string) =>
      as(a.participantId, `insert into diner_service_requests (org_id, store_id, session_id, participant_id, kind, status) values ('${f.orgId}', '${f.storeId}', '${x.sessionId}', '${participant}', 'griller', '${status}')`);
    await expect(ins(b.participantId, 'open'), 'for another participant').rejects.toThrow();
    await expect(ins(a.participantId, 'confirmed'), 'born confirmed').rejects.toThrow();
    // the row must sit at the phone's OWN table: another table's session id is refused by the insert policy
    const y = await openTable();
    await expect(
      as(a.participantId, `insert into diner_service_requests (org_id, store_id, session_id, participant_id, kind) values ('${f.orgId}', '${f.storeId}', '${y.sessionId}', '${a.participantId}', 'griller')`),
      "another table's session",
    ).rejects.toThrow();
  });
});
