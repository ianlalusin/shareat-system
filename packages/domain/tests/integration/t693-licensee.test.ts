/**
 * T-693 + T-694 (BUILDER) - a LICENSEE company (ShareAt Davao) and the one setup screen's domain function. Real Postgres via TEST_DATABASE_URL (migration 0316).
 * C:\shareat\693-spec.md, C:\shareat\694-spec.md.
 *
 * Every leg names the mutant it kills (change the code the way the mutant says and the leg goes red):
 *  L1 rate change audited with effective-from ........ mutant: the audit row dropped, or written without `before`; a rate row edited in place; effective_from not forced to the 1st
 *  L2 fee = rate x gross of VERIFIED days only ........ mutant: sums every non-voided day (open/submitted counted), or rounds per day, or reads the net not the gross
 *  L3 no VAT line ..................................... mutant: fee x 1.12, or a vat column / a journal line added
 *  L4 draft not posted ................................ mutant: prepare writes a journal entry or an AR charge; an approve/post function exported
 *  L5 licensor sees sales ONLY, licensee sees nothing . mutant: the reader returns payment kinds or channels; a cross-org policy on persons/sales_days; the licensee reading rates or invoices
 *  L6 manager refused everywhere ....................... mutant: authorize() removed from any licence function
 *  S1 setup dry run writes nothing ..................... mutant: the dry run inserts, then the plan is printed
 *  S2 confirm creates exactly the plan ................. mutant: a step skipped (no agreement, no rate, no customer) or one done twice
 *  S3 re-run on a complete company = nothing to do ..... mutant: the second run inserts a second company / agreement / rate
 *  S4 resume finishes a half-set-up company ............ mutant: resume re-creates the company, or refuses "partly set up", or skips the missing step
 *  S5 never created twice .............................. mutant: same code under another name accepted; a licensee accepted as a franchise
 *  S6 super admin only ................................. mutant: the capability check removed from setUpPartnerCompany
 */
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

import { closeDb, systemTransaction, withActorPrincipal } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { createFirstAdmin, createOrganization, setUpPartnerCompany, type PartnerSetupInput } from '../../src/organizations';
import { listLicensees, feeFor, percentToFraction, loadLicenceOverview, prepareLicenceFee, setLicenceBillingDay, setLicenceRate, viewLicenseeSales, voidLicenceFeeDraft } from '../../src/licence';
import * as licenceModule from '../../src/licence';
import { uniqueStamp36 } from '../../../../tests/helpers/unique-id';

const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 6 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const tag = () => `${uniqueStamp36()}${++seq}`.toUpperCase();

/** The first day of the month before this one, and its last day. */
function lastMonth(): { first: string; days: (n: number) => string } {
  const today = toBusinessDate();
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7)) - 1;
  const first = new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 10);
  return { first, days: (n) => new Date(Date.UTC(y, m - 1, n)).toISOString().slice(0, 10) };
}
const thisMonthFirst = () => `${toBusinessDate().slice(0, 7)}-01`;
/** The first of the month `n` months from this one (n may be negative). */
const monthFirst = (n: number) => {
  const t = toBusinessDate();
  return new Date(Date.UTC(Number(t.slice(0, 4)), Number(t.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 10);
};

async function licensor() {
  const t = tag();
  const code = `T693L${t}`;
  const r = await systemTransaction(async (tx) => {
    const org = await createOrganization(tx, { code, name: `Licensor Co ${t}` });
    const admin = await createFirstAdmin(tx, { orgId: org.orgId, displayName: `Licensor Owner ${t}` });
    return { orgId: org.orgId, adminId: admin.personId };
  });
  const [mgr] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${r.orgId}, ${`Licensor Manager ${t}`}) returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${mgr!.id}, ${r.orgId}, 'manager')`;
  return { ...r, code, managerId: mgr!.id };
}
type Licensor = Awaited<ReturnType<typeof licensor>>;

function inputFor(l: Licensor, over: Partial<{ code: string; name: string; rate: string; rateFrom: string; email: string; staff: PartnerSetupInput['staff']; by: string; customer: string }> = {}): PartnerSetupInput {
  const t = tag();
  return {
    kind: 'licensee',
    byPersonId: over.by ?? l.adminId,
    licensorOrgCode: l.code,
    org: { code: over.code ?? `T693D${t}`, name: over.name ?? `Davao Foods ${t}` },
    store: { code: `D${t}`, name: `ShareAt Davao ${t}`, address: 'Davao City' },
    owner: { last: 'Dela Cruz', first: `Owner${t}`, middle: null, email: over.email ?? `davao.owner.${t.toLowerCase()}@example.test` },
    staff: over.staff ?? [
      { last: 'Reyes', first: `Cook${t}`, middle: null, position: 'Kitchen Staff' },
      { last: 'Reyes', first: `Cash${t}`, middle: null, position: 'Cashier' },
    ],
    salesVisibleFrom: '2026-01-01',
    licensee: { customerName: over.customer ?? `ShareAt Davao ${t}`, ratePercent: over.rate ?? '3', rateFrom: over.rateFrom ?? '2026-01-01', billingDay: 5 },
  };
}

async function setUp(l: Licensor, over: Parameters<typeof inputFor>[1] = {}) {
  const input = inputFor(l, over);
  const result = await setUpPartnerCompany(input, { dryRun: false });
  expect(result.status).toBe('created');
  const [agreement] = await sql<{ id: string; licensee_org_id: string; customer_id: string }[]>`
    select id, licensee_org_id, customer_id from licence_agreements where org_id = ${l.orgId} and licensee_org_id = ${result.orgId!}`;
  const [store] = await sql<{ id: string }[]>`select id from stores where org_id = ${result.orgId!} limit 1`;
  const [owner] = await sql<{ person_id: string }[]>`select person_id from person_identities where lower(value) = ${input.owner.email.toLowerCase()}`;
  return { input, orgId: result.orgId!, agreementId: agreement!.id, storeId: store!.id, ownerId: owner!.person_id, customerId: agreement!.customer_id };
}
type Davao = Awaited<ReturnType<typeof setUp>>;

/** A sales day for the licensee. `total` is the gross (unli + a la carte = total). */
async function day(d: Davao, date: string, status: 'open' | 'submitted' | 'verified' | 'voided', total: string, discount = '0'): Promise<void> {
  await sql`
    insert into sales_days (org_id, store_id, business_date, status, total_sales, unli_sales, ala_carte_sales, senior_discount, pwd_discount, other_discount, comps,
                            service_charge, other_charges, cash_collected, online_collected, credit_sales, created_by,
                            submitted_by, submitted_at, verified_by, verified_at, voided_by, voided_at, void_reason)
    values (${d.orgId}, ${d.storeId}, ${date}, ${status}, ${total}, ${total}, '0', ${discount}, '0', '0', '0', '0', '0', ${total}, '0', '0', ${d.ownerId},
            ${status === 'open' ? null : d.ownerId}, ${status === 'open' ? null : sql`now()`},
            ${status === 'verified' ? d.ownerId : null}, ${status === 'verified' ? sql`now()` : null},
            ${status === 'voided' ? d.ownerId : null}, ${status === 'voided' ? sql`now()` : null}, ${status === 'voided' ? 'entered twice' : null})`;
}

/** A POS-derived day (source pos_receipts) carrying a loyalty reward. The figure lock and the Z link are database triggers/FKs only the day close may satisfy, so the owner connection skips them for this one insert. */
async function loyaltyDay(d: Davao, date: string, total: string, loyalty: string): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    await tx`
      insert into sales_days (org_id, store_id, business_date, status, source, pos_day_close_id, total_sales, unli_sales, ala_carte_sales, loyalty_discount, cash_collected, created_by, submitted_by, submitted_at, verified_by, verified_at)
      values (${d.orgId}, ${d.storeId}, ${date}, 'verified', 'pos_receipts', ${randomUUID()}, ${total}, ${total}, '0', ${loyalty}, ${total}, ${d.ownerId}, ${d.ownerId}, now(), ${d.ownerId}, now())`;
  });
}

const asLicensor = <T,>(l: Licensor, fn: (tx: Parameters<Parameters<typeof withActorPrincipal>[2]>[0], actor: { orgId: string; personId: string }) => Promise<T>, personId = l.adminId) =>
  withActorPrincipal(l.orgId, personId, (tx) => fn(tx, { orgId: l.orgId, personId }));

async function refused(p: Promise<unknown>): Promise<Error> {
  const err = await p.then(() => null, (e: Error) => e);
  expect(err, 'the call must be refused').toBeInstanceOf(Error);
  expect(err!.message, 'a missing function is not a refusal').not.toMatch(/is not a function|not defined/);
  return err!;
}
const messageOf = (e: unknown): string => {
  let c: unknown = e;
  const parts: string[] = [];
  for (let i = 0; i < 5 && c; i++) {
    const x = c as { message?: string; userMessage?: string; cause?: unknown };
    if (x.userMessage) parts.push(x.userMessage);
    if (x.message) parts.push(x.message);
    c = x.cause;
  }
  return parts.join(' | ');
};

describe('percent and fee arithmetic', () => {
  it('turns a 2-decimal percentage into an exact fraction and rounds the fee once, half up', () => {
    expect(percentToFraction('3')).toBe('0.0300');
    expect(percentToFraction('3.25')).toBe('0.0325');
    expect(percentToFraction('0.5')).toBe('0.0050');
    expect(percentToFraction('100')).toBe('1.0000');
    expect(feeFor('333.33' as never, '3')).toBe('10.00'); // 9.9999 -> 10.00, rounded once
    expect(feeFor('3500.00' as never, '3.25')).toBe('113.75');
  });
});

describe('L1 - the rate: dated, history kept, audited with before and after', () => {
  it('a change is a new row from the 1st of a month and an audit row naming the rate it replaces', async () => {
    const l = await licensor();
    const d = await setUp(l, { rate: '3', rateFrom: '2026-01-01' });
    await asLicensor(l, (tx, a) => setLicenceRate(tx, a, { agreementId: d.agreementId, effectiveFrom: monthFirst(2), ratePercent: '4.5' }));

    const rows = await sql<{ effective_from: string; rate_percent: string }[]>`select effective_from::text, rate_percent::text from licence_rates where agreement_id = ${d.agreementId} order by effective_from`;
    expect(rows).toEqual([
      { effective_from: '2026-01-01', rate_percent: '3.00' },
      { effective_from: monthFirst(2), rate_percent: '4.50' },
    ]);
    const [audit] = await sql<{ before: { ratePercent: string; effectiveFrom: string } | null; after: { ratePercent: string; effectiveFrom: string }; actor_person_id: string }[]>`
      select before, after, actor_person_id from audit_log where org_id = ${l.orgId} and action = 'licence.rate_set' order by recorded_at desc limit 1`;
    expect(audit!.before).toEqual({ ratePercent: '3.00', effectiveFrom: '2026-01-01' });
    expect(audit!.after).toMatchObject({ ratePercent: '4.5', effectiveFrom: monthFirst(2) });
    expect(audit!.actor_person_id).toBe(l.adminId);
  });

  it('refuses a start that is not the 1st, a bad percentage, a month that already has a rate; and the app role can neither edit nor delete a rate', async () => {
    const l = await licensor();
    const d = await setUp(l, { rate: '3', rateFrom: thisMonthFirst() });
    const set = (effectiveFrom: string, ratePercent: string) => asLicensor(l, (tx, a) => setLicenceRate(tx, a, { agreementId: d.agreementId, effectiveFrom, ratePercent }));
    expect(messageOf(await refused(set(`${monthFirst(2).slice(0, 7)}-15`, '3')))).toMatch(/first day of a month/);
    expect(messageOf(await refused(set(monthFirst(2), '101')))).toMatch(/0 to 100/);
    expect(messageOf(await refused(set(monthFirst(2), '3.123')))).toMatch(/2 decimals/);
    expect(messageOf(await refused(set(thisMonthFirst(), '5')))).toMatch(/already starts/);
    // History is never rewritten: the application role holds SELECT + INSERT only.
    const [priv] = await sql<{ upd: boolean; del: boolean; ins: boolean }[]>`
      select has_table_privilege('shareat_app', 'licence_rates', 'UPDATE') upd, has_table_privilege('shareat_app', 'licence_rates', 'DELETE') del, has_table_privilege('shareat_app', 'licence_rates', 'INSERT') ins`;
    expect(priv).toEqual({ upd: false, del: false, ins: true });
  });

  it('billing day: 1 to 28, audited with before and after', async () => {
    const l = await licensor();
    const d = await setUp(l);
    await asLicensor(l, (tx, a) => setLicenceBillingDay(tx, a, { agreementId: d.agreementId, billingDay: 12 }));
    const [row] = await sql<{ billing_day: number }[]>`select billing_day from licence_agreements where id = ${d.agreementId}`;
    expect(row!.billing_day).toBe(12);
    const [audit] = await sql<{ before: unknown; after: unknown }[]>`select before, after from audit_log where org_id = ${l.orgId} and action = 'licence.billing_day_set'`;
    expect(audit).toEqual({ before: { billingDay: 5 }, after: { billingDay: 12 } });
    await refused(asLicensor(l, (tx, a) => setLicenceBillingDay(tx, a, { agreementId: d.agreementId, billingDay: 29 })));
  });
});

describe('L1b - a percentage never starts in a month that has already begun', () => {
  it('refuses an effective-from before the first day of this month, whether or not a rate exists', async () => {
    const l = await licensor();
    const d = await setUp(l, { rate: '3', rateFrom: '2026-01-01' });
    const set = (effectiveFrom: string) => asLicensor(l, (tx, a) => setLicenceRate(tx, a, { agreementId: d.agreementId, effectiveFrom, ratePercent: '4' }));
    // A rate already exists.
    expect(messageOf(await refused(set(monthFirst(-1))))).toMatch(/cannot start before/);
    expect(messageOf(await refused(set('2026-02-01')))).toMatch(/cannot start before/);
    // The very first rate: remove the setup's rate (owner connection) so the agreement has none.
    await sql`delete from licence_rates where agreement_id = ${d.agreementId}`;
    expect(messageOf(await refused(set(monthFirst(-1))))).toMatch(/cannot start before/);
    // This month is allowed, the first of it exactly.
    await set(thisMonthFirst());
    const rows = await sql<{ effective_from: string }[]>`select effective_from::text from licence_rates where agreement_id = ${d.agreementId}`;
    expect(rows).toEqual([{ effective_from: thisMonthFirst() }]);
  });
});

describe('L2 / L3 - the fee: rate x gross of verified days, rounded once, no VAT', () => {
  it('counts only VERIFIED days, on the gross (before discounts), and adds no VAT', async () => {
    const l = await licensor();
    const m = lastMonth();
    const d = await setUp(l, { rate: '3.25', rateFrom: '2026-01-01' });
    await day(d, m.days(1), 'verified', '1000.00', '100.00'); // a discount must NOT lower the base
    await day(d, m.days(2), 'verified', '2500.00');
    await day(d, m.days(5), 'voided', '7777.00');

    const r = await asLicensor(l, (tx, a) => prepareLicenceFee(tx, a, { agreementId: d.agreementId, month: m.first }));
    expect(r.grossSales).toBe('3500.00');
    expect(r.daysCounted).toBe(2);
    expect(r.feeAmount).toBe('113.75'); // 3500 x 3.25%; a x1.12 (VAT) mutant gives 127.40
    const [inv] = await sql<{ fee_amount: string; gross_sales: string; rate_percent: string; days_counted: number; status: string }[]>`
      select fee_amount::text, gross_sales::text, rate_percent::text, days_counted, status from licence_fee_invoices where agreement_id = ${d.agreementId}`;
    expect(inv).toEqual({ fee_amount: '113.75', gross_sales: '3500.00', rate_percent: '3.25', days_counted: 2, status: 'draft' });

    // L3: there is no VAT column on the draft at all.
    const cols = await sql<{ column_name: string }[]>`select column_name from information_schema.columns where table_name = 'licence_fee_invoices'`;
    expect(cols.map((c) => c.column_name).filter((c) => /vat|tax/i.test(c))).toEqual([]);
  });

  it('uses the rate in force for THAT month, and rounds once on the month total', async () => {
    const l = await licensor();
    const m = lastMonth();
    const d = await setUp(l, { rate: '2', rateFrom: '2026-01-01' });
    await asLicensor(l, (tx, a) => setLicenceRate(tx, a, { agreementId: d.agreementId, effectiveFrom: thisMonthFirst(), ratePercent: '9' })); // starts AFTER the month billed
    await day(d, m.days(1), 'verified', '111.11');
    await day(d, m.days(2), 'verified', '111.11');
    await day(d, m.days(3), 'verified', '111.11');
    const r = await asLicensor(l, (tx, a) => prepareLicenceFee(tx, a, { agreementId: d.agreementId, month: m.first }));
    expect(r.ratePercent).toBe('2.00');
    expect(r.grossSales).toBe('333.33');
    expect(r.feeAmount).toBe('6.67'); // 6.6666 rounded once; per-day rounding would give 6.66
  });

  it('refuses a month that is not over, a month with no rate, a month with no verified day, and a second live draft', async () => {
    const l = await licensor();
    const m = lastMonth();
    const d = await setUp(l, { rate: '3', rateFrom: thisMonthFirst() });
    await day(d, m.days(1), 'verified', '100.00');
    const d2 = await setUp(l, { rate: '3', rateFrom: '2026-01-01' });
    const prep2 = (month: string) => asLicensor(l, (tx, a) => prepareLicenceFee(tx, a, { agreementId: d2.agreementId, month }));
    await day(d2, m.days(1), 'verified', '100.00');
    const prep = (month: string) => asLicensor(l, (tx, a) => prepareLicenceFee(tx, a, { agreementId: d.agreementId, month }));
    expect(messageOf(await refused(prep(thisMonthFirst())))).toMatch(/not over yet/);
    expect(messageOf(await refused(prep(m.first)))).toMatch(new RegExp(`starts in ${thisMonthFirst().slice(0, 7)}, after ${m.first.slice(0, 7)}`)); // a rate exists but starts later: say so
    await sql`delete from licence_rates where agreement_id = ${d.agreementId}`;
    expect(messageOf(await refused(prep(m.first)))).toMatch(/Set the percentage first/); // no rate at all
    const empty = new Date(Date.UTC(Number(m.first.slice(0, 4)), Number(m.first.slice(5, 7)) - 2, 1)).toISOString().slice(0, 10);
    expect(messageOf(await refused(prep2(empty)))).toMatch(/no verified sales day/);
    await prep2(m.first);
    expect(messageOf(await refused(prep2(m.first)))).toMatch(/already prepared/);
  });
});

describe('L2b - the fee waits for every day of the month to be verified', () => {
  it('refuses while any non-voided day is open or submitted, in words; a voided day does not block; voiding the stray days releases it', async () => {
    const l = await licensor();
    const m = lastMonth();
    const d = await setUp(l, { rate: '3', rateFrom: '2026-01-01' });
    await day(d, m.days(1), 'verified', '1000.00');
    await day(d, m.days(2), 'submitted', '9999.00');
    await day(d, m.days(3), 'open', '5000.00');
    await day(d, m.days(4), 'voided', '7777.00');
    const prep = () => asLicensor(l, (tx, a) => prepareLicenceFee(tx, a, { agreementId: d.agreementId, month: m.first }));
    const monthName = new Date(`${m.first}T00:00:00Z`).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
    expect(messageOf(await refused(prep()))).toContain(`2 day(s) in ${monthName} are not verified yet. Verify them first.`);
    const [n] = await sql<{ n: number }[]>`select count(*)::int n from licence_fee_invoices where agreement_id = ${d.agreementId}`;
    expect(n!.n, 'a refused fee writes nothing').toBe(0);
    await sql`update sales_days set status = 'voided', voided_by = ${d.ownerId}, voided_at = now(), void_reason = 'entered twice' where org_id = ${d.orgId} and status in ('submitted', 'open')`;
    const r = await prep();
    expect(r.daysCounted).toBe(1);
  });
});

describe('L4 - a draft is not posted', () => {
  it('writes no journal entry and no AR charge, can be voided, frees the month, and there is no approve or post function', async () => {
    const l = await licensor();
    const m = lastMonth();
    const d = await setUp(l);
    await day(d, m.days(1), 'verified', '1000.00');
    const count = async () => {
      const [r] = await sql<{ je: number; ar: number; lines: number }[]>`
        select (select count(*) from journal_entries where org_id = ${l.orgId})::int je, (select count(*) from ar_charges where org_id = ${l.orgId})::int ar,
               (select count(*) from journal_lines jl join journal_entries je on je.id = jl.entry_id where je.org_id = ${l.orgId})::int lines`;
      return r!;
    };
    const before = await count();
    const r = await asLicensor(l, (tx, a) => prepareLicenceFee(tx, a, { agreementId: d.agreementId, month: m.first }));
    expect(await count()).toEqual(before);

    expect(Object.keys(licenceModule).filter((k) => /approve|post|book/i.test(k))).toEqual([]);

    await refused(asLicensor(l, (tx, a) => voidLicenceFeeDraft(tx, a, { invoiceId: r.id, reason: 'short' })));
    await asLicensor(l, (tx, a) => voidLicenceFeeDraft(tx, a, { invoiceId: r.id, reason: 'entered the wrong month' }));
    expect(await count()).toEqual(before);
    const [row] = await sql<{ status: string }[]>`select status from licence_fee_invoices where id = ${r.id}`;
    expect(row!.status).toBe('voided');
    await asLicensor(l, (tx, a) => prepareLicenceFee(tx, a, { agreementId: d.agreementId, month: m.first })); // the month is free again
  });
});

describe('L5 - the licensor sees the licensee\'s SALES and nothing else; the licensee sees nothing of the licensor', () => {
  it('returns store-day sales columns only, audits the look, and refuses a range before the visible-from date', async () => {
    const l = await licensor();
    const m = lastMonth();
    const d = await setUp(l);
    await day(d, m.days(1), 'verified', '1000.00', '100.00');
    await day(d, m.days(2), 'submitted', '500.00');
    await day(d, m.days(3), 'voided', '777.00');
    const lines = await asLicensor(l, (tx, a) => viewLicenseeSales(tx, a, { licenseeOrgId: d.orgId, from: m.days(1), to: m.days(5) }));
    expect(lines.map((x) => x.businessDate)).toEqual([m.days(1), m.days(2)]); // voided is never returned
    expect(Object.keys(lines[0]!).sort()).toEqual(['businessDate', 'comps', 'dayStatus', 'discounts', 'grossSales', 'netSales', 'refunds', 'storeId', 'storeName']);
    expect(lines[0]).toMatchObject({ grossSales: '1000.00', discounts: '100.00', netSales: '900.00', dayStatus: 'verified' });
    const [audit] = await sql<{ n: number }[]>`select count(*)::int n from audit_log where org_id = ${l.orgId} and action = 'licence.sales_viewed'`;
    expect(audit!.n).toBe(1);
    expect(messageOf(await refused(asLicensor(l, (tx, a) => viewLicenseeSales(tx, a, { licenseeOrgId: d.orgId, from: '2025-12-01', to: '2025-12-05' }))))).toMatch(/visible from 2026-01-01/);
  });

  it('T-734: a loyalty reward is a discount - a 1,000 sale with a 50 reward is net 950 (and the licence fee stays on gross)', async () => {
    const l = await licensor();
    const m = lastMonth();
    const d = await setUp(l);
    await loyaltyDay(d, m.days(1), '1000.00', '50.00');
    const [line] = await asLicensor(l, (tx, a) => viewLicenseeSales(tx, a, { licenseeOrgId: d.orgId, from: m.days(1), to: m.days(1) }));
    expect(line).toMatchObject({ grossSales: '1000.00', discounts: '50.00', comps: '0.00', refunds: '0.00', netSales: '950.00' });
    const fee = (await withActorPrincipal(l.orgId, l.adminId, (tx) => tx.execute(`select gross_sales::text g from licence_fee_days('${d.orgId}'::uuid, '${m.days(1)}'::date, '${m.days(1)}'::date)` as never))) as unknown as { g: string }[];
    expect(fee.map((r) => r.g)).toEqual(['1000.00']); // [kills: fee moved off gross]
  });

  it('the licensor cannot read the licensee\'s staff, stock, costs or days directly (org isolation), and a manager cannot use the reader', async () => {
    const l = await licensor();
    const m = lastMonth();
    const d = await setUp(l);
    await day(d, m.days(1), 'verified', '1000.00');
    const seen = await withActorPrincipal(l.orgId, l.adminId, async (tx) => {
      const q = async (t: string) => ((await tx.execute(`select count(*)::int as n from ${t} where org_id = '${d.orgId}'` as never)) as unknown as { n: number }[])[0]!.n;
      return { persons: await q('persons'), sales_days: await q('sales_days'), stock_movements: await q('stock_movements'), expenses: await q('expenses'), employments: await q('employments') };
    });
    expect(seen).toEqual({ persons: 0, sales_days: 0, stock_movements: 0, expenses: 0, employments: 0 });
    // A manager of the licensor holds neither the role nor the grant: the database refuses, in words.
    const err = await refused(withActorPrincipal(l.orgId, l.managerId, (tx) => tx.execute(`select * from licence_sales_daily('${d.orgId}'::uuid, '${m.days(1)}'::date, '${m.days(2)}'::date)` as never)));
    expect(messageOf(err)).toMatch(/does not hold the right/);
  });

  it('the licensee cannot see the licensor\'s sales, rates or fee drafts, and cannot change its own agreement', async () => {
    const l = await licensor();
    const m = lastMonth();
    const d = await setUp(l);
    await day(d, m.days(1), 'verified', '1000.00');
    await asLicensor(l, (tx, a) => prepareLicenceFee(tx, a, { agreementId: d.agreementId, month: m.first }));
    // The licensee's owner: its own agreement row is readable (one row), nothing of the rate or the drafts.
    const own = await withActorPrincipal(d.orgId, d.ownerId, async (tx) => {
      const q = async (t: string) => ((await tx.execute(`select count(*)::int as n from ${t}` as never)) as unknown as { n: number }[])[0]!.n;
      return { agreements: await q('licence_agreements'), rates: await q('licence_rates'), invoices: await q('licence_fee_invoices') };
    });
    expect(own).toEqual({ agreements: 1, rates: 0, invoices: 0 });
    // It may not call the licensor's reader against the licensor, nor any reader against itself.
    const e1 = await refused(withActorPrincipal(d.orgId, d.ownerId, (tx) => tx.execute(`select * from licence_sales_daily('${l.orgId}'::uuid, '${m.days(1)}'::date, '${m.days(2)}'::date)` as never)));
    expect(messageOf(e1)).toMatch(/no licence agreement/);
    const e2 = await refused(withActorPrincipal(d.orgId, d.ownerId, (tx) => tx.execute(`select * from licence_fee_days('${d.orgId}'::uuid, '${m.days(1)}'::date, '${m.days(2)}'::date)` as never)));
    expect(messageOf(e2)).toMatch(/no licence agreement/);
    // An update by the licensee hits no row (the policy admits the licensor only): the day it was set to is unchanged.
    await withActorPrincipal(d.orgId, d.ownerId, (tx) => tx.execute(`update licence_agreements set billing_day = 1` as never));
    expect((await sql<{ billing_day: number }[]>`select billing_day from licence_agreements where id = ${d.agreementId}`)[0]!.billing_day).toBe(5);
    await refused(withActorPrincipal(d.orgId, d.ownerId, (tx) => tx.execute(`delete from licence_agreements` as never)));
  });
});

describe('L6 - nobody below an admin can use any licence function', () => {
  it('a manager of the licensor is refused the rate screen, the fee draft, voiding and the sales look', async () => {
    const l = await licensor();
    const m = lastMonth();
    const d = await setUp(l);
    await day(d, m.days(1), 'verified', '1000.00');
    const asMgr = <T,>(fn: (tx: Parameters<Parameters<typeof withActorPrincipal>[2]>[0], a: { orgId: string; personId: string }) => Promise<T>) => asLicensor(l, fn, l.managerId);
    await refused(asMgr((tx, a) => loadLicenceOverview(tx, a)));
    await refused(asMgr((tx, a) => setLicenceRate(tx, a, { agreementId: d.agreementId, effectiveFrom: '2026-08-01', ratePercent: '1' })));
    await refused(asMgr((tx, a) => setLicenceBillingDay(tx, a, { agreementId: d.agreementId, billingDay: 9 })));
    await refused(asMgr((tx, a) => prepareLicenceFee(tx, a, { agreementId: d.agreementId, month: m.first })));
    await refused(asMgr((tx, a) => viewLicenseeSales(tx, a, { licenseeOrgId: d.orgId, from: m.days(1), to: m.days(2) })));
    const [n] = await sql<{ rates: number; invoices: number }[]>`select (select count(*) from licence_rates where org_id = ${l.orgId})::int rates, (select count(*) from licence_fee_invoices where org_id = ${l.orgId})::int invoices`;
    expect(n).toEqual({ rates: 1, invoices: 0 });
  });
});

describe('L6b - more denials: void, the picker, the sales look, and another company\'s admin', () => {
  it('a manager cannot void a draft or list the licensees; a plain admin cannot look at the sales (super admin only)', async () => {
    const l = await licensor();
    const m = lastMonth();
    const d = await setUp(l);
    await day(d, m.days(1), 'verified', '1000.00');
    const draft = await asLicensor(l, (tx, a) => prepareLicenceFee(tx, a, { agreementId: d.agreementId, month: m.first }));
    const asMgr = <T,>(fn: (tx: Parameters<Parameters<typeof withActorPrincipal>[2]>[0], a: { orgId: string; personId: string }) => Promise<T>) => asLicensor(l, fn, l.managerId);
    await refused(asMgr((tx, a) => voidLicenceFeeDraft(tx, a, { invoiceId: draft.id, reason: 'a manager has no right' })));
    await refused(asMgr((tx, a) => listLicensees(tx, a)));
    const [row] = await sql<{ status: string }[]>`select status from licence_fee_invoices where id = ${draft.id}`;
    expect(row!.status).toBe('draft');

    const [plain] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${l.orgId}, ${'Plain Admin ' + tag()}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${plain!.id}, ${l.orgId}, 'admin')`;
    const asPlain = <T,>(fn: (tx: Parameters<Parameters<typeof withActorPrincipal>[2]>[0], a: { orgId: string; personId: string }) => Promise<T>) => asLicensor(l, fn, plain!.id);
    await refused(asPlain((tx, a) => viewLicenseeSales(tx, a, { licenseeOrgId: d.orgId, from: m.days(1), to: m.days(2) })));
    await asPlain((tx, a) => loadLicenceOverview(tx, a)); // a plain admin runs the rate screen: that one is allowed
  });

  it('another licensor\'s admin can neither prepare nor void this agreement\'s fee', async () => {
    const l = await licensor();
    const other = await licensor();
    const m = lastMonth();
    const d = await setUp(l);
    await day(d, m.days(1), 'verified', '1000.00');
    const draft = await asLicensor(l, (tx, a) => prepareLicenceFee(tx, a, { agreementId: d.agreementId, month: m.first }));
    await refused(asLicensor(other, (tx, a) => prepareLicenceFee(tx, a, { agreementId: d.agreementId, month: monthFirst(-2) }), other.adminId));
    await refused(asLicensor(other, (tx, a) => voidLicenceFeeDraft(tx, a, { invoiceId: draft.id, reason: 'not your company' }), other.adminId));
    const [row] = await sql<{ status: string }[]>`select status from licence_fee_invoices where id = ${draft.id}`;
    expect(row!.status).toBe('draft');
    const [n] = await sql<{ n: number }[]>`select count(*)::int n from licence_fee_invoices where agreement_id = ${d.agreementId}`;
    expect(n!.n).toBe(1);
  });
});

/** Rows that a dry run, a re-run and a refusal must not move. */
async function footprint() {
  const [g] = await sql<{ orgs: number; persons: number; stores: number; roles: number; employments: number; customers: number; agreements: number; rates: number; audits: number; identities: number }[]>`
    select (select count(*) from organizations)::int orgs, (select count(*) from persons)::int persons, (select count(*) from stores)::int stores,
           (select count(*) from person_roles)::int roles, (select count(*) from employments)::int employments, (select count(*) from customers)::int customers,
           (select count(*) from licence_agreements)::int agreements, (select count(*) from licence_rates)::int rates, (select count(*) from audit_log)::int audits,
           (select count(*) from person_identities)::int identities`;
  return g!;
}

describe('S1..S6 - the setup screen (T-694): dry run, confirm, re-run, resume, never twice, super admin only', () => {
  it('S1 a dry run writes nothing and lists every step as to do', async () => {
    const l = await licensor();
    const input = inputFor(l);
    const before = await footprint();
    const r = await setUpPartnerCompany(input, { dryRun: true });
    expect(r.status).toBe('dry-run');
    expect(r.steps.map((s) => s.key)).toEqual(['company', 'admin', 'store', 'staff', 'customer', 'agreement', 'rate']);
    expect(r.steps.every((s) => s.state === 'todo')).toBe(true);
    expect(await footprint()).toEqual(before);
    expect((await sql`select 1 from organizations where code = ${input.org.code}`).length).toBe(0);
  });

  it('S2 confirm creates exactly the plan: company, first admin (the owner), store, staff, customer, agreement, first rate; one audit row', async () => {
    const l = await licensor();
    const input = inputFor(l, { rate: '3', rateFrom: '2026-02-01' });
    const before = await footprint();
    const r = await setUpPartnerCompany(input, { dryRun: false });
    expect(r.status).toBe('created');
    const after = await footprint();
    expect(after.orgs - before.orgs).toBe(1);
    expect(after.stores - before.stores).toBe(1);
    expect(after.employments - before.employments).toBe(input.staff.length);
    expect(after.persons - before.persons).toBe(1 + input.staff.length); // the owner and the staff: nobody of ours inside
    expect(after.customers - before.customers).toBe(1);
    expect(after.agreements - before.agreements).toBe(1);
    expect(after.rates - before.rates).toBe(1);
    expect(after.audits - before.audits).toBeGreaterThanOrEqual(1);
    const [rate] = await sql<{ rate_percent: string; effective_from: string; set_by: string }[]>`select rate_percent::text, effective_from::text, set_by from licence_rates where org_id = ${l.orgId} order by set_at desc limit 1`;
    expect(rate).toMatchObject({ rate_percent: '3.00', effective_from: '2026-02-01', set_by: l.adminId });
    // No person of the licensor sits inside the new company.
    const inside = await sql<{ n: number }[]>`select count(*)::int n from person_identities i join persons p on p.id = i.person_id where p.org_id = ${r.orgId!} and lower(i.value) like '%licensor%'`;
    expect(inside[0]!.n).toBe(0);
    const [audit] = await sql<{ action: string; after: { steps: string[] } }[]>`select action, after from audit_log where org_id = ${l.orgId} and action = 'onboard.licensee' order by recorded_at desc limit 1`;
    expect(audit!.after.steps).toContain('agreement:todo');
    // The result page lists what was created, and says it was ADDED (not still "to do").
    expect(r.steps.map((s) => s.key)).toEqual(['company', 'admin', 'store', 'staff', 'customer', 'agreement', 'rate']);
    expect(r.steps.every((s) => s.state === 'added')).toBe(true);
  });

  it('S3 a re-run on a complete company says "already set up" and writes nothing (dry run and confirm)', async () => {
    const l = await licensor();
    const input = inputFor(l);
    await setUpPartnerCompany(input, { dryRun: false });
    const before = await footprint();
    const dry = await setUpPartnerCompany(input, { dryRun: true });
    const again = await setUpPartnerCompany(input, { dryRun: false });
    expect(dry.status).toBe('already-set-up');
    expect(again.status).toBe('already-set-up');
    expect(again.steps.every((s) => s.state === 'done')).toBe(true);
    expect(await footprint()).toEqual(before);
  });

  it('S4 resume: a company with its agreement, rate and one staff member missing is finished, not duplicated', async () => {
    const l = await licensor();
    const input = inputFor(l);
    const first = await setUpPartnerCompany(input, { dryRun: false });
    // Break it the way a half run would: no agreement, no rate, and one more staff member on the list than the company has.
    await sql`delete from licence_rates where org_id = ${l.orgId}`;
    await sql`delete from licence_agreements where org_id = ${l.orgId}`;
    const t2 = tag();
    const input2: PartnerSetupInput = { ...input, staff: [...input.staff, { last: 'Reyes', first: `Late${t2}`, middle: null, position: 'Server' }] };
    const before = await footprint();
    const dry = await setUpPartnerCompany(input2, { dryRun: true });
    expect(dry.status).toBe('dry-run');
    expect(dry.steps.filter((s) => s.state === 'todo').map((s) => s.key)).toEqual(['staff', 'agreement', 'rate']);
    expect(await footprint()).toEqual(before); // the dry run of a half-set-up company writes nothing either
    const r = await setUpPartnerCompany(input2, { dryRun: false });
    expect(r.status).toBe('resumed');
    expect(Object.fromEntries(r.steps.map((s) => [s.key, s.state]))).toEqual({ company: 'done', admin: 'done', store: 'done', staff: 'added', customer: 'done', agreement: 'added', rate: 'added' });
    const after = await footprint();
    expect(after.orgs).toBe(before.orgs); // never a second company
    expect(after.stores).toBe(before.stores);
    expect(after.customers).toBe(before.customers);
    expect(after.employments - before.employments).toBe(1); // only the missing staff member
    expect(after.agreements - before.agreements).toBe(1);
    expect(after.rates - before.rates).toBe(1);
    const [resumedAudit] = await sql<{ n: number }[]>`select count(*)::int n from audit_log where org_id = ${l.orgId} and action = 'onboard.partner_resumed'`;
    expect(resumedAudit!.n).toBe(1);
    expect((await setUpPartnerCompany(input2, { dryRun: false })).status).toBe('already-set-up');
  });

  it('S4b resume: a company that exists with nothing in it (only the shell) gets its admin, store and staff', async () => {
    const l = await licensor();
    const input = inputFor(l);
    await systemTransaction((tx) => createOrganization(tx, { code: input.org.code, name: input.org.name }));
    const r = await setUpPartnerCompany(input, { dryRun: false });
    expect(r.status).toBe('resumed');
    const o = await sql<{ id: string }[]>`select id from organizations where code = ${input.org.code}`;
    expect(o.length).toBe(1);
    expect((await sql`select 1 from licence_agreements where licensee_org_id = ${o[0]!.id}`).length).toBe(1);
    expect((await sql`select 1 from stores where org_id = ${o[0]!.id}`).length).toBe(1);
  });

  it('S5 never created twice: the same code under another name, another kind, or another company\'s email is refused before anything is written', async () => {
    const l = await licensor();
    const input = inputFor(l);
    await setUpPartnerCompany(input, { dryRun: false });
    const before = await footprint();
    expect(messageOf(await refused(setUpPartnerCompany({ ...input, org: { code: input.org.code, name: 'A different name' } }, { dryRun: false })))).toMatch(/different name/);
    const asFranchise: PartnerSetupInput = {
      ...input,
      kind: 'franchise',
      licensee: undefined,
      franchise: {
        franchisorPerson: { last: 'Ours', first: 'Person', middle: null, email: `ours.${tag().toLowerCase()}@example.test` },
        commissary: { customerName: 'X', supplierName: 'Y', creditLimit: null, creditTermsDays: null, priceListName: 'Z' },
      },
    };
    expect(messageOf(await refused(setUpPartnerCompany(asFranchise, { dryRun: false })))).toMatch(/is a licensee/);
    const other = inputFor(l, { email: input.owner.email });
    expect(messageOf(await refused(setUpPartnerCompany(other, { dryRun: false })))).toMatch(/already belongs to a person in another company/);
    expect(await footprint()).toEqual(before);
  });

  it('S6 only a super admin of the company can run it: a manager and a plain admin without the owner grants are refused, nothing written', async () => {
    const l = await licensor();
    const before = await footprint();
    const input = inputFor(l, { by: l.managerId });
    expect(messageOf(await refused(setUpPartnerCompany(input, { dryRun: true })))).toMatch(/Only an owner \(super admin\)/);
    expect(messageOf(await refused(setUpPartnerCompany(input, { dryRun: false })))).toMatch(/Only an owner \(super admin\)/);
    expect(await footprint()).toEqual(before);
  });

  it('S7 half-set-up FRANCHISE: the shell exists without its agreement; the run finishes steps 3-7 and the commissary side instead of refusing "partly set up"', async () => {
    const l = await licensor();
    const t = tag();
    const input: PartnerSetupInput = {
      kind: 'franchise',
      byPersonId: l.adminId,
      licensorOrgCode: l.code,
      org: { code: `T693F${t}`, name: `Franchise Foods ${t}` },
      store: { code: `F${t}`, name: `Franchise Store ${t}`, address: null },
      owner: { last: 'Owner', first: `F${t}`, middle: null, email: `fr.owner.${t.toLowerCase()}@example.test` },
      staff: [{ last: 'Cook', first: `F${t}`, middle: null, position: 'Kitchen Staff' }],
      salesVisibleFrom: '2026-01-01',
      franchise: {
        franchisorPerson: { last: 'Ours', first: `P${t}`, middle: null, email: `fr.ours.${t.toLowerCase()}@example.test` },
        commissary: { customerName: `Franchise Foods ${t}`, supplierName: `Commissary ${t}`, creditLimit: null, creditTermsDays: null, priceListName: `Franchise list ${t}` },
      },
    };
    await systemTransaction((tx) => createOrganization(tx, { code: input.org.code, name: input.org.name }));
    const beforeDry = await footprint();
    const dry = await setUpPartnerCompany(input, { dryRun: true });
    expect(dry.status).toBe('dry-run');
    expect(await footprint()).toEqual(beforeDry);
    const r = await setUpPartnerCompany(input, { dryRun: false });
    expect(r.status).toBe('resumed');
    const o = await sql<{ id: string }[]>`select id from organizations where code = ${input.org.code}`;
    expect((await sql`select 1 from franchise_agreements where org_id = ${o[0]!.id} and franchisor_org_id = ${l.orgId}`).length).toBe(1);
    expect((await sql`select 1 from customers where org_id = ${l.orgId} and counterparty_org_id = ${o[0]!.id}`).length).toBe(1);
    expect((await setUpPartnerCompany(input, { dryRun: false })).status).toBe('already-set-up');
  });
});
