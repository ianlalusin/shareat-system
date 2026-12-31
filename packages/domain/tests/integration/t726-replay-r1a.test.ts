/**
 * T-726 R1a (BUILDER) - the sales_day kind completed (four classes, note, v1_checks) and the remittance kind, against real Postgres (TEST_DATABASE_URL, migration 0329).
 * docs/tasks/726-replay-r1a-sales-day-complete.md. The v1 reader is injected: nothing here touches Firestore.
 *
 * Every leg names the mutant it kills:
 *  A1 checked + kept ..... mutant: a CHECKED field refuses the day, v1_checks not saved, the note not written / wrong order, or an amber cell goes red
 *  A2 gaps ............... mutant: a zero GAP refuses, a non-zero GAP lands, the gap amounts not kept for the Gaps list
 *  B  the note edit ...... mutant: editSalesDay writes the note without the gate, without the audit, past 1000 characters, or on a verified day
 *  C  remittance lands ... mutant: remittance made outside createRemittance, no allocation, the sales day not required, an unmapped account accepted, the unverified-day sentence lost
 *  C2 variance ........... mutant: variance not compared with v1, charged without a live v1 charge, an unmapped person accepted, the refused record leaving a remittance behind
 *  D  wipe + re-run ...... mutant: a wipe reverses a remittance a person made, the link kept after a wipe, a re-run making a second remittance
 */
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

import { closeDb, withOrgPrincipal } from '@shareat/db';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { seedTestTenders, stubFetchers } from './_fixtures/pos-day';
import { RefusalError } from '../../src/shared/refusal';
import { editSalesDay } from '../../src/sales-days/edit';
import { livePorts, loadGaps, loadMatch, replayRun, wipeReplay, REPLAY_ACTOR_NAME, type V1Doc } from '../../src/replay';
import { uniqueStamp36 } from '../../../../tests/helpers/unique-id';

const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (h: string) => `${h}-${uniqueStamp36()}${++seq}`;

async function world() {
  const code = uid('t726');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  await seedChartOfAccounts(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-12-01', '2026-12-31', 'open')`;
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid('S')}, 'Lipa', '2020-01-01') returning id`;
  const storeId = s!.id;
  const person = async (name: string, role: string | null) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    if (role) await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    if (role) await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${storeId}, 'manual')`;
    return p!.id;
  };
  const adminId = await person('Alice Admin', 'admin');
  const managerId = await person('Manny Manager', 'manager');
  const staffId = await person('Sam Staff', null);
  const [ch] = await sql<{ id: string }[]>`insert into sales_channels (org_id, store_id, name, is_remitted_daily) values (${orgId}, ${storeId}, 'Walk-in', true) returning id`;
  await sql`update pos_v1_store_links set v1_erp_store_id = null where v1_erp_store_id = 'V1LIPA'`;
  await sql`
    insert into pos_v1_store_links (org_id, store_id, pos_store_id, pos_store_name, sales_channel_id, pos_tax_type, v1_erp_store_id, created_by)
    values (${orgId}, ${storeId}, ${uid('pos')}, 'POS store', ${ch!.id}, 'vat_inclusive', 'V1LIPA', ${adminId})`;
  const [gcash] = await sql<{ id: string }[]>`
    insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian) values (${orgId}, ${storeId}, 'GCash - Lipa', 'ewallet', '1140', 'cashier') returning id`;
  await seedTestTenders(sql, { orgId, storeId, walletAccountId: gcash!.id });
  const [safe] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = 'office' and is_foundation`;
  return { orgId, storeId, adminId, managerId, staffId, safeId: safe!.id };
}
type World = Awaited<ReturnType<typeof world>>;

const doc = (date: string, data: Record<string, unknown>): V1Doc => ({ path: `stores/V1LIPA/salesDays/${date}`, data });
/** T-777 WO-30: a handover is a v1 transfer out of the drawer. */
const handover = (date: string, amount: number, to = 'SAFE1'): V1Doc => ({
  path: `stores/V1LIPA/transfers/h-${date}`,
  data: { businessDate: date, sourceAccountId: 'cash__cashier', targetAccountId: to, amount, status: 'posted', createdAtMs: Date.UTC(2026, 11, 6, 4, 0, 0) },
});
const lister = (docs: V1Doc[]) => ({
  list: async (_p: string, from: string, to: string) => docs.filter((d) => d.path.includes('/salesDays/') && d.path.slice(-10) >= from && d.path.slice(-10) <= to),
  sampleFieldType: async () => 'string' as const,
  listByField: async (_p: string, field: string, from: string, to: string) => docs.filter((d) => d.path.includes('/transfers/') && String(d.data[field]) >= from && String(d.data[field]) <= to),
});
const ctx = { fetchers: { ...stubFetchers().fetchers, v1Erp: null } };
const input = (w: World, kinds: string[], over: Partial<{ from: string; to: string }> = {}) => ({ orgId: w.orgId, operatorId: w.adminId, kinds, from: over.from ?? '2026-12-01', to: over.to ?? '2026-12-31' });
const portsOf = (docs: V1Doc[]) => livePorts({ lister: lister(docs), lastDay: async () => null, ctx });
const admin = (w: World) => ({ orgId: w.orgId, personId: w.adminId });
const matchOf = (w: World) => withOrgPrincipal(w.orgId, (tx) => loadMatch(tx, admin(w), { from: '2026-12-01', to: '2026-12-31' }));
const linkOf = async (w: World, kind: string, date: string) =>
  (await sql<{ state: string; reason: string | null; v2_id: string | null; v1_checks: Record<string, unknown> | null }[]>`
    select state, reason, v2_id, v1_checks from v1_replay_links where org_id = ${w.orgId} and kind = ${kind} and v1_path = ${`stores/V1LIPA/salesDays/${date}`}`)[0];
const dayId = async (w: World, date: string) => (await sql<{ id: string }[]>`select id from sales_days where org_id = ${w.orgId} and business_date = ${date} and status <> 'voided'`)[0]!.id;

/** Cash into the cashier till on a date, as a posted sale entry (what a verified day leaves), so the date owes `amount`. */
async function tillMovement(w: World, date: string, amount: string) {
  const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${w.orgId} limit 1`;
  await sql.begin(async (tx) => {
    const [e] = await tx<{ id: string }[]>`
      insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status) values (${w.orgId}, ${date}, ${period!.id}, 'sale', ${uid('src')}, 'draft') returning id`;
    const [cash] = await tx<{ id: string }[]>`select id from accounts where org_id = ${w.orgId} and code = '1110'`;
    const [rev] = await tx<{ id: string }[]>`select id from accounts where org_id = ${w.orgId} and code = '4100'`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 1, ${cash!.id}, ${w.storeId}, ${amount}, '0')`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 2, ${rev!.id}, ${w.storeId}, '0', ${amount})`;
    await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
  });
}
const adminOf = async (id: string) => (await sql<{ p: string }[]>`select p.id as p from persons p join sales_days d on d.org_id = p.org_id where d.id = ${id} and p.display_name = 'Alice Admin'`)[0]!.p;
const verify = async (id: string) => {
  await sql`update sales_days set status = 'submitted', submitted_by = ${await adminOf(id)}, submitted_at = now() where id = ${id}`;
  await sql`update sales_days set status = 'verified' where id = ${id}`;
};
const linkAccount = (w: World, v1Id: string, v2Id: string) =>
  sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${w.orgId}, 'money_account', '', ${v1Id}, ${v2Id}, ${w.adminId})`;
const linkPerson = (w: World, v1Id: string, v2Id: string) =>
  sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${w.orgId}, 'person', ${'V1LIPA'}, ${v1Id}, ${v2Id}, ${w.adminId})`;

describe('T-726 A1 the sales day lands with CHECKED and KEPT fields', () => {
  it('lands (never refuses for a checked field), saves v1_checks, writes the note in order, keeps provenance in the audit row, and the cell is amber', async () => {
    const w = await world();
    const flaggedAt = Date.UTC(2026, 11, 5, 4, 0, 0);
    const d = doc('2026-12-05', {
      status: 'remitted', totalSales: 1100, reportNotes: 'Short staffed', notes: 'Check till', flaggedAt, flaggedByUid: 'u9', flagReason: 'Cash looks off',
      actualRemittanceCash: 900, remittanceRefNo: 'R-77', less: { cashierExpense: 50 }, plus: { openingBudget: 500, arPaymentsCashier: 10 }, vatableSales: 900, hasAdjustments: true, adjustmentCount: 1, verifiedByUid: 'u2',
    });
    const r = await replayRun(input(w, ['sales_day']), portsOf([d]));
    expect(r.counts).toMatchObject({ landed: 1, refused: 0, errors: 0 });
    const link = await linkOf(w, 'sales_day', '2026-12-05');
    expect(link!.state).toBe('landed');
    expect(link!.v1_checks).toEqual({ actualRemittanceCash: 900, remittanceRefNo: 'R-77', 'less.cashierExpense': 50, 'plus.arPaymentsCashier': 10 });
    const [day] = await sql<{ note: string }[]>`select note from sales_days where id = ${link!.v2_id}`;
    expect(day!.note).toBe('Short staffed\n\nCheck till\n\nFlagged in v1: Cash looks off (u9, 2026-12-05)');
    const [audit] = await sql<{ after: { v1Kept: Record<string, unknown>; v1CheckedBy: Record<string, string> } }[]>`select after from audit_log where org_id = ${w.orgId} and action = 'replay.sales_day_landed'`;
    expect(audit!.after.v1Kept).toMatchObject({ status: 'remitted', verifiedByUid: 'u2', hasAdjustments: true, vatableSales: 900, 'plus.openingBudget': 500 });
    expect(audit!.after.v1CheckedBy['actualRemittanceCash']).toBe('remittance');
    const m = await matchOf(w);
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ kind: 'sales_day', state: 'amber', refused: 0 });
    expect(m[0]!.waiting).toEqual(['expense', 'ar_collection', 'remittance'].sort());
  });

  it('the note is clipped at 1000 characters with an ellipsis and still satisfies the column limit', async () => {
    const w = await world();
    await replayRun(input(w, ['sales_day']), portsOf([doc('2026-12-05', { status: 'open', totalSales: 1100, reportNotes: 'x'.repeat(1500) })]));
    const link = await linkOf(w, 'sales_day', '2026-12-05');
    const [day] = await sql<{ n: number; tail: string }[]>`select char_length(note) as n, right(note, 1) as tail from sales_days where id = ${link!.v2_id}`;
    expect(day).toEqual({ n: 1000, tail: '…' });
  });

  it('a v1 day with no notes or flag gets no note', async () => {
    const w = await world();
    await replayRun(input(w, ['sales_day']), portsOf([doc('2026-12-05', { status: 'open', totalSales: 1100 })]));
    const [day] = await sql<{ note: string | null }[]>`select note from sales_days where id = ${(await linkOf(w, 'sales_day', '2026-12-05'))!.v2_id}`;
    expect(day!.note).toBeNull();
  });

  it('an OWN mismatch refuses: a v1 online remittance for an account v2 has no tender for, and an unlinked account', async () => {
    const w = await world();
    const unlinked = await replayRun(input(w, ['sales_day']), portsOf([doc('2026-12-05', { status: 'open', totalSales: 1100, actualOnlineBreakdown: { ACC1: 300 } })]));
    expect(unlinked.counts.refused).toBe(1);
    expect((await linkOf(w, 'sales_day', '2026-12-05'))!.reason).toContain('no v2 money account is linked to v1 account ACC1');
    const [gcash] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${w.storeId} and name = 'GCash - Lipa'`;
    await linkAccount(w, 'ACC1', gcash!.id);
    const mismatch = await replayRun(input(w, ['sales_day']), portsOf([doc('2026-12-05', { status: 'open', totalSales: 1100, actualOnlineBreakdown: { ACC1: 12345.67 } })]));
    expect(mismatch.counts.refused).toBe(1);
    expect((await linkOf(w, 'sales_day', '2026-12-05'))!.reason).toContain('online amount differs for v1 account ACC1');
    expect(await sql`select 1 from sales_days where org_id = ${w.orgId} and status <> 'voided'`).toHaveLength(0);
  });

  it('branch sales with no v2 branch-sales channel on the day is refused', async () => {
    const w = await world();
    await replayRun(input(w, ['sales_day']), portsOf([doc('2026-12-05', { status: 'open', totalSales: 1100, 'salesChannelBreakdown.branch_sales': 250 })]));
    expect((await linkOf(w, 'sales_day', '2026-12-05'))!.reason).toContain('no branch-sales channel');
  });
});

describe('T-726 A2 gaps', () => {
  it('a non-zero GAP refuses with the amount and is listed on the Gaps tab; zero or absent GAPs land', async () => {
    const w = await world();
    const docs = [
      doc('2026-12-05', { status: 'open', totalSales: 1100, otherPayments: 20, plus: { otherCollections: 150.5 } }),
      doc('2026-12-06', { status: 'open', totalSales: 1100, otherPayments: 0, plus: { otherCollections: 0 } }),
    ];
    const r = await replayRun(input(w, ['sales_day']), portsOf(docs));
    expect(r.counts).toMatchObject({ landed: 1, refused: 1, errors: 0 });
    const refused = await linkOf(w, 'sales_day', '2026-12-05');
    expect(refused).toMatchObject({ state: 'refused', reason: 'no v2 home for otherPayments (₱20.00); plus.otherCollections (₱150.50)' });
    expect(refused!.v1_checks).toEqual({ 'gap.otherPayments': '20.00', 'gap.plus.otherCollections': '150.50' });
    expect((await linkOf(w, 'sales_day', '2026-12-06'))!.state).toBe('landed');
    const gaps = await withOrgPrincipal(w.orgId, (tx) => loadGaps(tx, admin(w), { from: '2026-12-01', to: '2026-12-31' }));
    expect(gaps.map((g) => [g.field, g.businessDate, g.amount, g.storeName])).toEqual([
      ['otherPayments', '2026-12-05', '20.00', 'Lipa'],
      ['plus.otherCollections', '2026-12-05', '150.50', 'Lipa'],
    ]);
  });

  it('a manager cannot read the Gaps list', async () => {
    const w = await world();
    await expect(withOrgPrincipal(w.orgId, (tx) => loadGaps(tx, { orgId: w.orgId, personId: w.managerId }, { from: '2026-12-01', to: '2026-12-31' }))).rejects.toThrow();
  });
});

describe('T-726 B the day note is edited through editSalesDay', () => {
  async function landed(w: World) {
    await replayRun(input(w, ['sales_day']), portsOf([doc('2026-12-05', { status: 'open', totalSales: 1100, reportNotes: 'first' })]));
    return dayId(w, '2026-12-05');
  }
  const edit = (w: World, personId: string, id: string, note: string) => withOrgPrincipal(w.orgId, (tx) => editSalesDay(tx, { orgId: w.orgId, personId }, { salesDayId: id, note }));

  it('the gate holds the capability, the edit is audited with before and after, blank clears, 1000 is allowed and 1001 is refused', async () => {
    const w = await world();
    const id = await landed(w);
    await expect(edit(w, w.staffId, id, 'nope')).rejects.toThrow();
    await edit(w, w.managerId, id, '  new note  ');
    const [d] = await sql<{ note: string | null }[]>`select note from sales_days where id = ${id}`;
    expect(d!.note).toBe('new note');
    const audits = await sql<{ before: { note: string }; after: { note: string } }[]>`select before, after from audit_log where org_id = ${w.orgId} and action = 'edit_sales_day' and entity_id = ${id}`;
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ before: { note: 'first' }, after: { note: 'new note' } });
    await edit(w, w.managerId, id, 'new note');
    expect(await sql`select 1 from audit_log where org_id = ${w.orgId} and action = 'edit_sales_day'`).toHaveLength(1);
    await edit(w, w.managerId, id, 'z'.repeat(1000));
    await expect(edit(w, w.managerId, id, 'z'.repeat(1001))).rejects.toBeInstanceOf(RefusalError);
    await edit(w, w.managerId, id, '   ');
    expect((await sql<{ note: string | null }[]>`select note from sales_days where id = ${id}`)[0]!.note).toBeNull();
  });

  it('a verified day cannot take a note edit', async () => {
    const w = await world();
    const id = await landed(w);
    await verify(id);
    await expect(edit(w, w.managerId, id, 'late')).rejects.toBeInstanceOf(RefusalError);
  });

  it('a database constraint also holds the 1000 limit', async () => {
    const w = await world();
    const id = await landed(w);
    await expect(sql`update sales_days set note = ${'q'.repeat(1001)} where id = ${id}`).rejects.toThrow();
  });
});

const linkTill = async (w: World) => {
  const [till] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${w.storeId} and instrument = 'cash' and custodian = 'cashier' and is_foundation`;
  await linkAccount(w, 'cash__cashier', till!.id);
};

/** A world with one replayed, verified day that owes `owed` in the till, the safe linked as v1 account SAFE1. */
async function remittable(owed = '900.00') {
  const w = await world();
  await linkAccount(w, 'SAFE1', w.safeId);
  await linkTill(w);
  const remitDoc = (data: Record<string, unknown>, to = 'SAFE1'): V1Doc[] => [
    doc('2026-12-05', { status: 'remitted', totalSales: 1100, actualRemittanceCash: 900, remittedAt: Date.UTC(2026, 11, 6, 4, 0, 0), remittanceRefNo: 'R-5', ...data }),
    handover('2026-12-05', (data['actualRemittanceCash'] as number | undefined) ?? 900, to),
  ];
  await replayRun(input(w, ['sales_day']), portsOf(remitDoc({})));
  const id = await dayId(w, '2026-12-05');
  await verify(id);
  await tillMovement(w, '2026-12-05', owed);
  return { w, id, remitDoc };
}

describe('T-726 C the remittance kind', () => {
  it('refuses "sales day not replayed yet" when the sales_day link is not landed, and makes nothing', async () => {
    const w = await world();
    await linkAccount(w, 'SAFE1', w.safeId);
    await linkTill(w);
    const r = await replayRun(input(w, ['remittance']), portsOf([doc('2026-12-05', { status: 'remitted', totalSales: 1100, actualRemittanceCash: 900 }), handover('2026-12-05', 900)]));
    expect(r.counts).toMatchObject({ refused: 1, landed: 0, errors: 0 });
    expect((await linkOf(w, 'remittance', '2026-12-05'))!.reason).toBe('sales day not replayed yet');
    expect(await sql`select 1 from remittances where org_id = ${w.orgId}`).toHaveLength(0);
  });

  it('a day that is not verified yet is refused with the remittance domain sentence', async () => {
    const w = await world();
    await linkAccount(w, 'SAFE1', w.safeId);
    await linkTill(w);
    const docs = [doc('2026-12-05', { status: 'remitted', totalSales: 1100, actualRemittanceCash: 900 }), handover('2026-12-05', 900)];
    await replayRun(input(w, ['sales_day']), portsOf(docs));
    await tillMovement(w, '2026-12-05', '900.00');
    await replayRun(input(w, ['remittance']), portsOf(docs));
    expect((await linkOf(w, 'remittance', '2026-12-05'))!.reason).toContain('has been verified yet');
    expect(await sql`select 1 from remittances where org_id = ${w.orgId}`).toHaveLength(0);
  });

  it('an unlinked destination account is refused by its kind, never its id', async () => {
    const { w, remitDoc } = await remittable();
    await replayRun(input(w, ['remittance']), portsOf(remitDoc({}, 'NOPE')));
    expect((await linkOf(w, 'remittance', '2026-12-05'))!.reason).toBe('the online account of a v1 transfer is not linked to a v2 money account');
  });

  it('lands through createRemittance as the replay actor: date of remittedAt, reference, allocation to the replayed day, a transfer; the day and the remittance cells go green; a re-run adds nothing', async () => {
    const { w, id, remitDoc } = await remittable();
    const docs = remitDoc({});
    const r = await replayRun(input(w, ['remittance']), portsOf(docs));
    expect(r.counts).toMatchObject({ landed: 1, refused: 0, errors: 0 });
    const [actor] = await sql<{ id: string }[]>`select id from persons where org_id = ${w.orgId} and display_name = ${REPLAY_ACTOR_NAME}`;
    const rem = await sql<{ id: string; remitted_on: string; reference: string; created_by: string; status: string }[]>`select id, remitted_on::text, reference, created_by, status from remittances where org_id = ${w.orgId}`;
    expect(rem).toHaveLength(1);
    expect(rem[0]).toMatchObject({ remitted_on: '2026-12-06', reference: 'R-5', created_by: actor!.id, status: 'posted' });
    const lines = await sql<{ amount: string; to_money_account_id: string; money_transfer_id: string }[]>`select amount, to_money_account_id, money_transfer_id from remittance_lines where remittance_id = ${rem[0]!.id}`;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ amount: '900.00', to_money_account_id: w.safeId });
    expect(lines[0]!.money_transfer_id).toBeTruthy();
    const alloc = await sql<{ business_date: string; sales_day_id: string; amount: string }[]>`select business_date::text, sales_day_id, amount from remittance_allocations where remittance_id = ${rem[0]!.id}`;
    expect(alloc).toEqual([{ business_date: '2026-12-05', sales_day_id: id, amount: '900.00' }]);
    expect(await sql`select 1 from remittance_variances where remittance_id = ${rem[0]!.id}`).toHaveLength(0);
    const audit = await sql`select 1 from audit_log where org_id = ${w.orgId} and action = 'replay.remittance_landed'`;
    expect(audit).toHaveLength(1);

    const m = await matchOf(w);
    expect(m.map((x) => [x.kind, x.state])).toEqual([['remittance', 'green'], ['sales_day', 'green']]);
    const sd = m.find((x) => x.kind === 'sales_day')!;
    expect(sd.v1Count).toBe(1);

    const again = await replayRun(input(w, ['remittance']), portsOf(docs));
    expect(again.counts).toMatchObject({ landed: 0, alreadyLanded: 1 });
    expect(await sql`select 1 from remittances where org_id = ${w.orgId}`).toHaveLength(1);
  });

  it('the day cell turns green once the remittance has landed and the v1 cash equals v2; red when it does not', async () => {
    const { w, remitDoc } = await remittable();
    const docs = remitDoc({});
    await replayRun(input(w, ['sales_day', 'remittance']), portsOf(docs)); // sales_day already landed (alreadyLanded), remittance lands
    const m = await matchOf(w);
    expect(m.find((x) => x.kind === 'sales_day')).toMatchObject({ state: 'green', waiting: [], mismatches: [] });
    // a v1 edit after landing is "changed in v1": red, never re-landed
    docs[0] = remitDoc({ actualRemittanceCash: 901 })[0]!;
    await replayRun(input(w, ['remittance']), portsOf(docs));
    expect((await matchOf(w)).find((x) => x.kind === 'remittance')).toMatchObject({ state: 'red', changed: 1 });
  });
});

describe('T-726 C2 the variance', () => {
  it('a v1 shortage that v2 reproduces stays OPEN without a live charge', async () => {
    const { w, remitDoc } = await remittable('1000.00');
    const r = await replayRun(input(w, ['remittance']), portsOf(remitDoc({ actualRemittanceCash: 980, remittanceDiscrepancyCash: -20 })));
    expect(r.counts).toMatchObject({ landed: 1, refused: 0 });
    const v = await sql<{ amount: string; status: string; charged_to_person_id: string | null }[]>`select amount, status, charged_to_person_id from remittance_variances where org_id = ${w.orgId}`;
    expect(v).toEqual([{ amount: '-20.00', status: 'open', charged_to_person_id: null }]);
  });

  it('a live v1 shortage charge charges the variance to the mapped person; a voided one does not', async () => {
    const { w, remitDoc } = await remittable('1000.00');
    await linkPerson(w, 'STAFF1', w.staffId);
    const r = await replayRun(input(w, ['remittance']), portsOf(remitDoc({ actualRemittanceCash: 980, remittanceDiscrepancyCash: -20, shortageCharges: [{ staffId: 'STAFF1', staffName: 'Sam', amount: 20 }] })));
    expect(r.counts).toMatchObject({ landed: 1, refused: 0, errors: 0 });
    const v = await sql<{ status: string; charged_to_person_id: string | null }[]>`select status, charged_to_person_id from remittance_variances where org_id = ${w.orgId}`;
    expect(v).toEqual([{ status: 'charged', charged_to_person_id: w.staffId }]);
    // DEF-1118: the charge is booked on the handover date (6 Dec), never on the day the replay happens to run.
    const e = await sql<{ entry_date: string; resolved_on: string }[]>`
      select e.entry_date::text, v.resolved_on::text from remittance_variances v join journal_entries e on e.id = v.journal_entry_id where v.org_id = ${w.orgId}`;
    expect(e).toEqual([{ entry_date: '2026-12-06', resolved_on: '2026-12-06' }]);

    const b = await remittable('1000.00');
    await linkPerson(b.w, 'STAFF1', b.w.staffId);
    await replayRun(input(b.w, ['remittance']), portsOf(b.remitDoc({ actualRemittanceCash: 980, remittanceDiscrepancyCash: -20, shortageCharges: [{ staffId: 'STAFF1', voidedAt: 1765000000000 }] })));
    expect((await sql<{ status: string }[]>`select status from remittance_variances where org_id = ${b.w.orgId}`)[0]!.status).toBe('open');
  });

  it('a charge to a person with no v2 link is refused and leaves no remittance behind (rolled back)', async () => {
    const { w, remitDoc } = await remittable('1000.00');
    await replayRun(input(w, ['remittance']), portsOf(remitDoc({ actualRemittanceCash: 980, remittanceDiscrepancyCash: -20, shortageCharges: [{ staffId: 'GHOST', staffName: 'Ghost' }] })));
    expect((await linkOf(w, 'remittance', '2026-12-05'))!.reason).toContain('not linked to a v2 person');
    expect(await sql`select 1 from remittances where org_id = ${w.orgId}`).toHaveLength(0);
    expect(await sql`select 1 from remittance_variances where org_id = ${w.orgId}`).toHaveLength(0);
  });

  it('a different difference than v1 recorded refuses the day with both figures and writes nothing', async () => {
    const { w, remitDoc } = await remittable('1000.00');
    await replayRun(input(w, ['remittance']), portsOf(remitDoc({ actualRemittanceCash: 980, remittanceDiscrepancyCash: -5 })));
    expect((await linkOf(w, 'remittance', '2026-12-05'))!.reason).toContain('v1 handed over ₱980.00 but v2 says this day owes ₱1000.00');
    expect(await sql`select 1 from remittances where org_id = ${w.orgId}`).toHaveLength(0);
    expect(await sql`select 1 from money_transfers where org_id = ${w.orgId}`).toHaveLength(0);
  });

  it('the replay never declares an overage, even one v1 recorded', async () => {
    const { w, remitDoc } = await remittable('900.00');
    const r = await replayRun(input(w, ['remittance']), portsOf(remitDoc({ actualRemittanceCash: 920, remittanceDiscrepancyCash: 20 })));
    expect(r.counts).toMatchObject({ landed: 0, refused: 1 });
    expect((await linkOf(w, 'remittance', '2026-12-05'))!.reason).toContain('v1 handed over ₱920.00 but v2 says this day owes ₱900.00');
    expect(await sql`select 1 from remittances where org_id = ${w.orgId}`).toHaveLength(0);
  });
});

describe('T-726 D wipe takes back only replay remittances', () => {
  it('reverses the replay remittance, clears its link, and a re-run lands it again (one live remittance)', async () => {
    const { w, remitDoc } = await remittable();
    const docs = remitDoc({});
    await replayRun(input(w, ['remittance']), portsOf(docs));
    const wiped = await wipeReplay(input(w, ['remittance']), portsOf(docs));
    expect(wiped.counts).toMatchObject({ wiped: 1, errors: 0 });
    expect((await sql<{ status: string }[]>`select status from remittances where org_id = ${w.orgId}`)[0]!.status).toBe('reversed');
    expect(await linkOf(w, 'remittance', '2026-12-05')).toBeUndefined();
    expect((await linkOf(w, 'sales_day', '2026-12-05'))!.state).toBe('landed');
    const again = await replayRun(input(w, ['remittance']), portsOf(docs));
    expect(again.counts).toMatchObject({ landed: 1, errors: 0 });
    expect(await sql`select 1 from remittances where org_id = ${w.orgId} and status = 'posted'`).toHaveLength(1);
  });

  it("leaves a remittance a person made alone: blocked, the link and the remittance stay", async () => {
    const { w, id } = await remittable();
    const [till] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${w.storeId} and instrument = 'cash' and custodian = 'cashier' and is_foundation`;
    const [mine] = await sql<{ id: string }[]>`insert into remittances (org_id, store_id, remitted_on, status, created_by) values (${w.orgId}, ${w.storeId}, '2026-12-06', 'posted', ${w.adminId}) returning id`;
    const [run] = await sql<{ id: string }[]>`insert into v1_replay_runs (org_id, started_by, kinds, store_ids, date_from, date_to, mode) values (${w.orgId}, ${w.adminId}, ${['remittance']}, ${[]}, '2026-12-01', '2026-12-31', 'replay') returning id`;
    await sql`insert into v1_replay_links (org_id, run_id, kind, store_id, business_date, v1_path, v1_hash, state, v2_table, v2_id) values (${w.orgId}, ${run!.id}, 'remittance', ${w.storeId}, '2026-12-05', 'stores/V1LIPA/salesDays/2026-12-05', 'h', 'landed', 'remittances', ${mine!.id})`;
    void till;
    void id;
    const wiped = await wipeReplay(input(w, ['remittance']), portsOf([]));
    expect(wiped.counts).toMatchObject({ wiped: 0, errors: 1 });
    expect(wiped.counts.errorNotes[0]).toContain('not created by the replay');
    expect((await sql<{ status: string }[]>`select status from remittances where id = ${mine!.id}`)[0]!.status).toBe('posted');
    expect(await sql`select 1 from v1_replay_links where org_id = ${w.orgId} and kind = 'remittance'`).toHaveLength(1);
  });
});

describe('T-726 review fixes', () => {
  it('a handover that FIFO would spread over an older owed day is refused and rolled back: nothing posted', async () => {
    const { w, remitDoc } = await remittable('900.00');
    await replayRun(input(w, ['sales_day']), portsOf([doc('2026-12-04', { status: 'open', totalSales: 1100 })]));
    await verify(await dayId(w, '2026-12-04'));
    await tillMovement(w, '2026-12-04', '100.00');
    const r = await replayRun(input(w, ['remittance']), portsOf(remitDoc({})));
    expect(r.counts).toMatchObject({ landed: 0, refused: 1, errors: 0 });
    const reason = (await linkOf(w, 'remittance', '2026-12-05'))!.reason;
    expect(reason).toContain('2026-12-04');
    expect(reason).toContain('the oldest day is handed over first');
    expect(await sql`select 1 from remittances where org_id = ${w.orgId}`).toHaveLength(0);
    expect(await sql`select 1 from remittance_allocations a join remittances r on r.id = a.remittance_id where r.org_id = ${w.orgId}`).toHaveLength(0);
    expect(await sql`select 1 from money_transfers where org_id = ${w.orgId}`).toHaveLength(0);
  });

  it("a destination account linked for ANOTHER v1 store does not match; an org-level link ('') still does", async () => {
    const w = await world();
    await sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${w.orgId}, 'money_account', 'V1OTHER', 'SAFE1', ${w.safeId}, ${w.adminId})`;
    await linkTill(w);
    const docs = [doc('2026-12-05', { status: 'remitted', totalSales: 1100, actualRemittanceCash: 900 }), handover('2026-12-05', 900)];
    await replayRun(input(w, ['sales_day']), portsOf(docs));
    await verify(await dayId(w, '2026-12-05'));
    await tillMovement(w, '2026-12-05', '900.00');
    await replayRun(input(w, ['remittance']), portsOf(docs));
    expect((await linkOf(w, 'remittance', '2026-12-05'))!.reason).toContain('is not linked to a v2 money account');
  });
});

describe('T-726 review: any OWN mismatch refuses the day, naming the field and both values', () => {
  const refusal = async (data: Record<string, unknown>) => {
    const w = await world();
    const r = await replayRun(input(w, ['sales_day']), portsOf([doc('2026-12-05', { status: 'open', totalSales: 1100, ...data })]));
    return { r, reason: (await linkOf(w, 'sales_day', '2026-12-05'))!.reason, none: await sql`select 1 from sales_days where org_id = ${w.orgId} and status <> 'voided'` };
  };

  it.each([
    [{ totalSales: 1234 }, 'totalSales differs: v1 ₱1234.00, v2 ₱1100.00'],
    [{ seniorDiscount: 5 }, 'seniorDiscount differs: v1 ₱5.00, v2 ₱0.00'],
    [{ cashPayments: 650 }, 'cashPayments differs: v1 ₱650.00, v2 ₱700.00'],
    [{ eWalletPayments: 1 }, 'eWalletPayments differs: v1 ₱1.00, v2 ₱350.00'],
  ])('%j is refused and rolled back', async (data, sentence) => {
    const { r, reason, none } = await refusal(data);
    expect(r.counts).toMatchObject({ refused: 1, landed: 0, errors: 0 });
    expect(reason).toBe(sentence);
    expect(none).toHaveLength(0);
  });

  it('figures that equal what v2 built land', async () => {
    const w = await world();
    const r = await replayRun(input(w, ['sales_day']), portsOf([doc('2026-12-05', { status: 'open', totalSales: 1100, cashPayments: 700, eWalletPayments: 350, comps: 0, seniorDiscount: 0 })]));
    expect(r.counts).toMatchObject({ landed: 1, refused: 0 });
  });
});
