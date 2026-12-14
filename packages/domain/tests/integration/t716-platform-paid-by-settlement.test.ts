import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import postgres from 'postgres';

/**
 * T-716 - a platform-paid wastage is resolved ONLY by the channel settlement, and only per ORDER. Ian, 13 Dec 2026: "manager must not be able to do it it must be
 * automatically marked as paid from channel settlement". Audit fix: a day's compensation total is never enough (it can pay an unrelated item-removal wastage, and it ignores a
 * same-day chargeback). Real Postgres, real ingest, real approve, real void. The pure rule is pinned in `tests/unit/t716-platform-match.test.ts`.
 *
 * PINNED:
 *  P1  Approving a Grab day whose file carries "Compensation - Orders" for order GF-746 resolves the channel-day's open wastage that names GF-746 (typed ' gf-746 ') `platform_paid` in the
 *      SAME transaction: settlement_id, resolved_by = the approver, resolved_by_settlement = true, no journal entry of its own, one audit row; the staged line keeps the order ref.
 *  P2  A chargeback of the SAME order netting the compensation below the wastage, an order not in the file, and a day with no compensation leave the wastage open.
 *  P3  A ref-less wastage resolves only in the single exact case (one wastage, one compensation, no chargeback, equal to the cent); two wastages, a chargeback, or unequal amounts leave it open.
 *  P4  Voiding that settlement reopens exactly the wastages it resolved, each to the status it had (open or disputed); a `platform_paid` a person set before the rule is left alone.
 *  P5  No person can set `platform_paid`: `resolveOrderWastage` and `recordOrderWastage` (instant channel) both refuse it, nothing written.
 *  P6  A wastage recorded WITH an order reference after the settlement was approved resolves against it in the recorder's transaction; a second one that overspends the order stays open.
 *  R1  (T-720) a Grab/Foodpanda wastage with no order number is refused; with one it saves; a channel that is not a platform needs none.
 *  P6b A ref-less wastage the day rule resolved already spent the compensation line: a later wastage naming that line's order stays open (one compensation never pays two wastages).
 *  P7  Foodpanda: a Customer Refund (Wastage)=Y order stages a `cancelled_order` line with its Order Code (negative, booked as nothing, day totals unchanged). It resolves only a wastage that
 *      names that code; it does NOT resolve an unrelated ref-less (item-removal) wastage.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { closeDb } from '@shareat/db';
import * as D from '@shareat/domain';
import { inMemoryDriver, setStorageDriver } from '@shareat/domain';
import { D1, GRAB_DAY, approve, asOrg, auditRows, fpInvoice, ingest, postedDay, s7World, setDestination, stageGrab, lineOn, zip, type S7World } from './_fixtures/t511-s7a-world';

const sql = postgres(url, { max: 10 });
beforeEach(() => setStorageDriver(inMemoryDriver()));
afterAll(async () => {
  setStorageDriver(null);
  await closeDb();
  await sql.end({ timeout: 5 });
});

/** A Lipa Grab day (staff 10,000.00) staged from a file saying 11,000.00 / commission 2,200.00 plus the given compensation / chargeback rows, plus one open tracked wastage per entry. */
async function world(
  hint: string,
  o: { compensation?: string; compensationRef?: string; chargeback?: string; chargebackRef?: string; wastages: (string | { amount: string; ref: string })[] },
) {
  const w = await s7World(sql, `t716-${hint}`);
  await setDestination(sql, w, w.grabA);
  const dayId = await postedDay(w, w.grabA, GRAB_DAY, '10000.00');
  const net = (11000 - 2200 + Number(o.compensation ?? 0) - Number(o.chargeback ?? 0)).toFixed(2);
  await stageGrab(
    w,
    {
      orderValue: '11000.00', commission: '2200.00', net,
      ...(o.compensation ? { compensation: o.compensation } : {}),
      ...(o.compensationRef ? { compensationRef: o.compensationRef } : {}),
      ...(o.chargeback ? { chargeback: o.chargeback } : {}),
      ...(o.chargebackRef ? { chargebackRef: o.chargebackRef } : {}),
    },
    w.managerA,
  );
  const line = await lineOn(sql, w.orgId, w.grabA, GRAB_DAY);
  const wastageIds: string[] = [];
  for (const x of o.wastages) wastageIds.push(typeof x === 'string' ? await openWastage(w, dayId, x) : await openWastage(w, dayId, x.amount, undefined, x.ref));
  return { w, dayId, lineId: line.id, wastageIds };
}

async function openWastage(w: S7World, dayId: string, amount: string, channel: { id: string; name: string } = { id: w.grabA, name: 'Grab' }, orderRef: string | null = null): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into order_wastages (org_id, store_id, sales_day_id, channel_id, channel, type_mode, amount, reason, order_ref, created_by)
    values (${w.orgId}, ${w.storeA}, ${dayId}, ${channel.id}, ${channel.name}, 'tracked', ${amount}, 'refunded order', ${orderRef}, ${w.managerA.personId}) returning id`;
  return row!.id;
}

const wastageRow = async (id: string) =>
  (await sql<{ status: string; disposition: string | null; settlement_id: string | null; resolved_by: string | null; resolved_by_settlement: boolean; journal_entry_id: string | null; status_before_settlement: string | null }[]>`
    select status, disposition, settlement_id, resolved_by, resolved_by_settlement, journal_entry_id, status_before_settlement from order_wastages where id = ${id}`)[0]!;

const statusesOf = async (ids: string[]) => (await Promise.all(ids.map(wastageRow))).map((r) => r.status);

describe('T-716 the settlement approve resolves platform wastage per order', () => {
  it('P1 compensation for order GF-746 resolves the wastage that names it (typed in lower case with spaces) in the same transaction: stamped, no entry of its own, audited; the staged line keeps the order ref [kills: not resolved; resolved by a person; a posting; no marker; the reader dropping the ref]', async () => {
    const g = await world('p1', { compensation: '300.00', compensationRef: 'GF-746', wastages: [{ amount: '250.00', ref: ' gf-746 ' }] });
    const staged = await sql<{ kind: string; order_ref: string | null }[]>`select kind, order_ref from settlement_other_lines where org_id = ${g.w.orgId} and kind = 'compensation'`;
    expect(staged).toEqual([{ kind: 'compensation', order_ref: 'GF-746' }]);
    const before = await sql<{ n: string }[]>`select count(*)::text n from journal_entries where org_id = ${g.w.orgId} and source_type = 'order_wastage'`;
    const r = await approve(g.w, g.w.managerA2, g.lineId);
    const row = await wastageRow(g.wastageIds[0]!);
    expect([row.status, row.disposition, row.settlement_id, row.resolved_by, row.resolved_by_settlement, row.journal_entry_id]).toEqual([
      'resolved', 'platform_paid', r.settlementId, g.w.managerA2.personId, true, null,
    ]);
    const after = await sql<{ n: string }[]>`select count(*)::text n from journal_entries where org_id = ${g.w.orgId} and source_type = 'order_wastage'`;
    expect(after[0]!.n, 'platform_paid posts nothing').toBe(before[0]!.n);
    const rows = await auditRows(sql, g.w.orgId, 'order_wastage.resolved_by_settlement');
    expect(rows).toHaveLength(1);
    expect([rows[0]!.entity_id, rows[0]!.store_id, rows[0]!.actor_person_id]).toEqual([g.wastageIds[0], g.w.storeA, g.w.managerA2.personId]);
    expect(JSON.stringify(rows[0]!.after)).toContain('Resolved by channel settlement');
  });

  it('P2 a chargeback of the SAME order netting it below, an order that is not in the file, and a day with no compensation all leave the wastage open [kills: a total-only rule; ignoring a chargeback; matching by day]', async () => {
    const netted = await world('p2a', { compensation: '300.00', compensationRef: 'GF-746', chargeback: '100.00', chargebackRef: 'GF-746', wastages: [{ amount: '250.00', ref: 'GF-746' }] });
    await approve(netted.w, netted.w.managerA2, netted.lineId);
    expect(await statusesOf(netted.wastageIds)).toEqual(['open']);
    const other = await world('p2b', { compensation: '300.00', compensationRef: 'GF-746', wastages: [{ amount: '250.00', ref: 'GF-111' }] });
    await approve(other.w, other.w.managerA2, other.lineId);
    expect(await statusesOf(other.wastageIds)).toEqual(['open']);
    const none = await world('p2c', { wastages: [{ amount: '250.00', ref: 'GF-746' }] });
    await approve(none.w, none.w.managerA2, none.lineId);
    expect(await statusesOf(none.wastageIds)).toEqual(['open']);
    expect(await auditRows(sql, none.w.orgId, 'order_wastage.resolved_by_settlement')).toHaveLength(0);
    // a chargeback of ANOTHER order does not touch it
    const apart = await world('p2d', { compensation: '300.00', compensationRef: 'GF-746', chargeback: '100.00', chargebackRef: 'GF-999', wastages: [{ amount: '250.00', ref: 'GF-746' }] });
    await approve(apart.w, apart.w.managerA2, apart.lineId);
    expect(await statusesOf(apart.wastageIds)).toEqual(['resolved']);
  });

  it('P3 a ref-less wastage resolves only in the single exact case; two wastages, a same-day chargeback (Grab +130.50 with -45.00) or an unequal amount leave it open [kills: the day-sum rule; ignoring a same-day chargeback; >= instead of equal]', async () => {
    const exact = await world('p3a', { compensation: '130.50', compensationRef: 'GF-746', wastages: ['130.50'] });
    const r = await approve(exact.w, exact.w.managerA2, exact.lineId);
    expect([(await wastageRow(exact.wastageIds[0]!)).disposition, (await wastageRow(exact.wastageIds[0]!)).settlement_id]).toEqual(['platform_paid', r.settlementId]);

    const two = await world('p3b', { compensation: '130.50', compensationRef: 'GF-746', wastages: ['130.50', '20.00'] });
    await approve(two.w, two.w.managerA2, two.lineId);
    expect(await statusesOf(two.wastageIds)).toEqual(['open', 'open']);

    const charged = await world('p3c', { compensation: '130.50', compensationRef: 'GF-746', chargeback: '45.00', chargebackRef: 'GF-217', wastages: ['130.50'] });
    await approve(charged.w, charged.w.managerA2, charged.lineId);
    expect(await statusesOf(charged.wastageIds)).toEqual(['open']);

    const unequal = await world('p3d', { compensation: '130.50', wastages: ['100.00'] });
    await approve(unequal.w, unequal.w.managerA2, unequal.lineId);
    expect(await statusesOf(unequal.wastageIds)).toEqual(['open']);
  });

  it('P4 a void reopens the wastages the settlement resolved, each to the status it had (open or disputed), and leaves one a person marked before the rule [kills: a void that leaves it resolved; a void that always reopens to open; a void that rewrites a person\'s own platform_paid]', async () => {
    const g = await world('p4', { compensation: '300.00', compensationRef: 'GF-746', wastages: [{ amount: '250.00', ref: 'GF-746' }] });
    const disputed = await openWastage(g.w, g.dayId, '40.00', undefined, 'GF-746');
    await sql`update order_wastages set status = 'disputed' where id = ${disputed}`;
    const r = await approve(g.w, g.w.managerA2, g.lineId);
    expect(await statusesOf([g.wastageIds[0]!, disputed])).toEqual(['resolved', 'resolved']);
    expect([(await wastageRow(disputed)).status_before_settlement, (await wastageRow(g.wastageIds[0]!)).status_before_settlement]).toEqual(['disputed', 'open']);
    // a wastage a person marked platform_paid before the rule, which carries the same settlement id (the old "Mark paid" button wrote it)
    const legacy = await openWastage(g.w, g.dayId, '15.00');
    await sql`update order_wastages set status = 'resolved', disposition = 'platform_paid', settlement_id = ${r.settlementId}, resolved_by = ${g.w.managerA.personId}, resolved_at = now() where id = ${legacy}`;

    await asOrg(g.w.orgId, (tx) => D.voidChannelSettlement(tx, g.w.admin, { settlementId: r.settlementId, reason: 'The payout file was wrong' }));

    const reopened = await wastageRow(g.wastageIds[0]!);
    expect([reopened.status, reopened.disposition, reopened.settlement_id, reopened.resolved_by, reopened.resolved_by_settlement, reopened.status_before_settlement]).toEqual(['open', null, null, null, false, null]);
    expect((await wastageRow(disputed)).status, 'a disputed wastage goes back to disputed').toBe('disputed');
    const kept = await wastageRow(legacy);
    expect([kept.status, kept.disposition, kept.settlement_id, kept.resolved_by_settlement]).toEqual(['resolved', 'platform_paid', r.settlementId, false]);
    const rows = await auditRows(sql, g.w.orgId, 'order_wastage.reopened_by_settlement_void');
    expect(rows.map((x) => x.entity_id).sort()).toEqual([g.wastageIds[0], disputed].sort());
  });
});

describe('T-716 no person can set platform_paid', () => {
  it('P5 resolveOrderWastage refuses it and writes nothing; absorbed still works [kills: the old manual path]', async () => {
    const g = await world('p5a', { wastages: ['80.00'] });
    await sql`update sales_channels set receivable_account_code = '1220' where id = ${g.w.grabA}`;
    await expect(
      asOrg(g.w.orgId, (tx) => D.resolveOrderWastage(tx, g.w.admin, { wastageId: g.wastageIds[0]!, storeId: g.w.storeA, disposition: 'platform_paid', resolvedOn: '2026-10-16' })),
    ).rejects.toThrow(/channel settlement/);
    expect((await wastageRow(g.wastageIds[0]!)).status).toBe('open');
    const ok = await asOrg(g.w.orgId, (tx) => D.resolveOrderWastage(tx, g.w.admin, { wastageId: g.wastageIds[0]!, storeId: g.w.storeA, disposition: 'absorbed', resolvedOn: '2026-10-16' }));
    expect(ok.ok).toBe(true);
    const row = await wastageRow(g.wastageIds[0]!);
    expect([row.disposition, row.resolved_by_settlement]).toEqual(['absorbed', false]);
  });

  it('P5 recordOrderWastage refuses an instant-channel platform_paid [kills: the create-time door]', async () => {
    const g = await world('p5b', { wastages: [] });
    await sql`update sales_channels set wastage_type_mode = 'instant' where id = ${g.w.grabA}`;
    await expect(
      asOrg(g.w.orgId, (tx) =>
        D.recordOrderWastage(tx, g.w.admin, { storeId: g.w.storeA, salesDayId: g.dayId, channel: 'Grab', amount: '10.00', reason: 'remade', openedOn: GRAB_DAY, disposition: 'platform_paid' }),
      ),
    ).rejects.toThrow(/channel settlement/);
    const [n] = await sql<{ n: string }[]>`select count(*)::text n from order_wastages where org_id = ${g.w.orgId}`;
    expect(n!.n).toBe('0');
  });
});

describe('T-716 a wastage recorded after its settlement was approved', () => {
  it('P6 with an order reference it resolves against the approved settlement in the recorder\'s transaction (stamped, audited); a second one that overspends the order stays open [kills: a late wastage never matched; one order paid twice]', async () => {
    const g = await world('p6', { compensation: '300.00', compensationRef: 'GF-746', wastages: [] });
    const r = await approve(g.w, g.w.managerA2, g.lineId);
    await sql`update sales_channels set receivable_account_code = coalesce(receivable_account_code, '1220') where id = ${g.w.grabA}`;
    const record = (amount: string, orderRef: string | null) =>
      asOrg(g.w.orgId, (tx) => D.recordOrderWastage(tx, g.w.admin, { storeId: g.w.storeA, salesDayId: g.dayId, channel: 'Grab', orderRef, amount, reason: 'item removed', openedOn: GRAB_DAY }));
    const late = await record('250.00', 'gf-746');
    expect(late.status).toBe('resolved');
    const row = await wastageRow(late.id);
    expect([row.status, row.disposition, row.settlement_id, row.resolved_by, row.resolved_by_settlement, row.journal_entry_id]).toEqual([
      'resolved', 'platform_paid', r.settlementId, g.w.admin.personId, true, null,
    ]);
    expect(await auditRows(sql, g.w.orgId, 'order_wastage.resolved_by_settlement')).toHaveLength(1);
    const over = await record('100.00', 'GF-746'); // 300.00 paid, 250.00 already used: 50.00 left
    expect(over.status).toBe('open');
    await expect(record('10.00', null)).rejects.toThrow(/needs its order number/); // T-720: a platform wastage with no order number is refused
  });
});

describe('T-720 a Grab or Foodpanda wastage needs its order number', () => {
  it('R1 a platform wastage with no (or a blank) order number is refused with nothing written; with one it saves; a non-platform channel still saves without [kills: a platform wastage saved with no order number; a blank ref counted as given]', async () => {
    const g = await world('r1', { wastages: [] });
    await sql`update sales_channels set receivable_account_code = coalesce(receivable_account_code, '1220') where id = ${g.w.grabA}`;
    const record = (orderRef: string | null | undefined) =>
      asOrg(g.w.orgId, (tx) => D.recordOrderWastage(tx, g.w.admin, { storeId: g.w.storeA, salesDayId: g.dayId, channel: 'Grab', ...(orderRef === undefined ? {} : { orderRef }), amount: '10.00', reason: 'item removed', openedOn: GRAB_DAY }));
    for (const blank of [undefined, null, '', '   ']) await expect(record(blank)).rejects.toThrow(/needs its order number/);
    const [none] = await sql<{ n: string }[]>`select count(*)::text n from order_wastages where org_id = ${g.w.orgId}`;
    expect(none!.n).toBe('0');
    expect((await record('GF-900')).status).toBe('open');
    await sql`update sales_channels set platform = null, platform_store_code = null where id = ${g.w.grabA}`;
    expect((await record(null)).status).toBe('open');
  });
});

describe('T-716 one compensation never pays two wastages', () => {
  it('P6b a ref-less wastage resolved by the day rule, then a late wastage naming the compensation line\'s order stays open [kills: the same compensation spent by the ref-less day rule and again by a ref match]', async () => {
    const g = await world('p6b', { compensation: '300.00', compensationRef: 'GF-746', wastages: ['300.00'] });
    const r = await approve(g.w, g.w.managerA2, g.lineId);
    const first = await wastageRow(g.wastageIds[0]!);
    expect([first.status, first.settlement_id, first.resolved_by_settlement]).toEqual(['resolved', r.settlementId, true]);
    await sql`update sales_channels set receivable_account_code = coalesce(receivable_account_code, '1220') where id = ${g.w.grabA}`;
    const late = await asOrg(g.w.orgId, (tx) =>
      D.recordOrderWastage(tx, g.w.admin, { storeId: g.w.storeA, salesDayId: g.dayId, channel: 'Grab', orderRef: 'GF-746', amount: '300.00', reason: 'item removed', openedOn: GRAB_DAY }),
    );
    expect(late.status).toBe('open');
    const row = await wastageRow(late.id);
    expect([row.status, row.settlement_id, row.resolved_by_settlement]).toEqual(['open', null, false]);
  });
});

describe('T-716 Foodpanda: a wastage order pays only the wastage that names it', () => {
  /** Lipa Foodpanda day D1: staff 9,000.00, file 9,000.00 / commission 1,800.00 (net 7,200.00); `code` makes that order Customer Refund = Y; one open tracked Foodpanda wastage of 5,000.00 (with `ref`, if given). */
  async function fpWorld(hint: string, o: { code?: string; ref?: string }) {
    const w = await s7World(sql, `t716-${hint}`);
    await setDestination(sql, w, w.fpA);
    const dayId = await postedDay(w, w.fpA, D1, '9000.00');
    await ingest(w, w.managerA, zip(fpInvoice([{ date: D1, gross: 9000, fees: 1800, ...(o.code ? { wastage: true, code: o.code } : {}) }])));
    const line = await lineOn(sql, w.orgId, w.fpA, D1);
    const wastageId = await openWastage(w, dayId, '5000.00', { id: w.fpA, name: 'Foodpanda' }, o.ref ?? null);
    return { w, lineId: line.id, wastageId };
  }

  it('P7 the Y-order stages a cancelled_order line with its Order Code, booked as nothing (day totals unchanged); a wastage that names the code resolves [kills: Foodpanda never resolves; the line booked into the fee buckets; the code dropped]', async () => {
    const g = await fpWorld('p7a', { code: 'fp-y-0001', ref: ' FP-Y-0001' });
    const lines = await sql<{ kind: string; booked_as: string; amount: string; order_ref: string | null }[]>`
      select o.kind, o.booked_as, o.amount::text, o.order_ref from settlement_other_lines o join settlement_day_lines d on d.org_id = o.org_id and d.id = o.day_line_id where d.id = ${g.lineId}`;
    expect(lines).toEqual([{ kind: 'cancelled_order', booked_as: 'none', amount: '-7200.00', order_ref: 'FP-Y-0001' }]);
    const [day] = await sql<{ net_payout: string; platform_fee: string; commission: string; unexplained: string }[]>`
      select net_payout::text, platform_fee::text, commission::text, unexplained::text from settlement_day_lines where id = ${g.lineId}`;
    expect(day).toEqual({ net_payout: '7200.00', platform_fee: '0.00', commission: '1800.00', unexplained: '0.00' });
    const r = await approve(g.w, g.w.managerA2, g.lineId);
    const row = await wastageRow(g.wastageId);
    expect([row.status, row.disposition, row.settlement_id, row.resolved_by, row.resolved_by_settlement, row.journal_entry_id]).toEqual([
      'resolved', 'platform_paid', r.settlementId, g.w.managerA2.personId, true, null,
    ]);
    expect(await auditRows(sql, g.w.orgId, 'order_wastage.resolved_by_settlement')).toHaveLength(1);
  });

  it('P7 the Y-order does NOT resolve an unrelated ref-less (item-removal) wastage, nor one that names another order [kills: Cancelled Orders (Wastage) covering any wastage of the day]', async () => {
    const refless = await fpWorld('p7b', { code: 'fp-y-0001' });
    await approve(refless.w, refless.w.managerA2, refless.lineId);
    expect((await wastageRow(refless.wastageId)).status).toBe('open');
    const other = await fpWorld('p7c', { code: 'fp-y-0001', ref: 'FP-X-0002' });
    await approve(other.w, other.w.managerA2, other.lineId);
    expect((await wastageRow(other.wastageId)).status).toBe('open');
  });

  it('P7 a Foodpanda day with no wastage order stages no such line and leaves the wastage open [kills: a line made for every day]', async () => {
    const g = await fpWorld('p7d', { ref: 'FP-Y-0001' });
    const [n] = await sql<{ n: string }[]>`select count(*)::text n from settlement_other_lines where org_id = ${g.w.orgId} and kind in ('cancelled_order', 'compensation', 'chargeback')`;
    expect(n!.n).toBe('0');
    await approve(g.w, g.w.managerA2, g.lineId);
    expect((await wastageRow(g.wastageId)).status).toBe('open');
  });
});
