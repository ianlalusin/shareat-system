import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import postgres from 'postgres';

/**
 * T-716 - a platform-paid wastage is resolved ONLY by the channel settlement. Ian, 13 Dec 2026: "manager must not be able to do it it must be automatically marked as
 * paid from channel settlement". Real Postgres, real ingest, real approve, real void.
 *
 * PINNED:
 *  P1  Approving a Grab day whose file carries "Compensation - Orders" that COVERS the channel-day's open tracked wastage resolves it `platform_paid` in the SAME
 *      transaction: settlement_id = the settlement, resolved_by = the approver, resolved_by_settlement = true, no journal entry of its own, one audit row.
 *  P2  Compensation that does NOT cover the day's wastages (partial) leaves them open and untouched; so does a day with no compensation line at all.
 *  P3  Voiding that settlement reopens exactly the wastages it resolved (settlement_id and the marker cleared, one audit row); a `platform_paid` a person set before the
 *      rule (marker false, same settlement_id) is left alone.
 *  P4  No person can set `platform_paid`: `resolveOrderWastage` and `recordOrderWastage` (instant channel) both refuse it, nothing written.
 *  P6  A Foodpanda day with a Customer Refund (Wastage)=Y order stages that order's "Cancelled Orders (Wastage)" as a `compensation` line (negative, booked as nothing, the
 *      day's payout and unexplained unchanged) and its approve resolves the matching open Foodpanda wastage the same way as P1; a Foodpanda day with no such order leaves it open.
 *  P5  The compensation covers the day's wastages TOGETHER: two wastages whose sum exceeds the compensation stay open (never a guess about which order was paid).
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
import { compensationCovers } from '../../src/wastage/settlement-resolve';
import { money } from '@shareat/core/money';
import { D1, GRAB_DAY, approve, asOrg, auditRows, fpInvoice, ingest, postedDay, s7World, setDestination, stageGrab, lineOn, zip, type S7World } from './_fixtures/t511-s7a-world';

const sql = postgres(url, { max: 10 });
beforeEach(() => setStorageDriver(inMemoryDriver()));
afterAll(async () => {
  setStorageDriver(null);
  await closeDb();
  await sql.end({ timeout: 5 });
});

/** A Lipa Grab day (staff 10,000.00) staged from a file saying 11,000.00 / commission 2,200.00 / compensation `compensation`, plus one open tracked wastage per amount. */
async function world(hint: string, o: { compensation?: string; wastages: string[] }) {
  const w = await s7World(sql, `t716-${hint}`);
  await setDestination(sql, w, w.grabA);
  const dayId = await postedDay(w, w.grabA, GRAB_DAY, '10000.00');
  const comp = o.compensation ?? '0.00';
  const net = (11000 - 2200 + Number(comp)).toFixed(2);
  await stageGrab(w, { orderValue: '11000.00', commission: '2200.00', net, ...(o.compensation ? { compensation: o.compensation } : {}) }, w.managerA);
  const line = await lineOn(sql, w.orgId, w.grabA, GRAB_DAY);
  const wastageIds: string[] = [];
  for (const amount of o.wastages) wastageIds.push(await openWastage(w, dayId, amount));
  return { w, dayId, lineId: line.id, wastageIds };
}

async function openWastage(w: S7World, dayId: string, amount: string, channel: { id: string; name: string } = { id: w.grabA, name: 'Grab' }): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into order_wastages (org_id, store_id, sales_day_id, channel_id, channel, type_mode, amount, reason, created_by)
    values (${w.orgId}, ${w.storeA}, ${dayId}, ${channel.id}, ${channel.name}, 'tracked', ${amount}, 'refunded order', ${w.managerA.personId}) returning id`;
  return row!.id;
}

const wastageRow = async (id: string) =>
  (await sql<{ status: string; disposition: string | null; settlement_id: string | null; resolved_by: string | null; resolved_by_settlement: boolean; journal_entry_id: string | null }[]>`
    select status, disposition, settlement_id, resolved_by, resolved_by_settlement, journal_entry_id from order_wastages where id = ${id}`)[0]!;

describe('T-716 compensationCovers (pure)', () => {
  it('covers only when there is something to cover, compensation is positive and at least the total [kills: > instead of >=; an empty list "covered"]', () => {
    expect(compensationCovers(['100.00', '50.00'], money('150.00')).covers).toBe(true);
    expect(compensationCovers(['100.00', '50.00'], money('149.99')).covers).toBe(false);
    expect(compensationCovers(['100.00', '50.00'], money('149.99')).difference).toBe('-0.01');
    expect(compensationCovers([], money('150.00')).covers).toBe(false);
    expect(compensationCovers(['10.00'], money('0.00')).covers).toBe(false);
  });
});

describe('T-716 the settlement approve resolves platform wastage', () => {
  it('P1 compensation covering the day resolves the wastage platform_paid in the same transaction: stamped, no entry of its own, audited [kills: not resolved; resolved by a person; a posting; no marker]', async () => {
    const g = await world('p1', { compensation: '300.00', wastages: ['250.00'] });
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

  it('P2 partial compensation, and a day with no compensation line, leave the wastage open [kills: a partial cover resolved; a zero cover resolved]', async () => {
    const partial = await world('p2a', { compensation: '100.00', wastages: ['250.00'] });
    await approve(partial.w, partial.w.managerA2, partial.lineId);
    expect((await wastageRow(partial.wastageIds[0]!)).status).toBe('open');
    const none = await world('p2b', { wastages: ['250.00'] });
    await approve(none.w, none.w.managerA2, none.lineId);
    expect((await wastageRow(none.wastageIds[0]!)).status).toBe('open');
    expect(await auditRows(sql, none.w.orgId, 'order_wastage.resolved_by_settlement')).toHaveLength(0);
  });

  it('P5 two wastages whose sum exceeds the compensation both stay open; two that fit together both resolve [kills: first-fit guessing which order was paid]', async () => {
    const over = await world('p5a', { compensation: '300.00', wastages: ['200.00', '150.00'] });
    await approve(over.w, over.w.managerA2, over.lineId);
    expect((await Promise.all(over.wastageIds.map(wastageRow))).map((r) => r.status)).toEqual(['open', 'open']);
    const fits = await world('p5b', { compensation: '300.00', wastages: ['200.00', '100.00'] });
    await approve(fits.w, fits.w.managerA2, fits.lineId);
    expect((await Promise.all(fits.wastageIds.map(wastageRow))).map((r) => r.disposition)).toEqual(['platform_paid', 'platform_paid']);
  });

  it('P3 a void reopens the wastages the settlement resolved and leaves one a person marked before the rule [kills: a void that leaves it resolved; a void that rewrites a person\'s own platform_paid]', async () => {
    const g = await world('p3', { compensation: '300.00', wastages: ['250.00'] });
    const r = await approve(g.w, g.w.managerA2, g.lineId);
    // a wastage a person marked platform_paid before the rule, which carries the same settlement id (the old "Mark paid" button wrote it)
    const legacy = await openWastage(g.w, g.dayId, '40.00');
    await sql`update order_wastages set status = 'resolved', disposition = 'platform_paid', settlement_id = ${r.settlementId}, resolved_by = ${g.w.managerA.personId}, resolved_at = now() where id = ${legacy}`;

    await asOrg(g.w.orgId, (tx) => D.voidChannelSettlement(tx, g.w.admin, { settlementId: r.settlementId, reason: 'The payout file was wrong' }));

    const reopened = await wastageRow(g.wastageIds[0]!);
    expect([reopened.status, reopened.disposition, reopened.settlement_id, reopened.resolved_by, reopened.resolved_by_settlement]).toEqual(['open', null, null, null, false]);
    const kept = await wastageRow(legacy);
    expect([kept.status, kept.disposition, kept.settlement_id, kept.resolved_by_settlement]).toEqual(['resolved', 'platform_paid', r.settlementId, false]);
    const rows = await auditRows(sql, g.w.orgId, 'order_wastage.reopened_by_settlement_void');
    expect(rows.map((x) => x.entity_id)).toEqual([g.wastageIds[0]]);
  });
});

describe('T-716 no person can set platform_paid', () => {
  it('P4 resolveOrderWastage refuses it and writes nothing; absorbed still works [kills: the old manual path]', async () => {
    const g = await world('p4a', { wastages: ['80.00'] });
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

  it('P4 recordOrderWastage refuses an instant-channel platform_paid [kills: the create-time door]', async () => {
    const g = await world('p4b', { wastages: [] });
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

describe('T-716 a Foodpanda wastage order resolves the Foodpanda wastage', () => {
  /** Lipa Foodpanda day D1: staff 9,000.00, file 9,000.00 / commission 1,800.00 (net 7,200.00); `wastage` marks that order Customer Refund = Y; one open tracked Foodpanda wastage of 5,000.00. */
  async function fpWorld(hint: string, wastage: boolean) {
    const w = await s7World(sql, `t716-${hint}`);
    await setDestination(sql, w, w.fpA);
    const dayId = await postedDay(w, w.fpA, D1, '9000.00');
    await ingest(w, w.managerA, zip(fpInvoice([{ date: D1, gross: 9000, fees: 1800, wastage }])));
    const line = await lineOn(sql, w.orgId, w.fpA, D1);
    const wastageId = await openWastage(w, dayId, '5000.00', { id: w.fpA, name: 'Foodpanda' });
    return { w, lineId: line.id, wastageId };
  }

  it('P6 the wastage order is a compensation line booked as nothing (day totals unchanged); approve resolves the open wastage platform_paid [kills: Foodpanda never resolves; the line booked into the fee buckets]', async () => {
    const g = await fpWorld('p6a', true);
    const lines = await sql<{ kind: string; booked_as: string; amount: string }[]>`
      select o.kind, o.booked_as, o.amount::text from settlement_other_lines o join settlement_day_lines d on d.org_id = o.org_id and d.id = o.day_line_id where d.id = ${g.lineId}`;
    expect(lines).toEqual([{ kind: 'compensation', booked_as: 'none', amount: '-7200.00' }]);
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

  it('P6 a Foodpanda day with no wastage order stages no compensation line and leaves the wastage open [kills: a line made for every day]', async () => {
    const g = await fpWorld('p6b', false);
    const [n] = await sql<{ n: string }[]>`select count(*)::text n from settlement_other_lines where org_id = ${g.w.orgId} and kind = 'compensation'`;
    expect(n!.n).toBe('0');
    await approve(g.w, g.w.managerA2, g.lineId);
    expect((await wastageRow(g.wastageId)).status).toBe('open');
  });
});
