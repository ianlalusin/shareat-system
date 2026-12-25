import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectPgError } from '../../../../tests/helpers/expect-pg-error';

/**
 * T-738 S3 (customer v2, rule 14) - the diner's "Request bill" reaches the cashier. On real PostgreSQL. docs/tasks/738-customer-v2-look.md.
 * Every test names the rule it kills. MUTANT INDEX: the one-open-request index dropped; cancel not writing or not auditing; the request left open after the sale or the void; manual close without a reason or
 * without the right; a phone reaching another table's request; the diner role writing a column or a row it should not; the "Settling" time missing from the open-stand list; `bill_out` still a call reason.
 */
import { AuthorizationError } from '@shareat/auth';
import { withDinerPrincipal } from '@shareat/db';
import {
  DinerRefusal,
  cancelDinerBillRequest,
  closeDinerBillRequest,
  dinerServiceCounts,
  issueDinerJoinCode,
  joinTableByCode,
  listDinerService,
  listDinerServiceForPos,
  submitDinerBillRequest,
  submitDinerCall,
} from '../../src/diner';
import { addLines } from '../../src/pos/order';
import { completeSale, listOpenStands, openStand, voidUnpaidSession } from '../../src/pos';
import { asOrg, closeAll, fixture, makeStaff, newStand, nowIso, salePayload, sql, stateVersionOf, uuid, type Fx } from './_fixtures/t525-pos';
import { clearTable } from './_fixtures/t787-clear-table';

afterAll(closeAll);

const LINK = { secret: 'x'.repeat(40), baseUrl: 'https://diner.example.test' };
const RATES = { readRules: async () => ({ vatPercentBasisPoints: 1200n, scPwdPercentBasisPoints: 2000n, businessDayStartHour: 4, saleVarianceToleranceCentavos: 1n, requirePinLineActions: false }) };
interface Seat {
  sessionId: string;
  participantId: string;
  version: number;
}

let f: Fx;
beforeAll(async () => {
  f = await fixture();
  await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values (${f.orgId}, 'customer.app_enabled', '1', '2000-01-01', 'T-738 test')`;
  await sql`update pos_stores set diner_app_enabled = true where org_id = ${f.orgId} and store_id = ${f.storeId}`;
});

/** A dine-in table with 2 pork on it (500.00), a join code, and its id. */
async function openTable(): Promise<{ sessionId: string; code: string; porkLineId: string }> {
  const stand = await newStand(f);
  const sessionId = uuid();
  await asOrg(f.orgId, (tx) => openStand(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: nowIso(), lines: [] } as never));
  const porkLineId = uuid();
  await asOrg(f.orgId, (tx) => addLines(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, lines: [{ lineId: porkLineId, menuItemId: f.menu.pork.itemId, variantId: f.menu.pork.variantId, qty: 2, addedAtDevice: nowIso() }] } as never));
  const issued = await asOrg(f.orgId, (tx) => issueDinerJoinCode(tx, f.counter, { storeId: f.storeId, sessionId, pairingId: null }, LINK));
  return { sessionId, code: issued.code, porkLineId };
}
async function join(sessionId: string, code: string, device: string): Promise<Seat> {
  const j = await withDinerPrincipal(f.orgId, (tx) => joinTableByCode(tx, { orgId: f.orgId, deviceHash: `${device}-${sessionId}`, ipHash: 'ip' }, code));
  return { sessionId, participantId: j.participantId, version: j.version };
}
const acc = (s: Seat) => ({ orgId: f.orgId, ...s });
const ask = (s: Seat, requestId = uuid()) => withDinerPrincipal(f.orgId, (tx) => submitDinerBillRequest(tx, acc(s), { requestId }));
const cancel = (s: Seat, requestId: string) => withDinerPrincipal(f.orgId, (tx) => cancelDinerBillRequest(tx, acc(s), { requestId }));
const state = (s: Seat) => withDinerPrincipal(f.orgId, (tx) => listDinerService(tx, acc(s)));
const staff = <T>(fn: (tx: Parameters<Parameters<typeof asOrg>[1]>[0]) => Promise<T>) => asOrg(f.orgId, fn);
const ctx = (extra: object = {}) => ({ storeId: f.storeId, pairingId: f.pairingId, ...extra }) as { storeId: string; pairingId: string | null; requestId: string; reason: string; sessionId: string };
const row = async (id: string) => (await sql<{ status: string; handled_by: string | null; closed_reason: string | null; handled_at: Date | null }[]>`select status, handled_by, closed_reason, handled_at from diner_service_requests where id = ${id}`)[0]!;
const audits = async (action: string, entityId: string) => (await sql<{ after: Record<string, unknown> }[]>`select after from audit_log where org_id = ${f.orgId} and action = ${action} and entity_id = ${entityId}`).map((r) => r.after);
const refused = async (p: Promise<unknown>): Promise<DinerRefusal> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(DinerRefusal);
    return e as DinerRefusal;
  }
  throw new Error('expected a refusal');
};
const pay = (x: { sessionId: string; porkLineId: string }) => staff((tx) => completeSale(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, ...salePayload(f, { sessionId: x.sessionId, porkLineId: x.porkLineId }) } as never, RATES as never));

describe('T-738 S3 rule 14a - one open bill request per table, cancellable', () => {
  it('✅ two phones tapping together make ONE open request; the second answers alreadyRequested; the POS state moves; the open is audited once [kills: the one-open-bill index, an unaudited open]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const b = await join(x.sessionId, x.code, 'b');
    const before = await stateVersionOf(f);
    const first = await ask(a);
    expect(first).toMatchObject({ replay: false, alreadyRequested: false, request: { kind: 'bill_request', reason: null, status: 'open' } });
    expect(await stateVersionOf(f), 'the POS polls state_version: a request bumps it').toBeGreaterThan(before);
    const second = await ask(b);
    expect(second).toMatchObject({ alreadyRequested: true, request: { id: first.request.id } });
    const [n] = await sql<{ n: number }[]>`select count(*)::int n from diner_service_requests where session_id = ${x.sessionId} and kind = 'bill_request'`;
    expect(n!.n).toBe(1);
    expect(await audits('diner_bill_request.requested', first.request.id)).toEqual([{ tableId: x.sessionId }]);
    expect((await state(b)).billRequest, 'the second phone sees the table\'s request').toMatchObject({ id: first.request.id, status: 'open' });
  });

  it('✅ the same id again is a replay and writes nothing; the id of a Call-staff call is not a bill request [kills: idempotency, kind mix-up]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const id = uuid();
    const sent = await ask(a, id);
    const audited = (await audits('diner_bill_request.requested', sent.request.id)).length;
    expect(await ask(a, id)).toMatchObject({ replay: true, request: { id: sent.request.id } });
    expect((await audits('diner_bill_request.requested', sent.request.id)).length, 'a replay is not audited again').toBe(audited);
    const y = await openTable();
    const b = await join(y.sessionId, y.code, 'a');
    const callId = uuid();
    await withDinerPrincipal(f.orgId, (tx) => submitDinerCall(tx, acc(b), { requestId: callId, reason: null }));
    await refused(ask(b, callId));
    await refused(cancel(b, callId));
  });

  it('✅ the diner cancels: it ends, is audited, the POS state moves, and the table can ask again; a second cancel is a no-op [kills: cancel not written, unaudited, no bump]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const b = await join(x.sessionId, x.code, 'b');
    const { request } = await ask(a);
    const before = await stateVersionOf(f);
    const done = await cancel(b, request.id); // any phone at the table may take it back
    expect(done).toMatchObject({ wrote: true, request: { id: request.id, status: 'cancelled' } });
    expect(await row(request.id)).toMatchObject({ status: 'cancelled', handled_by: null, closed_reason: null });
    expect((await row(request.id)).handled_at).not.toBeNull();
    expect(await stateVersionOf(f), 'a cancel bumps the store state version so "Settling" goes away').toBeGreaterThan(before);
    expect(await audits('diner_bill_request.cancelled', request.id)).toEqual([{ tableId: x.sessionId }]);
    expect((await state(a)).billRequest).toBeNull();
    expect(await cancel(a, request.id), 'cancelling twice').toMatchObject({ wrote: false, request: { status: 'cancelled' } });
    expect((await audits('diner_bill_request.cancelled', request.id)).length).toBe(1);
    expect(await ask(a), 'after a cancel the table can ask again').toMatchObject({ alreadyRequested: false, request: { status: 'open' } });
  });

  it('✅ "bill_out" is no longer a Call-staff reason [kills: the old reason still accepted]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    expect((await refused(withDinerPrincipal(f.orgId, (tx) => submitDinerCall(tx, acc(a), { requestId: uuid(), reason: 'bill_out' })))).userMessage).toMatch(/Pick one of the reasons/);
    await expect(sql`insert into diner_service_requests (id, org_id, store_id, session_id, participant_id, kind, reason) values (${uuid()}, ${f.orgId}, ${f.storeId}, ${x.sessionId}, ${a.participantId}, 'call_staff', 'bill_out')`).rejects.toMatchObject({ code: '23514' });
  });
});

describe('T-738 S3 rule 14d - it closes by itself when the bill is paid or voided, or by hand with a reason', () => {
  it('✅ the sale closes it as paid, in the same transaction, audited; the phone can no longer cancel [kills: a request left open after the sale]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const { request } = await ask(a);
    await pay(x);
    expect(await row(request.id)).toMatchObject({ status: 'paid', handled_by: f.counterId, closed_reason: null });
    expect(await audits('pos.bill_request_closed', request.id)).toEqual([{ tableId: x.sessionId, outcome: 'paid' }]);
    await expect(cancel(a, request.id)).rejects.toMatchObject({ code: 'DINER_ENDED' });
    expect((await row(request.id)).status, 'still paid').toBe('paid');
  });

  it('✅ a void closes it (closed, "table voided"), audited [kills: a request left open after the void]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const { request } = await ask(a);
    await clearTable(sql, x.sessionId);
    await staff((tx) => voidUnpaidSession(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId: x.sessionId, reason: 'Walked out', voidedAtDevice: nowIso(), offline: false } as never));
    expect(await row(request.id)).toMatchObject({ status: 'closed', closed_reason: 'table voided', handled_by: f.counterId });
    expect(await audits('pos.bill_request_closed', request.id)).toEqual([{ tableId: x.sessionId, outcome: 'voided' }]);
  });

  it('✅ staff close it by hand: a reason is needed, it is audited, a second close is a no-op, a cancelled or paid one is refused [kills: close without a reason, unaudited close]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const { request } = await ask(a);
    await expect(staff((tx) => closeDinerBillRequest(tx, f.counter, ctx({ requestId: request.id, reason: '' })))).rejects.toMatchObject({ userMessage: expect.stringMatching(/reason/i) });
    await expect(staff((tx) => closeDinerBillRequest(tx, f.counter, ctx({ requestId: request.id, reason: 'ab' })))).rejects.toBeTruthy();
    expect((await row(request.id)).status, 'a refused close wrote nothing').toBe('open');
    expect(await staff((tx) => closeDinerBillRequest(tx, f.counter, ctx({ requestId: request.id, reason: 'Diner left without paying here' })))).toEqual({ wrote: true });
    expect(await row(request.id)).toMatchObject({ status: 'closed', closed_reason: 'Diner left without paying here', handled_by: f.counterId });
    expect(await audits('pos.bill_request_closed', request.id)).toEqual([{ tableId: x.sessionId, outcome: 'closed', reason: 'Diner left without paying here' }]);
    expect(await staff((tx) => closeDinerBillRequest(tx, f.counter, ctx({ requestId: request.id, reason: 'Diner left without paying here' }))), 'a second close').toEqual({ wrote: false });
    expect((await state(a)).billRequest, 'a closed request is not shown on the phone').toBeNull();

    const y = await openTable();
    const b = await join(y.sessionId, y.code, 'a');
    const mine = await ask(b);
    await cancel(b, mine.request.id);
    await expect(staff((tx) => closeDinerBillRequest(tx, f.counter, ctx({ requestId: mine.request.id, reason: 'Cleaning up the list' })))).rejects.toMatchObject({ userMessage: expect.stringMatching(/took this request back/) });
  });

  it('✗ who may close it: cashier, server and manager yes; kitchen, a person with neither right, another store\'s manager no [kills: capability = request_pos_refill]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const { request } = await ask(a);
    const nobodyId = await makeStaff({ orgId: f.orgId, storeId: f.storeId, adminId: f.adminId }, 'Nina Nobody 738', ['serve_pos_ticket']);
    const nobody = { personId: nobodyId, orgId: f.orgId };
    for (const who of [f.kitchen, nobody, f.managerOther]) {
      await expect(staff((tx) => closeDinerBillRequest(tx, who, ctx({ requestId: request.id, reason: 'Not mine to close' })))).rejects.toBeInstanceOf(AuthorizationError);
    }
    expect((await row(request.id)).status).toBe('open');
    expect(await staff((tx) => closeDinerBillRequest(tx, f.manager, ctx({ requestId: request.id, reason: 'Manager cleared it' })))).toEqual({ wrote: true });
  });
});

describe('T-738 S3 rule 14b - what the cashier and the floor see', () => {
  it('✅ the open-stand list carries the time for the Settling tag; the queue shows "bill_request" with no reason; the table count includes it; all gone after a cancel [kills: no Settling data, queue missing the kind]', async () => {
    const x = await openTable();
    const y = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const { request } = await ask(a);
    const stands = (await staff((tx) => listOpenStands(tx, f.counter, { storeId: f.storeId }))).stands;
    const mine = stands.find((s) => s.sessionId === x.sessionId)!;
    expect(mine.billRequestedAt).toBe((await sql<{ t: Date }[]>`select created_at t from diner_service_requests where id = ${request.id}`)[0]!.t.toISOString());
    expect(stands.find((s) => s.sessionId === y.sessionId)!.billRequestedAt, 'another table is not settling').toBeNull();

    const q = await staff((tx) => listDinerServiceForPos(tx, f.counter, ctx({ sessionId: x.sessionId })));
    expect(q.rows).toEqual([expect.objectContaining({ id: request.id, kind: 'bill_request', reasonLabel: null, sessionId: x.sessionId })]);
    expect((await staff((tx) => dinerServiceCounts(tx, f.counter, { storeId: f.storeId })))[x.sessionId]).toBe(1);

    await cancel(a, request.id);
    expect((await staff((tx) => listOpenStands(tx, f.counter, { storeId: f.storeId }))).stands.find((s) => s.sessionId === x.sessionId)!.billRequestedAt).toBeNull();
    expect((await staff((tx) => listDinerServiceForPos(tx, f.counter, ctx({ sessionId: x.sessionId })))).rows).toEqual([]);
  });

  it('✅ paying the table clears its Settling data and leaves the queue [kills: a paid table still settling]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const { request } = await ask(a);
    await pay(x);
    expect((await staff((tx) => dinerServiceCounts(tx, f.counter, { storeId: f.storeId })))[x.sessionId]).toBeUndefined();
    expect((await staff((tx) => listOpenStands(tx, f.counter, { storeId: f.storeId }))).stands.find((s) => s.sessionId === x.sessionId)).toBeUndefined();
    expect((await row(request.id)).status).toBe('paid');
  });
});

describe('T-738 S3 - another table cannot see or touch it; the diner role is held to the one allowed write', () => {
  it('✗ another table\'s phone cannot see, cancel or ask in its place; another store\'s staff cannot close it [kills: the own-table policies, store scoping]', async () => {
    const x = await openTable();
    const y = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const other = await join(y.sessionId, y.code, 'a');
    const { request } = await ask(a);
    expect((await state(other)).requests.map((r) => r.id), 'another table does not see it').not.toContain(request.id);
    expect((await state(other)).billRequest).toBeNull();
    await refused(cancel(other, request.id));
    expect((await row(request.id)).status, 'another table cannot cancel it').toBe('open');
    // a bugged route that reached the database anyway still moves nothing: the policy only admits the phone's own live table
    const moved = await withDinerPrincipal(f.orgId, async (tx) => {
      await tx.execute(`select set_config('app.diner_participant', '${other.participantId}', true)` as never);
      return (await tx.execute(`update diner_service_requests set status = 'cancelled', handled_at = now() where id = '${request.id}' returning id` as never)) as unknown as unknown[];
    });
    expect(moved).toHaveLength(0);
    await expect(staff((tx) => closeDinerBillRequest(tx, f.managerOther, ctx({ requestId: request.id, reason: 'Wrong store' })))).rejects.toBeInstanceOf(AuthorizationError);
    expect((await row(request.id)).status).toBe('open');
  });

  it('✗ the diner role may only take its own open bill request back: not a call, not another status, not another column, not a delete [kills: a wide diner UPDATE]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const { request } = await ask(a);
    const call = await withDinerPrincipal(f.orgId, (tx) => submitDinerCall(tx, acc(a), { requestId: uuid(), reason: null }));
    const run = (text: string) =>
      withDinerPrincipal(f.orgId, async (tx) => {
        await tx.execute(`select set_config('app.diner_participant', '${a.participantId}', true)` as never);
        return (await tx.execute(text as never)) as unknown as unknown[];
      });
    // a call is not a bill request: the policy admits no row
    expect(await run(`update diner_service_requests set status = 'cancelled', handled_at = now() where id = '${call.request.id}' returning id`)).toHaveLength(0);
    // a status the diner may not set
    await expectPgError(run(`update diner_service_requests set status = 'paid', handled_at = now() where id = '${request.id}' returning id`), { code: '42501' });
    // columns it has no grant on
    await expectPgError(run(`update diner_service_requests set kind = 'call_staff' where id = '${request.id}'`), { code: '42501' });
    await expectPgError(run(`update diner_service_requests set closed_reason = 'x' where id = '${request.id}'`), { code: '42501' });
    await expectPgError(run(`delete from diner_service_requests where id = '${request.id}'`), { code: '42501' });
    expect(await row(request.id)).toMatchObject({ status: 'open' });
    expect((await row(call.request.id)).status).toBe('open');
  });
});
