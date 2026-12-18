import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
/**
 * T-742 (W-01 S2) - remote approval of post-sale refunds and deposit refund / keep. docs/tasks/742-pos-remote-approval.md. Real Postgres on a scratch "_test" database, through the T-531 day-close fixture.
 * The cashier (`w.counter`, no approve_pos_correction) asks; a manager decides in the office (`w.manager`); the cashier completes the SAME refund / close with `approval: { remote: true }`.
 * Each case names the mutant it kills.
 */
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';

config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { RefusalError } from '@shareat/db';
import { closeReservation, createReservation, decidePostSaleApproval, getApprovalStatus, listPendingApprovals, recordRefund, requestPostSaleApproval, setReservationStatus, takeDeposit } from '../../src/pos';
import { postSaleApprover, APPROVAL_CHANGED, APPROVAL_DECLINED, APPROVAL_NONE, APPROVAL_STALE, APPROVAL_USED, APPROVAL_WAITING } from '../../src/pos/tender-correction';
import { RECORDED_DIFFERENTLY } from '../../src/pos/shared';
import { D1, asOrg, auditsOf, close, closeAll, manila, pinOf, sell, sql, uuid, world, type World } from './_fixtures/t531-day-close';

afterAll(closeAll);

const AT = manila(D1, '22:30');
const nowIso = () => new Date().toISOString();

interface Made { receiptId: string; lines: { id: string; name: string; qty: number }[]; pays: { id: string; tender_id: string; amount: string }[] }
/** 4 pork = 1,000.00 paid in cash. */
async function sale(w: World): Promise<Made> {
  const s = await sell(w, { at: manila(D1, '12:00'), items: [{ item: w.menu.pork, qty: 4 }], expectTotal: '1000.00', pay: [{ tenderId: w.cash, amount: '1000.00' }] });
  const lines = await sql<Made['lines']>`select id, name, qty from pos_sales_receipt_lines where receipt_id = ${s.receiptId} order by line_no`;
  const pays = await sql<Made['pays']>`select id, tender_id, amount::text from pos_sales_receipt_payments where receipt_id = ${s.receiptId} order by id`;
  return { receiptId: s.receiptId, lines, pays };
}

interface Doc { requestId: string; qty?: number; amount?: string; reason?: string }
const refundBody = (m: Made, d: Doc) => ({
  requestId: d.requestId, receiptId: m.receiptId, lines: [{ receiptLineId: m.lines[0]!.id, qty: d.qty ?? 1 }],
  payments: [{ paymentId: m.pays[0]!.id, amount: d.amount ?? '250.00' }], reason: d.reason ?? 'Customer returned it',
});
const ask = (w: World, m: Made, d: Doc, who = w.counter) =>
  asOrg(w.orgId, (tx) => requestPostSaleApproval(tx, who, { storeId: w.storeId, pairingId: w.pairingId, kind: 'refund', input: refundBody(m, d) }));
const decide = (w: World, id: string, decision: 'approve' | 'decline', o: { who?: World['manager']; reason?: string; storeId?: string } = {}) =>
  asOrg(w.orgId, (tx) => decidePostSaleApproval(tx, o.who ?? w.manager, { storeId: o.storeId ?? w.storeId, id, decision, ...(o.reason ? { reason: o.reason } : {}) }));
const complete = (w: World, m: Made, d: Doc, o: { remote?: boolean } = {}) =>
  asOrg(w.orgId, (tx) => recordRefund(tx, w.counter, { storeId: w.storeId, pairingId: w.pairingId, ...refundBody(m, d), ...(o.remote === false ? {} : { approval: { remote: true as const } }) }));
const requestRow = async (w: World, requestId: string) =>
  (await sql<{ id: string; status: string; decided_by: string | null; used_at: Date | null; payload_hash: string }[]>`select id, status, decided_by, used_at, payload_hash from pos_approval_requests where org_id = ${w.orgId} and request_id = ${requestId}`)[0];
const refundRows = (w: World) => sql<{ id: string; approved_by: string; total: string }[]>`select id, approved_by, total::text from pos_refunds where org_id = ${w.orgId} order by refund_seq`;

async function refusal(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  expect(err).toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}
/** Any refusal at all (an authorization failure is not a RefusalError). */
async function refused(p: Promise<unknown>): Promise<unknown> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  return err;
}

describe('T-742 - a refund approved remotely', () => {
  it('request -> approve -> the cashier completes: the approver is the manager who decided, the request is used, three audit rows [kills: approver = the cashier; request left approved]', async () => {
    const w = await world();
    const m = await sale(w);
    const requestId = uuid();
    const asked = await ask(w, m, { requestId });
    expect(asked).toMatchObject({ wrote: true, status: 'pending' });
    expect((await asOrg(w.orgId, (tx) => listPendingApprovals(tx, w.manager, { storeId: w.storeId }))).map((r) => r.requestId)).toEqual([requestId]);
    expect(await decide(w, asked.id, 'approve')).toEqual({ status: 'approved' });
    expect(await asOrg(w.orgId, (tx) => getApprovalStatus(tx, w.counter, { storeId: w.storeId, kind: 'refund', requestId }))).toEqual({ status: 'approved', declineReason: null });

    const r = await complete(w, m, { requestId });
    expect(r).toMatchObject({ wrote: true, total: '250.00' });
    expect((await refundRows(w)).map((x) => x.approved_by)).toEqual([w.managerId]);
    const row = await requestRow(w, requestId);
    expect(row).toMatchObject({ status: 'used', decided_by: w.managerId });
    expect(row?.used_at).not.toBeNull();
    expect((await auditsOf(w, 'pos.approval_requested')).length).toBe(1);
    expect((await auditsOf(w, 'pos.approval_approved')).length).toBe(1);
    const refundAudit = (await auditsOf(w, 'pos.refund_recorded'))[0]!;
    expect((refundAudit.after as { approvalRequestId?: string; approvedBy: string }).approvalRequestId).toBe(asked.id);
    expect((refundAudit.after as { approvedBy: string }).approvedBy).toBe(w.managerId);
    // a request is a request: nothing is pending any more
    expect(await asOrg(w.orgId, (tx) => listPendingApprovals(tx, w.manager, { storeId: w.storeId }))).toEqual([]);
  });

  it('the same completion again is the idempotent replay (wrote:false, one refund); a USED approval is refused for any other document [kills: replay judged by the approver; used twice]', async () => {
    const w = await world();
    const m = await sale(w);
    const requestId = uuid();
    await decide(w, (await ask(w, m, { requestId })).id, 'approve');
    await complete(w, m, { requestId });
    await expect(complete(w, m, { requestId })).resolves.toMatchObject({ wrote: false });
    expect(await refundRows(w)).toHaveLength(1);
    // the approval row is spent: consuming it again, for the very same document, is refused
    const used = await sql<{ payload_hash: string }[]>`select payload_hash from pos_approval_requests where org_id = ${w.orgId} and request_id = ${requestId}`;
    const msg = await refusal(asOrg(w.orgId, (tx) => postSaleApprover(tx, w.counter, w.storeId, undefined, { kind: 'refund', requestId, payloadHash: used[0]!.payload_hash })));
    expect(msg).toBe(APPROVAL_USED);
  });

  it('a refund changed after approval is refused (hash mismatch) and the approval stays unused [kills: no hash check; hash taken from the device]', async () => {
    const w = await world();
    const m = await sale(w);
    const requestId = uuid();
    await decide(w, (await ask(w, m, { requestId, qty: 1, amount: '250.00' })).id, 'approve');
    expect(await refusal(complete(w, m, { requestId, qty: 2, amount: '500.00' }))).toBe(APPROVAL_CHANGED);
    expect(await refundRows(w)).toHaveLength(0);
    expect((await requestRow(w, requestId))?.status).toBe('approved'); // the refusal rolled the 'used' mark back
    await expect(complete(w, m, { requestId, qty: 1, amount: '250.00' })).resolves.toMatchObject({ wrote: true });
  });

  it('the reason the manager approved is the one recorded: a different reason at completion is refused as a changed document [kills: reason not in the hash] (T-742 audit N1)', async () => {
    const w = await world();
    const m = await sale(w);
    const requestId = uuid();
    await decide(w, (await ask(w, m, { requestId, reason: 'Customer returned it' })).id, 'approve');
    expect(await refusal(complete(w, m, { requestId, reason: 'Manager said ok, staff meal' }))).toBe(APPROVAL_CHANGED);
    expect(await refundRows(w)).toHaveLength(0);
    await expect(complete(w, m, { requestId, reason: 'Customer returned it' })).resolves.toMatchObject({ wrote: true });
  });

  it('waiting and no approval at all are refused in words; nothing is written [kills: remote falls back to no approval]', async () => {
    const w = await world();
    const m = await sale(w);
    const requestId = uuid();
    expect(await refusal(complete(w, m, { requestId }))).toBe(APPROVAL_NONE);
    await ask(w, m, { requestId });
    expect(await refusal(complete(w, m, { requestId }))).toBe(APPROVAL_WAITING);
    expect(await refundRows(w)).toHaveLength(0);
  });

  it('declined: the cashier sees the manager\'s reason, completion is refused, and a decline needs a reason [kills: decline without a reason; a declined request that can be used]', async () => {
    const w = await world();
    const m = await sale(w);
    const requestId = uuid();
    const asked = await ask(w, m, { requestId });
    await refused(decide(w, asked.id, 'decline'));
    expect((await requestRow(w, requestId))?.status).toBe('pending');
    expect(await decide(w, asked.id, 'decline', { reason: 'Not on the day' })).toEqual({ status: 'declined' });
    expect(await asOrg(w.orgId, (tx) => getApprovalStatus(tx, w.counter, { storeId: w.storeId, kind: 'refund', requestId }))).toEqual({ status: 'declined', declineReason: 'Not on the day' });
    expect(await refusal(complete(w, m, { requestId }))).toBe(APPROVAL_DECLINED);
    expect((await auditsOf(w, 'pos.approval_declined')).length).toBe(1);
    // a decided request cannot be decided again
    await refused(decide(w, asked.id, 'approve'));
  });

  it('a request is idempotent on (kind, request id): the same document returns the row, a different one is RECORDED_DIFFERENTLY [kills: a second row; a silent overwrite]', async () => {
    const w = await world();
    const m = await sale(w);
    const requestId = uuid();
    const a = await ask(w, m, { requestId });
    await expect(ask(w, m, { requestId })).resolves.toMatchObject({ wrote: false, id: a.id });
    expect(await refusal(ask(w, m, { requestId, qty: 2, amount: '500.00' }))).toBe(RECORDED_DIFFERENTLY);
    expect(Number((await sql<{ n: number }[]>`select count(*)::int n from pos_approval_requests where org_id = ${w.orgId}`)[0]!.n)).toBe(1);
  });

  it('a bad refund refuses at the request, not at the manager [kills: no validation at request time]', async () => {
    const w = await world();
    const m = await sale(w);
    await refused(asOrg(w.orgId, (tx) => requestPostSaleApproval(tx, w.counter, { storeId: w.storeId, pairingId: w.pairingId, kind: 'refund', input: { ...refundBody(m, { requestId: uuid() }), lines: [] } })));
    await refused(ask(w, m, { requestId: 'not-a-uuid' }));
    expect(Number((await sql<{ n: number }[]>`select count(*)::int n from pos_approval_requests where org_id = ${w.orgId}`)[0]!.n)).toBe(0);
  });
});

describe('T-742 - who may decide, and the closed day', () => {
  it('a cashier cannot decide; a manager of ANOTHER store cannot decide; neither changes the row [kills: no capability check; no store scope]', async () => {
    const w = await world();
    const m = await sale(w);
    const requestId = uuid();
    const asked = await ask(w, m, { requestId });
    await refused(decide(w, asked.id, 'approve', { who: w.counter }));
    await refused(decide(w, asked.id, 'approve', { who: w.managerOther }));
    await refused(decide(w, asked.id, 'approve', { who: w.managerOther, storeId: w.store2Id }));
    await refused(asOrg(w.orgId, (tx) => listPendingApprovals(tx, w.counter, { storeId: w.storeId })));
    expect((await requestRow(w, requestId))?.status).toBe('pending');
  });

  it('a Z after the request makes it stale: not listed, cannot be decided, and an approved one cannot be used [kills: no stale check at decide; none at consumption]', async () => {
    const w = await world();
    const m = await sale(w);
    const a = uuid();
    const b = uuid();
    const askedA = await ask(w, m, { requestId: a });
    const askedB = await ask(w, m, { requestId: b, qty: 2, amount: '500.00' });
    await decide(w, askedB.id, 'approve'); // approved BEFORE the Z
    await close(w, AT, await pinOf(w, w.managerId)); // the Z
    expect(await asOrg(w.orgId, (tx) => listPendingApprovals(tx, w.manager, { storeId: w.storeId }))).toEqual([]);
    expect(await refusal(decide(w, askedA.id, 'approve'))).toBe(APPROVAL_STALE);
    expect(await refusal(complete(w, m, { requestId: b, qty: 2, amount: '500.00' }))).toBe(APPROVAL_STALE);
    expect(await refundRows(w)).toHaveLength(0);
  });
});

describe('T-742 - concurrency', () => {
  it('two completions of one approved request at the same time write exactly one refund [kills: the request row not locked]', async () => {
    const w = await world();
    const m = await sale(w);
    const requestId = uuid();
    await decide(w, (await ask(w, m, { requestId })).id, 'approve');
    const results = await Promise.allSettled([complete(w, m, { requestId }), complete(w, m, { requestId })]);
    expect(await refundRows(w)).toHaveLength(1);
    // T-742 audit N2: the loser finds the approval 'used' and the same refund already written - it REPLAYS (wrote:false), it is not refused.
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(results.map((r) => (r as PromiseFulfilledResult<{ wrote: boolean }>).value.wrote).sort()).toEqual([false, true]);
    expect((await requestRow(w, requestId))?.status).toBe('used');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Deposits: closeReservation's refund / keep of the money held
// ---------------------------------------------------------------------------------------------------------------------
async function heldReservation(w: World, amount = '500.00'): Promise<string> {
  const reservationId = uuid();
  await asOrg(w.orgId, (tx) => createReservation(tx, w.counter, { storeId: w.storeId, pairingId: w.pairingId, reservationId, customerName: 'Santos', phone: '0917 123 4567', partySize: 8, reservedFor: manila(D1, '19:00'), createdAtDevice: nowIso() }));
  await asOrg(w.orgId, (tx) => takeDeposit(tx, w.counter, { storeId: w.storeId, pairingId: w.pairingId, depositId: uuid(), reservationId, tenderId: w.cash, amount, occurredAtDevice: nowIso() }));
  await asOrg(w.orgId, (tx) => setReservationStatus(tx, w.counter, { storeId: w.storeId, pairingId: w.pairingId, reservationId, status: 'cancelled', atDevice: nowIso() }));
  return reservationId;
}
const askDeposit = (w: World, kind: 'deposit_refund' | 'deposit_keep', reservationId: string, eventId: string, tenderId?: string) =>
  asOrg(w.orgId, (tx) => requestPostSaleApproval(tx, w.counter, { storeId: w.storeId, pairingId: w.pairingId, kind, input: { reservationId, eventId, reason: 'Cancelled in time', ...(tenderId ? { tenderId } : {}) } }));
const closeRemote = (w: World, reservationId: string, choice: 'refund' | 'keep', eventId: string, tenderId?: string) =>
  asOrg(w.orgId, (tx) =>
    closeReservation(tx, w.counter, { storeId: w.storeId, pairingId: w.pairingId, reservationId, resolution: { choice, eventId, reason: 'Cancelled in time', ...(tenderId ? { tenderId } : {}) }, approval: { remote: true } }));
const eventOf = async (eventId: string) => (await sql<{ kind: string; amount: string; approved_by: string }[]>`select kind, amount::text, approved_by from pos_reservation_deposits where id = ${eventId}`)[0];
const statusOf = async (reservationId: string) => (await sql<{ status: string }[]>`select status from pos_reservations where id = ${reservationId}`)[0]!.status;

describe('T-742 - a deposit settled remotely', () => {
  it('deposit_refund: request -> approve -> close with the choice refunds ALL that is held, approved by the manager, request used [kills: approver = cashier; closeReservation takes the Z lock before the request row]', async () => {
    const w = await world();
    const reservationId = await heldReservation(w);
    const eventId = uuid();
    const asked = await askDeposit(w, 'deposit_refund', reservationId, eventId, w.cash);
    await decide(w, asked.id, 'approve');
    await expect(closeRemote(w, reservationId, 'refund', eventId, w.cash)).resolves.toEqual({ wrote: true });
    expect(await eventOf(eventId)).toEqual({ kind: 'refunded', amount: '500.00', approved_by: w.managerId });
    expect(await statusOf(reservationId)).toBe('closed');
    expect((await requestRow(w, eventId))?.status).toBe('used');
  });

  it('a deposit request stores the booked-for time and party size, never the customer name; a different reason at close is refused [kills: name in the permanent summary; reason not in the deposit hash] (T-742 audit C1, N1)', async () => {
    const w = await world();
    const reservationId = await heldReservation(w);
    const eventId = uuid();
    const asked = await askDeposit(w, 'deposit_keep', reservationId, eventId);
    const raw = (await sql<{ summary: unknown }[]>`select summary from pos_approval_requests where id = ${asked.id}`)[0]!.summary;
    expect(JSON.stringify(raw)).not.toMatch(/Santos/);
    expect(raw).toMatchObject({ partySize: 8, reservedFor: manila(D1, '19:00').toISOString() });
    expect(raw).not.toHaveProperty('reservationName');
    await decide(w, asked.id, 'approve');
    expect(await refusal(asOrg(w.orgId, (tx) => closeReservation(tx, w.counter, { storeId: w.storeId, pairingId: w.pairingId, reservationId, resolution: { choice: 'keep', eventId, reason: 'A different reason' }, approval: { remote: true } })))).toBe(APPROVAL_CHANGED);
    expect(await statusOf(reservationId)).toBe('cancelled');
  });

  it('deposit_keep: the same, kept as other income [kills: keep not wired to the remote path]', async () => {
    const w = await world();
    const reservationId = await heldReservation(w, '300.00');
    const eventId = uuid();
    const asked = await askDeposit(w, 'deposit_keep', reservationId, eventId);
    await decide(w, asked.id, 'approve');
    await expect(closeRemote(w, reservationId, 'keep', eventId)).resolves.toEqual({ wrote: true });
    expect(await eventOf(eventId)).toEqual({ kind: 'kept', amount: '300.00', approved_by: w.managerId });
    expect(await statusOf(reservationId)).toBe('closed');
  });

  it('a different method than the one approved is refused whole: the reservation stays open and the approval unused [kills: tender not in the hash]', async () => {
    const w = await world();
    const reservationId = await heldReservation(w);
    const eventId = uuid();
    await decide(w, (await askDeposit(w, 'deposit_refund', reservationId, eventId, w.cash)).id, 'approve');
    expect(await refusal(closeRemote(w, reservationId, 'refund', eventId, w.gcash))).toBe(APPROVAL_CHANGED);
    expect(await statusOf(reservationId)).toBe('cancelled');
    expect((await requestRow(w, eventId))?.status).toBe('approved');
  });

  it('a request for a reservation that holds nothing is refused at the request [kills: no held check]', async () => {
    const w = await world();
    const reservationId = uuid();
    await asOrg(w.orgId, (tx) => createReservation(tx, w.counter, { storeId: w.storeId, pairingId: w.pairingId, reservationId, customerName: 'Reyes', phone: '0917 123 4567', partySize: 2, reservedFor: manila(D1, '19:00'), createdAtDevice: nowIso() }));
    await asOrg(w.orgId, (tx) => setReservationStatus(tx, w.counter, { storeId: w.storeId, pairingId: w.pairingId, reservationId, status: 'cancelled', atDevice: nowIso() }));
    await refused(askDeposit(w, 'deposit_keep', reservationId, uuid()));
  });
});

