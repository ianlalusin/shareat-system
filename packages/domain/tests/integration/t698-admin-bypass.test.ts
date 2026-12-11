import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import postgres from 'postgres';

/**
 * T-698 "Admin bypass" (docs/tasks/698-settlement-admin-bypass.md, rulings R1-R8) - an administrator books a later channel-settlement day before the earlier days are decided,
 * ONLY when that day balances to exactly 0.00 on its own. Real Postgres, real ingest, real posting; the journal lines are asserted.
 *
 * World: Lipa Foodpanda, one invoice, D1 12 Oct (9,000 gross, 1,800 fees), D2 13 Oct (8,000, 1,600), D3 14 Oct (10,000, 2,000); staff recorded each day at the file figure,
 * so there is no correction. D1 is left pending: D2 is held by `earlier_day_open` alone.
 *
 * MUTANTS are named in each title `[kills: ...]`.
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
import type { Actor } from '@shareat/auth';
import { D1, D2, D3, aggText, approve, asOrg, auditRows, blockersOf, entryCount, fpWeek, lineFull, netDebit, settlementFull, settlementsOf } from './_fixtures/t511-s7a-world';

const sql = postgres(url, { max: 10 });
beforeEach(() => setStorageDriver(inMemoryDriver()));
afterAll(async () => {
  setStorageDriver(null);
  await closeDb();
  await sql.end({ timeout: 5 });
});

const REASON = 'Owner asked for the 13 Oct payout first';
const OLD_REFUSAL = 'An earlier day of this channel has not been booked or rejected yet. Decide the earlier days first.';
const bypass = (orgId: string, who: Actor, lineId: string, reason: string) => asOrg(orgId, (tx) => D.approveDay(tx, who, { lineId, adminBypass: { reason } }));
const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    const r = e as { userMessage?: string; message?: string };
    return r.userMessage ?? r.message ?? String(e);
  }
  throw new Error('expected a refusal');
};
const decisionReason = async (id: string): Promise<string | null> => (await sql<{ r: string | null }[]>`select decision_reason as r from settlement_day_lines where id = ${id}`)[0]!.r;
/** What a refused call must leave behind: nothing. */
const snapshot = async (orgId: string, lineIds: string[]) => ({
  entries: await entryCount(sql, orgId),
  settlements: (await settlementsOf(sql, orgId)).length,
  audits: (await sql<{ n: number }[]>`select count(*)::int as n from audit_log where org_id = ${orgId} and action in ('settlement_day.approved', 'settlement_day.booked_out_of_order')`)[0]!.n,
  lines: await Promise.all(lineIds.map(async (id) => [(await lineFull(sql, id)).review_state, await decisionReason(id)])),
});
async function roleActor(orgId: string, storeId: string, role: 'super_admin' | 'staff', name: string): Promise<Actor> {
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
  await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${storeId})`;
  return { personId: p!.id, orgId };
}

describe('T-698 (1) who may use the bypass: override_period_lock only [kills: authorize skipped]', () => {
  it('a manager and a staff member who post adminBypass directly are refused and nothing is written; an admin and a super admin are allowed', async () => {
    const f = await fpWeek(sql, 't698-who');
    const w = f.w;
    const staff = await roleActor(w.orgId, w.storeA, 'staff', 'Staff A');
    const before = await snapshot(w.orgId, [f.lines[D1]!, f.lines[D2]!]);
    for (const who of [w.managerA2, staff]) {
      const said = await refusal(bypass(w.orgId, who, f.lines[D2]!, REASON));
      expect(said, 'the capability refuses, in its own words, before the day is read').toMatch(/only an administrator/i);
    }
    expect(await snapshot(w.orgId, [f.lines[D1]!, f.lines[D2]!]), 'refused: nothing changed').toEqual(before);

    const r = await bypass(w.orgId, w.admin, f.lines[D2]!, REASON);
    expect((await lineFull(sql, f.lines[D2]!)).review_state).toBe('booked');
    expect(r.settlementId).toBeTruthy();

    const superAdmin = await roleActor(w.orgId, w.storeA, 'super_admin', 'Super A');
    const r3 = await bypass(w.orgId, superAdmin, f.lines[D3]!, `${REASON} too`);
    expect(r3.settlementId, 'a super admin books a later day too (D1 is still pending)').toBeTruthy();
  });
});

describe('T-698 (2) every other blocker still applies [kills: other blockers also skipped]', () => {
  it('a day held by earlier_day_open AND by a second blocker is refused with the second blocker\'s own text, nothing written', async () => {
    const f = await fpWeek(sql, 't698-other');
    const w = f.w;
    // a second blocker on D2: the platform code no longer matches the channel (store_not_matched)
    const before = await snapshot(w.orgId, [f.lines[D1]!, f.lines[D2]!]);
    await sql`update sales_channels set platform_store_code = 'SOMETHING-ELSE' where id = ${w.fpA}`;
    const codes = (await blockersOf(w, w.admin, f.lines[D2]!)).blockers.map((b) => b.code);
    expect(codes, 'control: both holds are present').toEqual(expect.arrayContaining(['earlier_day_open', 'store_not_matched']));
    const said = await refusal(bypass(w.orgId, w.admin, f.lines[D2]!, REASON));
    expect(said).toMatch(/not matched to the platform code/i);
    expect(said).not.toContain('Decide the earlier days first');
    expect(await snapshot(w.orgId, [f.lines[D1]!, f.lines[D2]!])).toEqual(before);
  });
});

describe('T-698 (3) a day that does not balance on its own is refused, nothing written [kills: difference check skipped]', () => {
  it('a payout 40.00 short of what the file says refuses with the R2 text and its figure; no journal, no booking, no audit', async () => {
    const f = await fpWeek(sql, 't698-gap');
    const w = f.w;
    await sql`update settlement_day_lines set net_payout = net_payout - 40 where id = ${f.lines[D2]!}`;
    const before = await snapshot(w.orgId, [f.lines[D1]!, f.lines[D2]!]);
    const said = await refusal(bypass(w.orgId, w.admin, f.lines[D2]!, REASON));
    expect(said).toBe(
      'This day does not balance on its own (difference ₱40.00). Booking it before the earlier days would put that gap on the wrong day. Decide the earlier days first.',
    );
    expect(await snapshot(w.orgId, [f.lines[D1]!, f.lines[D2]!]), 'no journal entry, no settlement, no audit, the day still pending').toEqual(before);
    expect((await auditRows(sql, w.orgId, 'settlement_day.booked_out_of_order')).length).toBe(0);
  });
});

describe('T-698 (4) a day that balances is booked, with its reason and its audit [kills: reason not saved; audit row dropped]', () => {
  it('journal = the plain channel settlement; decision_reason carries the prefix; one booked_out_of_order audit names the skipped day', async () => {
    const f = await fpWeek(sql, 't698-ok');
    const w = f.w;
    expect((await blockersOf(w, w.admin, f.lines[D2]!)).blockers.map((b) => b.code), 'control: the earlier day is the only hold').toEqual(['earlier_day_open']);
    expect(await refusal(approve(w, w.admin, f.lines[D2]!)), 'control: without the bypass the old refusal stands').toBe(OLD_REFUSAL);

    const r = await bypass(w.orgId, w.admin, f.lines[D2]!, `  ${REASON}  `);
    // channelsettlement.plain: Dr money account 6,400 (file net), Dr 6400 fees 1,600, Cr 1220 channel 8,000
    const s = await settlementFull(sql, r.settlementId);
    expect(await aggText(sql, s.journal_entry_id!)).toEqual(['Cr 1220 8000.00', 'Dr 1140 6400.00', 'Dr 6400 1600.00']);
    expect(await netDebit(sql, w.orgId, '1220'), '1220 still holds the two undecided days').toBe('19000.00');

    const line = await lineFull(sql, f.lines[D2]!);
    expect([line.review_state, line.decided_by, line.settlement_id]).toEqual(['booked', w.admin.personId, r.settlementId]);
    expect(await decisionReason(f.lines[D2]!), 'trimmed, with the prefix').toBe(`[Admin bypass] ${REASON}`);
    expect(await decisionReason(f.lines[D1]!), 'the earlier day is untouched').toBeNull();

    const audits = await auditRows(sql, w.orgId, 'settlement_day.booked_out_of_order');
    expect(audits).toHaveLength(1);
    expect([audits[0]!.entity_id, audits[0]!.store_id, audits[0]!.actor_person_id, audits[0]!.source]).toEqual([f.lines[D2]!, w.storeA, w.admin.personId, 'web']);
    expect(audits[0]!.after).toMatchObject({ reason: REASON, skippedEarlierDayIds: [f.lines[D1]!], skippedEarlierDates: [D1], differenceZero: true, settlementId: r.settlementId });
    expect((await auditRows(sql, w.orgId, 'settlement_day.approved')).filter((a) => a.entity_id === f.lines[D2]!), 'the normal booking audit is written too').toHaveLength(1);

    // the screen reads it back
    const detail = await asOrg(w.orgId, (tx) => D.getReviewDayDetail(tx, w.admin, { lineId: f.lines[D2]! }));
    expect(detail!.adminBypass).toMatchObject({ reason: REASON, byName: expect.any(String) });
    const list = await asOrg(w.orgId, (tx) => D.listReviewDays(tx, w.admin, {}));
    expect(list.days.find((d) => d.lineId === f.lines[D2]!)!.bookedEarly).toMatchObject({ reason: REASON });
  });
});

describe('T-698 (5) the reason is required, at least 8 characters [kills: reason check removed]', () => {
  it('a blank, 7-character or whitespace-padded short reason is refused with the sentence; nothing written', async () => {
    const f = await fpWeek(sql, 't698-reason');
    const w = f.w;
    const before = await snapshot(w.orgId, [f.lines[D2]!]);
    for (const bad of ['', '   ', 'too sht', '  abc  ', '1234567']) {
      expect(await refusal(bypass(w.orgId, w.admin, f.lines[D2]!, bad)), JSON.stringify(bad)).toBe('Give a reason of at least 8 characters.');
    }
    expect(await snapshot(w.orgId, [f.lines[D2]!])).toEqual(before);
    await bypass(w.orgId, w.admin, f.lines[D2]!, '12345678');
    expect(await decisionReason(f.lines[D2]!), 'exactly 8 is enough').toBe('[Admin bypass] 12345678');
  });
});

describe('T-698 (6) the earlier days book normally afterwards and keep their own figures [kills: bypass changes what later days post]', () => {
  it('D1 then D3 book as plain days; each settlement has its own plain shape; 1220 ends at 0.00 and 7100 holds nothing', async () => {
    const f = await fpWeek(sql, 't698-after');
    const w = f.w;
    const d2 = await bypass(w.orgId, w.admin, f.lines[D2]!, REASON);
    const d1 = await approve(w, w.managerA2, f.lines[D1]!);
    const d3 = await approve(w, w.managerA2, f.lines[D3]!);
    const shape = async (id: string) => aggText(sql, (await settlementFull(sql, id)).journal_entry_id!);
    expect(await shape(d1.settlementId)).toEqual(['Cr 1220 9000.00', 'Dr 1140 7200.00', 'Dr 6400 1800.00']);
    expect(await shape(d2.settlementId)).toEqual(['Cr 1220 8000.00', 'Dr 1140 6400.00', 'Dr 6400 1600.00']);
    expect(await shape(d3.settlementId)).toEqual(['Cr 1220 10000.00', 'Dr 1140 8000.00', 'Dr 6400 2000.00']);
    expect(await netDebit(sql, w.orgId, '1220')).toBe('0.00');
    expect(await netDebit(sql, w.orgId, '7100'), 'no silent gain or loss on any day').toBe('0.00');
    expect(await decisionReason(f.lines[D1]!), 'a normal booking keeps no decision reason').toBeNull();
    expect((await auditRows(sql, w.orgId, 'settlement_day.booked_out_of_order')).length, 'only the bypassed day is audited out of order').toBe(1);
  });
});

describe('T-698 (7) without adminBypass the behaviour is today\'s [kills: the bypass path used when adminBypass is absent]', () => {
  it('even an administrator is refused with the old sentence, and a normal in-order booking writes no bypass audit and no decision reason', async () => {
    const f = await fpWeek(sql, 't698-plain');
    const w = f.w;
    const before = await snapshot(w.orgId, [f.lines[D1]!, f.lines[D2]!]);
    expect(await refusal(approve(w, w.admin, f.lines[D2]!))).toBe(OLD_REFUSAL);
    expect(await snapshot(w.orgId, [f.lines[D1]!, f.lines[D2]!])).toEqual(before);
    const r = await approve(w, w.managerA2, f.lines[D1]!);
    expect(r.settlementId).toBeTruthy();
    expect(await decisionReason(f.lines[D1]!)).toBeNull();
    expect((await auditRows(sql, w.orgId, 'settlement_day.booked_out_of_order')).length).toBe(0);
  });

  it('a bypass sent for a day nothing holds any more books it as a normal approval: no reason kept, no out-of-order audit', async () => {
    const f = await fpWeek(sql, 't698-nothing-to-skip');
    const w = f.w;
    await approve(w, w.managerA2, f.lines[D1]!);
    await bypass(w.orgId, w.admin, f.lines[D2]!, REASON);
    expect(await decisionReason(f.lines[D2]!)).toBeNull();
    expect((await auditRows(sql, w.orgId, 'settlement_day.booked_out_of_order')).length).toBe(0);
  });
});

describe('T-698 (8) a bypass is never offered the 7100 a gap would hide [kills: gap booked through the bypass]', () => {
  it('a day that is short is refused even when the gap is inside the tolerance: only exactly 0.00 passes', async () => {
    const f = await fpWeek(sql, 't698-tiny');
    const w = f.w;
    await sql`update settlement_day_lines set net_payout = net_payout - 0.01 where id = ${f.lines[D2]!}`;
    expect(await refusal(bypass(w.orgId, w.admin, f.lines[D2]!, REASON))).toMatch(/difference ₱0\.01\)/);
  });
});
