/**
 * T-777 S6 - January's cash requests copied from v1, against real Postgres. docs/tasks/777-wo-27-replay-cash-requests.md.
 * The v1 reader is injected: every v1 document, name and figure here is made up.
 */
import { afterAll, describe, expect, it } from 'vitest';

import { closeDb, cashRequestsRepo } from '@shareat/db';
import { releaseCashRequest, createCashRequest, decideCashRequest, settleCashRequest } from '../../src/cash-requests';
import { createMoneyAccount } from '../../src/money-accounts';
import {
  D5, D6, D7, admin, as, balanceOfAccount, countRequests, entriesOf, floatOf, journal, linkOf, match, replay, request, requestRow, salesDayCheck, sql, total1120, wipe, world, type World,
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
    expect(row!.flags).toEqual(['v1 closed this with ₱0.40 left over; settle it on the Cash requests page']);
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
