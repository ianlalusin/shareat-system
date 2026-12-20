/**
 * T-676 - several Cashier tablets per store, N signed in at once (Ian, 4 Dec 2026). Spec: C:\shareat\676-spec.md, rulings R1-R8.
 *
 * Raw SQL builds the world (the t525 fixture); the DATABASE is the oracle. Sign-ins go through the REAL `signInOnPairedTablet` (own transactions, the
 * production path), so the store lock, the eviction and the 'superseded' word are the code under test. Each case names the mutant it was run against.
 */
import { afterAll, describe, expect, it } from 'vitest';

import { AuthorizationError, setPin, signInOnPairedTablet, verifyPosManagerApproval, staffCodeToTabletEmployeeId, supersededNoticeForTablet, unpairPosTablet } from '@shareat/auth';
import { posV2Repo, RefusalError } from '@shareat/db';
import { asOrg, auditRows, closeAll, fixture, makeStaff, pinOf, plainDay, RATES, sql, type Fx } from './_fixtures/t525-pos';
import { applyPosEvents } from '../../src/pos/inbox';
import { setMaxCashierSessions, getMaxCashierSessions } from '../../src/pos/cashier-sessions';
import { setUpStoreTablet } from '../../src/pos/tablet-setup';

afterAll(closeAll);

const setUp = (f: Fx, actor: Fx['admin'], label: string, o: { replacePairingId?: string; replaceConfirm?: string } = {}) =>
  asOrg(f.orgId, (tx) => setUpStoreTablet(tx, actor, { storeId: f.storeId, label, deviceToken: null, replacePairingId: o.replacePairingId ?? null, replaceConfirm: o.replaceConfirm ?? '' }));

/** A new staff member with a PIN, and the typed Employee ID. */
async function cashier(f: Fx, name: string) {
  const personId = await makeStaff(f, name);
  const pin = await pinOf(f, personId);
  const [e] = await sql<{ staff_code: string }[]>`select staff_code from employments where person_id = ${personId}`;
  return { personId, pin, id: staffCodeToTabletEmployeeId(e!.staff_code)! };
}
const signIn = (token: string, c: { pin: string; id: string }) => signInOnPairedTablet(null, { cookieToken: token, staffCode: c.id, pin: c.pin });

/** The store with N live cashier tablets: the fixture's own (the first) plus `n - 1` more, set up through the real set-up. */
async function tablets(f: Fx, n: number) {
  const out: { id: string; token: string; label: string }[] = [{ id: f.pairingId, token: f.pairingToken, label: (await sql<{ label: string }[]>`select label from pos_tablet_pairings where id = ${f.pairingId}`)[0]!.label }];
  for (let i = 2; i <= n; i++) {
    const r = await setUp(f, f.manager, `Tablet ${i}`);
    out.push({ id: r.pairingId, token: r.token, label: `Tablet ${i}` });
  }
  return out;
}
const live = (f: Fx) =>
  sql<{ device_id: string; ended_reason: string | null; ended_at: Date | null }[]>`
    select s.device_id, s.ended_reason, s.ended_at from sessions s join pos_tablet_pairings p on p.id::text = s.device_id
     where p.store_id = ${f.storeId} and s.credential_kind = 'pin' order by s.issued_at, s.id`;
const liveIds = async (f: Fx) => (await live(f)).filter((r) => r.ended_at === null).map((r) => r.device_id);
const setLimit = (f: Fx, limit: unknown, actor: Fx['admin'] = f.admin) => asOrg(f.orgId, (tx) => setMaxCashierSessions(tx, actor, { storeId: f.storeId, limit }));

describe('R1/R2 several cashier tablets per store', () => {
  it('two tablets pair in one store: both stay live, each has its OWN till (mutant: the one-live-pairing revoke / index is back)', async () => {
    const f = await fixture();
    const [t1, t2] = await tablets(f, 2);
    const rows = await sql<{ id: string }[]>`select id from pos_tablet_pairings where store_id = ${f.storeId} and revoked_at is null`;
    expect(rows.map((r) => r.id).sort()).toEqual([t1!.id, t2!.id].sort());
    const tills = await sql<{ terminal_no: number; pairing_id: string | null }[]>`select terminal_no, pairing_id from pos_terminals where store_id = ${f.storeId} order by terminal_no`;
    expect(tills, 'mutant: pickRegister reused an orphan / the same till').toEqual([{ terminal_no: 1, pairing_id: t1!.id }, { terminal_no: 2, pairing_id: t2!.id }]);
  });

  it('names stay unique per store: a second "tablet 2" (any case) is refused with a plain sentence, and nothing is written (mutant: liveLabelTaken removed AND index dropped)', async () => {
    const f = await fixture();
    await tablets(f, 2);
    const before = (await sql<{ n: number }[]>`select count(*)::int n from pos_tablet_pairings where org_id = ${f.orgId}`)[0]!.n;
    const err = await setUp(f, f.manager, 'TABLET 2').then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(RefusalError);
    expect((err as RefusalError).userMessage).toMatch(/already has a tablet called "TABLET 2"/);
    expect((await sql<{ n: number }[]>`select count(*)::int n from pos_tablet_pairings where org_id = ${f.orgId}`)[0]!.n).toBe(before);
  });

  it('replacing Tablet 2 by name keeps its till and the other tablet live; the replaced one is revoked (mutant: replace revokes every live tablet)', async () => {
    const f = await fixture();
    const [t1, t2] = await tablets(f, 2);
    const till2 = (await sql<{ id: string }[]>`select id from pos_terminals where pairing_id = ${t2!.id}`)[0]!.id;
    const out = await setUp(f, f.manager, 'Tablet 2b', { replacePairingId: t2!.id, replaceConfirm: ' tablet 2 ' });
    expect(out.terminalId).toBe(till2);
    const liveNow = (await sql<{ id: string }[]>`select id from pos_tablet_pairings where store_id = ${f.storeId} and revoked_at is null`).map((r) => r.id).sort();
    expect(liveNow).toEqual([t1!.id, out.pairingId].sort());
  });
});

describe('R2 add is the default: it never picks up an orphan till', () => {
  it('a removed tablet leaves its till; the next ADDED tablet gets a NEW till, not the orphan (mutant: pickRegister takes the only free till)', async () => {
    const f = await fixture();
    await sql`update pos_tablet_pairings set revoked_at = now(), revoked_by = ${f.adminId}, revoke_reason = 'un-paired by a manager' where id = ${f.pairingId}`;
    const out = await setUp(f, f.manager, 'Tablet 5');
    expect(out.terminalNo).toBe(2);
    expect((await sql<{ pairing_id: string | null }[]>`select pairing_id from pos_terminals where store_id = ${f.storeId} and terminal_no = 1`)[0]!.pairing_id).toBe(f.pairingId);
  });
});

describe('R3 only pair_pos_tablet sets up, replaces or unpairs (every ✅ has its ✗)', () => {
  it('✗ counter staff cannot set up or unpair; ✗ another store\'s manager cannot; ✅ the store\'s manager can', async () => {
    const f = await fixture();
    for (const who of [f.counter, f.managerOther]) {
      expect(await setUp(f, who, 'Tablet 9').then(() => null, (e: unknown) => e), 'mutant: set-up skipped the capability').toBeInstanceOf(AuthorizationError);
      const un = await asOrg(f.orgId, (tx) => unpairPosTablet(tx, who, { pairingId: f.pairingId, confirmLabel: 'x' })).then(() => null, (e: unknown) => e);
      expect(un, 'mutant: unpair skipped the capability').toBeInstanceOf(AuthorizationError);
    }
    await expect(setUp(f, f.manager, 'Tablet 9')).resolves.toMatchObject({ terminalNo: 2 });
  });
});

describe('R4 one signed in at a time (limit 1 by default)', () => {
  it('the default is 1 when never set: a 2nd sign-in on another tablet ends the 1st as \'superseded\' (never \'revoked\'), the 2nd stays live', async () => {
    const f = await fixture();
    const [t1, t2] = await tablets(f, 2);
    expect(await asOrg(f.orgId, (tx) => getMaxCashierSessions(tx, f.orgId, f.storeId))).toBe(1);
    const a = await cashier(f, 'Ann');
    const b = await cashier(f, 'Bea');
    await signIn(t1!.token, a);
    await signIn(t2!.token, b);
    const rows = await live(f);
    expect(rows.map((r) => [r.device_id, r.ended_reason]), 'mutant: no eviction / wrong reason').toEqual([[t1!.id, 'superseded'], [t2!.id, null]]);
    expect(await liveIds(f)).toEqual([t2!.id]);
  });

  it('with limit 2 both stay; a 3rd sign-in ends the OLDEST only (oldest-first; mutant: newest first / all ended)', async () => {
    const f = await fixture();
    const [t1, t2, t3] = await tablets(f, 3);
    await setLimit(f, 2);
    const [a, b, c] = [await cashier(f, 'Ann'), await cashier(f, 'Bea'), await cashier(f, 'Cy')];
    await signIn(t1!.token, a);
    await signIn(t2!.token, b);
    expect(await liveIds(f), 'limit 2 keeps both').toEqual([t1!.id, t2!.id]);
    await signIn(t3!.token, c);
    expect((await liveIds(f)).sort()).toEqual([t2!.id, t3!.id].sort());
    expect((await live(f))[0]).toMatchObject({ device_id: t1!.id, ended_reason: 'superseded' });
  });

  it('a sign-in WAITS for the store row lock (the lock that makes two simultaneous sign-ins queue); mutant: lockStoreForUpdate removed in runStaffCodeSignIn', async () => {
    const f = await fixture();
    const [t1] = await tablets(f, 1);
    const a = await cashier(f, 'Ann');
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const holder = sql.begin(async (tx) => {
      await tx`select id from stores where id = ${f.storeId} for no key update`;
      locked();
      await held;
    });
    await isLocked;
    let done = false;
    const attempt = signIn(t1!.token, a).then(() => (done = true));
    await new Promise((r) => setTimeout(r, 1500));
    expect(done, 'mutant: the sign-in did not queue behind the store lock').toBe(false);
    release();
    await holder;
    await attempt;
    expect(done).toBe(true);
  });

  it('three sign-ins at the same moment leave exactly ONE live at limit 1', async () => {
    const f = await fixture();
    const [t1, t2, t3] = await tablets(f, 3);
    const [a, b, c] = [await cashier(f, 'Ann'), await cashier(f, 'Bea'), await cashier(f, 'Cy')];
    await Promise.all([signIn(t1!.token, a), signIn(t2!.token, b), signIn(t3!.token, c)]);
    expect(await liveIds(f), 'both won').toHaveLength(1);
    expect((await live(f)).filter((r) => r.ended_reason === 'superseded')).toHaveLength(2);
  });

  it('lowering the limit signs nobody out; it bites at the NEXT sign-in', async () => {
    const f = await fixture();
    const [t1, t2, t3] = await tablets(f, 3);
    await setLimit(f, 3);
    const [a, b, c] = [await cashier(f, 'Ann'), await cashier(f, 'Bea'), await cashier(f, 'Cy')];
    await signIn(t1!.token, a);
    await signIn(t2!.token, b);
    await setLimit(f, 1);
    expect(await liveIds(f), 'saving the limit must not sign anyone out').toHaveLength(2);
    await signIn(t3!.token, c);
    expect(await liveIds(f)).toEqual([t3!.id]);
  });

  it('a revoked tablet\'s old session does not count against the limit (only LIVE cashier tablets of this store)', async () => {
    const f = await fixture();
    const [t1, t2] = await tablets(f, 2);
    const [a, b] = [await cashier(f, 'Ann'), await cashier(f, 'Bea')];
    await signIn(t2!.token, b);
    await sql`update pos_tablet_pairings set revoked_at = now(), revoked_by = ${f.adminId}, revoke_reason = 'un-paired by a manager' where id = ${t2!.id}`;
    await signIn(t1!.token, a);
    expect((await live(f)).find((r) => r.device_id === t2!.id)!.ended_reason, 'a revoked tablet is not a cashier session: nothing to supersede').toBeNull();
    expect(await liveIds(f)).toContain(t1!.id);
  });
});

describe('R5 the displaced tablet is told who took over; R4-offline: its earlier sale still posts', () => {
  it('supersededNoticeForTablet names the tablet whose sign-in did it; a plain sign-out says nothing; a tablet signed in again says nothing', async () => {
    const f = await fixture();
    const [t1, t2] = await tablets(f, 2);
    const [a, b] = [await cashier(f, 'Ann'), await cashier(f, 'Bea')];
    const id = (t: { id: string }) => ({ pairingId: t.id, orgId: f.orgId, storeId: f.storeId, label: '', pairedAt: new Date(), posEnabled: true });
    const first = await signIn(t1!.token, a);
    expect(await supersededNoticeForTablet(id(t1!)), 'signed in, not displaced').toBeNull();
    await signIn(t2!.token, b);
    expect(await supersededNoticeForTablet(id(t1!)), 'mutant: byTablet not looked up').toEqual({ byTablet: 'Tablet 2' });
    expect(await supersededNoticeForTablet(id(t2!)), 'the winner is not displaced').toBeNull();
    await signIn(t1!.token, a); // Tablet 1 signs in again (supersedes Tablet 2)
    expect(await supersededNoticeForTablet(id(t1!)), 'a newer sign-in on the same tablet clears the line').toBeNull();
    expect(first.sessionId).toBeTruthy();
  });

  it('a superseded cashier\'s offline sale still posts (mutant: ended_reason \'revoked\' - the R4 check would quarantine it)', async () => {
    const f = await fixture();
    const [t1, t2] = await tablets(f, 2);
    const [a, b] = [await cashier(f, 'Ann'), await cashier(f, 'Bea')];
    await signIn(t1!.token, a);
    await signIn(t2!.token, b); // Ann is superseded
    expect((await live(f))[0]!.ended_reason).toBe('superseded');
    const day = plainDay(f, 1, a.personId);
    const out = await applyPosEvents({ pairing: { pairingId: t1!.id, orgId: f.orgId, storeId: f.storeId }, events: day.events }, RATES);
    expect(out.results.map((r) => r.status), 'the displaced tablet\'s outbox keeps posting').toEqual(['applied', 'applied', 'applied']);
  });
});

describe('R7 the limit setting: validated, audited with before and after, bumps state_version, manage_store_settings only', () => {
  it('saves, audits before/after, bumps the poll counter; the same value writes nothing', async () => {
    const f = await fixture();
    const v0 = Number((await sql<{ v: string }[]>`select state_version::text v from pos_stores where store_id = ${f.storeId}`)[0]!.v);
    expect(await setLimit(f, 3)).toEqual({ limit: 3, wrote: true });
    expect(await asOrg(f.orgId, (tx) => getMaxCashierSessions(tx, f.orgId, f.storeId))).toBe(3);
    const rows = await auditRows(f, 'pos.cashier_session_limit_set');
    expect(rows, 'mutant: no audit row').toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_person_id: f.adminId, store_id: f.storeId, before: { maxCashierSessions: 1 }, after: { maxCashierSessions: 3 } });
    const v1 = Number((await sql<{ v: string }[]>`select state_version::text v from pos_stores where store_id = ${f.storeId}`)[0]!.v);
    expect(v1, 'mutant: state_version not bumped').toBe(v0 + 1);
    expect(await setLimit(f, 3)).toEqual({ limit: 3, wrote: false });
    expect(await auditRows(f, 'pos.cashier_session_limit_set')).toHaveLength(1);
  });

  it('judged: 0, 11, 2.5, text and empty are refused and nothing changes', async () => {
    const f = await fixture();
    for (const bad of [0, 11, 2.5, 'abc', null, '']) await expect(setLimit(f, bad), `limit ${String(bad)}`).rejects.toBeInstanceOf(RefusalError);
    expect(await asOrg(f.orgId, (tx) => getMaxCashierSessions(tx, f.orgId, f.storeId))).toBe(1);
    expect(await auditRows(f, 'pos.cashier_session_limit_set')).toHaveLength(0);
    await expect(sql`update pos_stores set max_cashier_sessions = 11 where store_id = ${f.storeId}`, 'the database CHECK is the last word').rejects.toThrow(/pos_stores_max_cashier_sessions_check/);
  });

  it('✗ counter staff and another store\'s manager cannot change it; ✅ the store\'s manager can', async () => {
    const f = await fixture();
    for (const who of [f.counter, f.managerOther]) {
      expect(await setLimit(f, 2, who).then(() => null, (e: unknown) => e), 'mutant: capability not checked').toBeInstanceOf(AuthorizationError);
    }
    expect(await asOrg(f.orgId, (tx) => getMaxCashierSessions(tx, f.orgId, f.storeId))).toBe(1);
    await expect(setLimit(f, 2, f.manager)).resolves.toMatchObject({ limit: 2 });
  });
});

describe('R8 unpairing a tablet whose till has sales since its last Z', () => {
  it('refused with "Close its day (Z) first" while the till has an unclosed sale; allowed for a till with no sales (mutant: check removed)', async () => {
    const f = await fixture();
    const [t1, t2] = await tablets(f, 2);
    const a = await cashier(f, 'Ann');
    await signIn(t1!.token, a);
    const day = plainDay(f, 1, a.personId);
    const out = await applyPosEvents({ pairing: { pairingId: t1!.id, orgId: f.orgId, storeId: f.storeId }, events: day.events }, RATES);
    expect(out.results.map((r) => r.status)).toEqual(['applied', 'applied', 'applied']);
    expect(await asOrg(f.orgId, async (tx) => posV2Repo.tillHasUnclosedSales(tx, f.orgId, f.storeId, (await posV2Repo.getTerminalForPairing(tx, f.orgId, f.storeId, t1!.id))!.id))).toBe(true);
    const label1 = (await sql<{ label: string }[]>`select label from pos_tablet_pairings where id = ${t1!.id}`)[0]!.label;
    const err = await asOrg(f.orgId, (tx) => unpairPosTablet(tx, f.manager, { pairingId: t1!.id, confirmLabel: label1 })).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(RefusalError);
    expect((err as RefusalError).userMessage).toMatch(/^Close its day \(Z\) first/);
    expect((await sql<{ revoked_at: Date | null }[]>`select revoked_at from pos_tablet_pairings where id = ${t1!.id}`)[0]!.revoked_at, 'nothing was revoked').toBeNull();
    // Tablet 2's till has sold nothing: it can go.
    await expect(asOrg(f.orgId, (tx) => unpairPosTablet(tx, f.manager, { pairingId: t2!.id, confirmLabel: 'Tablet 2' }))).resolves.toMatchObject({ label: 'Tablet 2' });
  });
});

describe("T-676 audit fixes", () => {
  it("1: a tablet signing in AGAIN never signs a DIFFERENT tablet out (limit 2: T2 then T1, T1 again -> T2 live, T1 exactly one live) [mutant: count the signing-in device's own old session / no own-session end]", async () => {
    const f = await fixture();
    const [t1, t2] = await tablets(f, 2);
    const [a, b] = [await cashier(f, "Ann"), await cashier(f, "Bea")];
    await setLimit(f, 2);
    await signIn(t2!.token, b);
    await signIn(t1!.token, a);
    await signIn(t1!.token, a); // Tablet 1 again
    const ids = await liveIds(f);
    expect(ids.filter((d) => d === t2!.id), "Tablet 2 stays signed in").toHaveLength(1);
    expect(ids.filter((d) => d === t1!.id), "Tablet 1 has exactly one live session").toHaveLength(1);
    const t2rows = (await live(f)).filter((r) => r.device_id === t2!.id);
    expect(t2rows.every((r) => r.ended_reason === null)).toBe(true);
  });

  it("2/3: a PIN REISSUE ends sessions 'superseded' but records no superseding session, so there is NO notice; an eviction records the link and names the tablet [mutant: notice from ended_reason alone / 1-second issued_at match]", async () => {
    const f = await fixture();
    const [t1, t2] = await tablets(f, 2);
    const [a, b] = [await cashier(f, "Ann"), await cashier(f, "Bea")];
    const id = (t: { id: string }) => ({ pairingId: t.id, orgId: f.orgId, storeId: f.storeId, label: "", pairedAt: new Date(), posEnabled: true });
    await setLimit(f, 2);
    await signIn(t1!.token, a);
    await signIn(t2!.token, b); // both live (another sign-in happened within the second)
    await asOrg(f.orgId, (tx) => setPin(tx, { orgId: f.orgId, personId: a.personId, storeId: f.storeId, pin: "582913" })); // reissue ends Ann's session: reason superseded, no link
    const rows = await sql<{ device_id: string; ended_reason: string | null; superseded_by_session_id: string | null }[]>`
      select device_id, ended_reason, superseded_by_session_id from sessions where device_id = ${t1!.id}`;
    expect(rows[0]).toMatchObject({ ended_reason: "superseded", superseded_by_session_id: null });
    expect(await supersededNoticeForTablet(id(t1!)), "a PIN reissue says nothing").toBeNull();
    // an EVICTION records the link and the notice names the evicting tablet
    await setLimit(f, 1);
    const c = await cashier(f, "Cy");
    await signIn(t1!.token, c); // evicts Tablet 2 (limit 1)
    const evicted = await sql<{ superseded_by_session_id: string | null }[]>`select superseded_by_session_id from sessions where device_id = ${t2!.id} order by issued_at desc limit 1`;
    expect(evicted[0]!.superseded_by_session_id, "link recorded").toBeTruthy();
    expect(await supersededNoticeForTablet(id(t2!))).toEqual({ byTablet: t1!.label });
  });

  it("5: a manager PIN unlock is not a sign-in: it creates no session and evicts nobody (limit 1)", async () => {
    const f = await fixture();
    const [t1] = await tablets(f, 2);
    const a = await cashier(f, "Ann");
    await signIn(t1!.token, a);
    const before = await sql<{ n: number }[]>`select count(*)::int n from sessions`;
    const mgrPin = await pinOf(f, f.manager.personId);
    await verifyPosManagerApproval(null, { orgId: f.orgId, erpStoreId: f.storeId, pin: mgrPin, cashierPersonId: a.personId });
    expect(await liveIds(f), "Ann stays signed in").toEqual([t1!.id]);
    const after = await sql<{ n: number }[]>`select count(*)::int n from sessions`;
    expect(after[0]!.n, "no session issued").toBe(before[0]!.n);
  });
});
