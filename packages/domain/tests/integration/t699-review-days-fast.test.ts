import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';

/**
 * T-699 - the "Review days" list opens fast: split by what needs work. Real Postgres (a `_test` database via TEST_DATABASE_URL).
 *   ACTIVE (pending, rejected, booked-and-changed) gets the full derivation; BOOKED (quiet) is count-only until opened, then one server-side page, with no blockers and no loan check.
 *   The oracle is the untouched `listReviewDays` (every line, the whole derivation).
 * MUTANTS are named in each title `[kills: ...]`.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

// the loan check is wrapped (calls counted) and otherwise real
const loanCalls: string[] = [];
vi.mock('../../src/settlement-intake/loan-check', async (orig) => {
  const real = await orig<typeof import('../../src/settlement-intake/loan-check')>();
  return {
    ...real,
    loanCheckForDay: (...a: Parameters<typeof real.loanCheckForDay>) => {
      // only the calls the list itself makes (the blockers' own loan checks are not its business)
      // (the frame two up: this wrapper is frame 1)
      const caller = (new Error().stack ?? '').split(/\r?\n/)[2] ?? '';
      if (/settlement-intake[\\/]review\.ts/.test(caller)) loanCalls.push(a[2]);
      return real.loanCheckForDay(...a);
    },
  };
});

import { closeDb, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { inMemoryDriver, setStorageDriver } from '@shareat/domain';
import { listActiveReviewDays, listBookedReviewDays, listPeriodCharges, listReviewDays } from '../../src/settlement-intake/review';
import { D1, D2, D3, asOrg, fpInvoice, ingest, lineOn, mkLoan, s7World, setDestination, stageGrabOctober, upload, zip, type S7World } from './_fixtures/t511-s7a-world';

const sql = postgres(url, { max: 8 });
beforeEach(() => {
  setStorageDriver(inMemoryDriver());
  loanCalls.length = 0;
});
afterAll(async () => {
  setStorageDriver(null);
  await closeDb();
  await sql.end({ timeout: 5 });
});

/** Every statement a transaction sends to Postgres, as text. */
function spy(tx: Tx): { texts: string[]; stop: () => void } {
  const client = (tx as unknown as { session: { client: { unsafe: (...a: unknown[]) => unknown } } }).session.client;
  const original = client.unsafe;
  const texts: string[] = [];
  client.unsafe = function counted(this: unknown, ...a: unknown[]) {
    texts.push(String(a[0]));
    return original.apply(client, a);
  };
  return { texts, stop: () => void (client.unsafe = original) };
}

async function world(hint: string): Promise<S7World> {
  const w = await s7World(sql, hint);
  for (const [who, store] of [[w.managerA, 'lipa'], [w.managerB, 'malvar'], [w.managerC, 'banay']] as const) {
    await stageGrabOctober((x, y, z) => ingest(x as S7World, y, z), w, who, store);
  }
  await mkLoan(sql, w, { storeId: w.storeA, name: 'Grab loan 1', startDate: '2026-05-11', principal: '200000.00', repayment: '591.24' });
  await setDestination(sql, w, w.fpA);
  await ingest(w, w.managerA, zip(fpInvoice([{ date: D1, gross: 9000, fees: 1800 }, { date: D2, gross: 8000, fees: 1600 }, { date: D3, gross: 10000, fees: 2000 }], { periodChargeNet: 100 })));
  await ingest(w, w.managerA, zip(upload('foodpanda-lipa-oct5a-appendix-b-only-pandago.zip').bytes));
  return w;
}

/** Mark pending current lines booked the way a booking leaves them (a made-up settlement id: foreign keys and triggers are off for this one write). */
async function book(w: S7World, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await sql.begin(async (t) => {
    await t`set local session_replication_role = replica`;
    await t`update settlement_day_lines set review_state = 'booked', decided_by = ${w.admin.personId}, decided_at = now(), settlement_id = gen_random_uuid()
             where org_id = ${w.orgId} and is_current and review_state = 'pending' and id = any(${ids as string[]}::uuid[])`;
  });
}

/** `days` more Grab days for Lipa from `from`, copies of its 13 Oct line (with its loan lines), all booked. */
async function cloneBooked(w: S7World, from: string, days: number): Promise<void> {
  const template = await lineOn(sql, w.orgId, w.grabA, '2026-10-13');
  const made = await sql<{ id: string }[]>`
    insert into settlement_day_lines (org_id, channel_id, store_id, platform, sales_date, version, source_upload_id, order_value, gross_info, commission, marketing,
      platform_fee, vendor_discount, loan_deduction, loan_disbursal, net_payout, paid_state)
    select t.org_id, t.channel_id, t.store_id, t.platform, d::date, 1, t.source_upload_id, t.order_value, t.gross_info, t.commission, t.marketing, t.platform_fee,
      t.vendor_discount, t.loan_deduction, t.loan_disbursal, t.net_payout, 'paid'
      from settlement_day_lines t, generate_series(${from}::date, ${from}::date + ${days - 1}::int, interval '1 day') d where t.id = ${template.id}
    returning id::text`;
  await book(w, made.map((m) => m.id));
}

/** The seeded mix: some Grab days booked, one booked-and-changed, one rejected, one Foodpanda booked-and-changed; the rest pending. */
async function mix(w: S7World) {
  const lines = await sql<{ id: string; platform: string }[]>`
    select id::text, platform from settlement_day_lines where org_id = ${w.orgId} and is_current order by platform, sales_date, store_id, id`;
  const grab = lines.filter((l) => l.platform === 'grab');
  const fp = lines.filter((l) => l.platform === 'foodpanda');
  expect(grab.length).toBeGreaterThan(6);
  expect(fp.length).toBe(3);
  const bookedGrab = grab.slice(0, 4).map((l) => l.id);
  const changedGrab = grab[4]!.id;
  const rejected = grab[5]!.id;
  const changedFp = fp[0]!.id;
  await book(w, [...bookedGrab, changedGrab, changedFp]);
  await sql`update settlement_day_lines set changed_since_booked = true where id in (${changedGrab}, ${changedFp})`;
  await sql`update settlement_day_lines set review_state = 'rejected', decision_reason = 'wrong file', decided_by = ${w.admin.personId}, decided_at = now() where id = ${rejected}`;
  return { bookedGrab, changedGrab, rejected, changedFp };
}

const inOrg = <T>(w: S7World, fn: (tx: Tx) => Promise<T>) => asOrg(w.orgId, fn);
const quiet = (r: { reviewState: string; changedSinceBooked: boolean }) => r.reviewState === 'booked' && !r.changedSinceBooked;

describe('T-699 the work list equals the old list minus the quiet booked days', () => {
  it('rows, order, needsAttention, loan check and PandaGO-only deep-equal the oracle, for the admin, one-store managers and every filter [kills: a changed derivation; a lost needsAttention; a lost PandaGO list]', async () => {
    const w = await world('equiv');
    await mix(w);
    for (const who of [w.admin, w.managerA, w.managerB] as Actor[]) {
      for (const filters of [{}, { needsAttention: true }, { platform: 'grab' as const }, { platform: 'foodpanda' as const }, { period: '2026-10' }, { storeId: w.storeA }]) {
        const old = await inOrg(w, (tx) => listReviewDays(tx, who, filters));
        const now = await inOrg(w, (tx) => listActiveReviewDays(tx, who, filters));
        expect(now.days, JSON.stringify(filters)).toEqual(old.days.filter((r) => !quiet(r)));
        expect(now.pandagoOnly).toEqual(old.pandagoOnly);
      }
    }
    const all = await inOrg(w, (tx) => listActiveReviewDays(tx, w.admin));
    expect(all.days.some((r) => r.platform === 'grab' && r.loanCheck !== null && r.reviewState === 'pending')).toBe(true);
    expect(all.pandagoOnly.length).toBe(1);
    expect((await inOrg(w, (tx) => listPeriodCharges(tx, w.admin))).length).toBeGreaterThan(0);
  });

  it('a booked day changed since booking is in ACTIVE, never in BOOKED; the needs filter leaves BOOKED alone [kills: a changed-booked day put in BOOKED; the needs filter applied to BOOKED]', async () => {
    const w = await world('changed');
    const m = await mix(w);
    const active = await inOrg(w, (tx) => listActiveReviewDays(tx, w.admin));
    const ids = active.days.map((r) => r.lineId);
    expect(ids).toContain(m.changedGrab);
    expect(ids).toContain(m.changedFp);
    expect(ids).toContain(m.rejected);
    for (const id of m.bookedGrab) expect(ids).not.toContain(id);
    const booked = await inOrg(w, (tx) => listBookedReviewDays(tx, w.admin, {}, { limit: 50, page: 1 }));
    expect(booked.total).toBe(m.bookedGrab.length);
    expect(booked.days.map((r) => r.lineId).sort()).toEqual([...m.bookedGrab].sort());
    expect(booked.days.every((r) => !r.needsAttention)).toBe(true);
    const needs = await inOrg(w, (tx) => listActiveReviewDays(tx, w.admin, { needsAttention: true }));
    expect(needs.days.length).toBeGreaterThan(0);
    expect(needs.days.every((r) => r.needsAttention)).toBe(true);
    expect(needs.days.map((r) => r.lineId)).toContain(m.changedGrab);
  });
});

describe('T-699 the booked section pages on the server and computes nothing', () => {
  it('count, page 2 is the next 50 newest-first, filters apply, folded reads no rows, and no blockers or loan-check statement runs [kills: OFFSET ignored; booked rows loaded when folded; a derivation on booked rows]', async () => {
    const w = await world('paging');
    await cloneBooked(w, '2026-03-01', 120);

    const expected = await sql<{ id: string }[]>`
      select l.id::text from settlement_day_lines l join stores s on s.id = l.store_id
       where l.org_id = ${w.orgId} and l.is_current and l.review_state = 'booked' and not l.changed_since_booked order by l.sales_date desc, s.name, l.id`;
    expect(expected.length).toBe(120);

    const page = (n: number) => inOrg(w, (tx) => listBookedReviewDays(tx, w.admin, {}, { limit: 50, page: n }));
    const [p1, p2, p3, p9] = [await page(1), await page(2), await page(3), await page(9)];
    expect([p1.total, p1.pages, p1.days.length, p2.days.length, p3.days.length]).toEqual([120, 3, 50, 50, 20]);
    expect(p1.days.map((r) => r.lineId)).toEqual(expected.slice(0, 50).map((r) => r.id));
    expect(p2.days.map((r) => r.lineId)).toEqual(expected.slice(50, 100).map((r) => r.id));
    expect(p9.page).toBe(3);
    expect(p9.days.map((r) => r.lineId)).toEqual(expected.slice(100).map((r) => r.id));
    // filters and scope
    expect((await inOrg(w, (tx) => listBookedReviewDays(tx, w.admin, { period: '2026-03' }, { limit: 50, page: 1 }))).total).toBe(31);
    expect((await inOrg(w, (tx) => listBookedReviewDays(tx, w.admin, { platform: 'foodpanda' }, { limit: 50, page: 1 }))).total).toBe(0);
    expect((await inOrg(w, (tx) => listBookedReviewDays(tx, w.admin, { storeId: w.storeB }, { limit: 50, page: 1 }))).total).toBe(0);
    expect((await inOrg(w, (tx) => listBookedReviewDays(tx, w.managerB, {}, { limit: 50, page: 1 }))).total).toBe(0);

    // the statements: folded = count only; open = count + rows. Never the loan, blocker or figure-of-the-sales-day reads beyond the page's own figures.
    for (const limit of [0, 50]) {
      const texts = await inOrg(w, async (tx) => {
        const s = spy(tx);
        await listBookedReviewDays(tx, w.admin, {}, { limit, page: 1 });
        s.stop();
        return s.texts;
      });
      expect(texts.some((t) => /settlement_loan_lines|settlement_uploads|sales_channels/.test(t)), `limit ${limit}`).toBe(false);
      expect(texts.some((t) => /sales_day_channels/.test(t)), `figures only for an opened page (limit ${limit})`).toBe(limit > 0);
      expect(texts.some((t) => /limit/i.test(t) && /settlement_day_lines/.test(t)), `rows only for an opened page (limit ${limit})`).toBe(limit > 0);
    }
    expect(loanCalls).toEqual([]);
    expect(p1.days.every((r) => r.blockers.length === 0 && r.loanCheck === null)).toBe(true);
  });
});

describe('T-699 the loan check runs once per distinct Grab date', () => {
  it('as many calls as distinct Grab sales dates in the work list, and the answers are the old ones [kills: the loan check per line again]', async () => {
    const w = await world('loanonce');
    const grabLines = await sql<{ d: string }[]>`select sales_date::text d from settlement_day_lines where org_id = ${w.orgId} and is_current and platform = 'grab'`;
    const distinct = new Set(grabLines.map((l) => l.d));
    expect(grabLines.length).toBeGreaterThan(distinct.size); // the stores share dates
    loanCalls.length = 0;
    const now = await inOrg(w, (tx) => listActiveReviewDays(tx, w.admin));
    expect(loanCalls.length).toBe(distinct.size);
    loanCalls.length = 0;
    const old = await inOrg(w, (tx) => listReviewDays(tx, w.admin));
    expect(loanCalls.length).toBe(grabLines.length); // the oracle still asks once per line
    expect(now.days.map((r) => r.loanCheck)).toEqual(old.days.map((r) => r.loanCheck));
  });
});

describe('T-699 the page costs the same number of statements however long the booked history is', () => {
  it('20 versus 60 more booked days: equal statement counts for the work list, the folded count, the open page and the charges [kills: a statement per booked day; the history read for the work list]', async () => {
    const w = await world('stmts');
    await mix(w);
    const count = (open: boolean) =>
      inOrg(w, async (tx) => {
        const s = spy(tx);
        await listActiveReviewDays(tx, w.admin);
        await listBookedReviewDays(tx, w.admin, {}, { limit: open ? 50 : 0, page: 1 });
        await listPeriodCharges(tx, w.admin);
        s.stop();
        return s.texts.length;
      });
    await cloneBooked(w, '2026-01-01', 20);
    const small = [await count(false), await count(true)];
    await cloneBooked(w, '2026-02-01', 40);
    const big = [await count(false), await count(true)];
    expect(big).toEqual(small);
  });
});
