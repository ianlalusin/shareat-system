import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';

/**
 * T-717 S1 + S2 - the daily review: rules 1-5, then rules 6-10 and their thresholds (S2), the stored digest, the nightly job, the read filter and the acknowledgement. docs/tasks/717-daily-ai-review.md.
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
import { setBusinessRule, acknowledgeDailyHit, readDailyReview, reviewDay, runDailyReview, storeDailyReview, visibleHits, DAILY_REVIEW_RULE_KEYS, type DailyReviewHit } from '@shareat/domain';
import { authorize } from '@shareat/auth';
import { money } from '@shareat/core/money';
import { world, type World } from './_fixtures/t511-s4-world';
import { asOrg } from './_fixtures/t511-s5-world';
import { rawDayLine } from './_fixtures/t511-s6b-world';
import { agree, chargeEntry } from './_fixtures/t519-agreements';
import { uniqueStamp, uniqueStampDigits } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 8 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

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

// ===================================================================================================================
// SLICE 2 - rules 6 to 10, their thresholds, and the day-range filter
// ===================================================================================================================

/** A day's worth of one store's records, made "now" (today, Manila) or explicitly back-dated. */
async function accountOf(x: World, storeId: string): Promise<string> {
  const [a] = await sql<{ id: string }[]>`select id from money_accounts where org_id = ${x.orgId} and store_id = ${storeId} order by created_at limit 1`;
  if (a) return a.id;
  const [n] = await sql<{ id: string }[]>`
    insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian, is_active) values (${x.orgId}, ${storeId}, ${uid('Till')}, 'cash', '1110', 'cashier', true) returning id`;
  return n!.id;
}
const setRule = (x: World, key: string, value: string, day: string) => asOrg(x.orgId, (tx) => setBusinessRule(tx, x.admin, { key, value, effectiveFrom: day, reason: 'test' }));
const keysOf = (hits: DailyReviewHit[]) => hits.map((h) => h.key);

describe('the day is a RANGE on the raw column - 23:59 Manila is that day, 00:01 is the next [kills: a filter that wraps the column, a day that ends at 23:00 or runs to 01:00]', () => {
  const D = '2021-05-10';
  const NEXT = '2021-05-11';
  it('an audit row at 23:59 Manila belongs to the day, one at 00:01 to the next day, one at 23:59 the day before to neither (rule 1)', async () => {
    const x = await world(sql, 't717-edge1');
    const at = async (stamp: string, amount: string) => {
      const [e] = await sql<{ id: string }[]>`select uuidv7() as id`;
      await sql`
        insert into audit_log (org_id, store_id, actor_person_id, action, entity, entity_id, after, source, category, sensitivity, severity, retention_class, occurred_at)
        values (${x.orgId}, ${x.storeA}, ${x.managerA.personId}, 'salary_advance.override', 'salary_advances', ${e!.id}, ${sql.json({ amount, reason: 'edge case reason' })}, 'web', 'money', 'high', 4, 'r10y', ${stamp}::timestamptz)`;
    };
    await at('2021-05-09 23:59:00+08', '1.00');
    await at(`${D} 00:00:00+08`, '2.00');
    await at(`${D} 23:59:00+08`, '3.00');
    await at(`${NEXT} 00:01:00+08`, '4.00');
    await at(`${NEXT} 00:00:00+08`, '5.00'); // the next midnight itself is the NEXT day
    const amounts = async (day: string) => ofKind(await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, day)), 'daily_override').map((h) => h.amount).sort();
    expect(await amounts(D)).toEqual(['2.00', '3.00']);
    expect(await amounts(NEXT)).toEqual(['4.00', '5.00']);
  });
  it('a back-dated void at 23:59 Manila is that day\'s late edit, one at 00:01 is the next day\'s (rule 8, a different table and column)', async () => {
    const x = await world(sql, 't717-edge8');
    const [cat] = await sql<{ id: string }[]>`insert into expense_categories (org_id, "group", category, account_code) values (${x.orgId}, 'OPEX', ${uid('cat')}, '6200') returning id`;
    const [sup] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${x.orgId}, ${uid('sup')}, ${x.admin.personId}) returning id`;
    const [inv] = await sql<{ id: string }[]>`
      insert into supplier_invoices (org_id, store_id, supplier_id, invoice_date, total_amount, status, verified_by, verified_at, attested_supplier, attested_invoice, attested_items, attested_price, created_by)
      values (${x.orgId}, ${x.storeA}, ${sup!.id}, '2021-01-01', '9999.00', 'verified', ${x.admin.personId}, now(), true, true, true, true, ${x.managerA.personId}) returning id`;
    const voided = async (amount: string, stamp: string) => {
      const [e] = await sql<{ id: string }[]>`
        insert into expenses (org_id, store_id, business_date, total_amount, category_id, supplier_id, supplier_invoice_id, particulars, status, created_by, voided_by, voided_at, void_reason)
        values (${x.orgId}, ${x.storeA}, '2021-05-01', ${amount}, ${cat!.id}, ${sup!.id}, ${inv!.id}, 'x', 'voided', ${x.managerA.personId}, ${x.managerA.personId}, ${stamp}::timestamptz, 'wrong day') returning id`;
      return e!.id;
    };
    const late = await voided('11.00', `${D} 23:59:00+08`);
    const next = await voided('22.00', `${NEXT} 00:01:00+08`);
    const idsOn = async (day: string) => ofKind(await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, day)), 'daily_late_edit').map((h) => h.recordHref);
    expect(await idsOn(D)).toEqual([`/expenses/${late}`]);
    expect(await idsOn(NEXT)).toEqual([`/expenses/${next}`]);
  });
});

describe('rule 6 - daily_cash_difference', () => {
  it('a closing till count short or over by MORE than the tolerance fires; exactly the tolerance, an opening count, another day and a balanced till are silent [kills: >= for >, the moment filter, the day filter, abs() dropped]', async () => {
    const x = await world(sql, 't717-cash');
    const t = await asOrg(x.orgId, (tx) => manilaToday(tx));
    const acct = await accountOf(x, x.storeA);
    const shift = async (store: string, no: number, businessDate: string) => {
      const [s] = await sql<{ id: string }[]>`
        insert into till_custody_shifts (org_id, store_id, business_date, shift_no, status, opened_by, closed_at, closed_by) values (${x.orgId}, ${store}, ${businessDate}, ${no}, 'closed', ${x.managerA.personId}, now(), ${x.managerA.personId}) returning id`;
      return s!.id;
    };
    const count = (shiftId: string, moment: 'open' | 'close', counted: string, expected: string) =>
      sql`insert into till_count_lines (shift_id, moment, money_account_id, counted, expected, counted_by) values (${shiftId}, ${moment}, ${acct}, ${counted}, ${expected}, ${x.managerA.personId})`;
    const short = await shift(x.storeA, 1, t);
    await count(short, 'close', '1000.00', '1100.00'); // 100.00 short -> fires
    const over = await shift(x.storeA, 2, t);
    await count(over, 'close', '1051.00', '1000.00'); // 51.00 over -> fires (abs)
    const exact = await shift(x.storeA, 3, t);
    await count(exact, 'close', '1050.00', '1000.00'); // exactly 50.00 -> silent
    const opening = await shift(x.storeA, 4, t);
    await count(opening, 'open', '1.00', '900.00'); // an opening count is not the day's close
    const old = await shift(x.storeA, 5, '2021-01-01');
    await count(old, 'close', '1.00', '900.00'); // another day
    const [rem] = await sql<{ id: string }[]>`insert into remittances (org_id, store_id, remitted_on, accepted_by, created_by) values (${x.orgId}, ${x.storeA}, ${t}, ${x.admin.personId}, ${x.managerA.personId}) returning id`;
    await sql`insert into remittance_variances (org_id, remittance_id, business_date, amount) values (${x.orgId}, ${rem!.id}, ${t}, '-80.00')`;
    const [rem2] = await sql<{ id: string }[]>`insert into remittances (org_id, store_id, remitted_on, accepted_by, created_by) values (${x.orgId}, ${x.storeA}, ${t}, ${x.admin.personId}, ${x.managerA.personId}) returning id`;
    await sql`insert into remittance_variances (org_id, remittance_id, business_date, amount) values (${x.orgId}, ${rem2!.id}, ${t}, '30.00')`; // within tolerance
    const hits = ofKind(await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, t)), 'daily_cash_difference');
    expect(hits.map((h) => h.amount).sort()).toEqual(['100.00', '51.00', '80.00']);
    const till = hits.find((h) => h.amount === '100.00')!;
    expect(till).toMatchObject({ storeId: x.storeA, who: 'Manager A', recordRoute: '/till' });
    expect(till.text).toContain('short');
    expect(hits.find((h) => h.amount === '51.00')!.text).toContain('over');
    expect(hits.find((h) => h.amount === '80.00')).toMatchObject({ recordRoute: '/remittance', who: 'Admin' });
    // the tolerance is the business rule: at 10.00 the 50.00-over till and the 30.00 remittance fire too
    await setRule(x, 'daily_review.cash_difference_tolerance', '10', t);
    const lowered = ofKind(await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, t)), 'daily_cash_difference');
    expect(lowered.map((h) => h.amount).sort()).toEqual(['100.00', '30.00', '50.00', '51.00', '80.00']);
  });
});

describe('rule 7 - daily_refund_void', () => {
  it('more refunds + voided tables than the count, or refunds above the amount, fire per cashier; exactly at either limit is silent [kills: >= for >, voids not counted, refunds pooled across cashiers, either limit ignored]', async () => {
    const x = await world(sql, 't717-refund');
    const t = await asOrg(x.orgId, (tx) => manilaToday(tx));
    const mk = async (name: string) => (await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${x.orgId}, ${name}) returning id`)[0]!.id;
    const [c1, c2, c3] = [await mk('Cashier One'), await mk('Cashier Two'), await mk('Cashier Three')] as [string, string, string];
    const [pairing] = await sql<{ id: string }[]>`insert into pos_tablet_pairings (org_id, store_id, label, cookie_digest, paired_by) values (${x.orgId}, ${x.storeA}, ${uid('tablet')}, ${uid('digest')}, ${x.admin.personId}) returning id`;
    const [term] = await sql<{ id: string }[]>`insert into pos_terminals (org_id, store_id, terminal_no, pairing_id, created_by) values (${x.orgId}, ${x.storeA}, 1, ${pairing!.id}, ${x.admin.personId}) returning id`;
    let standNo = 0;
    const [sess] = await sql<{ id: string }[]>`
      insert into table_sessions (org_id, store_id, mode, heads_cashier, opened_by, opened_at_device, opened_on_pairing_id) values (${x.orgId}, ${x.storeA}, 'take_out', 0, ${c1}, now(), ${pairing!.id}) returning id`;
    const receiptId = crypto.randomUUID();
    await sql.begin(async (tx) => {
      await tx`insert into pos_sales_receipts (id, org_id, store_id, terminal_id, receipt_seq, table_session_id, cashier_id, issued_at_device, subtotal, discount_total, total, device_total, offline)
               values (${receiptId}, ${x.orgId}, ${x.storeA}, ${term!.id}, ${++seq}, ${sess!.id}, ${c1}, now(), 100, 0, 100, 100, false)`;
      await tx`insert into pos_sales_receipt_lines (id, org_id, receipt_id, line_no, kind, name, qty, unit_price, gross, discount_total, net) values (${crypto.randomUUID()}, ${x.orgId}, ${receiptId}, 1, 'item', 'Pork belly', 1, 100, 100, 0, 100)`;
    });
    let refundSeq = 0;
    const refund = (by: string, total: string) =>
      sql`insert into pos_refunds (org_id, store_id, terminal_id, parent_receipt_id, refund_seq, total, reason, approved_by, recorded_by, request_id)
          values (${x.orgId}, ${x.storeA}, ${term!.id}, ${receiptId}, ${++refundSeq}, ${total}, 'customer changed mind', ${x.admin.personId}, ${by}, ${crypto.randomUUID()})`;
    const voidTable = async (by: string) => {
      const [s] = await sql<{ id: string }[]>`
        insert into pos_stands (org_id, store_id, number, created_by) values (${x.orgId}, ${x.storeA}, ${100 + ++standNo}, ${x.admin.personId}) returning id`;
      const [v] = await sql<{ id: string }[]>`
        insert into table_sessions (org_id, store_id, stand_id, mode, heads_cashier, opened_by, opened_at_device, opened_on_pairing_id) values (${x.orgId}, ${x.storeA}, ${s!.id}, 'dine_in', 2, ${by}, now(), ${pairing!.id}) returning id`;
      await sql`update table_sessions set status = 'voided', voided_by = ${by}, voided_at_device = now(), void_reason = 'walked out' where id = ${v!.id}`;
    };
    // Cashier One: 3 refunds + 1 voided table = 4 > 3 (count). Cashier Two: ONE refund of 2000.01 (> 2000.00). Cashier Three: 2 refunds + 1 void = 3 and exactly 2000.00 -> silent.
    for (let i = 0; i < 3; i++) await refund(c1, '10.00');
    await voidTable(c1);
    await refund(c2, '2000.01');
    await refund(c3, '1000.00');
    await refund(c3, '1000.00');
    await voidTable(c3);
    const hits = ofKind(await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, t)), 'daily_refund_void');
    expect(hits.map((h) => h.who).sort()).toEqual(['Cashier One', 'Cashier Two']);
    const one = hits.find((h) => h.who === 'Cashier One')!;
    expect(one).toMatchObject({ storeId: x.storeA, amount: '30.00', recordRoute: '/pos/receipts' });
    expect(one.text).toContain('3 refunds');
    expect(one.text).toContain('1 voided table');
    expect(hits.find((h) => h.who === 'Cashier Two')!.amount).toBe('2000.01');
    // another day's refunds are not today's
    expect(ofKind(await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, '2021-01-01')), 'daily_refund_void')).toHaveLength(0);
    // both limits are business rules: count 2 now catches Cashier Three (3 events); amount 1999 now catches nobody new but Cashier Three's 2000.00
    await setRule(x, 'daily_review.refund_void_max_count', '2', t);
    expect((await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, t))).filter((h) => h.kind === 'daily_refund_void').map((h) => h.who).sort()).toEqual(['Cashier One', 'Cashier Three', 'Cashier Two']);
    await setRule(x, 'daily_review.refund_void_max_count', '10', t);
    await setRule(x, 'daily_review.refund_void_max_amount', '1500', t);
    expect((await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, t))).filter((h) => h.kind === 'daily_refund_void').map((h) => h.who).sort()).toEqual(['Cashier Three', 'Cashier Two']);
  });
});

describe('rule 8 - daily_late_edit', () => {
  it('a record of an earlier day voided or edited today fires for each covered entity; the same act on the day itself, or an earlier act, is silent [kills: business_date < day dropped, the entity joins, the action list]', async () => {
    const x = await world(sql, 't717-late');
    const t = await asOrg(x.orgId, (tx) => manilaToday(tx));
    const [cat] = await sql<{ id: string }[]>`insert into expense_categories (org_id, "group", category, account_code) values (${x.orgId}, 'OPEX', ${uid('cat')}, '6200') returning id`;
    const [sup] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${x.orgId}, ${uid('sup')}, ${x.admin.personId}) returning id`;
    const [inv] = await sql<{ id: string }[]>`
      insert into supplier_invoices (org_id, store_id, supplier_id, invoice_date, total_amount, status, verified_by, verified_at, attested_supplier, attested_invoice, attested_items, attested_price, created_by)
      values (${x.orgId}, ${x.storeA}, ${sup!.id}, '2021-01-01', '9999.00', 'verified', ${x.admin.personId}, now(), true, true, true, true, ${x.managerA.personId}) returning id`;
    const salesDay = async (store: string, ago: number, extra: { voided?: boolean } = {}) => {
      const [d] = await sql<{ id: string }[]>`
        insert into sales_days (org_id, store_id, business_date, total_sales, unli_sales, ala_carte_sales, created_by, status, voided_by, voided_at, void_reason)
        values (${x.orgId}, ${store}, (${t}::date - ${ago}::int), '100.00', '0.00', '100.00', ${x.managerA.personId}, ${extra.voided ? 'voided' : 'open'}, ${extra.voided ? x.managerA.personId : null}, ${extra.voided ? sql`now()` : null}, ${extra.voided ? 'wrong store' : null}) returning id`;
      return d!.id;
    };
    const audit = async (action: string, entity: string, entityId: string, hoursAgo = 0) =>
      sql`insert into audit_log (org_id, store_id, actor_person_id, action, entity, entity_id, source, category, sensitivity, severity, retention_class, occurred_at)
          values (${x.orgId}, ${x.storeA}, ${x.managerA.personId}, ${action}, ${entity}, ${entityId}, 'web', 'money', 'high', 4, 'r10y', now() - ${`${hoursAgo} hours`}::interval)`;
    // sales days
    const voidedOld = await salesDay(x.storeA, 3, { voided: true });
    const voidedToday = await salesDay(x.storeA, 0, { voided: true }); // control: the day itself
    const editedOld = await salesDay(x.storeA, 2);
    const editedToday = await salesDay(x.storeB, 0);
    await audit('edit_sales_day', 'sales_days', editedOld);
    await audit('edit_sales_day', 'sales_days', editedToday); // control
    await audit('reimport_sales_day', 'sales_days', await salesDay(x.storeB, 5), 72); // control: three days ago, not today
    // expenses
    const expense = async (ago: number) => {
      const [e] = await sql<{ id: string }[]>`
        insert into expenses (org_id, store_id, business_date, total_amount, category_id, supplier_id, supplier_invoice_id, particulars, status, created_by, voided_by, voided_at, void_reason)
        values (${x.orgId}, ${x.storeA}, (${t}::date - ${ago}::int), '444.00', ${cat!.id}, ${sup!.id}, ${inv!.id}, 'x', 'voided', ${x.managerA.personId}, ${x.managerA.personId}, now(), 'wrong day') returning id`;
      return e!.id;
    };
    const expOld = await expense(5);
    const expToday = await expense(0); // control
    // channel settlements (a voided one for an earlier day)
    const acct = await accountOf(x, x.storeA);
    const settlement = async (ago: number) => {
      const day = await salesDay(x.storeA, 10 + ago);
      const [c] = await sql<{ id: string }[]>`
        insert into channel_settlements (org_id, store_id, channel_id, sales_day_id, business_date, gross_amount, outstanding_cleared, net_deposited, destination_money_account_id, settled_on, created_by, status, voided_by, voided_at, void_reason)
        values (${x.orgId}, ${x.storeA}, ${x.grabA}, ${day}, (${t}::date - ${ago}::int), '500.00', '500.00', '500.00', ${acct}, ${t}, ${x.managerA.personId}, 'voided', ${x.managerA.personId}, now(), 'wrong amount') returning id`;
      return c!.id;
    };
    const setOld = await settlement(4);
    const setToday = await settlement(0);
    // wastages: a platform wastage of an earlier day re-opened by a settlement void
    const wastage = async (daysAgo: number) => {
      const day = await salesDay(x.storeA, 20 + daysAgo);
      const [w] = await sql<{ id: string }[]>`
        insert into order_wastages (org_id, store_id, sales_day_id, channel_id, channel, type_mode, amount, reason, created_by, created_at) values (${x.orgId}, ${x.storeA}, ${day}, ${x.grabA}, 'Grab', 'tracked', '123.00', 'spilled', ${x.managerA.personId}, now() - ${`${daysAgo} days`}::interval) returning id`;
      return w!.id;
    };
    const wOld = await wastage(6);
    const wToday = await wastage(0); // control
    await audit('order_wastage.reopened_by_settlement_void', 'order_wastages', wOld);
    await audit('order_wastage.reopened_by_settlement_void', 'order_wastages', wToday);

    const hits = ofKind(await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, t)), 'daily_late_edit');
    const hrefs = hits.map((h) => h.recordHref);
    expect(hrefs).toContain(`/sales-days/${voidedOld}`);
    expect(hrefs).not.toContain(`/sales-days/${voidedToday}`);
    expect(hrefs).toContain(`/sales-days/${editedOld}`);
    expect(hrefs).not.toContain(`/sales-days/${editedToday}`);
    expect(hrefs).toContain(`/expenses/${expOld}`);
    expect(hrefs).not.toContain(`/expenses/${expToday}`);
    expect(hits.some((h) => h.key === `daily_late_edit:settlement_void:${setOld}`)).toBe(true);
    expect(hits.some((h) => h.key === `daily_late_edit:settlement_void:${setToday}`)).toBe(false);
    expect(hrefs).toContain(`/wastage/${wOld}`);
    expect(hrefs).not.toContain(`/wastage/${wToday}`);
    expect(hits).toHaveLength(5); // the three-days-ago re-import is not today's
    expect(hits.find((h) => h.recordHref === `/expenses/${expOld}`)).toMatchObject({ amount: '444.00', who: 'Manager A', storeId: x.storeA, recordRoute: '/expenses' });
    expect(hits.find((h) => h.recordHref === `/expenses/${expOld}`)!.text).toContain('Manager A');
  });
});

describe('rule 9 - daily_missing', () => {
  it('each missing thing is one hit: an unsubmitted sales day, an unimported POS day, a clock-in with no time-out, a payout file with nothing to match; each has its control [kills: any of the four conditions, the day filter, the is_active / history filters]', async () => {
    const x = await world(sql, 't717-miss');
    const t = await asOrg(x.orgId, (tx) => manilaToday(tx));
    const [storeC] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${x.orgId}, ${uid('c')}, 'Tagaytay') returning id`;
    // a. sales days: A has history but nothing for today -> hit. B has history and a verified day today -> silent. C has no history at all -> silent.
    const day = (store: string, date: string, status: 'verified' | 'open') =>
      sql`insert into sales_days (org_id, store_id, business_date, total_sales, unli_sales, ala_carte_sales, created_by, status, submitted_by, submitted_at, verified_by, verified_at)
          values (${x.orgId}, ${store}, ${date}, '100.00', '0.00', '100.00', ${x.managerA.personId}, ${status}, ${status === 'verified' ? x.managerA.personId : null}, ${status === 'verified' ? sql`now()` : null}, ${status === 'verified' ? x.admin.personId : null}, ${status === 'verified' ? sql`now()` : null})`;
    await day(x.storeA, '2021-02-01', 'verified');
    await day(x.storeA, t, 'open'); // an OPEN day is not a submitted one
    await day(x.storeB, '2021-02-01', 'verified');
    await day(x.storeB, t, 'verified');
    // b. POS import: both A and B are linked; B has the day's feed. C's link was dropped.
    const link = async (store: string, channel: string, pos: string, unlinked = false) =>
      sql`insert into pos_v1_store_links (org_id, store_id, pos_store_id, pos_store_name, sales_channel_id, pos_tax_type, created_by, unlinked_at, unlinked_by, unlink_reason)
          values (${x.orgId}, ${store}, ${uid(pos)}, ${pos}, ${channel}, 'non_vat', ${x.admin.personId}, ${unlinked ? sql`now()` : null}, ${unlinked ? x.admin.personId : null}, ${unlinked ? 'closed' : null})`;
    await link(x.storeA, x.grabA, 'posA');
    await link(x.storeB, x.grabB, 'posB');
    await link(storeC!.id, x.grabA, 'posC', true);
    await sql`
      insert into pos_v1_day_feeds (org_id, store_id, business_date, kind, purpose, batch_id, pos_store_id, body, payload, content_hash, fetched_by)
      values (${x.orgId}, ${x.storeB}, ${t}, 'sales', 'import', ${crypto.randomUUID()}, 'posB', '{}', '{}'::jsonb, ${'a'.repeat(64)}, ${x.admin.personId})`;
    // c. time-out
    await sql`insert into store_attendance_config (org_id, store_id, effective_from, required_hours_per_shift, overtime_multiplier, night_diff_multiplier, overtime_mode) values (${x.orgId}, ${x.storeA}, '2020-01-01', '9', '1.25', '1.10', 'multiplier')`;
    const [cfg] = await sql<{ id: string }[]>`select id from store_attendance_config where store_id = ${x.storeA} limit 1`;
    const worker = async (name: string, shiftDay: string, anomalies: string[]) => {
      const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${x.orgId}, ${name}) returning id`;
      const [emp] = await sql<{ id: string }[]>`
        insert into employments (org_id, person_id, store_id, staff_code, started_on, employment_status, created_by) values (${x.orgId}, ${p!.id}, ${x.storeA}, ${`SE-${uniqueStampDigits()}${++seq}`}, '2020-01-01', 'regular', ${x.admin.personId}) returning id`;
      await sql`
        insert into attendance_days (org_id, store_id, person_id, employment_id, shift_day, attendance_config_id, anchor_mode, status, computed_minutes, is_half_day, pending_ot_minutes, night_diff_minutes, holiday_minutes, is_holiday, anomalies)
        values (${x.orgId}, ${x.storeA}, ${p!.id}, ${emp!.id}, ${shiftDay}, ${cfg!.id}, 'exact', 'open', 0, false, 0, 0, 0, false, ${anomalies})`;
    };
    await worker('Forgetful Fran', t, ['missing_out']);
    await worker('Tidy Tess', t, []);
    await worker('Yesterday Yan', '2021-02-01', ['missing_out']);
    // d. payout file with nothing to match: a staged day with a payout upload and no recorded figure
    const line = async (channel: string, store: string, salesDate: string, o: { payout: boolean; recorded?: string }) => {
      const id = await rawDayLine(sql, { orgId: x.orgId, storeId: store, channelId: channel, platform: 'grab', salesDate, orderValue: '700.00', personId: x.admin.personId });
      if (o.payout) await sql`update settlement_day_lines set payout_upload_id = source_upload_id where id = ${id}`;
      if (o.recorded) await sql`update settlement_day_lines set recorded_figure = ${o.recorded}, difference = '0.00' where id = ${id}`;
      return id;
    };
    const unmatched = await line(x.grabA, x.storeA, t, { payout: true });
    await line(x.grabB, x.storeB, t, { payout: true, recorded: '700.00' }); // matched: silent
    await line(x.fpA, x.storeA, t, { payout: false }); // no payout file yet: silent
    await line(x.grabA, x.storeA, '2021-02-01', { payout: true }); // another day: silent

    const hits = ofKind(await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, t)), 'daily_missing');
    expect(keysOf(hits).filter((k) => !k.startsWith('daily_missing:time_out:')).sort()).toEqual([`daily_missing:sales_day:${t}:${x.storeA}`, `daily_missing:pos_import:${t}:${x.storeA}`, `daily_missing:settlement_match:${unmatched}`].sort());
    expect(hits.filter((h) => h.key.startsWith('daily_missing:time_out:'))).toHaveLength(1);
    const timeOut = hits.find((h) => h.key.startsWith('daily_missing:time_out:'))!;
    expect(timeOut).toMatchObject({ who: 'Forgetful Fran', storeId: x.storeA, recordRoute: '/attendance' });
    expect(hits.find((h) => h.key.startsWith('daily_missing:settlement_match:'))).toMatchObject({ amount: '700.00', recordRoute: '/channel-settlements/review' });
    expect(hits.every((h) => h.storeId === x.storeA)).toBe(true);
  });
});

describe('rule 10 - daily_advance', () => {
  it('an advance above N times the person\'s median fires; exactly N times, a first advance, and a voided one are silent; an overdue earlier advance fires; a repaid one does not [kills: >= for >, the median, the person filter, the overdue window, the agreement status]', async () => {
    const x = await world(sql, 't717-adv');
    const t = await asOrg(x.orgId, (tx) => manilaToday(tx));
    await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${x.orgId}, '2026-01-01', '2026-01-31', 'open')`;
    const acct = await accountOf(x, x.storeA);
    const mk = async (name: string) => (await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${x.orgId}, ${name}) returning id`)[0]!.id;
    const advance = async (personId: string, amount: string, daysAgo: number, o: { status?: 'paid' | 'voided'; agreement?: 'active' | 'completed' } = {}) => {
      const entry = await chargeEntry(sql, { orgId: x.orgId, storeId: x.storeA }, personId, amount, 'salary_advance');
      const [a] = await sql<{ id: string }[]>`
        insert into salary_advances (org_id, store_id, person_id, amount, reason, money_account_id, request_id, journal_entry_id, recorded_by, recorded_at)
        values (${x.orgId}, ${x.storeA}, ${personId}, ${amount}, 'advance for rent', ${acct}, ${crypto.randomUUID()}, ${entry}, ${x.admin.personId}, now() - ${`${daysAgo} days`}::interval) returning id`;
      if (o.status === 'voided') {
        const voidEntry = await chargeEntry(sql, { orgId: x.orgId, storeId: x.storeA }, personId, '1.00', 'salary_advance');
        await sql`update salary_advances set status = 'voided', voided_at = now(), voided_by = ${x.admin.personId}, void_reason = 'typed wrong', void_entry_id = ${voidEntry} where id = ${a!.id}`;
      }
      if (o.agreement) {
        const ag = await agree(sql, { orgId: x.orgId, storeId: x.storeA }, x.admin, personId, entry, { amount });
        if (o.agreement === 'completed') await sql`update staff_deduction_agreements set status = 'completed', completed_at = now() where id = ${ag.id}`;
      }
      return a!.id;
    };
    const [p1, p2, p3, p4, p5, p6] = [await mk('Over Olive'), await mk('Exact Ed'), await mk('First Fe'), await mk('Late Lito'), await mk('Repaid Rey'), await mk('Voided Vic')] as [string, string, string, string, string, string];
    // Olive: usual 100 (median of 100,100,100); today 201 > 2 x 100
    for (const d of [10, 20, 30]) await advance(p1, '100.00', d);
    const olive = await advance(p1, '201.00', 0);
    // Ed: today exactly 2 x the usual
    for (const d of [10, 20, 30]) await advance(p2, '100.00', d);
    const ed = await advance(p2, '200.00', 0);
    // Fe: first ever advance, however big
    const fe = await advance(p3, '9000.00', 0);
    // Lito: a normal advance, but an earlier one 70 days ago is still being repaid (active agreement)
    await advance(p4, '100.00', 70, { agreement: 'active' });
    const lito = await advance(p4, '100.00', 0);
    // Rey: the 70-day-old advance was repaid (agreement completed)
    await advance(p5, '100.00', 70, { agreement: 'completed' });
    const rey = await advance(p5, '100.00', 0);
    // Vic: a big advance that was voided is not a grant
    for (const d of [10, 20, 30]) await advance(p6, '100.00', d);
    const vic = await advance(p6, '999.00', 0, { status: 'voided' });

    const hits = ofKind(await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, t)), 'daily_advance');
    expect(keysOf(hits).sort()).toEqual([`daily_advance:${olive}`, `daily_advance:${lito}`].sort());
    for (const silent of [ed, fe, rey, vic]) expect(keysOf(hits)).not.toContain(`daily_advance:${silent}`);
    const o = hits.find((h) => h.key === `daily_advance:${olive}`)!;
    expect(o).toMatchObject({ amount: '201.00', who: 'Admin', storeId: x.storeA, recordRoute: '/salary-advances' });
    expect(o.text).toContain('Over Olive');
    expect(o.text).toContain('usual');
    expect(hits.find((h) => h.key === `daily_advance:${lito}`)!.text).toContain('still owes');
    // both numbers are business rules: 1.5 times now catches Ed (200 > 150); a 90-day window forgives Lito's 70-day-old advance
    await setRule(x, 'daily_review.advance_usual_multiplier', '1.5', t);
    await setRule(x, 'daily_review.advance_overdue_days', '90', t);
    const after = keysOf(ofKind(await asOrg(x.orgId, (tx) => reviewDay(tx, x.orgId, t)), 'daily_advance')).sort();
    expect(after).toEqual([`daily_advance:${olive}`, `daily_advance:${ed}`].sort());
  });
});

describe('the new rules reach the stored digest and the page\'s labels', () => {
  it('every kind the repo can produce has a plain label on the page and a registry rule with a label and help text [kills: a new kind with no label, a threshold with no words]', async () => {
    const { readFileSync } = await import('node:fs');
    const page = readFileSync('apps/erp/src/app/daily-review/page.tsx', 'utf8');
    for (const kind of dailyReviewRepo.DAILY_KINDS) expect(page, `${kind} has a label on /daily-review`).toContain(`${kind}:`);
    const { RULE_REGISTRY } = await import('../../src/business-rules/registry');
    const keys = Object.keys(RULE_REGISTRY).filter((k) => k.startsWith('daily_review.'));
    expect(keys.sort()).toEqual([...DAILY_REVIEW_RULE_KEYS].sort());
    for (const k of keys) {
      const def = RULE_REGISTRY[k as keyof typeof RULE_REGISTRY];
      expect(def.label.length, k).toBeGreaterThan(20);
      expect(def.help.length, k).toBeGreaterThan(60);
    }
  });
});

export type { Tx };
