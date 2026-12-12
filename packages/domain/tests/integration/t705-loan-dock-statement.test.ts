import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import postgres from 'postgres';

/**
 * T-705 - the loan-dock statement (spec C:\shareat\705-spec.md, rulings R1-R8). Real Postgres, real ingest, real posting, journal lines asserted.
 *
 * World: Lipa (store A) owns the Grab Quick Cash loan (150,000.00, 1,771.88 x 90 days). Grab docks 1,771.88 a day: 1,388.25 from Lipa's payout and 383.63 from Malvar's (store B),
 * which has no file. Lipa's 15 Oct file carries the 1,388.25, so the company-wide loan check says "the files take 1,388.25 but the loans expect 1,771.88".
 *
 * MUTANTS are named in each title `[kills: ...]`.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { closeDb, findingsRepo, loansRepo, settlementLoanStatementsRepo } from '@shareat/db';
import * as D from '@shareat/domain';
import { inMemoryDriver, setStorageDriver } from '@shareat/domain';
import type { Actor } from '@shareat/auth';
import { splitSettlementLeg, loanSchedule } from '../../src/loans/interest';
import { loanLegsForLine } from '../../src/settlement-intake/settlement-input';
import { loanCheckForDay } from '../../src/settlement-intake/loan-check';
import { GRAB_DAY, approve, asOrg, blockersOf, lineFull, postedDay, s7World, setDestination, stageGrab, type S7World } from './_fixtures/t511-s7a-world';
import { lineOn, mkLoan } from './_fixtures/t511-s5-world';
import { mkSubmitter, submitThenVerify } from './_fixtures/sales-day-flow';

const sql = postgres(url, { max: 10 });
beforeEach(() => setStorageDriver(inMemoryDriver()));
afterAll(async () => {
  setStorageDriver(null);
  await closeDb();
  await sql.end({ timeout: 5 });
});

const REASON = 'Grab took 383.63 of the loan from Malvar';
const SHARE = '383.63';

async function dockWorld(hint: string) {
  const w = await s7World(sql, hint);
  const loanId = await mkLoan(sql, w, { storeId: w.storeA, name: 'Grab Quick Cash', startDate: '2026-10-01', principal: '150000.00', repayment: '1771.88', termPeriods: 90 });
  await setDestination(sql, w, w.grabA);
  await postedDay(w, w.grabA, GRAB_DAY, '11000.00');
  await stageGrab(w, { orderValue: '11000.00', commission: '2200.00', platformFee: '100.00', loan: '1388.25', net: '7311.75' }, w.managerA);
  const line = await lineOn(sql, w.orgId, w.grabA, GRAB_DAY);
  return { w, loanId, lineId: line.id };
}
type Dw = Awaited<ReturnType<typeof dockWorld>>;

/** Malvar's own verified sales day for Grab (Dr 1220 / Cr 4150), so its file can be approved once the statement is out of the way. */
async function malvarDay(d: Dw, amount: string): Promise<void> {
  const submitter = await mkSubmitter(sql, d.w.orgId, [d.w.storeB], 'Submitter B');
  const day = await asOrg(d.w.orgId, (tx) =>
    D.createSalesDay(tx, submitter, { storeId: d.w.storeB, businessDate: GRAB_DAY, totalSales: amount, unliSales: '0.00', alaCarteSales: amount, cashCollected: '0.00', channels: [{ channelId: d.w.grabB, amount }] }),
  );
  await asOrg(d.w.orgId, (tx) => submitThenVerify(tx, d.w.admin, day.id, submitter));
  await setDestination(sql, d.w, d.w.grabB);
}

const record = (d: Dw, who: Actor, over: Record<string, unknown> = {}) =>
  asOrg(d.w.orgId, (tx) => D.recordLoanDockStatement(tx, who, { loanId: d.loanId, payingStoreId: d.w.storeB, date: GRAB_DAY, reason: REASON, ...over } as never));
const reverse = (d: Dw, who: Actor, id: string, reason = 'Malvar loaded its own file instead') => asOrg(d.w.orgId, (tx) => D.reverseLoanDockStatement(tx, who, { id, reason }));
const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    const r = e as { userMessage?: string; message?: string };
    return r.userMessage ?? r.message ?? String(e);
  }
  throw new Error('expected a refusal');
};
const entryLines = (entryId: string) => sql<{ code: string; store_id: string; debit: string; credit: string; party_type: string | null; party_id: string | null }[]>`
  select a.code, jl.store_id::text as store_id, jl.debit::text as debit, jl.credit::text as credit, jl.party_type, jl.party_id
    from journal_lines jl join accounts a on a.id = jl.account_id where jl.entry_id = ${entryId} order by jl.line_no`;
const stored = async (orgId: string) => sql<{ id: string; amount: string; reversal_entry_id: string | null; journal_entry_id: string }[]>`
  select id::text as id, amount::text as amount, reversal_entry_id::text as reversal_entry_id, journal_entry_id::text as journal_entry_id from settlement_loan_statements where org_id = ${orgId} order by created_at`;
const sumOn = async (orgId: string, code: string, storeId?: string): Promise<bigint> => {
  const [r] = await sql<{ d: string }[]>`
    select (coalesce(sum(jl.debit - jl.credit), 0) * 100)::bigint::text as d from journal_lines jl join journal_entries je on je.id = jl.entry_id join accounts a on a.id = jl.account_id
     where je.org_id = ${orgId} and je.status <> 'draft' and a.code = ${code} and (${storeId ?? null}::uuid is null or jl.store_id = ${storeId ?? null})`;
  return BigInt(r!.d);
};
const loanPaid = async (d: Dw): Promise<bigint> => {
  const p = await asOrg(d.w.orgId, (tx) => loansRepo.positionOf(tx, d.w.orgId, d.loanId));
  return BigInt(Math.round((Number(p.principalPaid) + Number(p.interestPaid)) * 100));
};
const loanCheck = (d: Dw) => asOrg(d.w.orgId, (tx) => loanCheckForDay(tx, d.w.admin, GRAB_DAY));
const auditOf = (orgId: string, action: string) => sql<{ entity_id: string; before: Record<string, unknown> | null; after: Record<string, unknown> }[]>`
  select entity_id::text as entity_id, before, after from audit_log where org_id = ${orgId} and action = ${action} order by occurred_at`;

describe('T-705 (1) the loan check counts the statement and Lipa approves [kills: statement ignored by the check; amount typed instead of computed]', () => {
  it('before: the check is a mismatch with the real sentence; after: ok, the amount is expected - files even when the caller types another', async () => {
    const d = await dockWorld('t705-ok');
    const before = await loanCheck(d);
    expect(before.result.status).toBe('mismatch');
    expect(before.result.sentence).toContain("The files take 1,388.25 but the loans expect 1,771.88");
    const legsBefore = loanLegsForLine({ storeId: d.w.storeA, loanDeduction: '1388.25' }, before.result);

    // the caller tries to type an amount: it is not a field of the action, and it is never read
    const r = await record(d, d.w.admin, { amount: '1.00' });
    expect(r.amount).toBe(SHARE);
    expect((await stored(d.w.orgId)).map((s) => s.amount)).toEqual([SHARE]);

    const after = await loanCheck(d);
    expect(after.result.status).toBe('ok');
    expect(after.result.total).toBe('1771.88');
    // Lipa's legs come only from Lipa's own rows: unchanged by the statement
    expect(loanLegsForLine({ storeId: d.w.storeA, loanDeduction: '1388.25' }, after.result)).toEqual(legsBefore);
    expect(legsBefore.legs).toEqual([{ loanId: d.loanId, amount: '1388.25', ownerStoreId: d.w.storeA }]);

    // Lipa's day approves and books
    const booked = await approve(d.w, d.w.admin, d.lineId);
    expect(booked.settlementId).toBeTruthy();
    expect((await lineFull(sql, d.lineId)).review_state).toBe('booked');
    const [s] = await sql<{ journal_entry_id: string; loan_deduction: string }[]>`select journal_entry_id::text, loan_deduction::text from channel_settlements where id = ${booked.settlementId}`;
    expect(s!.loan_deduction).toBe('1388.25');
    const lines = await entryLines(s!.journal_entry_id);
    // the settlement entry is Lipa's alone: loan debits sum to Lipa's 1,388.25 and nothing names Malvar or posts a cross-store pair
    const loanDebit = lines.filter((l) => l.code === '2400' || l.code === '7200').reduce((t, l) => t + BigInt(l.debit.replace('.', '')), 0n);
    expect(loanDebit).toBe(138825n);
    expect(lines.filter((l) => ['1250', '2150'].includes(l.code))).toEqual([]);
    expect(lines.every((l) => l.store_id === d.w.storeA)).toBe(true);
  });
});

describe('T-705 (2)(3) the statement entry: balanced per store, 1250 = 2150, exact split [kills: Lipa side posted alone; split by recordLoanPayment method; interest dropped]', () => {
  it('posts Dr 2400/7200 + Cr 2150 at Lipa and Dr 1250 + Cr 1220 at Malvar; the findings stay silent; Lipa leg + statement = one 1,771.88 payment', async () => {
    const d = await dockWorld('t705-entry');
    const r = await record(d, d.w.admin);
    const lines = await entryLines(r.entryId);
    const byCode = (code: string) => lines.filter((l) => l.code === code);
    const loanGrabB = (await sql<{ id: string }[]>`select id::text as id from sales_channels where id = ${d.w.grabB}`)[0]!.id;
    const codes = Object.fromEntries((await sql<{ id: string; code: string }[]>`select id::text as id, code from stores where org_id = ${d.w.orgId}`).map((s) => [s.id, s.code]));

    expect(byCode('1220')).toHaveLength(1);
    expect(byCode('1220')[0]).toMatchObject({ store_id: d.w.storeB, credit: SHARE, debit: '0.00', party_type: 'channel', party_id: loanGrabB });
    expect(byCode('1250')[0]).toMatchObject({ store_id: d.w.storeB, debit: SHARE, party_type: 'store', party_id: codes[d.w.storeA] });
    expect(byCode('2150')[0]).toMatchObject({ store_id: d.w.storeA, credit: SHARE, party_type: 'store', party_id: codes[d.w.storeB] });
    // principal / interest by the schedule's split, both carrying the loan as party
    const split = splitSettlementLeg(loanSchedule({ principalAmount: '150000.00', repaymentAmount: '1771.88', termPeriods: 90 }), 38363n, 0n, 0n);
    expect(split.interest).toBeGreaterThan(0n);
    expect(byCode('2400')[0]).toMatchObject({ store_id: d.w.storeA, party_type: 'loan', party_id: d.loanId });
    expect(BigInt(byCode('2400')[0]!.debit.replace('.', ''))).toBe(split.principal);
    expect(BigInt(byCode('7200')[0]!.debit.replace('.', ''))).toBe(split.interest);

    // balanced per store
    for (const store of [d.w.storeA, d.w.storeB]) {
      const net = lines.filter((l) => l.store_id === store).reduce((t, l) => t + BigInt(l.debit.replace('.', '')) - BigInt(l.credit.replace('.', '')), 0n);
      expect(net, `store ${store === d.w.storeA ? 'Lipa' : 'Malvar'} balances on its own`).toBe(0n);
    }
    // org: 1250 = 2150 and both findings stay silent
    expect(await sumOn(d.w.orgId, '1250')).toBe(38363n);
    expect(-(await sumOn(d.w.orgId, '2150'))).toBe(38363n);
    const found = await asOrg(d.w.orgId, async (tx) => [...(await findingsRepo.reciprocalDrift(tx, d.w.orgId)), ...(await findingsRepo.interStorePairOutOfStep(tx, d.w.orgId)), ...(await findingsRepo.interStoreLineUnmatched(tx, d.w.orgId))]);
    expect(found).toEqual([]);
    // the paid position counts the statement
    expect(await loanPaid(d)).toBe(38363n);

    // Lipa books its leg: statement + leg are exactly one 1,771.88 payment, to the centavo
    await approve(d.w, d.w.admin, d.lineId);
    const whole = splitSettlementLeg(loanSchedule({ principalAmount: '150000.00', repaymentAmount: '1771.88', termPeriods: 90 }), 177188n, 0n, 0n);
    const p = await asOrg(d.w.orgId, (tx) => loansRepo.positionOf(tx, d.w.orgId, d.loanId));
    expect(BigInt(p.principalPaid.replace('.', ''))).toBe(whole.principal);
    expect(BigInt(p.interestPaid.replace('.', ''))).toBe(whole.interest);
    expect(await loanPaid(d)).toBe(177188n);
    // the statement row and its audit
    const [row] = await stored(d.w.orgId);
    expect(row).toMatchObject({ amount: SHARE, reversal_entry_id: null, journal_entry_id: r.entryId });
    const [a] = await auditOf(d.w.orgId, 'settlement_loan.dock_statement_recorded');
    expect(a).toMatchObject({ entity_id: r.statementId });
    expect(a!.after).toMatchObject({ loanId: d.loanId, payingStoreId: d.w.storeB, date: GRAB_DAY, amount: SHARE });
  });
});

describe('T-705 (4) every refusal fires, and nothing is written [kills: gate skipped; (a)-(d) dropped; reason rule dropped]', () => {
  it('a manager and a staff member are refused in the capability\'s own words', async () => {
    const d = await dockWorld('t705-who');
    for (const who of [d.w.managerA, d.w.managerB, d.w.staff]) {
      expect(await refusal(record(d, who))).toMatch(/only an administrator/i);
      expect(await refusal(reverse(d, who, '00000000-0000-4000-8000-000000000000'))).toMatch(/only an administrator/i);
    }
    expect(await stored(d.w.orgId)).toEqual([]);
  });

  it('a short or empty reason is refused', async () => {
    const d = await dockWorld('t705-reason');
    expect(await refusal(record(d, d.w.admin, { reason: 'short' }))).toMatch(/at least 8 characters/);
    expect(await refusal(record(d, d.w.admin, { reason: '   ' }))).toMatch(/at least 8 characters/);
    expect(await stored(d.w.orgId)).toEqual([]);
  });

  it('(b) the loan\'s own store cannot be the paying store', async () => {
    const d = await dockWorld('t705-b');
    expect(await refusal(record(d, d.w.admin, { payingStoreId: d.w.storeA }))).toMatch(/loan's own store cannot be the store it was taken from/);
    expect(await stored(d.w.orgId)).toEqual([]);
  });

  it('(c) a store whose file for the day is loaded is refused with the file\'s own sentence', async () => {
    const d = await dockWorld('t705-c');
    await stageGrab(d.w, { orderValue: '5000.00', commission: '1000.00', loan: '383.63', net: '3616.37', store: 'malvar' }, d.w.managerB);
    expect(await refusal(record(d, d.w.admin))).toBe("Malvar's payout file for this day is loaded. Use it instead.");
    expect(await stored(d.w.orgId)).toEqual([]);
  });

  it('(d) a second statement for the same loan, store and day is refused, the first stands', async () => {
    const d = await dockWorld('t705-d');
    await record(d, d.w.admin);
    expect(await refusal(record(d, d.w.admin))).toMatch(/already recorded/);
    expect(await stored(d.w.orgId)).toHaveLength(1);
  });

  it('(a) a day that is not short has nothing to record, and an invented amount is never accepted', async () => {
    const d = await dockWorld('t705-a');
    // another store cannot take what is already covered
    await record(d, d.w.admin);
    expect(await refusal(record(d, d.w.admin, { payingStoreId: d.w.storeC }))).toMatch(/not short/);
    expect(await stored(d.w.orgId)).toHaveLength(1);
    // a stale confirm figure is refused instead of recording another amount
    const e = await dockWorld('t705-stale');
    expect(await refusal(record(e, e.w.admin, { confirmedAmount: '400.00' }))).toMatch(/now ₱383\.63, not ₱400\.00/);
    expect(await stored(e.w.orgId)).toEqual([]);
  });

  it('the loan\'s own store must have its Grab file for the day first [kills: own-file check dropped]', async () => {
    const w = await s7World(sql, 't705-ownfile');
    const loanId = await mkLoan(sql, w, { storeId: w.storeA, name: 'Grab Quick Cash', startDate: '2026-10-01', principal: '150000.00', repayment: '1771.88', termPeriods: 90 });
    await setDestination(sql, w, w.grabA);
    const d = { w, loanId, lineId: '' } as Dw;
    expect(await refusal(record(d, w.admin))).toBe("Load Lipa's Grab file for 15 Oct 2026 first.");
    expect(await stored(w.orgId)).toEqual([]);
  });

  it('a confirm figure that is not a number is a refusal, not a crash [kills: bare money() parse]', async () => {
    const d = await dockWorld('t705-junk');
    expect(await refusal(record(d, d.w.admin, { confirmedAmount: 'abc' }))).toMatch(/not a valid figure/);
    expect(await stored(d.w.orgId)).toEqual([]);
  });

  it('a store with no Grab channel cannot be recorded against (STOP: the 1220 party needs Malvar\'s channel)', async () => {
    const d = await dockWorld('t705-nochan');
    await sql`update sales_channels set is_active = false where id = ${d.w.grabB}`;
    expect(await refusal(record(d, d.w.admin))).toMatch(/has no Grab channel set up yet/);
    expect(await stored(d.w.orgId)).toEqual([]);
  });
});

describe('T-705 (5) the panel the day screen reads', () => {
  it('offers the shortfall to an admin with the stores that have no file, and shows the recorded row afterwards; a manager sees nothing', async () => {
    const d = await dockWorld('t705-panel');
    const panel = await asOrg(d.w.orgId, (tx) => D.loanDockPanel(tx, d.w.admin, GRAB_DAY));
    expect(panel.offers).toHaveLength(1);
    expect(panel.offers[0]).toMatchObject({ loanId: d.loanId, amount: SHARE });
    expect(panel.offers[0]!.stores.map((s) => s.storeId).sort()).toEqual([d.w.storeB, d.w.storeC].sort());
    const manager = await asOrg(d.w.orgId, (tx) => D.loanDockPanel(tx, d.w.managerA, GRAB_DAY));
    expect(manager).toEqual({ offers: [], recorded: [] });
    await record(d, d.w.admin);
    const after = await asOrg(d.w.orgId, (tx) => D.loanDockPanel(tx, d.w.admin, GRAB_DAY));
    expect(after.offers).toEqual([]);
    expect(after.recorded).toHaveLength(1);
    expect(after.recorded[0]).toMatchObject({ payingStoreName: 'Malvar', amount: SHARE, reason: REASON });
  });
});

describe('T-705 (6) no double booking: Malvar\'s own file arrives later [kills: conflict blocker dropped; Malvar leg posts beside the statement]', () => {
  it('shows the blocker, refuses to approve either day, and Lipa\'s loan falls only once; after the reversal both approve and the total is one payment', async () => {
    const d = await dockWorld('t705-r6');
    const r = await record(d, d.w.admin);
    const afterStatement = await loanPaid(d);
    expect(afterStatement).toBe(38363n);

    await malvarDay(d, '5000.00');
    await stageGrab(d.w, { orderValue: '5000.00', commission: '1000.00', loan: '383.63', net: '3616.37', store: 'malvar' }, d.w.managerB);
    const malvarLine = await lineOn(sql, d.w.orgId, d.w.grabB, GRAB_DAY);
    const blocker = 'This loan was already recorded';
    const sentence = '₱383.63 of this loan was already recorded by an admin statement on 15 Oct 2026. Reverse that statement before approving this file.';
    const shown = (await blockersOf(d.w, d.w.admin, malvarLine.id)).blockers.find((b) => b.code === 'loan_check');
    expect(shown?.sentence, blocker).toBe(sentence);
    expect((await blockersOf(d.w, d.w.admin, d.lineId)).blockers.find((b) => b.code === 'loan_check')?.sentence).toBe(sentence);
    expect(await refusal(approve(d.w, d.w.admin, malvarLine.id))).toBe(sentence);
    expect(await refusal(approve(d.w, d.w.admin, d.lineId))).toBe(sentence);
    expect(await loanPaid(d), 'nothing was posted: the loan fell only by the statement').toBe(afterStatement);
    expect((await entryCountOf(d.w.orgId, 'channel_settlement'))).toBe(0);

    await reverse(d, d.w.admin, r.statementId);
    expect(await loanPaid(d), 'the reversal gives the statement back').toBe(0n);
    await approve(d.w, d.w.admin, d.lineId);
    await approve(d.w, d.w.admin, malvarLine.id);
    expect(await loanPaid(d), 'two files, one payment of 1,771.88: Lipa\'s 2400 fell once for each share').toBe(177188n);
    // Malvar's own file posts the cross-store leg now that the statement is gone: 1250 = 2150 still
    expect(await sumOn(d.w.orgId, '1250')).toBe(38363n);
    expect(-(await sumOn(d.w.orgId, '2150'))).toBe(38363n);
  });
});
const entryCountOf = async (orgId: string, sourceType: string): Promise<number> =>
  (await sql<{ n: number }[]>`select count(*)::int as n from journal_entries where org_id = ${orgId} and source_type = ${sourceType}`)[0]!.n;

describe('T-705 (7) reversal [kills: reversal not stamped; refusal on a booked day dropped; position not restored]', () => {
  it('restores the loan position and the 1250/2150 balances to zero, stamps the row, audits it, and the check goes back to mismatch', async () => {
    const d = await dockWorld('t705-rev');
    const r = await record(d, d.w.admin);
    const rv = await reverse(d, d.w.admin, r.statementId);
    expect(await loanPaid(d)).toBe(0n);
    expect(await sumOn(d.w.orgId, '1250')).toBe(0n);
    expect(await sumOn(d.w.orgId, '2150')).toBe(0n);
    expect(await sumOn(d.w.orgId, '1220', d.w.storeB)).toBe(0n);
    const [row] = await stored(d.w.orgId);
    expect(row!.reversal_entry_id).toBe(rv.reversalEntryId);
    expect((await loanCheck(d)).result.status).toBe('mismatch');
    const [a] = await auditOf(d.w.orgId, 'settlement_loan.dock_statement_reversed');
    expect(a).toMatchObject({ entity_id: r.statementId });
    expect(a!.after).toMatchObject({ reversalEntryId: rv.reversalEntryId });
    // a second reversal is refused, and a new statement may then be recorded (the key is free again)
    expect(await refusal(reverse(d, d.w.admin, r.statementId))).toMatch(/already reversed/);
    const again = await record(d, d.w.admin);
    expect(again.amount).toBe(SHARE);
  });

  it('is refused while Lipa\'s day is booked on it; voiding the day first lets it through', async () => {
    const d = await dockWorld('t705-booked');
    const r = await record(d, d.w.admin);
    const booked = await approve(d.w, d.w.admin, d.lineId);
    const said = await refusal(reverse(d, d.w.admin, r.statementId));
    expect(said).toBe("Lipa's day is already booked on this statement. Reverse the day first.");
    expect(await loanPaid(d)).toBe(177188n);
    expect((await stored(d.w.orgId))[0]!.reversal_entry_id).toBeNull();
    // booked days CAN be reversed: the settlement is voided and the day goes back to pending
    await asOrg(d.w.orgId, (tx) => D.voidChannelSettlement(tx, d.w.admin, { settlementId: booked.settlementId, reason: 'Booked on the wrong statement' }));
    expect((await lineFull(sql, d.lineId)).review_state).toBe('pending');
    await reverse(d, d.w.admin, r.statementId);
    expect(await loanPaid(d)).toBe(0n);
  });

  it('is refused when a THIRD store has the booked Grab day with a deduction on that date (the check is company-wide) [kills: reversal check filtered to the loan store]', async () => {
    const d = await dockWorld('t705-third');
    const r = await record(d, d.w.admin);
    await approve(d.w, d.w.admin, d.lineId);
    // the booked day belongs to Banay-banay, not to the loan's store: the old store-filtered check would have let the reversal through
    await sql`update settlement_day_lines set store_id = ${d.w.storeC}, channel_id = ${d.w.grabC} where id = ${d.lineId}`;
    expect(await refusal(reverse(d, d.w.admin, r.statementId))).toBe("Banay-banay's day is already booked on this statement. Reverse the day first.");
    expect((await stored(d.w.orgId))[0]!.reversal_entry_id).toBeNull();
  });
});

describe('T-705 (8) a person scoped to Malvar only cannot record on Lipa\'s loan [kills: gate at the paying store instead of the loan\'s store]', () => {
  it('an administrator whose scope is Malvar alone is refused, and another organisation cannot read the statements', async () => {
    const d = await dockWorld('t705-rls');
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${d.w.orgId}, 'Admin Malvar') returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${d.w.orgId}, 'admin')`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${d.w.storeB})`;
    const malvarOnly: Actor = { personId: p!.id, orgId: d.w.orgId };
    expect(await refusal(record(d, malvarOnly))).toMatch(/only an administrator/i);
    expect(await stored(d.w.orgId)).toEqual([]);

    await record(d, d.w.admin);
    const other = await dockWorld('t705-rls-other');
    const seen = await asOrg(other.w.orgId, (tx) => settlementLoanStatementsRepo.liveThrough(tx, other.w.orgId, '2026-12-31'));
    expect(seen).toEqual([]);
    const crossRead = await asOrg(other.w.orgId, (tx) => settlementLoanStatementsRepo.liveThrough(tx, d.w.orgId, '2026-12-31'));
    expect(crossRead, 'RLS: the other org sees none of this org\'s statements even when it asks for them').toEqual([]);
  });
});

export type { S7World };
