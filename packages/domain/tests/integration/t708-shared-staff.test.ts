/**
 * T-708 - SHARED STAFF: one person working at two stores (Lipa one day, Malvar the next).
 *
 * This is a BEHAVIOUR TEST, not a feature. Ian, 13 Dec 2026: "set up malvar with same menu same items same people so we can
 * try app behavior when 2 stores share same staff like staff 1 can duty on lipa today malvar tomorrow." v1 links the same human
 * across stores ONLY for salary advances (an admin-made `staffIdentities` doc: the CAP uses the combined balance, the repayment
 * overdraw is checked per store; payroll, attendance and leave ignore the link). Every test below asserts what v2 does TODAY, and
 * is named so the behaviour reads as a sentence. A green test is a description, not an endorsement. T-708 changed no product code.
 * T-710 (Ian's rulings, 13 Dec 2026) then fixed four findings and flipped the assertions they change: F1 a salary advance lent at one store and collected at another no longer
 * leaves 1230 drifting (inter-store pair), F2 overlapping same-day attendance at two stores is refused (flagged on the clock path), F3 one person keeps one staff code
 * and codes are issued org-wide, F4 the payroll preview does not show a debt lent at another store.
 *
 * World: one org, stores Lipa + Malvar, the same menu (copied with the real T-611 copySettingsToStore), three people:
 *   P1 Pat One   - hired at Lipa, then at Malvar (the same createEmployment path the /staff/hire screen calls)
 *   P2 Pia Two   - Lipa only        P3 Paolo Three - Malvar only      (the controls)
 * The tests run IN ORDER and share the one world.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

import { AuthorizationError, can, type Actor } from '@shareat/auth';
import { readFileSync } from 'node:fs';
import { closeDb, type Tx } from '@shareat/db';
import {
  adjudicateDay,
  recordAdjustment,
  advanceBalanceOf,
  approveLeave,
  copySettingsToStore,
  createDaypart,
  createEmployment,
  createPerson,
  listRoster,
  listSalaryAdvanceHistory,
  post13thMonthRun,
  postPayRun,
  preview13thMonthRun,
  previewPayRun,
  recordLeave,
  recordPunch,
  recordSalaryAdvance,
  recordSalaryAdvanceRepayment,
  searchPersons,
  seedCanonicalPositions,
  setMenuOffer,
  setPayRate,
  setSalaryAdvancePolicy,
  silBalance,
  toShiftDay,
  attendanceRoster,
} from '@shareat/domain';
import { toBusinessDate } from '@shareat/core/datetime';

import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { asOrg, ensureRoute, rawItem, rawRule, sql, uid, type Cast } from './_fixtures/t401-s2-menu';
import { fundAccount } from './_fixtures/fund-account';
import { seedStatutoryRates } from './_fixtures/statutory-rates';

afterAll(async () => {
  vi.useRealTimers();
  await sql.end({ timeout: 5 });
  await closeDb();
});

// The story is told on ONE fixed day, 15 December 2026, 10:00 Manila (only `Date` is faked; Postgres keeps the real clock, which is always later).
// On the real clock this file failed by the calendar, not by a fault: on days 1 to 4 of a month its punches lie in the future
// (attendance_punches_not_future_check), and on 31 December the pay period also plans the year-end SIL payout.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-15T10:00:00+08:00') });
const TODAY = toBusinessDate();
const MONTH_START = `${TODAY.slice(0, 8)}01`;
const MONTH_END = (() => {
  const [y, m] = [Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7))];
  return `${TODAY.slice(0, 8)}${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
})();
const DAY1 = MONTH_START; // P1 at Lipa
const DAY2 = `${MONTH_START.slice(0, 8)}02`; // P1 at Malvar
const DAY3 = `${MONTH_START.slice(0, 8)}03`; // P1 at Lipa; the overlapping Malvar day is refused (T-710 F2)
const DAY4 = `${MONTH_START.slice(0, 8)}04`; // P1 split shift: Lipa 09-13, Malvar 17-21
// ends today, NOT at month end: a period holding 31 Dec also plans the year-end SIL cash-out for everyone (a different story)
const PERIOD = { periodStart: MONTH_START, periodEnd: TODAY };

interface W {
  orgId: string;
  lipa: string;
  malvar: string;
  admin: Actor;
  superAdmin: Actor;
  mgrLipa: Actor; // manager scoped to Lipa only
  mgrMalvar: Actor; // manager scoped to Malvar only
  adminMalvar: Actor; // admin scoped to Malvar only (runs Malvar payroll, no right at Lipa)
  p1: string;
  p2: string;
  p3: string;
  p1Lipa: string; // employment ids
  p1Malvar: string;
  p2Lipa: string;
  p3Malvar: string;
  p1LipaCode: string;
  p1MalvarCode: string;
  tillLipa: string;
  tillMalvar: string;
  officeLipa: string;
  officeMalvar: string;
  cfgLipa: string;
  cfgMalvar: string;
  variants: string[];
}
let w: W;

const actor = (personId: string): Actor => ({ personId, orgId: w.orgId });
const run = <T>(fn: (tx: Tx) => Promise<T>) => asOrg(w.orgId, fn);
/** Resolves to the thrown error (or null). */
const thrown = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error & { userMessage?: string; code?: string });

async function person(name: string, role: string, stores: string[]): Promise<Actor> {
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${w.orgId}, ${name}) returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${w.orgId}, ${role})`;
  for (const s of stores) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
  return { personId: p!.id, orgId: w.orgId };
}

/** A real hire: the SAME createEmployment call apps/erp/src/app/staff/actions.ts hireAction makes. */
const hire = (by: Actor, storeId: string, personId: string, startedOn = '2025-01-01') =>
  run((tx) => createEmployment(tx, by, { storeId, personId, employmentStatus: 'regular', startedOn }));

/** Two punches (in 09:00, out 18:00 Manila) and the adjudication that turns them into the day payroll reads. */
async function workDay(employmentId: string, day: string, from = '09:00', to = '18:00') {
  const at = (hhmm: string) => new Date(`${day}T${hhmm}:00+08:00`);
  for (const [t, intent] of [[from, 'in'], [to, 'out']] as const) {
    await run((tx) => recordPunch(tx, { clientPunchId: uid('cp'), employmentId, occurredAt: at(t), method: 'qr', assertedIntent: intent, source: 'online' }));
  }
  return run((tx) => adjudicateDay(tx, { employmentId, shiftDay: toShiftDay(at(from)) }));
}

const offers = (storeId: string) =>
  sql<{ variant_id: string; amount: string }[]>`select variant_id, amount::text from menu_offers where store_id = ${storeId} and withdrawn = false order by variant_id`;
const owed1230 = async (personId: string, storeId?: string) =>
  (await sql<{ bal: string }[]>`
    select coalesce(sum(l.debit - l.credit), 0)::text as bal from journal_lines l join journal_entries e on e.id = l.entry_id
    join accounts a on a.id = l.account_id where e.org_id = ${w.orgId} and a.code = '1230' and l.party_id = ${personId} and e.status <> 'draft'
    ${storeId ? sql`and l.store_id = ${storeId}` : sql``}`)[0]!.bal;

/** The inter-store pair balance at one store: 1250 (due from) and 2150 (due to), debit minus credit, optionally for one entry. */
const pairBal = async (code: '1250' | '2150', storeId: string, entryId?: string) =>
  (await sql<{ bal: string }[]>`
    select coalesce(sum(l.debit - l.credit), 0)::text as bal from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
    where e.org_id = ${w.orgId} and a.code = ${code} and l.store_id = ${storeId} and e.status <> 'draft' ${entryId ? sql`and e.id = ${entryId}` : sql``}`)[0]!.bal;
/** Stores whose own lines in one entry do NOT net to zero (an empty list = balanced per store as well as per entry). */
const unbalancedStores = (entryId: string) =>
  sql<{ store_id: string; net: string }[]>`select store_id, sum(debit - credit)::text as net from journal_lines where entry_id = ${entryId} group by store_id having sum(debit - credit) <> 0`;
/** Every store's 1230 for one person, lowest first: nothing may ever be negative. */
const lowest1230 = async (personId: string) =>
  Math.min(...(await Promise.all([w.lipa, w.malvar].map((st) => owed1230(personId, st)))).map(Number));

beforeAll(async () => {
  const code = uid('t708');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  const [a] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('LIPA')}, 'Lipa') returning id`;
  const [b] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('MALV')}, 'Malvar') returning id`;
  const lipa = a!.id;
  const malvar = b!.id;
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, ${MONTH_START}, ${MONTH_END}, 'open')`;
  const cfg = async (storeId: string) =>
    (await sql<{ id: string }[]>`
      insert into store_attendance_config (org_id, store_id, effective_from, required_hours_per_shift, overtime_multiplier, night_diff_multiplier, overtime_mode)
      values (${orgId}, ${storeId}, '2025-01-01', '9', '1.25', '1.10', 'multiplier') returning id`)[0]!.id;
  const cfgLipa = await cfg(lipa);
  const cfgMalvar = await cfg(malvar);
  w = { orgId, lipa, malvar, cfgLipa, cfgMalvar } as W;

  w.admin = await person('Admin', 'admin', [lipa, malvar]);
  w.superAdmin = await person('Super', 'super_admin', [lipa, malvar]);
  w.mgrLipa = await person('Manager Lipa', 'manager', [lipa]);
  w.mgrMalvar = await person('Manager Malvar', 'manager', [malvar]);
  w.adminMalvar = await person('Admin Malvar', 'admin', [malvar]);
  await run((tx) => seedCanonicalPositions(tx, orgId));

  // ---- the same menu: built at Lipa, copied to Malvar with the real T-611 function ------------------------------------------
  const [cat] = await sql<{ id: string }[]>`insert into menu_categories (org_id, name, sort_order, status, created_by) values (${orgId}, 'Mains', 0, 'active', ${w.admin.personId}) returning id`;
  const c = { orgId, categoryId: cat!.id, admin: w.admin } as unknown as Cast;
  w.variants = [];
  for (const name of ['Pork Belly', 'Beef Bulgogi', 'Rice']) {
    const v = await rawItem(c, 'a_la_carte', name);
    await rawRule(c, v.variantId);
    await ensureRoute(c, lipa, v.itemId);
    w.variants.push(v.variantId);
  }
  const lunch = await run((tx) => createDaypart(w.admin, { storeId: lipa, name: 'Lunch', days: [0, 1, 2, 3, 4, 5, 6], start: '10:00', end: '15:00' }, tx));
  const prices = ['320.00', '350.00', '45.00'];
  for (const [i, v] of w.variants.entries()) {
    await run((tx) => setMenuOffer(w.superAdmin, { storeId: lipa, variantId: v, channel: 'store', amount: prices[i]!, ...(i === 2 ? { daypartId: lunch.id } : {}) }, tx));
  }
  for (const kind of ['hours', 'kitchen', 'prices'] as const) {
    await run((tx) => copySettingsToStore(w.superAdmin, { kind, sourceStoreId: lipa, targetStoreId: malvar, replace: false, approverPersonId: w.admin.personId }, tx));
  }

  // ---- money: both stores' tills and office safes, the statutory tables, a minimum wage per store -----------------------------
  for (const storeId of [lipa, malvar]) {
    await fundAccount(sql, { orgId, storeId, code: '1110', amount: '50000.00' });
    await fundAccount(sql, { orgId, storeId, code: '1130', amount: '10000000.00' });
  }
  const acct = async (storeId: string, custodian: string) =>
    (await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = ${custodian} and is_foundation`)[0]!.id;
  w.tillLipa = await acct(lipa, 'cashier');
  w.tillMalvar = await acct(malvar, 'cashier');
  w.officeLipa = await acct(lipa, 'office');
  w.officeMalvar = await acct(malvar, 'office');
  await seedStatutoryRates(orgId, w.admin, [lipa, malvar]);

  // ---- the people: created through createPerson (the hire screen's path) -----------------------------------------------------
  const mk = async (last: string, first: string) => (await run((tx) => createPerson(tx, w.admin, { storeId: lipa, name: { lastName: last, firstName: first } }))).id;
  w.p1 = await mk('One', 'Pat');
  w.p2 = await mk('Two', 'Pia');
  w.p3 = await mk('Three', 'Paolo');
  // government numbers on the PERSON (persons.sss_no ...), so the statutory pass is live for P1 and the controls
  const digits = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
  for (const p of [w.p1, w.p2, w.p3]) await sql`update persons set sss_no = ${digits(10)}, philhealth_no = ${digits(12)}, pagibig_no = ${digits(12)}, tin = ${digits(9)} where id = ${p}`;
}, 120_000);

// =====================================================================================================================
describe('T-708 the menu: Malvar gets Lipa\'s menu through the real copy-from-store function', () => {
  it('Malvar ends up with the same prices (same variants, same amounts) and the same kitchen routes as Lipa, and the same-named hours', async () => {
    const lipa = await offers(w.lipa);
    const malvar = await offers(w.malvar);
    expect(lipa).toHaveLength(3);
    expect(malvar.map((o) => `${o.variant_id}:${o.amount}`)).toEqual(lipa.map((o) => `${o.variant_id}:${o.amount}`));
    const routes = (s: string) => sql<{ n: number }[]>`select count(*)::int as n from kitchen_routes where store_id = ${s}`;
    expect((await routes(w.malvar))[0]!.n).toBe((await routes(w.lipa))[0]!.n);
    const hours = await sql<{ name: string }[]>`select name from menu_dayparts where store_id = ${w.malvar}`;
    expect(hours.map((h) => h.name)).toEqual(['Lunch']);
  });
  it('the copy needs an approver person id and NO PIN at domain level (the PIN is checked by the screen\'s action before the call)', async () => {
    // Re-copying changes nothing (idempotent) and succeeds with only approverPersonId: no pin argument exists on the function.
    const r = await run((tx) => copySettingsToStore(w.superAdmin, { kind: 'prices', sourceStoreId: w.lipa, targetStoreId: w.malvar, replace: false, approverPersonId: w.admin.personId }, tx));
    expect(r.counts.added).toBe(0);
  });
});

// =====================================================================================================================
describe('T-708 Q1: can an existing person get a second open employment at another store?', () => {
  it('YES: hiring P1 at Lipa and then at Malvar through createEmployment (the /staff/hire "existing person" path) gives two open employments carrying the SAME staff code (T-710 F3)', async () => {
    const e1 = await hire(w.admin, w.lipa, w.p1);
    const e2 = await hire(w.admin, w.malvar, w.p1, '2026-01-01');
    w.p1Lipa = e1.id;
    w.p1Malvar = e2.id;
    w.p1LipaCode = e1.staffCode;
    w.p1MalvarCode = e2.staffCode;
    expect(e1.id).not.toBe(e2.id);
    expect(e1.personId).toBe(e2.personId);
    // T-710 F3: ONE PERSON, ONE CODE. Codes are issued across the whole org, and the second hire of the same person keeps the code they already have.
    expect(e1.staffCode).toBe('SE-001');
    expect(e2.staffCode).toBe('SE-001');
    expect(e1.id).not.toBe(e2.id);
    expect(e1.personId).toBe(e2.personId);
    const open = await sql`select id from employments where person_id = ${w.p1} and ended_on is null`;
    expect(open).toHaveLength(2);
    // the controls
    w.p2Lipa = (await hire(w.admin, w.lipa, w.p2)).id;
    w.p3Malvar = (await hire(w.admin, w.malvar, w.p3)).id;
  });

  it('a third open employment of P1 at the SAME store is refused (one open employment per person per store still holds)', async () => {
    const err = await thrown(hire(w.admin, w.malvar, w.p1));
    expect(String(err?.message)).toMatch(/already has an open employment at this store/);
  });

  it('the hire screen\'s existing-person SEARCH finds P1 for a Malvar manager who works only at Malvar: found in full when P1 works at one of the manager\'s stores', async () => {
    // mgrMalvar needs enrol_staff to search; managers hold it by role in the capability matrix. If this ever turns red the gate moved.
    const hits = await run((tx) => searchPersons(tx, w.mgrMalvar, { query: 'Pat' }));
    expect(hits.map((h) => h.id)).toContain(w.p1);
    const hit = hits.find((h) => h.id === w.p1)!;
    expect('branches' in hit).toBe(false); // a FULL record, not the name+branch stub, because P1 already works at Malvar's store too
  });

  it('the capability that gates the second employment is enrol_staff AT THE TARGET STORE: a Lipa-only manager cannot add P1 to Malvar', async () => {
    const [extra] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${w.orgId}, 'Extra Person') returning id`;
    await hire(w.admin, w.lipa, extra!.id);
    const refused = await thrown(hire(w.mgrLipa, w.malvar, extra!.id));
    expect(refused).toBeInstanceOf(AuthorizationError);
    // and the same manager CAN hire at his own store, so it is the store scope that refused, not the role
    expect(await run((tx) => can(tx, w.mgrLipa, 'enrol_staff', { storeId: w.lipa }))).toBe(true);
    expect(await run((tx) => can(tx, w.mgrLipa, 'enrol_staff', { storeId: w.malvar }))).toBe(false);
  });

  it('P1 appears on BOTH rosters, once each, under the store\'s own staff code', async () => {
    const lipa = await run((tx) => listRoster(tx, { storeId: w.lipa }));
    const malvar = await run((tx) => listRoster(tx, { storeId: w.malvar }));
    expect(lipa.filter((r) => r.personId === w.p1)).toHaveLength(1);
    expect(malvar.filter((r) => r.personId === w.p1)).toHaveLength(1);
    expect(lipa.some((r) => r.personId === w.p3)).toBe(false);
    expect(malvar.some((r) => r.personId === w.p2)).toBe(false);
  });
});

// =====================================================================================================================
describe('T-708 Q2: attendance - day 1 at Lipa, day 2 at Malvar, and a same-day double booking', () => {
  it('day 1 lands on Lipa\'s attendance and day 2 on Malvar\'s: each day carries its own store, employment and the store\'s own attendance config', async () => {
    const d1 = await workDay(w.p1Lipa, DAY1);
    const d2 = await workDay(w.p1Malvar, DAY2);
    expect(d1).toMatchObject({ storeId: w.lipa, employmentId: w.p1Lipa, personId: w.p1, shiftDay: DAY1, attendanceConfigId: w.cfgLipa });
    expect(d2).toMatchObject({ storeId: w.malvar, employmentId: w.p1Malvar, personId: w.p1, shiftDay: DAY2, attendanceConfigId: w.cfgMalvar });
    expect(d1.computedMinutes).toBe(540);
    expect(d2.computedMinutes).toBe(540);
    // Lipa's roster of days shows day 1 only, Malvar's shows day 2 only
    const lipaDays = await run((tx) => attendanceRoster(tx, w.admin, { storeId: w.lipa, from: DAY1, to: DAY3 }));
    const malvarDays = await run((tx) => attendanceRoster(tx, w.admin, { storeId: w.malvar, from: DAY1, to: DAY3 }));
    expect(lipaDays.filter((d) => d.personId === w.p1).map((d) => d.shiftDay)).toEqual([DAY1]);
    expect(malvarDays.filter((d) => d.personId === w.p1).map((d) => d.shiftDay)).toEqual([DAY2]);
  });

  it('the controls work their own store\'s day', async () => {
    await workDay(w.p2Lipa, DAY1);
    await workDay(w.p3Malvar, DAY1);
    const n = await sql<{ n: number }[]>`select count(*)::int as n from attendance_days where org_id = ${w.orgId}`;
    expect(n[0]!.n).toBe(4);
  });

  it('a punch is attributed to the EMPLOYMENT it is filed against: the store is taken from the employment, so the same person cannot punch "at Malvar" on a Lipa employment', async () => {
    const [p] = await sql<{ store_id: string }[]>`select store_id from attendance_punches where employment_id = ${w.p1Malvar} limit 1`;
    expect(p!.store_id).toBe(w.malvar);
  });

  it('T-710 F2: SAME-DAY OVERLAP is REFUSED - Lipa is credited 09:00-18:00, so a Malvar day over the same hours is refused with a sentence that names no other store or times, and writes no day', async () => {
    const d1 = await workDay(w.p1Lipa, DAY3);
    expect(d1.computedMinutes).toBe(540);
    const err = await thrown(workDay(w.p1Malvar, DAY3));
    expect(err?.userMessage).toBe(
      `This person is already credited at another store over the same hours on ${DAY3}. One person cannot work two stores at the same time. Ask that store's manager to void or correct their day first.`,
    );
    const days = await sql<{ n: number }[]>`select count(*)::int as n from attendance_days where person_id = ${w.p1} and shift_day = ${DAY3}`;
    expect(days[0]!.n).toBe(1); // Lipa's only: 9 hours for one person in one calendar day, not 18
  });

  it('T-710 F2 (clock-in path): the ingestor cannot turn a punch away, so it FLAGS the day instead of crediting it - overlaps_other_store, needs_review - a manager cannot verify it, and voiding it is allowed', async () => {
    // The ingestor calls adjudicateDay with onOverlap 'flag' (asserted on its source below). The Malvar punches of the refused attempt above are already recorded.
    const flagged = await run((tx) => adjudicateDay(tx, { employmentId: w.p1Malvar, shiftDay: toShiftDay(new Date(`${DAY3}T09:00:00+08:00`)), onOverlap: 'flag' }));
    expect(flagged.status).toBe('needs_review');
    expect(flagged.anomalies).toContain('overlaps_other_store');
    expect(readFileSync('packages/domain/src/sync/ingestor.ts', 'utf8')).toMatch(/adjudicateDay\(inner as Tx, \{ employmentId: employment\.id, shiftDay, onOverlap: 'flag' \}\)/);
    // a manager VERIFYING the flagged day is refused (it carries an unresolved anomaly)
    const [cred] = await sql<{ id: string }[]>`insert into person_credentials (person_id, kind, store_id, secret_hash, lookup_hash) values (${w.admin.personId}, 'pin', ${w.malvar}, ${uid('h')}, ${uid('l')}) returning id`;
    const [ses] = await sql<{ id: string }[]>`insert into sessions (token_hash, person_id, credential_id, credential_kind, store_id, expires_at) values (${uid('t')}, ${w.admin.personId}, ${cred!.id}, 'pin', ${w.malvar}, now() + interval '12 hours') returning id`;
    const refused = await thrown(run((tx) => recordAdjustment(tx, w.admin, { employmentId: w.p1Malvar, shiftDay: DAY3, kind: 'verify', sessionId: ses!.id } as never)));
    expect(String(refused?.message)).toContain('overlaps_other_store'); // the existing rule: a day with an unresolved anomaly cannot be verified
    // voiding it is the way out and is never refused
    await run((tx) => recordAdjustment(tx, w.admin, { employmentId: w.p1Malvar, shiftDay: DAY3, kind: 'void', reason: 'Double booking with Lipa', sessionId: ses!.id } as never));
    const [d] = await sql<{ status: string }[]>`select status from attendance_days where employment_id = ${w.p1Malvar} and shift_day = ${DAY3}`;
    expect(d!.status).toBe('voided');
  });

  it('T-710 F2: a SPLIT SHIFT the same day (Lipa 09:00-13:00, Malvar 17:00-21:00) does not overlap and is allowed at both stores', async () => {
    const a = await workDay(w.p1Lipa, DAY4, '09:00', '13:00');
    const b = await workDay(w.p1Malvar, DAY4, '17:00', '21:00');
    expect([a.storeId, b.storeId]).toEqual([w.lipa, w.malvar]);
    // stand-in for a manager discarding the short days so the payroll figures below stay on whole days
    await sql`update attendance_days set status = 'voided' where person_id = ${w.p1} and shift_day = ${DAY4}`;
  });

  it('setup for payroll: the days were filed days late, so they sit in the review queue; a manager VERIFIES them (stand-in: the status flip the review screen makes)', async () => {
    const q = await sql<{ n: number }[]>`select count(*)::int as n from attendance_days where org_id = ${w.orgId} and status = 'needs_review'`;
    expect(q[0]!.n).toBeGreaterThan(0);
    await sql`update attendance_days set status = 'verified' where org_id = ${w.orgId} and status = 'needs_review'`;
  });
});

// =====================================================================================================================
describe('T-708 Q5: leave - the balance is per PERSON, the days are blocked per person', () => {
  const MAR = (d: number) => `2026-03-${String(d).padStart(2, '0')}`;
  const rec = (employmentId: string, leaveType: string, dates: string[]) =>
    run((tx) => recordLeave(tx, w.admin, { employmentId, leaveType, days: dates.map((date) => ({ date, kind: 'leave' as const })) } as never));

  it('the Service Incentive Leave balance is ONE balance for the person: 3 paid SIL days taken at Lipa leave 2 for Malvar (5 per year total, not 5 per store)', async () => {
    await rec(w.p1Lipa, 'sil', [MAR(2), MAR(3), MAR(4)]);
    const b = await run((tx) => silBalance(tx, w.admin, { personId: w.p1, year: 2026 } as never));
    expect(b).toMatchObject({ entitlement: 5, used: 3, remaining: 2 });
    await rec(w.p1Malvar, 'sil', [MAR(5), MAR(6)]);
    const after = await run((tx) => silBalance(tx, w.admin, { personId: w.p1, year: 2026 } as never));
    expect(after).toMatchObject({ used: 5, remaining: 0 });
    const err = await thrown(rec(w.p1Malvar, 'sil', [MAR(9)]));
    expect(err?.code).toBe('SIL_BALANCE_EXHAUSTED');
    const err2 = await thrown(rec(w.p1Lipa, 'sil', [MAR(9)]));
    expect(err2?.code).toBe('SIL_BALANCE_EXHAUSTED');
  });

  it('leave at Lipa BLOCKS the same date at Malvar (a person cannot be on leave at one store and at work or on leave at the other)', async () => {
    await rec(w.p1Lipa, 'sick', [MAR(16)]);
    const err = await thrown(rec(w.p1Malvar, 'sick', [MAR(16)]));
    expect(err, 'a second leave on the same date at the other store should be refused').not.toBeNull();
    expect(String(err?.code)).toMatch(/^LEAVE_/);
  });

  it('the control P2 (one store) keeps her own full SIL balance: 5 entitled, none used', async () => {
    const b = await run((tx) => silBalance(tx, w.admin, { personId: w.p2, year: 2026 } as never));
    expect(b).toMatchObject({ entitlement: 5, used: 0, remaining: 5 });
  });

  it('a Malvar-only manager cannot decide or record leave filed against the LIPA employment (manage_attendance is judged at the employment\'s own store)', async () => {
    const err = await thrown(run((tx) => recordLeave(tx, w.mgrMalvar, { employmentId: w.p1Lipa, leaveType: 'sick', days: [{ date: MAR(23), kind: 'leave' }] } as never)));
    expect(err).toBeInstanceOf(AuthorizationError);
    void approveLeave;
  });
});

// =====================================================================================================================
describe('T-708 Q4: salary advance - the one place v1 links the staff, and v2 links them without any admin step', () => {
  const advance = (by: Actor, storeId: string, personId: string, amount: string, account: string, over: Record<string, unknown> = {}) =>
    run((tx) => recordSalaryAdvance(tx, by, { storeId, personId, amount, reason: 'Medicine for a child', moneyAccountId: account, requestId: randomUUID(), ...over } as never));

  it('an advance is recorded AT A STORE against the person; it needs P1 to have an open employment THERE (P2 has none at Malvar, so Malvar refuses her)', async () => {
    const r = await advance(w.admin, w.lipa, w.p1, '1000.00', w.tillLipa);
    expect(r.replayed).toBe(false);
    const err = await thrown(advance(w.admin, w.malvar, w.p2, '100.00', w.tillMalvar));
    expect(err?.userMessage).toBe('That person does not work at this store, so a salary advance cannot be recorded for them here.');
  });

  it('Malvar\'s books see the debt: the balance is the PERSON\'s, summed over every store (org-wide), exactly what v1 needs an admin-made staffIdentities link for', async () => {
    expect(String(await run((tx) => advanceBalanceOf(tx, w.orgId, w.p1)))).toBe('1000.00');
    // posted at Lipa: the 1230 line carries Lipa's store id
    expect(await owed1230(w.p1, w.lipa)).toBe('1000.00');
    expect(await owed1230(w.p1, w.malvar)).toBe('0');
  });

  it('the CAP uses the COMBINED balance: Malvar\'s "owe at most 1,500" limit refuses a further 800 at Malvar because 1,000 is already owed at Lipa (cashier refused; admin may pass it with a reason)', async () => {
    await run((tx) => setSalaryAdvancePolicy(tx, w.admin, { storeId: w.malvar, maxPerAdvance: '', maxOwed: '1500.00', allowedWeekdays: null } as never));
    const refused = await thrown(advance(w.mgrMalvar, w.malvar, w.p1, '800.00', w.tillMalvar));
    // the manager holds approve_expense, so he is the one who may pass the limit WITH a reason; without it he is told why
    expect(refused?.userMessage).toContain('a person may owe the store at most');
    const passed = await advance(w.mgrMalvar, w.malvar, w.p1, '800.00', w.tillMalvar, { overrideReason: 'Hospital bill for the mother' });
    expect(passed.overridden).toHaveLength(1);
    expect(String(await run((tx) => advanceBalanceOf(tx, w.orgId, w.p1)))).toBe('1800.00');
    // Lipa has NO policy of its own set: the limit applies where the advance is RECORDED, but it reads the person's debt everywhere
    expect(await owed1230(w.p1, w.lipa)).toBe('1000.00');
    expect(await owed1230(w.p1, w.malvar)).toBe('800.00');
  });

  it('a manager recording an advance for the person he works beside is fine; recording one for HIMSELF is refused whatever the number of his jobs (the self check is on the person, not the employment)', async () => {
    await hire(w.admin, w.malvar, w.mgrMalvar.personId);
    const err = await thrown(advance(w.mgrMalvar, w.malvar, w.mgrMalvar.personId, '100.00', w.tillMalvar));
    expect(err?.userMessage).toBe('You cannot record a salary advance for yourself. Ask a manager to do it.');
  });

  it('PRIVACY: a Malvar manager reading P1\'s history from Malvar sees ONLY the Malvar advance and a debt narrowed to Malvar (800), and is refused outright when he asks for Lipa', async () => {
    const view = await run((tx) => listSalaryAdvanceHistory(tx, w.mgrMalvar, { personId: w.p1, storeId: w.malvar }));
    expect(view.rows.filter((r) => r.kind === 'advance')).toHaveLength(1);
    expect(String(view.owed)).toBe('800.00');
    const asked = await thrown(run((tx) => listSalaryAdvanceHistory(tx, w.mgrMalvar, { personId: w.p1, storeId: w.lipa })));
    expect(asked).toBeInstanceOf(AuthorizationError);
    // the admin, who covers both stores, sees the whole 1,800
    const all = await run((tx) => listSalaryAdvanceHistory(tx, w.admin, { personId: w.p1, storeId: w.lipa }));
    expect(String(all.owed)).toBe('1800.00');
    expect(all.rows.filter((r) => r.kind === 'advance')).toHaveLength(2);
  });

  it('T-710 F1 REPAYMENT: P1 repays 600 in cash AT MALVAR\'s office against the LIPA advance (oldest first): the cash is Malvar\'s, the credit goes to LIPA\'s 1230, and a 1250/2150 pair says Malvar holds Lipa\'s 600', async () => {
    const r = await run((tx) => recordSalaryAdvanceRepayment(tx, w.mgrMalvar, { storeId: w.malvar, personId: w.p1, amount: '600.00', moneyAccountId: w.officeMalvar, requestId: randomUUID() }));
    expect(r.replayed).toBe(false);
    expect(String(await run((tx) => advanceBalanceOf(tx, w.orgId, w.p1)))).toBe('1200.00');
    // each store's 1230 now says what THAT store is still owed: Lipa lent 1,000 and got 600 back; Malvar lent 800 and was repaid nothing of it. Nothing is negative.
    expect(await owed1230(w.p1, w.lipa)).toBe('400.00');
    expect(await owed1230(w.p1, w.malvar)).toBe('800.00');
    expect(await lowest1230(w.p1)).toBeGreaterThanOrEqual(0);
    // the pair: Lipa is owed 600 by Malvar (1250 at Lipa), Malvar owes Lipa 600 (2150 at Malvar), equal and opposite
    expect(await pairBal('1250', w.lipa, r.entryId)).toBe('600.00');
    expect(await pairBal('2150', w.malvar, r.entryId)).toBe('-600.00');
    expect(await unbalancedStores(r.entryId)).toEqual([]);
    // ...and over-repaying past the total is still refused
    const over = await thrown(run((tx) => recordSalaryAdvanceRepayment(tx, w.mgrMalvar, { storeId: w.malvar, personId: w.p1, amount: '1300.00', moneyAccountId: w.officeMalvar, requestId: randomUUID() })));
    expect(over?.userMessage).toContain('more than the');
  });
});

// =====================================================================================================================
describe('T-708 Q3: payroll - one payslip PER EMPLOYMENT, run by each store for its own days', () => {
  it('setup: P1 is paid 540/day at Lipa and 600/day at Malvar (rates belong to the employment, not the person)', async () => {
    const rate = (employmentId: string, storeId: string, amount: string) =>
      run((tx) => setPayRate(tx, w.admin, { employmentId, storeId, basis: 'daily', amount, effectiveFrom: '2026-01-01' }));
    await rate(w.p1Lipa, w.lipa, '540.00');
    await rate(w.p1Malvar, w.malvar, '600.00');
    await rate(w.p2Lipa, w.lipa, '540.00');
    await rate(w.p3Malvar, w.malvar, '600.00');
  });

  it('each store\'s PREVIEW pays P1 only for that store\'s days: Lipa 2 days at 540 (day 1 and day 3), Malvar 1 day at 600 (day 2; its day 3 was refused)', async () => {
    const pl = await run((tx) => previewPayRun(tx, w.admin, { storeId: w.lipa, ...PERIOD }));
    const pm = await run((tx) => previewPayRun(tx, w.admin, { storeId: w.malvar, ...PERIOD }));
    const sl = pl.slips.filter((s) => s.personId === w.p1);
    const sm = pm.slips.filter((s) => s.personId === w.p1);
    expect(sl).toHaveLength(1);
    expect(sm).toHaveLength(1);
    expect(sl[0]!.employmentId).toBe(w.p1Lipa);
    expect(sm[0]!.employmentId).toBe(w.p1Malvar);
    expect(sl[0]!.daysWorked).toBe(2); // DAY1 + DAY3
    expect(sm[0]!.daysWorked).toBe(1); // DAY2 only
    expect(String(sl[0]!.basicPay)).toBe('1080.00');
    expect(String(sm[0]!.basicPay)).toBe('600.00');
  });

  it('T-710 F2: the refused double-booked day is paid ONCE (Lipa), never twice, and nothing waits in the review queue on its account', async () => {
    const pl = await run((tx) => previewPayRun(tx, w.admin, { storeId: w.lipa, ...PERIOD }));
    expect(pl.needsReviewDays).toBe(0);
    const [d] = await sql<{ n: number }[]>`select count(*)::int as n from attendance_days where person_id = ${w.p1} and shift_day = ${DAY3} and status in ('computed','verified')`;
    expect(d!.n).toBe(1);
  });

  it('T-710 F4 PRIVACY: the payroll preview at Malvar shows Malvar\'s OWN lent balance (800) and what other stores lent only as an unnamed, amountless line - unless the viewer runs payroll at that store too', async () => {
    const asMalvar = await run((tx) => previewPayRun(tx, w.adminMalvar, { storeId: w.malvar, ...PERIOD }));
    const hidden = asMalvar.advanceBoxes.find((b) => b.personId === w.p1)!;
    expect(String(hidden.owedHere)).toBe('800.00');
    expect(hidden.elsewhere).toEqual([{ storeName: null, amount: null }]); // "Also owes at another store": no figure, no store name
    expect(JSON.stringify(hidden.elsewhere)).not.toMatch(/Lipa|400/);
    // a viewer who runs payroll at BOTH stores sees the other store's name and amount (Lipa lent 1,000, 600 of it was repaid in cash at Malvar)
    const both = await run((tx) => previewPayRun(tx, w.admin, { storeId: w.malvar, ...PERIOD }));
    const box = both.advanceBoxes.find((b) => b.personId === w.p1)!;
    expect(String(box.owedHere)).toBe('800.00');
    expect(box.elsewhere.map((e) => [e.storeName, String(e.amount)])).toEqual([['Lipa', '400.00']]);
    expect(String(box.owed)).toBe('1200.00'); // the clamp the server judges a typed figure against: everything owed, never shown as one number
    // whether a Malvar-only MANAGER may open that preview at all is the run_payroll capability
    expect(await run((tx) => can(tx, w.mgrMalvar, 'run_payroll', { storeId: w.malvar }))).toBe(false);
  });

  it('posting both stores gives P1 exactly TWO payslips (one per employment, in two different pay runs), and each store\'s run holds only its own', async () => {
    const lipa = await run((tx) => postPayRun(tx, w.admin, { storeId: w.lipa, ...PERIOD, moneyAccountId: w.officeLipa }));
    const malvar = await run((tx) => postPayRun(tx, w.admin, { storeId: w.malvar, ...PERIOD, moneyAccountId: w.officeMalvar }));
    expect(lipa.payslips).toBe(2); // P1 + P2
    expect(malvar.payslips).toBe(2); // P1 + P3
    const slips = await sql<{ run_id: string; employment_id: string; store_id: string }[]>`
      select p.run_id, p.employment_id, r.store_id from payslips p join pay_runs r on r.id = p.run_id where p.person_id = ${w.p1} order by r.store_id`;
    expect(slips).toHaveLength(2);
    expect(new Set(slips.map((s) => s.store_id))).toEqual(new Set([w.lipa, w.malvar]));
    expect(new Set(slips.map((s) => s.employment_id))).toEqual(new Set([w.p1Lipa, w.p1Malvar]));
  });

  it('STATUTORY is NOT doubled: month-to-date is read per PERSON across stores, so the second slip carries only the increment - SSS and PhilHealth are charged once (on the first slip posted), Pag-IBIG tops up to what ONE job of the combined pay would owe', async () => {
    const rows = await sql<{ store_id: string; sss_ee: string; sss_er: string; philhealth_ee: string; pagibig_ee: string }[]>`
      select r.store_id, p.sss_ee::text, p.sss_er::text, p.philhealth_ee::text, p.pagibig_ee::text from payslips p join pay_runs r on r.id = p.run_id where p.person_id = ${w.p1}`;
    const lipa = rows.find((r) => r.store_id === w.lipa)!;
    const malvar = rows.find((r) => r.store_id === w.malvar)!;
    // Lipa posted first: the minimum SSS base (5,000) x 5% = 250 EE / 500 ER, PhilHealth floor 10,000 x 2.5% = 250, Pag-IBIG 1% of 1,080 (under 1,500)
    expect(lipa).toMatchObject({ sss_ee: '250.00', sss_er: '500.00', philhealth_ee: '250.00', pagibig_ee: '10.80' });
    // Malvar posted second: SSS and PhilHealth already at their minimum for the month, so 0; Pag-IBIG is 2% of the COMBINED 1,680 (33.60) less the 10.80 taken = 22.80
    expect(malvar).toMatchObject({ sss_ee: '0.00', sss_er: '0.00', philhealth_ee: '0.00', pagibig_ee: '22.80' });
    expect(Number(lipa.pagibig_ee) + Number(malvar.pagibig_ee)).toBeCloseTo(33.6, 2); // = 2% x (1,080 + 600): the same as ONE employment paying the combined wage
    // the single-store control, on 600 of pay, pays the SAME 250 / 250 minimums: a second job does not add a second minimum
    const [paolo] = await sql<{ sss_ee: string; philhealth_ee: string }[]>`select p.sss_ee::text, p.philhealth_ee::text from payslips p where p.person_id = ${w.p3}`;
    expect(paolo).toMatchObject({ sss_ee: '250.00', philhealth_ee: '250.00' });
  });

  it('the 13th-month basis is per EMPLOYMENT (each store pays 1/12 of the basic pay it paid), the tax-exempt ceiling is per PERSON across both: previews at both stores each carry P1 once', async () => {
    const pl = await run((tx) => preview13thMonthRun(tx, w.admin, { storeId: w.lipa, year: Number(TODAY.slice(0, 4)) }));
    const pm = await run((tx) => preview13thMonthRun(tx, w.admin, { storeId: w.malvar, year: Number(TODAY.slice(0, 4)) }));
    const l = pl.payouts.filter((p) => p.personId === w.p1);
    const m = pm.payouts.filter((p) => p.personId === w.p1);
    expect(l).toHaveLength(1);
    expect(m).toHaveLength(1);
    expect(String(l[0]!.basicPayEarned)).toBe('1080.00');
    expect(String(m[0]!.basicPayEarned)).toBe('600.00');
    expect(String(l[0]!.grossPay)).toBe('90.00'); // 1080 / 12
    expect(String(m[0]!.grossPay)).toBe('50.00'); // 600 / 12
    void post13thMonthRun;
  });
});

// =====================================================================================================================
describe('T-708 Q4 (continued): the advance meets payroll', () => {
  it('payroll at EACH store recovers the one shared debt: Lipa takes 216 (20% of its 1,080), Malvar 120 (20% of its 600); together 336 of the 1,200 left, never more than owed (no double recovery across stores)', async () => {
    const rows = await sql<{ store_id: string; advance_recovered: string }[]>`
      select r.store_id, p.advance_recovered::text from payslips p join pay_runs r on r.id = p.run_id where p.person_id = ${w.p1}`;
    expect(Object.fromEntries(rows.map((r) => [r.store_id === w.lipa ? 'lipa' : 'malvar', r.advance_recovered]))).toEqual({ lipa: '216.00', malvar: '120.00' });
    expect(await owed1230(w.p1)).toBe('864.00'); // 1,200 - 336, the person's debt across both stores
    expect(String(await run((tx) => advanceBalanceOf(tx, w.orgId, w.p1)))).toBe('864.00');
  });

  it('T-710 F1: ...and each store\'s 1230 still says where the money is owed: Lipa 64 (1,000 lent less 600 cash, 216 and 120 from pay - the Malvar run took the LIPA advance first), Malvar 800; neither is negative; the 1250/2150 pair is equal and opposite and every payslip entry balances per store', async () => {
    expect(await owed1230(w.p1, w.lipa)).toBe('64.00');
    expect(await owed1230(w.p1, w.malvar)).toBe('800.00');
    expect(await lowest1230(w.p1)).toBeGreaterThanOrEqual(0);
    // Malvar's pay run took 120 off Lipa's advance: 600 (cash) + 120 (pay) is what Malvar holds of Lipa's money
    expect(await pairBal('1250', w.lipa)).toBe('720.00');
    expect(await pairBal('2150', w.malvar)).toBe('-720.00');
    expect(await pairBal('1250', w.malvar)).toBe('0');
    expect(await pairBal('2150', w.lipa)).toBe('0');
    const slips = await sql<{ journal_entry_id: string }[]>`select journal_entry_id from payslips where person_id = ${w.p1}`;
    for (const sl of slips) expect(await unbalancedStores(sl.journal_entry_id)).toEqual([]);
  });

  it('T-710 F1 FIFO across two lenders: a person who borrowed 300 at Lipa and then 200 at Malvar repays 400 at Malvar\'s office - Lipa\'s (older) 300 is cleared first, then 100 of Malvar\'s; Lipa ends at 0, never negative', async () => {
    const [x] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${w.orgId}, 'Fifo Four') returning id`;
    const p4 = x!.id;
    const l = await hire(w.admin, w.lipa, p4);
    const m = await hire(w.admin, w.malvar, p4, '2026-01-01');
    expect(m.staffCode).toBe(l.staffCode); // F3: the same person keeps one code
    const adv = (storeId: string, amount: string, account: string) =>
      run((tx) => recordSalaryAdvance(tx, w.admin, { storeId, personId: p4, amount, reason: 'Tuition for a child', moneyAccountId: account, requestId: randomUUID() } as never));
    await adv(w.lipa, '300.00', w.tillLipa);
    await adv(w.malvar, '200.00', w.tillMalvar);
    const r = await run((tx) => recordSalaryAdvanceRepayment(tx, w.mgrMalvar, { storeId: w.malvar, personId: p4, amount: '400.00', moneyAccountId: w.officeMalvar, requestId: randomUUID() }));
    expect(await owed1230(p4, w.lipa)).toBe('0.00');
    expect(await owed1230(p4, w.malvar)).toBe('100.00');
    expect(await lowest1230(p4)).toBeGreaterThanOrEqual(0);
    expect(await pairBal('1250', w.lipa, r.entryId)).toBe('300.00'); // only the Lipa share crosses; Malvar's own 100 is a plain same-store credit
    expect(await pairBal('2150', w.malvar, r.entryId)).toBe('-300.00');
    expect(await unbalancedStores(r.entryId)).toEqual([]);
    expect(String(await run((tx) => advanceBalanceOf(tx, w.orgId, p4)))).toBe('100.00');
  });

});

// =====================================================================================================================
describe('T-708 privacy: what a Malvar manager can see of P1\'s Lipa work', () => {
  it('Lipa attendance and Lipa payroll are CLOSED to a Malvar-only manager (judged at the Lipa store)', async () => {
    expect(await thrown(run((tx) => attendanceRoster(tx, w.mgrMalvar, { storeId: w.lipa, from: DAY1, to: DAY3 })))).toBeInstanceOf(AuthorizationError);
    expect(await thrown(run((tx) => previewPayRun(tx, w.mgrMalvar, { storeId: w.lipa, ...PERIOD })))).toBeInstanceOf(AuthorizationError);
  });

  it('...and his OWN store\'s attendance shows only P1\'s Malvar days, never her Lipa days', async () => {
    const days = await run((tx) => attendanceRoster(tx, w.mgrMalvar, { storeId: w.malvar, from: DAY1, to: DAY3 }));
    const p1 = days.filter((d) => d.personId === w.p1);
    expect(p1.every((d) => d.employmentId === w.p1Malvar)).toBe(true);
    expect(days.some((d) => d.employmentId === w.p1Lipa)).toBe(false);
  });
});

// =====================================================================================================================
describe('T-710 F3: one person, one staff code', () => {
  const person4 = async (name: string) => (await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${w.orgId}, ${name}) returning id`)[0]!.id;
  const num = (code: string) => Number(code.slice(3));

  it('two DIFFERENT new people hired at different stores never share a code (issued across the whole org)', async () => {
    const a = await hire(w.admin, w.lipa, await person4('Code Alpha'));
    const b = await hire(w.admin, w.malvar, await person4('Code Bravo'));
    expect(a.staffCode).toMatch(/^SE-\d{3,}$/);
    expect(b.staffCode).toMatch(/^SE-\d{3,}$/);
    expect(a.staffCode).not.toBe(b.staffCode);
    expect(num(b.staffCode)).toBe(num(a.staffCode) + 1);
    const dup = await sql<{ n: number }[]>`select count(distinct person_id)::int as n from employments where org_id = ${w.orgId} group by staff_code order by n desc limit 1`;
    expect(dup[0]!.n).toBe(1); // no code in the org belongs to two different people
  });

  it('LEGACY collision: a person whose own code is already held by someone else at the target store falls back to the next org-wide number', async () => {
    const y = await person4('Legacy Yankee');
    const z = await person4('Legacy Zulu');
    const ly = await hire(w.admin, w.lipa, y);
    const mz = await hire(w.admin, w.malvar, z);
    // old data: both were numbered per store, so Yankee at Lipa and Zulu at Malvar both hold SE-777
    await sql`update employments set staff_code = 'SE-777' where id in (${ly.id}, ${mz.id})`;
    const [top] = await sql<{ n: string }[]>`select max(substring(staff_code from 4)::numeric)::text as n from employments where org_id = ${w.orgId}`;
    const second = await hire(w.admin, w.malvar, y, '2026-02-01');
    expect(second.staffCode).not.toBe('SE-777');
    expect(second.staffCode).toBe(`SE-${String(Number(top!.n) + 1).padStart(3, '0')}`);
  });
});
