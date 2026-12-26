/**
 * T-777 S6 - January's cash requests copied from v1, against real Postgres. docs/tasks/777-wo-27-replay-cash-requests.md.
 * The v1 reader is injected: every v1 document, name and figure here is made up.
 */
import { afterAll, describe, expect, it } from 'vitest';

import { closeDb, cashRequestsRepo } from '@shareat/db';
import { recordSalaryAdvance, voidSalaryAdvance } from '../../src/salary-advance';
import { releaseCashRequest, createCashRequest, decideCashRequest, settleCashRequest } from '../../src/cash-requests';
import { createMoneyAccount } from '../../src/money-accounts';
import {
  D5, D6, D7, admin, advance, as, expense, receipt, supplierPayment, verifyOldBills, balanceOfAccount, countRequests, entriesOf, floatOf, journal, linkOf, match, replay, request, requestRow, salesDayCheck, sql, total1120, wipe, world, type World,
} from './_fixtures/t777-s6-world';

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const KIND = ['cash_request'];
const reasonOf = async (w: World, id: string) => (await linkOf(w, id))!.reason;

describe('T-777 S6: releaseCashRequest options', () => {
  it('alreadyReleased skips only the one-open-float rule', async () => {
    const w = await world();
    const make = async (amount: string) => {
      const { id } = await as(w, (tx) => createCashRequest(tx, admin(w), { storeId: w.storeId, requestedFor: w.annaId, purpose: 'Market run', amount, on: D5 }));
      await as(w, (tx) => decideCashRequest(tx, admin(w), { requestId: id, decision: 'approve', amount, on: D5 }));
      return id;
    };
    const release = (id: string, amount: string, opts?: { alreadyReleased: true }) =>
      as(w, (tx) => releaseCashRequest(tx, admin(w), { requestId: id, amount, fromMoneyAccountId: w.safeId, on: D5 }, opts));
    await release(await make('100.00'), '100.00');
    const second = await make('100.00');
    await expect(release(second, '100.00')).rejects.toThrow(/already holds an unliquidated float/);
    await expect(release(second, '100.01', { alreadyReleased: true })).rejects.toThrow(/more than the/);
    await expect(release(second, '100.00', { alreadyReleased: true })).resolves.toBeTruthy();
  });
});

describe('T-777 S6: the cash_request kind', () => {
  it('lands the float from the office on its day and the return into the till on its day', async () => {
    const w = await world();
    const safe = await balanceOfAccount(w.safeId);
    const till = await balanceOfAccount(w.tillId);
    const r = await replay(w, [request(w, 'R1')], KIND);
    expect(r.counts).toMatchObject({ landed: 1, refused: 0, errors: 0 });
    const link = (await linkOf(w, 'R1'))!;
    expect(link).toMatchObject({ kind: 'cash_request', state: 'landed' });
    const id = link.v2_id!;
    expect(await requestRow(id)).toMatchObject({ status: 'released', requested_for: w.annaId, requested_amount: '500.00', approved_amount: '500.00', requested_on: D5, decided_on: D5, released_on: D5 });
    expect(await entriesOf(id)).toEqual([['cash_request_release', D5, '1120', 500], ['cash_request_return', D5, '1110', 120]]);
    expect(await floatOf(w, id)).toBe(380);
    expect(await balanceOfAccount(w.safeId)).toBe(safe - 500);
    expect(await balanceOfAccount(w.tillId)).toBe(till + 120);
    const [row] = await match(w, KIND);
    expect(row).toMatchObject({ state: 'amber', v1Count: 1, v2Count: 1, v1Amount: '500.00', v2Amount: '500.00' });
    expect(row!.flags).toEqual(['₱380.00 still to be explained by expenses not copied yet']);
    const audits = await sql<{ n: string }[]>`select count(*)::text as n from audit_log where org_id = ${w.orgId} and action = 'replay.cash_request_landed'`;
    expect(audits[0]!.n).toBe('1');
  });

  it('a second run doubles nothing; a changed v1 figure is flagged, never landed again', async () => {
    const w = await world();
    const docs = [request(w, 'R1'), request(w, 'R2', { requesterUid: 'loginBen', requesterName: 'Test Ben', returnAmount: null, returnTarget: null })];
    await replay(w, docs, KIND);
    expect((await replay(w, docs, KIND)).counts).toMatchObject({ landed: 0, alreadyLanded: 2 });
    expect(await countRequests(w)).toBe(2);
    expect((await replay(w, [request(w, 'R1', { releasedAmount: 501 })], KIND)).counts).toMatchObject({ changedInV1: 1 });
    expect(await reasonOf(w, 'R1')).toBe('changed in v1');
    expect(await countRequests(w)).toBe(2);
  });

  it('the same asker twice: the second float lands while the first still holds cash', async () => {
    const w = await world();
    const r = await replay(w, [request(w, 'R1'), request(w, 'R2', { dayKey: D6 })], KIND);
    expect(r.counts).toMatchObject({ landed: 2, refused: 0, errors: 0 });
  });

  it('a return two days later is on the till of that day, and both sales days match', async () => {
    const w = await world();
    await replay(w, [request(w, 'R1', { releaseSource: 'cashier', returnedDayKey: D7 })], KIND);
    const id = (await linkOf(w, 'R1'))!.v2_id!;
    expect(await entriesOf(id)).toEqual([['cash_request_release', D5, '1120', 500], ['cash_request_return', D7, '1110', 120]]);
    expect((await salesDayCheck(w, D5, { 'less.cashRequestReleasedCashier': 500, 'plus.cashRequestReturnToCashier': 0 })).mismatches).toEqual([]);
    expect((await salesDayCheck(w, D7, { 'less.cashRequestReleasedCashier': 0, 'plus.cashRequestReturnToCashier': 120 })).mismatches).toEqual([]);
    expect((await salesDayCheck(w, D7, { 'plus.cashRequestReturnToCashier': 100 })).mismatches).toEqual([{ field: 'plus.cashRequestReturnToCashier', v1: '100.00', v2: '120.00' }]);
  });

  it('an empty or earlier returned day is the request day; a return after the run lands with a note', async () => {
    const w = await world();
    await replay(w, [request(w, 'E', { returnedDayKey: '' }), request(w, 'B', { returnedDayKey: '2026-01-01' }), request(w, 'L', { returnedDayKey: D7 })], KIND, D6);
    for (const k of ['E', 'B']) expect((await entriesOf((await linkOf(w, k))!.v2_id!))[1]).toEqual(['cash_request_return', D5, '1110', 120]);
    expect((await entriesOf((await linkOf(w, 'L'))!.v2_id!))[1]).toEqual(['cash_request_return', D7, '1110', 120]);
    expect((await match(w, KIND, D6))[0]!.flags).toContain("a return is dated after the run's last day");
  });

  it('an envelope release leaves the till but is not in the till figure of its sales day', async () => {
    const w = await world();
    await replay(w, [request(w, 'R1', { releaseSource: 'cashier', releaseCashSourceMode: 'envelope' })], KIND);
    expect((await salesDayCheck(w, D5, { 'less.cashRequestReleasedCashier': 0, 'plus.cashRequestReturnToCashier': 120 })).mismatches).toEqual([]);
  });

  it('an online release needs its linked account, then leaves and returns to it', async () => {
    const w = await world();
    const doc = request(w, 'R1', { releaseSource: 'online', releaseAccountId: 'acct1', returnTarget: 'online', returnAccountId: 'acct1' });
    expect((await replay(w, [doc], KIND)).counts).toMatchObject({ landed: 0, refused: 1 });
    expect(await reasonOf(w, 'R1')).toMatch(/money account not linked/);
    const wallet = await as(w, (tx) => createMoneyAccount(tx, admin(w), { storeId: w.storeId, name: 'Test wallet', instrument: 'ewallet', custodian: 'office' }));
    const [a] = await sql<{ gl: string }[]>`select gl_account_code as gl from money_accounts where id = ${wallet.id}`;
    await journal(w.orgId, '2025-12-02', [[a!.gl, w.storeId, '1000.00', '0', 'money_account', wallet.id], ['3900', w.storeId, '0', '1000.00']]);
    await sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${w.orgId}, 'money_account', ${w.v1Store}, 'acct1', ${wallet.id}, ${w.adminId})`;
    expect((await replay(w, [doc], KIND)).counts).toMatchObject({ landed: 1, refused: 0, errors: 0 });
    expect(await balanceOfAccount(wallet.id)).toBe(620);
  });

  it('pending, rejected, voided release, unlinked asker, unknown field, bad status: the right state and sentence, nothing posted', async () => {
    const w = await world();
    const unmoved = { releasedAmount: 0, returnAmount: null, returnTarget: null };
    const docs = [
      request(w, 'PENDING', { ...unmoved, status: 'pending' }),
      request(w, 'REJECTED', { ...unmoved, status: 'rejected' }),
      request(w, 'VOIDED', { ...unmoved, status: 'approved', releaseVoidedAt: 9 }),
      request(w, 'HELD', { status: 'approved' }),
      request(w, 'WHO', { requesterUid: 'loginNobody', requesterName: 'Test Nobody' }),
      request(w, 'ODD', { mystery: 'x' }),
    ];
    const r = await replay(w, docs, KIND);
    expect(r.counts).toMatchObject({ landed: 0, refused: 6, errors: 0 });
    expect(await reasonOf(w, 'PENDING')).toMatch(/^no money moved in v1/);
    expect(await reasonOf(w, 'REJECTED')).toMatch(/^no money moved in v1/);
    expect(await reasonOf(w, 'VOIDED')).toMatch(/^voided in v1/);
    expect(await reasonOf(w, 'HELD')).toMatch(/approved.*released/);
    expect(await reasonOf(w, 'WHO')).toContain('Test Nobody');
    expect(await reasonOf(w, 'ODD')).toBe('unknown v1 field mystery');
    expect(await countRequests(w)).toBe(0);
    expect(await total1120(w)).toBe(0);
    expect((await match(w, KIND))[0]).toMatchObject({ state: 'red', refused: 3, expected: 3 });
  });

  it('a v1 request with shortage charge fields lands, charges nobody, and keeps the fields', async () => {
    const w = await world();
    const shortage = { shortageChargeAmount: 50, shortageChargeStaffId: 'V1BEN', shortageChargeStaffName: 'Test Ben', shortageChargeReason: 'Made-up shortage', shortageChargedAt: 9, shortageChargedByUid: 'loginAnna' };
    expect((await replay(w, [request(w, 'SC', { returnAmount: 450, ...shortage })], KIND)).counts).toMatchObject({ landed: 1, refused: 0 });
    const id = (await linkOf(w, 'SC'))!.v2_id!;
    expect(await floatOf(w, id)).toBe(50);
    expect(Number((await sql<{ n: string }[]>`select count(*)::text as n from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id where e.org_id = ${w.orgId} and a.code = '1230'`)[0]!.n)).toBe(0);
    const [audit] = await sql<{ after: { v1Kept: Record<string, unknown> } }[]>`select after from audit_log where org_id = ${w.orgId} and action = 'replay.cash_request_landed'`;
    expect(audit!.after.v1Kept).toMatchObject(shortage);
  });

  it('a refusal at the last step leaves nothing: no request, no posting', async () => {
    const w = await world();
    const r = await replay(w, [request(w, 'R1', { returnAmount: 600 })], KIND);
    expect(r.counts).toMatchObject({ landed: 0, refused: 1, errors: 0 });
    expect(await countRequests(w)).toBe(0);
    expect(await total1120(w)).toBe(0);
  });

  it("v1's open lands; a closed one with releaseVoid* lands; 0.40 left with varianceAmount 0 gets the note once the spending kinds ran", async () => {
    const w = await world();
    const docs = [
      request(w, 'OPEN', { status: 'open', returnAmount: null, returnTarget: null }),
      request(w, 'AGAIN', { releaseVoidedAt: 9, releaseVoidReason: 'x', requesterUid: 'loginBen', requesterName: 'Test Ben', returnAmount: 499.6 }),
    ];
    expect((await replay(w, docs, KIND)).counts).toMatchObject({ landed: 2, refused: 0 });
    await replay(w, docs, ['cash_request', 'expense', 'supplier_payment', 'advance']);
    const [row] = await match(w, KIND);
    expect(row!.flags).toEqual(['v1 closed this with ₱0.40 left over; settle it on the Cash requests page once the month is final']);
    expect(row!.state).toBe('amber');
    const id = (await linkOf(w, 'AGAIN'))!.v2_id!;
    await as(w, (tx) => settleCashRequest(tx, admin(w), { settleId: crypto.randomUUID(), requestId: id, returnedAmount: '0.40', toMoneyAccountId: w.tillId, on: D6 }));
    expect((await match(w, KIND))[0]).toMatchObject({ flags: [], state: 'green' });
  });

  it('wipe puts everything back; a later run lands a new request; a person who settled blocks it', async () => {
    const w = await world();
    const safe = await balanceOfAccount(w.safeId);
    const till = await balanceOfAccount(w.tillId);
    await replay(w, [request(w, 'R1')], KIND);
    const first = (await linkOf(w, 'R1'))!.v2_id!;
    expect((await wipe(w, [request(w, 'R1')], KIND)).counts).toMatchObject({ wiped: 1, errors: 0 });
    expect((await requestRow(first)).status).toBe('cancelled');
    expect(await floatOf(w, first)).toBe(0);
    expect(await balanceOfAccount(w.safeId)).toBe(safe);
    expect(await balanceOfAccount(w.tillId)).toBe(till);
    await replay(w, [request(w, 'R1')], KIND);
    const second = (await linkOf(w, 'R1'))!.v2_id!;
    expect(second).not.toBe(first);
    await as(w, (tx) => settleCashRequest(tx, admin(w), { settleId: crypto.randomUUID(), requestId: second, returnedAmount: '10.00', toMoneyAccountId: w.tillId, on: D6 }));
    const blocked = await wipe(w, [request(w, 'R1')], KIND);
    expect(blocked.counts).toMatchObject({ wiped: 0, errors: 1 });
    expect(blocked.counts.errorNotes[0]).toMatch(/person/);
    expect((await as(w, (tx) => cashRequestsRepo.getById(tx, w.orgId, second)))!.status).toBe('released');
  });
});

const ALL = ['supplier_invoice', 'cash_request', 'expense', 'supplier_payment', 'advance', 'advance_repayment'];

/** Two floats to one asker: 2,000 from the office on Monday (three expenses, a supplier payment, an advance, 500 back to the till) and 300 from the till on Tuesday, all spent. */
function week(w: World) {
  const paidFrom = (amount: number, id: string) => [{ method: 'cash', amount, cashRequestId: id }];
  return [
    receipt(w, 'RC1', D5, 1400),
    receipt(w, 'RC2', D6, 300),
    request(w, 'CR1', { releasedAmount: 2000, requestedAmount: 2000, returnAmount: 500 }),
    request(w, 'CR2', { dayKey: D6, releasedAmount: 300, requestedAmount: 300, releaseSource: 'cashier', returnAmount: null, returnTarget: null, returnedDayKey: '' }),
    expense(w, 'E1', D5, 'RC1', 300, paidFrom(300, 'CR1')),
    expense(w, 'E2', D5, 'RC1', 400, paidFrom(400, 'CR1')),
    expense(w, 'E3', D5, 'RC1', 500, paidFrom(500, 'CR1')),
    expense(w, 'E4', D5, 'RC1', 200, [{ method: 'credit', amount: 200 }]),
    supplierPayment(w, 'P1', D5, 200, 'E4', { cashRequestId: 'CR1', accountId: 'staff' }),
    advance(w, 'A1', D5, 100, 'CR1'),
    expense(w, 'E5', D6, 'RC2', 300, paidFrom(300, 'CR2')),
  ];
}

describe('T-777 S6: one made-up week', () => {
  it('one run of all kinds lands everything; the floats end at zero and the days match; a second run doubles nothing; a wipe puts it all back', async () => {
    const w = await world();
    await verifyOldBills(w);
    const safe = await balanceOfAccount(w.safeId);
    const till = await balanceOfAccount(w.tillId);
    const docs = week(w);
    const r = await replay(w, docs, ALL);
    expect(r.counts.errorNotes).toEqual([]);
    expect(r.counts).toMatchObject({ landed: docs.length, refused: 0, errors: 0 });
    for (const k of ['CR1', 'CR2']) expect(await floatOf(w, (await linkOf(w, k))!.v2_id!)).toBe(0);
    expect(await total1120(w)).toBe(0);
    expect(await balanceOfAccount(w.safeId)).toBe(safe - 2000);
    expect(await balanceOfAccount(w.tillId)).toBe(till + 500 - 300);
    const cells = await match(w, ALL);
    expect(cells.filter((c) => c.state !== 'green').map((c) => [c.kind, c.businessDate, c.state, c.flags, c.mismatches, c.waiting])).toEqual([]);
    const figures = { 'less.cashRequestReleasedCashier': 0, 'plus.cashRequestReturnToCashier': 500, 'less.cashierExpense': 0, 'less.apPaymentsCashier': 0, 'less.salaryAdvanceCashier': 0 };
    expect((await salesDayCheck(w, D5, figures, ALL)).mismatches).toEqual([]);
    expect((await salesDayCheck(w, D6, { ...figures, 'less.cashRequestReleasedCashier': 300, 'plus.cashRequestReturnToCashier': 0 }, ALL)).mismatches).toEqual([]);

    const again = await replay(w, docs, ALL);
    expect(again.counts).toMatchObject({ landed: 0, refused: 0, errors: 0, alreadyLanded: docs.length });
    expect(await total1120(w)).toBe(0);
    expect(await countRequests(w)).toBe(2);

    const first = await wipe(w, docs, ['cash_request']);
    expect(first.counts).toMatchObject({ wiped: 0, errors: 2 });
    expect(first.counts.errorNotes[0]).toMatch(/run the wipe of expenses, supplier payments and advances first/);

    const gone = await wipe(w, docs, ALL);
    expect(gone.counts.errorNotes).toEqual([]);
    expect(await total1120(w)).toBe(0);
    expect(await balanceOfAccount(w.safeId)).toBe(safe);
    expect(await balanceOfAccount(w.tillId)).toBe(till);
    expect((await sql`select 1 from cash_requests where org_id = ${w.orgId} and status <> 'cancelled'`).length).toBe(0);

    expect((await replay(w, docs, ALL)).counts).toMatchObject({ landed: docs.length, refused: 0, errors: 0 });
    expect(await total1120(w)).toBe(0);
  });

  it('a spender run before the requests waits, then lands', async () => {
    const w = await world();
    await verifyOldBills(w);
    const docs = week(w);
    const early = await replay(w, docs, ['supplier_invoice', 'expense', 'supplier_payment', 'advance']);
    for (const k of ['E1', 'A1']) expect((await linkOf(w, k))!.reason).toMatch(/^cash request not replayed yet/);
    expect(early.counts.errors).toBe(0);
    expect((await replay(w, docs, ALL)).counts).toMatchObject({ errors: 0, refused: 0 });
    expect(await total1120(w)).toBe(0);
  });

  it('the staff cash account is only allowed with a cash request, the advance draws on that float, and its void needs the request still out', async () => {
    const w = await world();
    const docs = [request(w, 'CR1', { returnAmount: null, returnTarget: null })];
    await replay(w, docs, KIND);
    const requestId = (await linkOf(w, 'CR1'))!.v2_id!;
    const [staff] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${w.storeId} and custodian = 'staff' and instrument = 'cash'`;
    const give = (amount: string, opts: { businessDate: string; cashRequestId?: string }) =>
      as(w, (tx) => recordSalaryAdvance(tx, admin(w), { storeId: w.storeId, personId: w.benId, amount, reason: 'Test medicine', moneyAccountId: staff!.id, requestId: crypto.randomUUID() }, opts));
    await expect(give('100.00', { businessDate: D5 })).rejects.toThrow();
    await expect(give('500.01', { businessDate: D5, cashRequestId: requestId })).rejects.toMatchObject({ userMessage: expect.stringContaining('500.00 left') });
    const made = await give('500.00', { businessDate: D5, cashRequestId: requestId });
    expect(await floatOf(w, requestId)).toBe(0);
    await as(w, (tx) => voidSalaryAdvance(tx, admin(w), { advanceId: made.advanceId, reason: 'Entered by mistake' }));
    expect(await floatOf(w, requestId)).toBe(500);

    const held = await give('200.00', { businessDate: D5, cashRequestId: requestId });
    await as(w, (tx) => settleCashRequest(tx, admin(w), { settleId: crypto.randomUUID(), requestId, returnedAmount: '300.00', toMoneyAccountId: w.tillId, on: D6 }));
    await expect(as(w, (tx) => voidSalaryAdvance(tx, admin(w), { advanceId: held.advanceId, reason: 'Entered by mistake' }))).rejects.toMatchObject({ userMessage: expect.stringContaining('cash request') });
  });
});
