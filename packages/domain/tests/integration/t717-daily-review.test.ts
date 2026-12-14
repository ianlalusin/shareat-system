import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';

/**
 * T-717 S1 - the daily review: rules 1-5, the stored digest, the nightly job, the read filter and the acknowledgement. docs/tasks/717-daily-ai-review.md.
 * Real Postgres. Every rule has a test that makes its condition true and proves it fires, and a control that proves it stays quiet; each `[kills: ...]` names the wrong
 * implementation that turns the test red. The day under review is today's Manila date (the rows are created "now"), history rows are back-dated.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { closeDb, dailyReviewRepo, findingsRepo, manilaToday, type Tx } from '@shareat/db';
import { setBusinessRule, acknowledgeDailyHit, readDailyReview, reviewDay, runDailyReview, storeDailyReview, visibleHits, type DailyReviewHit } from '@shareat/domain';
import { authorize } from '@shareat/auth';
import { money } from '@shareat/core/money';
import { world, type World } from './_fixtures/t511-s4-world';
import { asOrg } from './_fixtures/t511-s5-world';

const sql = postgres(url, { max: 8 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (p: string) => `${p}-${Date.now()}-${++seq}`;

async function today(): Promise<string> {
  return asOrg((await w()).orgId, (tx) => manilaToday(tx));
}
let cached: World | null = null;
async function w(): Promise<World> {
  cached ??= await world(sql, 't717');
  return cached;
}
const review = async (day: string): Promise<DailyReviewHit[]> => {
  const x = await w();
  return asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, day));
};
const ofKind = (hits: DailyReviewHit[], kind: string) => hits.filter((h) => h.kind === kind);

async function auditOverride(x: World, storeId: string, who: string, action: string, after: Record<string, string>, daysAgo = 0): Promise<string> {
  const [e] = await sql<{ id: string }[]>`select uuidv7() as id`;
  await sql`
    insert into audit_log (org_id, store_id, actor_person_id, action, entity, entity_id, after, source, category, sensitivity, severity, retention_class, occurred_at)
    values (${x.orgId}, ${storeId}, ${who}, ${action}, 'salary_advances', ${e!.id}, ${sql.json(after)}, 'web', 'money', 'high', 4, 'r10y', now() - ${daysAgo + ' days'}::interval)`;
  return e!.id;
}

describe('rule 1 - daily_override', () => {
  it('a salary advance past the store limit fires, naming who, the amount and the reason; the same row on another day is silent [kills: no day filter, a dropped reason]', async () => {
    const x = await w();
    await auditOverride(x, x.storeA, x.managerA.personId, 'salary_advance.override', { amount: '1500.00', reason: 'family emergency' });
    await auditOverride(x, x.storeA, x.managerA.personId, 'salary_advance.override', { amount: '999.00', reason: 'old one' }, 3);
    const hits = ofKind(await review(await today()), 'daily_override');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ storeId: x.storeA, who: 'Manager A', amount: '1500.00', recordRoute: '/salary-advances' });
    expect(hits[0]!.text).toContain('family emergency');
    expect(hits[0]!.text).toContain('Manager A');
  });
  it('a credit-limit override fires with the overshoot as its amount; a non-override audit action is silent [kills: an action list that is too wide, a wrong amount]', async () => {
    const x = await w();
    await auditOverride(x, x.storeB, x.managerB.personId, 'credit_limit.overridden', { reason: 'regular', owed: '100.00', after: '5200.00', limit: '5000.00' });
    // a routine audit row of the same entity type must not appear
    await auditOverride(x, x.storeB, x.managerB.personId, 'salary_advance.recorded_no_such_action_control', { amount: '1.00' }).catch(() => null);
    const hits = ofKind(await review(await today()), 'daily_override').filter((h) => h.storeId === x.storeB);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.amount).toBe('200.00');
    expect(hits[0]!.recordRoute).toBe('/customers');
  });
  it('a period-lock override that actually got past a CLOSED period fires; one on an open period is silent [kills: the status filter]', async () => {
    const x = await w();
    const [fp] = await sql<{ id: string }[]>`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${x.orgId}, '2020-01-01', '2020-01-31', 'open') returning id`;
    const [fp2] = await sql<{ id: string }[]>`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${x.orgId}, '2020-02-01', '2020-02-29', 'open') returning id`;
    const entry = async (period: string): Promise<string> =>
      sql.begin(async (tx) => {
        const [e] = await tx<{ id: string }[]>`
          insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status) values (${x.orgId}, (select starts_on from fiscal_periods where id = ${period}), ${period}, 'opening_balance', ${uid('src')}, 'draft') returning id`;
        const accts = await tx<{ id: string }[]>`select id from accounts where org_id = ${x.orgId} and code in ('1130', '3900') order by code`;
        await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 1, ${accts[0]!.id}, ${x.storeA}, '5.00', '0')`;
        await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 2, ${accts[1]!.id}, ${x.storeA}, '0', '5.00')`;
        await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
        return e!.id;
      });
    const closed = await entry(fp!.id);
    const open = await entry(fp2!.id);
    await sql`update fiscal_periods set status = 'closed' where id = ${fp!.id}`;
    await sql`insert into period_overrides (org_id, period_id, entry_id, actor_person_id, reason, period_status_at_post) values (${x.orgId}, ${fp!.id}, ${closed}, ${x.admin.personId}, 'late_supplier_invoice', 'closed')`;
    await sql`insert into period_overrides (org_id, period_id, entry_id, actor_person_id, reason, period_status_at_post) values (${x.orgId}, ${fp2!.id}, ${open}, ${x.admin.personId}, 'late_supplier_invoice', 'open')`;
    const hits = (await review(await today())).filter((h) => h.key.startsWith('daily_override:period:'));
    expect(hits).toHaveLength(1);
    expect(hits[0]!.text).toContain('2020-01');
    expect(hits[0]!.recordRoute).toBe('/reports/journal-lines');
  });
});

describe('rule 2 - daily_self_approval', () => {
  async function expense(x: World, o: { creator: string; approver: string | null; status: string }): Promise<string> {
    const [cat] = await sql<{ id: string }[]>`insert into expense_categories (org_id, "group", category, account_code) values (${x.orgId}, 'OPEX', ${uid('cat')}, '6200') returning id`;
    const [sup] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${x.orgId}, ${uid('sup')}, ${x.admin.personId}) returning id`;
    const [inv] = await sql<{ id: string }[]>`
      insert into supplier_invoices (org_id, store_id, supplier_id, invoice_date, total_amount, status, verified_by, verified_at, attested_supplier, attested_invoice, attested_items, attested_price, created_by)
      values (${x.orgId}, ${x.storeA}, ${sup!.id}, '2026-01-01', '9999.00', 'verified', ${x.admin.personId}, now(), true, true, true, true, ${x.managerA.personId}) returning id`;
    const [e] = await sql<{ id: string }[]>`
      insert into expenses (org_id, store_id, business_date, total_amount, category_id, supplier_id, supplier_invoice_id, particulars, status, created_by, approved_by, posted_at)
      values (${x.orgId}, ${x.storeA}, ${await today()}, '750.00', ${cat!.id}, ${sup!.id}, ${inv!.id}, 'test', ${o.status}, ${o.creator}, ${o.approver}, now()) returning id`;
    return e!.id;
  }
  it('an expense recorded and approved by the same person fires; approved by someone else, or still a draft, is silent [kills: approved_by = created_by dropped, status filter dropped]', async () => {
    const x = await w();
    const self = await expense(x, { creator: x.managerA.personId, approver: x.managerA.personId, status: 'posted' });
    const other = await expense(x, { creator: x.managerA.personId, approver: x.admin.personId, status: 'posted' });
    const draft = await expense(x, { creator: x.managerA.personId, approver: x.managerA.personId, status: 'draft' }).catch(() => null);
    const hits = ofKind(await review(await today()), 'daily_self_approval');
    expect(hits.map((h) => h.recordHref)).toContain(`/expenses/${self}`);
    expect(hits.map((h) => h.recordHref)).not.toContain(`/expenses/${other}`);
    if (draft) expect(hits.map((h) => h.recordHref)).not.toContain(`/expenses/${draft}`);
    expect(hits.find((h) => h.recordHref === `/expenses/${self}`)).toMatchObject({ amount: '750.00', who: 'Manager A', recordRoute: '/expenses' });
  });
  it('a sales day submitted and verified by one person fires; two people is silent [kills: submitted_by = verified_by dropped]', async () => {
    const x = await w();
    const day = async (submitter: string, verifier: string, date: string) => {
      const [d] = await sql<{ id: string }[]>`
        insert into sales_days (org_id, store_id, business_date, total_sales, unli_sales, ala_carte_sales, created_by, status, submitted_by, submitted_at, verified_by, verified_at)
        values (${x.orgId}, ${x.storeB}, ${date}, '100.00', '0.00', '100.00', ${submitter}, 'verified', ${submitter}, now(), ${verifier}, now()) returning id`;
      return d!.id;
    };
    const self = await day(x.managerB.personId, x.managerB.personId, '2020-03-01');
    const two = await day(x.managerB.personId, x.admin.personId, '2020-03-02');
    const hits = ofKind(await review(await today()), 'daily_self_approval').map((h) => h.recordHref);
    expect(hits).toContain(`/sales-days/${self}`);
    expect(hits).not.toContain(`/sales-days/${two}`);
  });
  it('a cash request raised and approved by one person fires on its decision day only [kills: decided_on filter, the same-person test]', async () => {
    const x = await w();
    const request = async (approver: string, decided: string) => {
      const [c] = await sql<{ id: string }[]>`
        insert into cash_requests (org_id, store_id, requested_for, purpose, requested_amount, requested_on, status, approved_amount, approved_by, decided_on, created_by)
        values (${x.orgId}, ${x.storeA}, ${x.managerA.personId}, 'supplies', '500.00', ${decided}, 'approved', '500.00', ${approver}, ${decided}, ${x.managerA.personId}) returning id`;
      return c!.id;
    };
    // decideCashRequest stamps approved_by on a REJECT too: a self-rejection is not a self-approval
    const rejected = async (decided: string) => {
      const [c] = await sql<{ id: string }[]>`
        insert into cash_requests (org_id, store_id, requested_for, purpose, requested_amount, requested_on, status, reject_reason, approved_by, decided_on, created_by)
        values (${x.orgId}, ${x.storeA}, ${x.managerA.personId}, 'supplies', '500.00', ${decided}, 'rejected', 'not needed', ${x.managerA.personId}, ${decided}, ${x.managerA.personId}) returning id`;
      return c!.id;
    };
    const t = await today();
    const self = await request(x.managerA.personId, t);
    const other = await request(x.admin.personId, t);
    const old = await request(x.managerA.personId, '2020-01-01');
    const selfRejected = await rejected(t);
    const hits = ofKind(await review(t), 'daily_self_approval').map((h) => h.recordHref);
    expect(hits).not.toContain(`/cash-requests/${selfRejected}`);
    expect(hits).toContain(`/cash-requests/${self}`);
    expect(hits).not.toContain(`/cash-requests/${other}`);
    expect(hits).not.toContain(`/cash-requests/${old}`);
  });
});

describe('rules 3 and 4 - wastage', () => {
  async function wastage(x: World, o: { store?: string; amount: string; daysAgo?: number; resolved?: { by: string; viaSettlement: boolean; disposition: string } }): Promise<string> {
    const store = o.store ?? x.storeA;
    const channel = store === x.storeA ? x.grabA : x.grabB;
    const [d] = await sql<{ id: string }[]>`
      insert into sales_days (org_id, store_id, business_date, total_sales, unli_sales, ala_carte_sales, created_by) values (${x.orgId}, ${store}, ${`2019-${String(1 + (++seq % 12)).padStart(2, '0')}-${String(1 + (seq % 27)).padStart(2, '0')}`}, '1.00', '0.00', '1.00', ${x.admin.personId}) returning id`;
    const [r] = await sql<{ id: string }[]>`
      insert into order_wastages (org_id, store_id, sales_day_id, channel_id, channel, type_mode, amount, reason, created_by, created_at, status, disposition, resolved_by, resolved_at, resolved_by_settlement)
      values (${x.orgId}, ${store}, ${d!.id}, ${channel}, 'Grab', 'tracked', ${o.amount}, 'spilled', ${x.managerA.personId}, now() - ${`${o.daysAgo ?? 0} days`}::interval,
              ${o.resolved ? 'resolved' : 'open'}, ${o.resolved?.disposition ?? null}, ${o.resolved?.by ?? null}, ${o.resolved ? sql`now()` : null}, ${o.resolved?.viaSettlement ?? false}) returning id`;
    return r!.id;
  }
  it('rule 3: platform_paid set by a person fires; set by a settlement, or absorbed, is silent [kills: resolved_by_settlement filter, the disposition filter]', async () => {
    const x = await w();
    const byHand = await wastage(x, { amount: '321.00', resolved: { by: x.managerA.personId, viaSettlement: false, disposition: 'platform_paid' } });
    const viaSettlement = await wastage(x, { amount: '322.00', resolved: { by: x.admin.personId, viaSettlement: true, disposition: 'platform_paid' } });
    const absorbed = await wastage(x, { amount: '323.00', resolved: { by: x.managerA.personId, viaSettlement: false, disposition: 'absorbed' } });
    const hits = ofKind(await review(await today()), 'daily_manual_platform_close');
    expect(hits.map((h) => h.recordHref)).toContain(`/wastage/${byHand}`);
    expect(hits.map((h) => h.recordHref)).not.toContain(`/wastage/${viaSettlement}`);
    expect(hits.map((h) => h.recordHref)).not.toContain(`/wastage/${absorbed}`);
    expect(hits.find((h) => h.recordHref === `/wastage/${byHand}`)).toMatchObject({ amount: '321.00', who: 'Manager A', recordRoute: '/wastage' });
  });
  it('rule 4: above N times the store median fires; exactly N times is silent; another store\'s history and a store with none are not used [kills: >= for >, a pooled median, N ignored]', async () => {
    const x = await w();
    // store A: five earlier wastages of 100 -> median 100, N = 3 (default) -> limit 300
    for (let i = 0; i < 5; i++) await wastage(x, { amount: '100.00', daysAgo: 5 + i });
    // an old one outside 60 days must not move the median
    await wastage(x, { amount: '90000.00', daysAgo: 90 });
    const at300 = await wastage(x, { amount: '300.00' });
    const big = await wastage(x, { amount: '301.00' });
    // store B has no history at all: a huge wastage there has no "usual" to be above
    const noHistory = await wastage(x, { store: x.storeB, amount: '9999.00' });
    const hits = ofKind(await review(await today()), 'daily_big_wastage').map((h) => h.recordHref);
    expect(hits).toContain(`/wastage/${big}`);
    expect(hits).not.toContain(`/wastage/${at300}`);
    expect(hits).not.toContain(`/wastage/${noHistory}`);
  });
  it('rule 4: N is the business rule - a stored 2 times lowers the limit [kills: a hard-coded 3]', async () => {
    const x = await world(sql, 't717-n');
    const mk = async (amount: string, daysAgo: number) => {
      const [d] = await sql<{ id: string }[]>`insert into sales_days (org_id, store_id, business_date, total_sales, unli_sales, ala_carte_sales, created_by) values (${x.orgId}, ${x.storeA}, ${`2018-0${1 + (++seq % 9)}-1${seq % 9}`}, '1.00', '0.00', '1.00', ${x.admin.personId}) returning id`;
      await sql`insert into order_wastages (org_id, store_id, sales_day_id, channel_id, channel, type_mode, amount, reason, created_by, created_at) values (${x.orgId}, ${x.storeA}, ${d!.id}, ${x.grabA}, 'Grab', 'tracked', ${amount}, 'r', ${x.managerA.personId}, now() - ${`${daysAgo} days`}::interval)`;
    };
    for (let i = 0; i < 3; i++) await mk('100.00', 5 + i);
    await mk('250.00', 0);
    const t = await asOrg(x.orgId, (tx) => manilaToday(tx));
    const before = await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, t));
    expect(ofKind(before, 'daily_big_wastage')).toHaveLength(0);
    await asOrg(x.orgId, (tx) => setBusinessRule(tx, x.admin, { key: 'daily_review.big_wastage_multiplier', value: '2', effectiveFrom: t, reason: 'test' }));
    const after = await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, t));
    expect(ofKind(after, 'daily_big_wastage')).toHaveLength(1);
  });
});

describe('rule 5 - daily_big_expense (the T-639 thresholds)', () => {
  it('a day expense far above the category usual and above the peso floor fires; a normal one and a big-but-under-floor one are silent [kills: the floor ignored, the day filter]', async () => {
    const x = await world(sql, 't717-exp');
    const [cat] = await sql<{ id: string }[]>`insert into expense_categories (org_id, "group", category, account_code) values (${x.orgId}, 'COGS', ${uid('cat')}, '6200') returning id`;
    const [sup] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${x.orgId}, ${uid('sup')}, ${x.admin.personId}) returning id`;
    const [inv] = await sql<{ id: string }[]>`
      insert into supplier_invoices (org_id, store_id, supplier_id, invoice_date, total_amount, status, verified_by, verified_at, attested_supplier, attested_invoice, attested_items, attested_price, created_by)
      values (${x.orgId}, ${x.storeA}, ${sup!.id}, '2026-01-01', '9999999.00', 'verified', ${x.admin.personId}, now(), true, true, true, true, ${x.managerA.personId}) returning id`;
    const t = await asOrg(x.orgId, (tx) => manilaToday(tx));
    const add = async (amount: string, daysAgo: number) => {
      const [e] = await sql<{ id: string }[]>`
        insert into expenses (org_id, store_id, business_date, total_amount, category_id, supplier_id, supplier_invoice_id, particulars, status, created_by)
        values (${x.orgId}, ${x.storeA}, (${t}::date - ${daysAgo}::int), ${amount}, ${cat!.id}, ${sup!.id}, ${inv!.id}, 'x', 'draft', ${x.managerA.personId}) returning id`;
      return e!.id;
    };
    for (let i = 0; i < 12; i++) await add((1000 + i * 10).toFixed(2), 5 + i);
    const earlierHuge = await add('9500.00', 3);
    const huge = await add('9000.00', 0);
    const normal = await add('1050.00', 0);
    const underFloor = await add('4000.00', 0);
    const hits = ofKind(await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, t)), 'daily_big_expense').map((h) => h.recordHref);
    expect(hits).toContain(`/expenses/${huge}`);
    expect(hits).not.toContain(`/expenses/${normal}`);
    expect(hits).not.toContain(`/expenses/${underFloor}`);
    expect(hits).not.toContain(`/expenses/${earlierHuge}`);
    // the same expense on another day is not that day's hit
    const other = ofKind(await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, '2020-01-01')), 'daily_big_expense');
    expect(other).toHaveLength(0);
  });
});

describe('the stored digest and the nightly job', () => {
  it('re-running replaces the day: one row, the same hits, two scheduler_runs rows with job daily_review, summary null and status rules_only [kills: an insert that doubles, a job that writes no run row]', async () => {
    const x = await world(sql, 't717-job');
    const t = await asOrg(x.orgId, (tx) => manilaToday(tx));
    await auditOverride(x, x.storeA, x.managerA.personId, 'salary_advance.override', { amount: '10.00', reason: 'r' });
    const run = () => runDailyReview({ orgId: x.orgId, trigger: 'manual', day: t });
    const a = await run();
    const b = await run();
    expect(a.hadFailures).toBe(false);
    expect(b.outcomes[0]!.posted).toBe(1);
    const rows = await sql<{ business_day: string; status: string; summary: string | null; model: string | null; n: number }[]>`
      select business_day::text, status, summary, model, jsonb_array_length(hits) as n from daily_reviews where org_id = ${x.orgId}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ business_day: t, status: 'rules_only', summary: null, model: null, n: 1 });
    const runs = await sql<{ outcome: string; posted_count: number }[]>`select outcome, posted_count from scheduler_runs where org_id = ${x.orgId} and job = 'daily_review'`;
    expect(runs).toHaveLength(2);
    expect(runs.every((r) => r.outcome === 'ok' && r.posted_count === 1)).toBe(true);
  });
  it('a day with nothing to look at still writes its (empty) digest, so "reviewed, nothing" differs from "never ran" [kills: skipping empty days]', async () => {
    const x = await world(sql, 't717-empty');
    await asOrg(x.orgId, (tx) => storeDailyReview(tx, x.orgId, '2020-06-01'));
    const stored = await asOrg(x.orgId, (tx) => dailyReviewRepo.findDailyReview(tx, x.orgId, '2020-06-01'));
    expect(stored).not.toBeNull();
    expect(stored!.hits).toHaveLength(0);
  });
  it('the hits are ranked biggest amount first, an amount-less hit last [kills: ranking by store or key]', () => {
    const h = (key: string, amount: string | null): DailyReviewHit => ({ kind: 'daily_override', key, storeId: 's', storeName: 'S', amount, who: null, text: 't', recordRoute: '/expenses', recordHref: '/expenses' });
    expect(dailyReviewRepo.rankHits([h('a', null), h('b', '10.00'), h('c', '1000.00'), h('d', '99.00')]).map((x) => x.key)).toEqual(['c', 'd', 'b', 'a']);
    expect(money('10.00')).toBe('10.00');
  });
});

describe('who sees what, and acknowledging', () => {
  const hit = (key: string, storeId: string | null, route: string): DailyReviewHit => ({ kind: 'daily_big_expense', key, storeId, storeName: 'X', amount: '1.00', who: null, text: 't', recordRoute: route, recordHref: route });
  it('a Malvar-only viewer never sees a Lipa hit; a kind whose record screen they cannot open is hidden; an org-level hit needs an unrestricted viewer [kills: no store filter, no record-route filter]', () => {
    const lipa = 'lipa-id';
    const malvar = 'malvar-id';
    const hits = [hit('1', lipa, '/expenses'), hit('2', malvar, '/expenses'), hit('3', malvar, '/wastage'), hit('4', null, '/reports/journal-lines')];
    const everywhere = () => undefined;
    expect(visibleHits(hits, [malvar], everywhere).map((h) => h.key)).toEqual(['2', '3']);
    // they hold the review word at Malvar but cannot open expense records there
    expect(visibleHits(hits, [malvar], (r) => (r === '/expenses' ? [] : undefined)).map((h) => h.key)).toEqual(['3']);
    expect(visibleHits(hits, undefined, everywhere).map((h) => h.key)).toEqual(['1', '2', '3', '4']);
    expect(visibleHits(hits, undefined, everywhere, malvar).map((h) => h.key)).toEqual(['2', '3']);
  });
  it('read: the stored digest is filtered through the real read, and an acknowledged line carries its note [kills: a read that ignores the filter or the acknowledgement]', async () => {
    const x = await world(sql, 't717-read');
    const day = '2020-07-01';
    await auditOverride(x, x.storeA, x.managerA.personId, 'salary_advance.override', { amount: '5.00', reason: 'a' }, 0);
    // store the digest by hand for a fixed day: one Lipa hit and one Malvar hit
    const mk = (key: string, storeId: string, name: string): DailyReviewHit => ({ kind: 'daily_override', key, storeId, storeName: name, amount: '5.00', who: 'W', text: 't', recordRoute: '/salary-advances', recordHref: '/salary-advances' });
    await asOrg(x.orgId, (tx) => dailyReviewRepo.upsertDailyReview(tx, { orgId: x.orgId, businessDay: day, hits: [mk('daily_override:L', x.storeA, 'Lipa'), mk('daily_override:M', x.storeB, 'Malvar')] }));
    const scope = { reviewStores: [x.storeB], recordStoresFor: () => undefined };
    const seen = await asOrg(x.orgId, (tx) => readDailyReview(tx, x.managerB, { businessDay: day, ...scope }));
    expect(seen.hits.map((h) => h.key)).toEqual(['daily_override:M']);
    // the admin (who holds the word at Malvar) acknowledges it with a note
    await asOrg(x.orgId, (tx) => acknowledgeDailyHit(tx, x.admin, { businessDay: day, key: 'daily_override:M', note: 'checked with the owner', ...scope }));
    const after = await asOrg(x.orgId, (tx) => readDailyReview(tx, x.managerB, { businessDay: day, ...scope }));
    expect(after.hits[0]).toMatchObject({ acknowledgedBy: x.admin.personId, acknowledgementNote: 'checked with the owner' });
    const days = Math.round((after.hits[0]!.acknowledgementExpiresAt!.getTime() - Date.now()) / 86_400_000);
    expect(days).toBe(30);
    const [row] = await sql<{ kind: string; finding_key: string }[]>`select kind, finding_key from finding_acknowledgements where org_id = ${x.orgId}`;
    expect(row).toMatchObject({ kind: 'daily_override', finding_key: 'daily_override:M' });
  });
  it('acknowledging: a line that is not in the digest, or one the viewer cannot see, refuses and writes nothing; a viewer without the capability is refused [kills: acknowledging an unknown key, a missing capability check]', async () => {
    const x = await world(sql, 't717-ack');
    const day = '2020-08-01';
    const mk = (key: string, storeId: string): DailyReviewHit => ({ kind: 'daily_override', key, storeId, storeName: 'N', amount: null, who: null, text: 't', recordRoute: '/salary-advances', recordHref: '/salary-advances' });
    await asOrg(x.orgId, (tx) => dailyReviewRepo.upsertDailyReview(tx, { orgId: x.orgId, businessDay: day, hits: [mk('daily_override:L', x.storeA)] }));
    const all = { reviewStores: undefined, recordStoresFor: () => undefined };
    await expect(asOrg(x.orgId, (tx) => acknowledgeDailyHit(tx, x.admin, { businessDay: day, key: 'daily_override:planted', note: 'n', ...all }))).rejects.toThrow();
    // not visible to a viewer limited to Malvar
    await expect(asOrg(x.orgId, (tx) => acknowledgeDailyHit(tx, x.admin, { businessDay: day, key: 'daily_override:L', note: 'n', reviewStores: [x.storeB], recordStoresFor: () => undefined }))).rejects.toThrow();
    // a manager does not hold view_daily_review by default
    await expect(asOrg(x.orgId, (tx) => acknowledgeDailyHit(tx, x.managerA, { businessDay: day, key: 'daily_override:L', note: 'n', ...all }))).rejects.toThrow();
    const [counted] = await sql<{ n: number }[]>`select count(*)::int as n from finding_acknowledgements where org_id = ${x.orgId}`;
    expect(counted?.n).toBe(0);
    const live = await asOrg(x.orgId, (tx) => findingsRepo.liveAcknowledgements(tx, x.orgId));
    expect(live.size).toBe(0);
  });
  it('capability: admin holds view_daily_review at a store; a manager and a staff member are refused [kills: a matrix that grants managers]', async () => {
    const x = await world(sql, 't717-cap');
    await asOrg(x.orgId, (tx) => authorize(tx, x.admin, 'view_daily_review', { storeId: x.storeA }));
    await expect(asOrg(x.orgId, (tx) => authorize(tx, x.managerA, 'view_daily_review', { storeId: x.storeA }))).rejects.toThrow();
    await expect(asOrg(x.orgId, (tx) => authorize(tx, x.staff, 'view_daily_review', { storeId: x.storeA }))).rejects.toThrow();
  });
});

export type { Tx };
