/**
 * T-777 WO-30 - the replay lands v1's handovers and money transfers. docs/tasks/777-wo-30-replay-handovers-and-transfers.md. Every record here is made up.
 */
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

import { closeDb, remittanceRepo, withOrgPrincipal, type Tx } from '@shareat/db';
import { createMoneyTransfer } from '../../src/money-transfers';
import { livePorts, loadMatch, replayRun, wipeReplay, type V1Doc } from '../../src/replay';
import { checkKinds } from '../../../../scripts/lib/replay-field-check';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { uniqueStamp36 } from '../../../../tests/helpers/unique-id';

const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (h: string) => `${h}-${uniqueStamp36()}${++seq}`;

const DEC31 = '2025-12-31';
const OPENED = '2026-01-01';
const [D1, D2, D3, D4, D5, D6] = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-12'] as const;
const KINDS = ['remittance', 'cash_transfer'];

type Line = [code: string, debit: string, credit: string, account?: string];
async function journal(orgId: string, storeId: string, date: string, sourceType: string, lines: Line[]) {
  const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${orgId} and ${date} between starts_on and ends_on`;
  await sql.begin(async (tx) => {
    const [e] = await tx<{ id: string }[]>`insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status) values (${orgId}, ${date}, ${period!.id}, ${sourceType}, ${uid('src')}, 'draft') returning id`;
    for (const [i, [code, debit, credit, account]] of lines.entries()) {
      const [a] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = ${code}`;
      await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit, party_type, party_id)
        values (${e!.id}, ${i + 1}, ${a!.id}, ${storeId}, ${debit}, ${credit}, ${account ? 'money_account' : null}, ${account ?? null})`;
    }
    await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
  });
}

async function world(opts: { opening?: boolean } = {}) {
  const code = uid('t777wo30');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  await seedChartOfAccounts(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2025-12-01', '2025-12-31', 'open'), (${orgId}, '2026-01-01', '2026-01-31', 'open')`;
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid('S')}, 'Made-up Store', '2020-01-01') returning id`;
  const storeId = s!.id;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Test Admin') returning id`;
  const adminId = p!.id;
  await sql`insert into person_roles (person_id, org_id, role) values (${adminId}, ${orgId}, 'admin')`;
  await sql`insert into person_store_scope (person_id, store_id, source) values (${adminId}, ${storeId}, 'manual')`;
  const v1Store = uid('V1');
  const foundation = async (instrument: string, custodian: string) =>
    (await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = ${instrument} and custodian = ${custodian} and is_foundation`)[0]!.id;
  const [bankRow] = await sql<{ id: string }[]>`insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian) values (${orgId}, ${storeId}, 'Office bank', 'bank', '1140', 'office') returning id`;
  const acct = { till: await foundation('cash', 'cashier'), safe: await foundation('cash', 'office'), wallet: await foundation('ewallet', 'cashier'), officeWallet: await foundation('ewallet', 'office'), bank: bankRow!.id };
  for (const [v1Id, v2Id] of [['cash__cashier', acct.till], ['cash__office', acct.safe], ['online__W', acct.wallet], ['online__OW', acct.officeWallet], ['online__BK', acct.bank]] as const) {
    await sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${orgId}, 'money_account', ${v1Store}, ${v1Id}, ${v2Id}, ${adminId})`;
  }
  const [run] = await sql<{ id: string }[]>`insert into v1_replay_runs (org_id, started_by, kinds, date_from, date_to, mode, status) values (${orgId}, ${adminId}, ${['sales_day']}, '2026-01-01', '2026-01-31', 'replay', 'succeeded') returning id`;
  if (opts.opening !== false) {
    await journal(orgId, storeId, OPENED, 'opening_balance', [
      ['1110', '5000.00', '0'],
      ['1140', '1000.00', '0', acct.wallet],
      ['1130', '50000.00', '0'],
      ['3900', '0', '56000.00'],
    ]);
  }
  return { orgId, storeId, v1Store, adminId, runId: run!.id, ...acct };
}
type World = Awaited<ReturnType<typeof world>>;

/** After the days: a store linked to POS takes no hand-made sales day (T-375). */
async function link(w: World) {
  if ((await sql`select 1 from pos_v1_store_links where org_id = ${w.orgId}`).length > 0) return;
  const [ch] = await sql<{ id: string }[]>`insert into sales_channels (org_id, store_id, name, is_remitted_daily) values (${w.orgId}, ${w.storeId}, 'Walk-in', true) returning id`;
  await sql`insert into pos_v1_store_links (org_id, store_id, pos_store_id, pos_store_name, sales_channel_id, pos_tax_type, v1_erp_store_id, created_by) values (${w.orgId}, ${w.storeId}, ${uid('pos')}, 'POS store', ${ch!.id}, 'vat_inclusive', ${w.v1Store}, ${w.adminId})`;
}

const admin = (w: World) => ({ orgId: w.orgId, personId: w.adminId });
const as = <T>(w: World, fn: (tx: Tx) => Promise<T>) => withOrgPrincipal(w.orgId, fn);

/** A v2 verified sales day the replay landed, with the takings the cashier's accounts hold. */
async function day(w: World, date: string, cash: string, online: string, opts: { status?: string; checks?: Record<string, unknown> } = {}) {
  const [d] = await sql<{ id: string }[]>`insert into sales_days (org_id, store_id, business_date, status, total_sales, unli_sales, ala_carte_sales, created_by)
    values (${w.orgId}, ${w.storeId}, ${date}, ${opts.status ?? 'verified'}, '0', '0', '0', ${w.adminId}) returning id`;
  await sql`insert into v1_replay_links (org_id, run_id, kind, v1_path, v1_hash, state, v2_table, v2_id, store_id, business_date, v1_amount, v1_checks)
    values (${w.orgId}, ${w.runId}, 'sales_day', ${`stores/${w.v1Store}/salesDays/${date}`}, 'h', 'landed', 'sales_days', ${d!.id}, ${w.storeId}, ${date}, '0.00', ${opts.checks ? sql.json(opts.checks as never) : null})`;
  if (cash !== '0') {
    const out = cash.startsWith('-');
    const abs = cash.replace('-', '');
    await journal(w.orgId, w.storeId, date, out ? 'expense' : 'sale', [
      ['1110', out ? '0' : abs, out ? abs : '0'],
      [out ? '6160' : '4100', out ? abs : '0', out ? '0' : abs],
    ]);
  }
  if (online !== '0') await journal(w.orgId, w.storeId, date, 'sale', [['1140', online, '0', w.wallet], ['4100', '0', online]]);
}

/** The v1 sales report. */
const report = (w: World, date: string, over: Record<string, unknown> = {}): V1Doc => ({ path: `stores/${w.v1Store}/salesDays/${date}`, data: { totalSales: 0, status: 'remitted', ...over } });
const madeAt = (date: string) => Date.parse(`${date}T12:00:00+08:00`);
const transfer = (w: World, id: string, date: string, from: string, to: string, amount: number, made: string, over: Record<string, unknown> = {}): V1Doc => ({
  path: `stores/${w.v1Store}/transfers/${id}`,
  data: {
    id, storeId: w.v1Store, businessDate: date, sourceAccountId: from, sourceAccountLabel: 'From', targetAccountId: to, targetAccountLabel: 'To', amount,
    feeAmount: 0, feeAccountId: null, feeAccountLabel: null, reason: 'Made up', status: 'posted', createdAtMs: madeAt(made), createdByUid: 'u1', ...over,
  },
});
const remitted = (cash: number, online: number, extra: Record<string, unknown> = {}) => ({ actualRemittanceCash: cash, actualRemittanceOnline: online, remittedAt: 1, ...extra });

const lister = (docs: V1Doc[]) => ({
  list: async (path: string, from: string, to: string) => docs.filter((d) => d.path.startsWith(`${path}/`) && d.path.split('/').pop()! >= from && d.path.split('/').pop()! <= to),
  sampleFieldType: async () => 'string' as const,
  listByField: async (path: string, field: string, from: string, to: string) => docs.filter((d) => d.path.startsWith(`${path}/`) && String(d.data[field]) >= from && String(d.data[field]) <= to),
});
const ports = (docs: V1Doc[]) => livePorts({ lister: lister(docs), lastDay: async () => null });
const input = (w: World, kinds: string[], from: string, to: string) => ({ orgId: w.orgId, operatorId: w.adminId, kinds, from, to });
const replay = async (w: World, docs: V1Doc[], kinds = KINDS, to = '2026-01-31', from = OPENED) => {
  await link(w);
  return replayRun(input(w, kinds, from, to), ports(docs));
};
const wipe = (w: World, docs: V1Doc[]) => wipeReplay(input(w, KINDS, OPENED, '2026-01-31'), ports(docs));
const match = (w: World, kinds = ['sales_day', ...KINDS]) => as(w, (tx) => loadMatch(tx, admin(w), { from: OPENED, to: '2026-01-31', kinds }));
const cellOf = async (w: World, kind: string, date: string) => (await match(w)).find((r) => r.kind === kind && r.businessDate === date)!;

const linkOf = async (w: World, path: string, kind: string) =>
  (await sql<{ state: string; reason: string | null; business_date: string; v2_id: string | null }[]>`select state, reason, business_date::text, v2_id from v1_replay_links where org_id = ${w.orgId} and kind = ${kind} and v1_path = ${path}`)[0];
const dayLink = (w: World, date: string) => linkOf(w, `stores/${w.v1Store}/salesDays/${date}`, 'remittance');
const transferLink = (w: World, id: string) => linkOf(w, `stores/${w.v1Store}/transfers/${id}`, 'cash_transfer');

const balance = async (w: World, account: string) =>
  (
    await sql<{ n: string }[]>`select coalesce(sum(l.debit - l.credit), 0)::numeric(14,2)::text as n from journal_lines l join journal_entries e on e.id = l.entry_id
      join money_accounts m on m.id = ${account} join accounts a on a.id = l.account_id and a.code = m.gl_account_code
      where e.org_id = ${w.orgId} and l.store_id = ${w.storeId} and e.status <> 'draft' and (l.party_id is null or l.party_id = m.id::text)`
  )[0]!.n;
const balances = async (w: World) => ({
  till: await balance(w, w.till),
  safe: await balance(w, w.safe),
  wallet: await balance(w, w.wallet),
  officeWallet: await balance(w, w.officeWallet),
  bank: await balance(w, w.bank),
});
const owed = async (w: World) =>
  Object.fromEntries((await as(w, (tx) => remittanceRepo.endDayReports(tx, w.orgId, { storeId: w.storeId, upTo: '2026-01-31' }))).map((r) => [r.businessDate, r.owed]));
const count = async (w: World, table: 'remittances' | 'money_transfers' | 'remittance_variances') =>
  Number((await sql<{ n: string }[]>`select count(*)::text as n from ${sql(table)} where org_id = ${w.orgId}`)[0]!.n);

/** The made-up week: one v1 record set and the matching v2 days. */
async function week() {
  const w = await world();
  await day(w, D1, '1000.00', '400.00', { checks: { actualRemittanceCash: 1000, actualCash: 1000, remittedAt: 1 } });
  await day(w, D2, '-300.00', '700.00', { checks: { remittedAt: 1 } });
  await day(w, D3, '900.00', '0', { checks: { actualRemittanceCash: 900, remittedAt: 1 } });
  await day(w, D4, '500.00', '0', { checks: { actualRemittanceCash: 500, remittedAt: 1 } });
  await day(w, D5, '600.00', '0', { checks: { actualRemittanceCash: 600, remittedAt: 1 } });
  await day(w, D6, '0', '200.00', { checks: { remittedAt: 1 } });
  const docs = [
    report(w, DEC31, remitted(2000, 0)),
    report(w, D1, remitted(1000, 400)),
    report(w, D2, remitted(0, 700)),
    report(w, D3, remitted(900, 0)),
    report(w, D4, remitted(500, 0)),
    report(w, D5, remitted(600, 0)),
    report(w, D6, remitted(0, 200)),
    transfer(w, 'dec', DEC31, 'cash__cashier', 'cash__office', 2000, '2026-01-02'),
    transfer(w, 'h1c', D1, 'cash__cashier', 'cash__office', 1000, D2, { viaRemit: true }),
    transfer(w, 'h1o', D1, 'online__W', 'online__OW', 400, D2, { viaRemit: false }),
    transfer(w, 'h2o', D2, 'online__W', 'online__OW', 700, D3),
    transfer(w, 'h3a', D3, 'cash__cashier', 'cash__office', 300, D4),
    transfer(w, 'h3b', D3, 'cash__cashier', 'cash__office', 300, D4),
    transfer(w, 'h3c', D3, 'cash__cashier', 'cash__office', 300, D4),
    transfer(w, 'h4', D4, 'cash__cashier', 'cash__office', 500, '2026-01-13'),
    transfer(w, 'h5', D5, 'cash__cashier', 'cash__office', 600, '2026-01-10'),
    transfer(w, 'h6', D6, 'online__W', 'cash__office', 200, '2026-01-13'),
    transfer(w, 'topup', D3, 'cash__office', 'cash__cashier', 300, D3),
    transfer(w, 'bank', D5, 'cash__office', 'online__BK', 2000, D5, { feeAmount: 25 }),
  ];
  return { w, docs };
}

const AFTER = { till: '3000.00', safe: '52875.00', wallet: '1000.00', officeWallet: '1100.00', bank: '2000.00' };

describe('WO-30: a made-up week of handovers and transfers', () => {
  it('lands every day, leaves each account at v1\'s figure, and a wipe then a second replay give the same', async () => {
    const { w, docs } = await week();
    const first = await replay(w, docs);
    expect(first.status).toBe('succeeded');
    expect(await balances(w)).toEqual(AFTER);
    expect(Object.values(await owed(w)).filter((o) => o !== '0.00')).toEqual([]);
    expect(await count(w, 'remittance_variances')).toBe(0);
    expect(await count(w, 'remittances')).toBe(6);

    for (const d of [D1, D2, D3, D4, D5, D6]) expect(await dayLink(w, d)).toMatchObject({ state: 'landed' });
    expect(await transferLink(w, 'dec')).toMatchObject({ state: 'landed', business_date: '2026-01-02' });
    expect(await transferLink(w, 'topup')).toMatchObject({ state: 'landed', business_date: D3 });
    expect(await transferLink(w, 'bank')).toMatchObject({ state: 'landed', business_date: D5 });
    for (const id of ['h1c', 'h1o', 'h2o', 'h3a', 'h6']) expect(await transferLink(w, id)).toMatchObject({ state: 'refused', reason: 'belongs to the handover of its day' });
    const [remit] = await sql<{ d: string }[]>`select remitted_on::text as d from remittances where id = ${(await dayLink(w, D4))!.v2_id!}`;
    expect(remit!.d).toBe('2026-01-13');

    const rows = await match(w);
    expect(rows.filter((r) => r.state === 'red')).toEqual([]);
    expect((await cellOf(w, 'remittance', D1)).v2Amount).toBe('1400.00');
    expect((await cellOf(w, 'cash_transfer', '2026-01-02')).v2Amount).toBe('2000.00');

    const again = await replay(w, docs);
    expect(again.counts.landed).toBe(0);
    expect(await balances(w)).toEqual(AFTER);

    const wiped = await wipe(w, docs);
    expect(wiped.status).toBe('succeeded');
    expect(await balances(w)).toEqual({ till: '7700.00', safe: '50000.00', wallet: '2300.00', officeWallet: '0.00', bank: '0.00' });

    const second = await replay(w, docs);
    expect(second.status).toBe('succeeded');
    expect(await balances(w)).toEqual(AFTER);
    expect(Object.values(await owed(w)).filter((o) => o !== '0.00')).toEqual([]);
  });

  it('a wipe leaves a transfer a person made', async () => {
    const w = await world();
    const docs = [transfer(w, 'topup', D1, 'cash__office', 'cash__cashier', 300, D1)];
    await replay(w, docs, ['cash_transfer']);
    const mine = await as(w, (tx) =>
      createMoneyTransfer(tx, admin(w), { requestId: crypto.randomUUID(), fromMoneyAccountId: w.safe, toMoneyAccountId: w.till, amountOut: '50.00', amountIn: '50.00', transferDate: D1 }),
    );
    await sql`update v1_replay_links set v2_id = ${mine.id} where org_id = ${w.orgId} and kind = 'cash_transfer'`;
    const r = await wipe(w, docs);
    expect(r.counts.errorNotes.join(' ')).toContain('was not created by the replay');
    expect((await sql<{ status: string }[]>`select status from money_transfers where id = ${mine.id}`)[0]!.status).toBe('posted');
  });
});

/** One verified day D1 with the given takings, its v1 report and its handovers. */
async function oneDay(cash: string, online: string, figures: Record<string, unknown>, moves: (w: World) => V1Doc[], opts: { status?: string } = {}) {
  const w = await world();
  await day(w, D1, cash, online, opts);
  return { w, docs: [report(w, D1, figures), ...moves(w)] };
}
const cashOver = (amount: number, made: string = D2) => (w: World) => [transfer(w, 'h', D1, 'cash__cashier', 'cash__office', amount, made)];
const refusal = async (w: World, docs: V1Doc[], to?: string) => {
  await replay(w, docs, ['remittance'], to);
  const link = (await dayLink(w, D1))!;
  expect(link.state).toBe('refused');
  return link.reason!;
};

describe('WO-30: what a handover day refuses', () => {
  it('cash transfers that do not add up to the day\'s figure, with both figures', async () => {
    const { w, docs } = await oneDay('900.00', '0', remitted(900, 0), cashOver(800));
    expect(await refusal(w, docs)).toMatch(/900\.00 cash.*800\.00/);
    expect(await count(w, 'remittances')).toBe(0);
  });

  it('online transfers that do not add up to the day\'s figure', async () => {
    const { w, docs } = await oneDay('0', '400.00', remitted(0, 400), (x) => [transfer(x, 'h', D1, 'online__W', 'online__OW', 300, D2)]);
    expect(await refusal(w, docs)).toMatch(/400\.00 online.*300\.00/);
  });

  it('more handed over than v2 says is owed: both figures and the other kinds first', async () => {
    const { w, docs } = await oneDay('500.00', '0', remitted(600, 0), cashOver(600));
    const reason = await refusal(w, docs);
    expect(reason).toMatch(/600\.00.*500\.00/);
    expect(reason).toMatch(/other kinds/);
    expect(await count(w, 'money_transfers')).toBe(0);
  });

  it('less handed over with no difference recorded in v1: both figures', async () => {
    const { w, docs } = await oneDay('500.00', '0', remitted(400, 0), cashOver(400));
    expect(await refusal(w, docs)).toMatch(/400\.00.*500\.00/);
    expect(await count(w, 'remittances')).toBe(0);
  });

  it('less handed over with v1 recording the same difference lands with an open variance', async () => {
    const { w, docs } = await oneDay('500.00', '0', remitted(400, 0, { remittanceDiscrepancyCash: -100 }), cashOver(400));
    await replay(w, docs, ['remittance']);
    expect(await dayLink(w, D1)).toMatchObject({ state: 'landed' });
    expect(await count(w, 'remittance_variances')).toBe(1);
  });

  it('a handover with a transfer fee: nothing is written', async () => {
    const { w, docs } = await oneDay('500.00', '0', remitted(500, 0), (x) => [transfer(x, 'h', D1, 'cash__cashier', 'cash__office', 500, D2, { feeAmount: 25 })]);
    expect(await refusal(w, docs)).toBe('a handover of this day has a transfer fee of ₱25.00, which a v2 handover cannot carry: record this day by hand in v2');
    expect(await count(w, 'remittances')).toBe(0);
    expect(await count(w, 'money_transfers')).toBe(0);
  });

  it('a handover already copied as a plain transfer refuses the day until Transfers is wiped', async () => {
    const { w, docs } = await oneDay('500.00', '0', remitted(500, 0), cashOver(500));
    await replay(w, docs.slice(1), ['cash_transfer']);
    expect(await transferLink(w, 'h')).toMatchObject({ state: 'landed' });
    expect(await refusal(w, docs)).toBe('a handover of this day was already copied as a plain transfer: wipe Transfers for the day, then run Handovers again');
    expect(await balance(w, w.till)).toBe('5000.00');
    expect(await count(w, 'remittances')).toBe(0);

    await wipeReplay(input(w, ['cash_transfer'], OPENED, '2026-01-31'), ports(docs));
    await replay(w, docs, ['remittance']);
    expect(await dayLink(w, D1)).toMatchObject({ state: 'landed' });
    expect(await balance(w, w.till)).toBe('5000.00');
    expect(await balance(w, w.safe)).toBe('50500.00');
  });

  it('an unlinked account refuses in both kinds, naming the kind of account only', async () => {
    const { w, docs } = await oneDay('500.00', '0', remitted(500, 0), (x) => [
      transfer(x, 'h', D1, 'cash__cashier', 'online__ZZ', 500, D2),
      transfer(x, 'o', D1, 'cash__office', 'online__ZZ', 10, D2),
    ]);
    expect(await refusal(w, docs)).toBe('the online account of a v1 transfer is not linked to a v2 money account');
    await replay(w, docs, ['cash_transfer']);
    expect((await transferLink(w, 'o'))!.reason).toBe('the online account of a v1 transfer is not linked to a v2 money account');
  });

  it('a field the replay does not know refuses the day and the transfer by name, and the field check counts it', async () => {
    const { w, docs } = await oneDay('500.00', '0', remitted(500, 0), (x) => [transfer(x, 'h', D1, 'cash__cashier', 'cash__office', 500, D2, { surprise: 'x' })]);
    expect(await refusal(w, docs)).toContain('surprise');
    await replay(w, docs, ['cash_transfer']);
    expect((await transferLink(w, 'h'))!.reason).toContain('surprise');
    const results = await checkKinds(lister(docs), { storeId: w.storeId, name: 'x', v1StoreId: w.v1Store }, OPENED, '2026-01-31');
    for (const kind of KINDS) expect(results.find((r) => r.kind === kind)).toMatchObject({ unknown: { surprise: 1 }, refusal: null });
  });

  it('a day not verified in v2: the domain\'s own sentence', async () => {
    const { w, docs } = await oneDay('500.00', '0', remitted(500, 0), cashOver(500), { status: 'open' });
    expect(await refusal(w, docs)).toContain('has been verified');
    expect(await count(w, 'money_transfers')).toBe(0);
  });

  it('an older day still owing is named', async () => {
    const w = await world();
    await day(w, D1, '500.00', '0');
    await day(w, D2, '300.00', '0');
    const docs = [report(w, D2, remitted(300, 0)), transfer(w, 'h', D2, 'cash__cashier', 'cash__office', 300, D3)];
    await replay(w, docs, ['remittance']);
    expect((await dayLink(w, D2))!.reason).toContain(D1);
    expect(await count(w, 'money_transfers')).toBe(0);
  });

  it('handed over after the run\'s last day: it waits, amber on both cells, and lands on a later run', async () => {
    const w = await world();
    await day(w, D1, '500.00', '0', { checks: { actualRemittanceCash: 500, remittedAt: 1 } });
    const docs = [report(w, D1, remitted(500, 0)), ...cashOver(500, '2026-01-12')(w)];
    expect(await refusal(w, docs, '2026-01-10')).toBe(
      "handed over after the run's last day (on 2026-01-12): run a later last day to copy it, or record it in v2 if it was made after the store left v1",
    );
    expect(await cellOf(w, 'remittance', D1)).toMatchObject({ state: 'amber', waiting: ['remittance'] });
    expect(await cellOf(w, 'sales_day', D1)).toMatchObject({ state: 'amber', waiting: ['remittance'], mismatches: [] });
    await replay(w, docs, ['remittance']);
    expect(await cellOf(w, 'sales_day', D1)).toMatchObject({ state: 'green' });
  });

  it('a day v1 has not handed over waits (amber); a wrong figure on a landed handover is red', async () => {
    const w = await world();
    await day(w, D1, '500.00', '0', { checks: { actualRemittanceCash: 499, remittedAt: 1 } });
    await day(w, D2, '300.00', '0', { checks: { actualCash: 300 } });
    await replay(w, [report(w, D1, remitted(500, 0)), report(w, D2), ...cashOver(500)(w)], ['remittance']);
    expect(await cellOf(w, 'sales_day', D2)).toMatchObject({ state: 'amber', waiting: ['remittance'], mismatches: [] });
    expect(await cellOf(w, 'sales_day', D1)).toMatchObject({ state: 'red', mismatches: [{ field: 'actualRemittanceCash', v1: '499.00', v2: '500.00' }] });
  });

  it('a day where no money moved is skipped grey', async () => {
    const { w, docs } = await oneDay('0', '0', remitted(0, 0), () => []);
    expect(await refusal(w, docs)).toBe('no money moved in v1');
  });
});

describe('WO-30: transfers around the opening count', () => {
  it('voided is skipped; one made before the opening date is already held; a December one made after it lands on the day made', async () => {
    const w = await world();
    const docs = [
      transfer(w, 'void', D1, 'cash__office', 'cash__cashier', 100, D1, { status: 'voided' }),
      transfer(w, 'held', '2025-12-30', 'cash__cashier', 'cash__office', 100, DEC31),
      transfer(w, 'carried', DEC31, 'cash__cashier', 'cash__office', 200, OPENED),
    ];
    await replay(w, docs, ['cash_transfer'], '2026-01-31', '2025-12-01');
    expect(await transferLink(w, 'void')).toMatchObject({ state: 'refused', reason: expect.stringContaining('voided in v1') });
    expect(await transferLink(w, 'held')).toMatchObject({ state: 'refused', reason: 'the opening balance already holds it' });
    expect(await transferLink(w, 'carried')).toMatchObject({ state: 'landed', business_date: OPENED });
  });

  it('a December transfer on a day with a sales report is still a plain transfer, not a handover', async () => {
    const w = await world();
    await replay(w, [report(w, DEC31), transfer(w, 'carried', DEC31, 'cash__cashier', 'cash__office', 200, '2026-01-02')], ['cash_transfer']);
    expect(await transferLink(w, 'carried')).toMatchObject({ state: 'landed', business_date: '2026-01-02' });
  });

  it('a store with no posted opening balance refuses such a transfer in a plain sentence', async () => {
    const w = await world({ opening: false });
    await replay(w, [transfer(w, 'carried', DEC31, 'cash__cashier', 'cash__office', 200, '2026-01-02')], ['cash_transfer']);
    expect((await transferLink(w, 'carried'))!.reason).toContain('has no posted opening balance');
    expect(await count(w, 'money_transfers')).toBe(0);
  });
});
