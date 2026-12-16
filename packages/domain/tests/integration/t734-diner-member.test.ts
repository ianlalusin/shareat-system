import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import bcrypt from 'bcryptjs';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-734 S3 - the diner member surface on real PostgreSQL, run AS the NOLOGIN role shareat_diner (migration 0336), tested like T-722/T-723: the column grants pinned exactly, the
 * restrictive policies (a route that proves no member sees no loyalty row; a member sees only their own), and the whole flow (sign up, sign in, card, link, code, cancel) through the
 * role. Every case names the mutant it kills: [kills: ...].
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

import { DINER_ROLE, RefusalError, withDinerMemberPrincipal, withDinerPrincipal, type Tx } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { applyRedemptionCode, cancelRedemptionCode, changeMemberPassword, createRedemptionCode, deleteLoyaltyMember, linkCardByDiner, loadMemberCard, openStand, resetMemberPassword, saveLoyaltyReward, setLoyaltyStoreSwitch, signInMember, signUpMember, adjustPoints, normalizePhone, LOYALTY_CONSENT, LOYALTY_SENTENCES as S } from '../../src';
import { actorOf, asOrg, closeAll, sql, uuid, world } from './_fixtures/t531-day-close';

afterAll(closeAll);

const TODAY = toBusinessDate(new Date(Date.now() - 4 * 3_600_000));
let phoneSeq = 0;
const newPhone = () => `09${String(180_000_000 + (Date.now() % 1_000_000) * 10 + ++phoneSeq).slice(0, 9)}`;
type Rows = Record<string, unknown>[];
const q = async (tx: unknown, text: string): Promise<Rows> => (await (tx as { execute: (s: never) => Promise<unknown> }).execute(text as never)) as Rows;

async function loyal(o: { cap?: number } = {}) {
  const f = await world('live', TODAY);
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, 'Olive Owner') returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${f.orgId}, 'super_admin')`;
  const owner = actorOf(f.orgId, p!.id);
  await sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${f.orgId}, 'loyalty.enabled', '1', '2000-01-01', ${f.adminId}, 'test')`;
  await asOrg(f.orgId, (tx) => setLoyaltyStoreSwitch(tx, f.admin, { storeId: f.storeId, enabled: true }));
  const { id: rewardId } = await asOrg(f.orgId, (tx) =>
    saveLoyaltyReward(tx, f.admin, { name: '50 pesos off', pointsCost: 60, kind: 'fixed', value: '50', active: true, maxPerVisit: 1, ...(o.cap ? { maxClaimsPerStore: o.cap } : {}) }),
  );
  return { f, owner, rewardId };
}
type L = Awaited<ReturnType<typeof loyal>>;

/** Sign up THROUGH THE DINER ROLE (auth mode), as the route does. */
async function signUp(l: L, name = 'Mia Member', points = 0) {
  const phone = newPhone();
  const { memberId } = await withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, (tx) =>
    signUpMember(tx, { orgId: l.f.orgId, ipHash: 'ip-test' }, { phone, name, password: 'correct horse', consentAccepted: true, consentVersion: LOYALTY_CONSENT.version }),
  );
  if (points) await asOrg(l.f.orgId, (tx) => adjustPoints(tx, l.owner, { memberId, points, reason: 'test opening points' }));
  return { memberId, phone };
}
async function openTable(l: L): Promise<string> {
  const stand = await l.f.stand();
  const sessionId = uuid();
  await asOrg(l.f.orgId, (tx) => openStand(tx, l.f.counter, { storeId: l.f.storeId, pairingId: l.f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: new Date().toISOString() }));
  return sessionId;
}
/** The member's password epoch as the cookie carries it (loyalty_member_logins.set_at in microseconds). */
const epochOf = async (memberId: string) => (await sql<{ e: string }[]>`select ((extract(epoch from set_at) * 1000000)::bigint)::text e from loyalty_member_logins where member_id = ${memberId}`)[0]!.e;
const whoM = async (l: L, memberId: string) => ({ orgId: l.f.orgId, memberId, epoch: await epochOf(memberId) });
const asMember = <T>(l: L, memberId: string, sessionId: string | undefined, fn: (tx: Tx) => Promise<T>) => withDinerMemberPrincipal(l.f.orgId, { memberId, ...(sessionId ? { sessionId } : {}) }, fn);
const denied = async (p: Promise<unknown>) => expect(await p.then(() => 'ok', (e: unknown) => String((e as { message?: string }).message ?? e))).toMatch(/permission denied|row-level security|violates row-level/i);

const privs = async (table: string) =>
  (await sql<{ c: string; p: string }[]>`select column_name c, privilege_type p from information_schema.column_privileges where grantee = ${DINER_ROLE} and table_schema = 'public' and table_name = ${table} order by 2, 1`).map((r) => `${r.p}:${r.c}`);
const tablePrivs = async (table: string) => (await sql<{ p: string }[]>`select privilege_type p from information_schema.table_privileges where grantee = ${DINER_ROLE} and table_schema = 'public' and table_name = ${table} order by 1`).map((r) => r.p);

describe('T-734 S3 shareat_diner grants (migration 0336), pinned exactly', () => {
  it('no table-level grant on any loyalty table except the attempt counters and the claims view; no write at all on the ledger and the catalogue [kills: a wide grant]', async () => {
    const rows = await sql<{ t: string; p: string }[]>`select table_name t, privilege_type p from information_schema.table_privileges where grantee = ${DINER_ROLE} and table_schema = 'public' and (table_name like 'loyalty%' or table_name in ('persons', 'person_identities', 'audit_log')) order by 1, 2`;
    expect(rows.map((r) => `${r.t}:${r.p}`)).toEqual(['loyalty_login_attempts:DELETE', 'loyalty_login_attempts:INSERT', 'loyalty_login_attempts:SELECT', 'loyalty_reward_claims:SELECT']);
  });

  it('members and sign-in secrets: no deleted_at, no write of the id or the org; the hash is written by sign-up and sign-in only [kills: deleted_at / status / person_id writable after insert]', async () => {
    expect(await privs('loyalty_members')).toEqual([
      'SELECT:address', 'SELECT:birthday', 'SELECT:consent_version', 'SELECT:consented_at', 'SELECT:created_at', 'SELECT:display_name', 'SELECT:email', 'SELECT:id', 'SELECT:last_activity_at', 'SELECT:org_id', 'SELECT:person_id', 'SELECT:source', 'SELECT:status',
      'UPDATE:consent_version', 'UPDATE:consented_at', 'UPDATE:last_activity_at',
    ]);
    expect((await privs('loyalty_member_logins')).filter((p) => p.startsWith('UPDATE'))).toEqual(['UPDATE:must_change', 'UPDATE:password_hash', 'UPDATE:set_at', 'UPDATE:v1_bcrypt_hash']);
    // no INSERT on members, sign-in secrets, persons or identities: a member is created by loyalty_diner_sign_up only
    for (const t of ['loyalty_members', 'loyalty_member_logins', 'persons', 'person_identities']) expect((await privs(t)).filter((p) => p.startsWith('INSERT')), t).toEqual([]);
    expect(await privs('loyalty_member_logins')).toContain('SELECT:set_at');
  });

  it('codes: the diner may update only status and ended_at; the ledger is read-only without the actor and the replay link; the catalogue hides created_by [kills: a writable ledger; applied_by / created_by readable]', async () => {
    expect((await privs('loyalty_redemptions')).filter((p) => p.startsWith('UPDATE'))).toEqual(['UPDATE:ended_at', 'UPDATE:status']);
    const ledger = await privs('loyalty_ledger');
    expect(ledger.every((p) => p.startsWith('SELECT:'))).toBe(true);
    expect(ledger).not.toContain('SELECT:actor_person_id');
    expect(ledger).not.toContain('SELECT:replay_link_id');
    expect(await privs('loyalty_rewards')).not.toContain('SELECT:created_by');
    expect((await privs('loyalty_redemptions')).includes('SELECT:applied_by')).toBe(false);
    for (const t of ['loyalty_rewards', 'loyalty_reward_stores', 'loyalty_store_switches']) expect((await privs(t)).every((p) => p.startsWith('SELECT:')), t).toBe(true);
    expect(await tablePrivs('loyalty_ledger')).toEqual([]);
  });

  it('persons: only the id and org are readable and only the name is written; identities: the phone only; audit_log: append and read back its own id, nothing else [kills: a person column leak; audit read]', async () => {
    expect(await privs('persons')).toEqual(['SELECT:id', 'SELECT:org_id']);
    expect(await privs('person_identities')).toEqual(['SELECT:kind', 'SELECT:person_id', 'SELECT:value']);
    const audit = await privs('audit_log');
    expect(audit.filter((p) => p.startsWith('SELECT'))).toEqual(['SELECT:id', 'SELECT:recorded_at']);
    expect(audit.some((p) => p.startsWith('UPDATE') || p.startsWith('DELETE'))).toBe(false);
  });

  it('every loyalty table the role touches has a RESTRICTIVE policy for it; the business-rule policy admits loyalty.% and nothing else new [kills: a policy dropped]', async () => {
    const pol = await sql<{ t: string; n: string; permissive: string }[]>`select tablename t, policyname n, permissive from pg_policies where 'shareat_diner' = any (roles) and (tablename like 'loyalty%' or tablename in ('persons', 'person_identities', 'audit_log')) order by 1, 2`;
    expect(pol.every((p) => p.permissive === 'RESTRICTIVE')).toBe(true);
    expect(pol.map((p) => p.t).sort()).toEqual(['audit_log', 'audit_log', 'loyalty_login_attempts', 'loyalty_ledger', 'loyalty_member_logins', 'loyalty_members', 'loyalty_redemptions', 'loyalty_redemptions', 'loyalty_session_links', 'person_identities', 'persons'].sort());
    const [b] = await sql<{ qual: string }[]>`select qual from pg_policies where tablename = 'business_rule_values' and policyname = 'brv_diner_customer_only'`;
    expect(b!.qual).toContain('loyalty.%');
    expect(b!.qual).toContain('customer.%');
  });
});

describe('T-734 S3 what a diner route that proves nothing can see', () => {
  it('a plain diner transaction (the join, the menu) reads no loyalty row, no member person, no identity [kills: a policy that opens on no setting]', async () => {
    const l = await loyal();
    const m = await signUp(l, 'Mia Member', 100);
    const t = await openTable(l);
    await asMember(l, m.memberId, t, async (tx) => linkCardByDiner(tx, await whoM(l, m.memberId), { storeId: l.f.storeId, sessionId: t }));
    const seen = await withDinerPrincipal(l.f.orgId, async (tx) => ({
      members: (await q(tx, 'select id from loyalty_members')).length,
      logins: (await q(tx, 'select member_id from loyalty_member_logins')).length,
      ledger: (await q(tx, 'select id from loyalty_ledger')).length,
      links: (await q(tx, 'select id from loyalty_session_links')).length,
      attempts: (await q(tx, 'select id from loyalty_login_attempts')).length,
      identities: (await q(tx, `select value from person_identities where kind = 'phone'`)).length,
      audit: (await q(tx, 'select id from audit_log')).length,
    }));
    expect(seen).toEqual({ members: 0, logins: 0, ledger: 0, links: 0, attempts: 0, identities: 0, audit: 0 });
  });

  it('a signed-in member sees their own rows only: another member, their ledger, codes and card are invisible, and a forged write is refused by the database [kills: own-row policy missing]', async () => {
    const l = await loyal();
    const a = await signUp(l, 'Ana A', 200);
    const b = await signUp(l, 'Ben B', 200);
    const t1 = await openTable(l);
    const t2 = await openTable(l);
    await asMember(l, a.memberId, t1, async (tx) => linkCardByDiner(tx, await whoM(l, a.memberId), { storeId: l.f.storeId, sessionId: t1 }));
    await asMember(l, b.memberId, t2, async (tx) => linkCardByDiner(tx, await whoM(l, b.memberId), { storeId: l.f.storeId, sessionId: t2 }));
    await asMember(l, b.memberId, t2, async (tx) => createRedemptionCode(tx, await whoM(l, b.memberId), { storeId: l.f.storeId, sessionId: t2, rewardId: l.rewardId }));
    const seenByA = await asMember(l, a.memberId, t1, async (tx) => ({
      members: (await q(tx, 'select id from loyalty_members')).map((r) => r.id),
      codes: (await q(tx, 'select id from loyalty_redemptions')).length,
      ledger: new Set((await q(tx, 'select member_id from loyalty_ledger')).map((r) => r.member_id)).size,
      logins: (await q(tx, 'select member_id from loyalty_member_logins')).map((r) => r.member_id),
      links: (await q(tx, 'select member_id from loyalty_session_links')).map((r) => r.member_id),
      identities: (await q(tx, 'select value from person_identities')).length,
    }));
    expect(seenByA).toEqual({ members: [a.memberId], codes: 0, ledger: 1, logins: [a.memberId], links: [a.memberId], identities: 1 });
    // forged writes
    await denied(asMember(l, a.memberId, t1, (tx) => q(tx, `insert into loyalty_redemptions (org_id, member_id, reward_id, reward_name, points_cost, reward_kind, reward_value, code, store_id, session_id, status, expires_at) values ('${l.f.orgId}', '${b.memberId}', '${l.rewardId}', 'x', 1, 'fixed', 1, 'ZZZZZZ', '${l.f.storeId}', '${t1}', 'held', now() + interval '1 hour')`)));
    await denied(asMember(l, a.memberId, t1, (tx) => q(tx, `insert into loyalty_ledger (org_id, member_id, kind, points) values ('${l.f.orgId}', '${a.memberId}', 'adjust', 5000)`)));
    await denied(asMember(l, a.memberId, t1, (tx) => q(tx, `update loyalty_members set status = 'deleted' where id = '${a.memberId}'`)));
    await denied(asMember(l, a.memberId, t1, (tx) => q(tx, `insert into audit_log (org_id, action, entity, source, category, sensitivity, severity, retention_class) values ('${l.f.orgId}', 'settings.changed', 'x', 'customer', 'customer', 'normal', 5, 'r10y')`)));
    await denied(asMember(l, a.memberId, t1, (tx) => q(tx, `delete from loyalty_session_links where member_id = '${a.memberId}'`)));
    expect(Number((await sql<{ n: string }[]>`select count(*) n from loyalty_ledger where member_id = ${a.memberId}`)[0]!.n)).toBe(1);
  });

  it('sign-in mode cannot read a ledger, a code or an audit row; and it sees no member through a plain member context [kills: auth mode too wide]', async () => {
    const l = await loyal();
    await signUp(l, 'Cy C', 100);
    const seen = await withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, async (tx) => ({
      ledger: (await q(tx, 'select id from loyalty_ledger')).length,
      codes: (await q(tx, 'select id from loyalty_redemptions')).length,
      audit: (await q(tx, 'select id from audit_log')).length,
      links: (await q(tx, 'select id from loyalty_session_links')).length,
    }));
    expect(seen).toEqual({ ledger: 0, codes: 0, audit: 0, links: 0 });
  });

  it('the diner can read the loyalty rules and no other rule [kills: brv widened past loyalty]', async () => {
    const l = await loyal();
    await sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${l.f.orgId}, 'payroll.test_rule_t734', '7', '2000-01-01', ${l.f.adminId}, 'test')`;
    const keys = await withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, async (tx) => (await q(tx, 'select key from business_rule_values')).map((r) => String(r.key)));
    expect(keys.some((k) => k === 'loyalty.enabled')).toBe(true);
    expect(keys.every((k) => k.startsWith('loyalty.') || k.startsWith('customer.') || k === 'pos.business_day_start_hour')).toBe(true);
  });
});

describe('T-734 S3 the flow through the diner role', () => {
  it('sign up, sign in, card, link, code, cancel: points are held, then free again; the card shows the live code to its owner [kills: any step needing a wider role]', async () => {
    const l = await loyal();
    const t = await openTable(l);
    const m = await signUp(l, 'Dee D', 100);
    const row = (await sql<{ consent_version: string; consented_at: Date | null }[]>`select consent_version, consented_at from loyalty_members where id = ${m.memberId}`)[0]!;
    expect(row.consent_version).toBe(LOYALTY_CONSENT.version);
    expect(row.consented_at).not.toBeNull();
    const signedIn = await withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, (tx) => signInMember(tx, { orgId: l.f.orgId, ipHash: 'ip-1' }, { phone: m.phone, password: 'correct horse' }));
    expect(signedIn).toMatchObject({ ok: true, memberId: m.memberId, epoch: await epochOf(m.memberId) });

    const before = await asMember(l, m.memberId, t, async (tx) => loadMemberCard(tx, await whoM(l, m.memberId), { storeId: l.f.storeId, sessionId: t }));
    expect(before).toMatchObject({ balance: 100, held: 0, available: 100, table: { link: 'none', loyaltyOn: true } });
    expect(before.rewards.map((r) => [r.name, r.missing])).toEqual([['50 pesos off', 0]]);

    await asMember(l, m.memberId, t, async (tx) => linkCardByDiner(tx, await whoM(l, m.memberId), { storeId: l.f.storeId, sessionId: t }));
    const made = await asMember(l, m.memberId, t, async (tx) => createRedemptionCode(tx, await whoM(l, m.memberId), { storeId: l.f.storeId, sessionId: t, rewardId: l.rewardId }));
    const during = await asMember(l, m.memberId, t, async (tx) => loadMemberCard(tx, await whoM(l, m.memberId), { storeId: l.f.storeId, sessionId: t }));
    expect(during).toMatchObject({ balance: 100, held: 60, available: 40, table: { link: 'mine_by_diner' } });
    expect(during.codes.map((c) => [c.code, c.status])).toEqual([[made.code, 'held']]);
    expect(during.rewards[0]!.missing).toBe(20);

    await asMember(l, m.memberId, undefined, async (tx) => cancelRedemptionCode(tx, await whoM(l, m.memberId), { redemptionId: made.redemptionId }));
    const after = await asMember(l, m.memberId, t, async (tx) => loadMemberCard(tx, await whoM(l, m.memberId), { storeId: l.f.storeId, sessionId: t }));
    expect(after).toMatchObject({ held: 0, available: 100, codes: [] });
    const audits = await sql<{ action: string }[]>`select action from audit_log where org_id = ${l.f.orgId} and action like 'loyalty.%' and source = 'customer' order by recorded_at`;
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['loyalty.member_signed_up', 'loyalty.card_linked', 'loyalty.code_created', 'loyalty.code_cancelled']));
  });

  it('the card on a table that is another member\'s shows as "other" and cannot spend [kills: second member allowed; session-scope policy missing]', async () => {
    const l = await loyal();
    const t = await openTable(l);
    const a = await signUp(l, 'Ana A', 100);
    const b = await signUp(l, 'Ben B', 100);
    await asMember(l, a.memberId, t, async (tx) => linkCardByDiner(tx, await whoM(l, a.memberId), { storeId: l.f.storeId, sessionId: t }));
    const cardB = await asMember(l, b.memberId, t, async (tx) => loadMemberCard(tx, await whoM(l, b.memberId), { storeId: l.f.storeId, sessionId: t }));
    expect(cardB.table?.link).toBe('other');
    const err = await asMember(l, b.memberId, t, async (tx) => linkCardByDiner(tx, await whoM(l, b.memberId), { storeId: l.f.storeId, sessionId: t })).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(RefusalError);
    expect((err as RefusalError).userMessage).toBe(S.ALREADY_CARD);
    const e2 = await asMember(l, b.memberId, t, async (tx) => createRedemptionCode(tx, await whoM(l, b.memberId), { storeId: l.f.storeId, sessionId: t, rewardId: l.rewardId })).then(() => null, (e: unknown) => e);
    expect((e2 as RefusalError).userMessage).toBe(S.CARD_NOT_LINKED);
  });

  it('the per-store cap counts OTHER members\' codes though the diner cannot read them [kills: cap counted from own rows only]', async () => {
    const l = await loyal({ cap: 1 });
    const a = await signUp(l, 'Ana A', 100);
    const b = await signUp(l, 'Ben B', 100);
    const t1 = await openTable(l);
    const t2 = await openTable(l);
    await asMember(l, a.memberId, t1, async (tx) => linkCardByDiner(tx, await whoM(l, a.memberId), { storeId: l.f.storeId, sessionId: t1 }));
    await asMember(l, b.memberId, t2, async (tx) => linkCardByDiner(tx, await whoM(l, b.memberId), { storeId: l.f.storeId, sessionId: t2 }));
    await asMember(l, a.memberId, t1, async (tx) => createRedemptionCode(tx, await whoM(l, a.memberId), { storeId: l.f.storeId, sessionId: t1, rewardId: l.rewardId }));
    const err = await asMember(l, b.memberId, t2, async (tx) => createRedemptionCode(tx, await whoM(l, b.memberId), { storeId: l.f.storeId, sessionId: t2, rewardId: l.rewardId })).then(() => null, (e: unknown) => e);
    expect((err as RefusalError).userMessage).toBe(S.STORE_CAP);
  });

  it('sign-in locks after the limit THROUGH THE DINER ROLE: the miss counters commit, then even the right password waits [kills: counters that roll back or are unreadable to the role]', async () => {
    const l = await loyal();
    const m = await signUp(l, 'Eli E');
    const bad = () => withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, (tx) => signInMember(tx, { orgId: l.f.orgId, ipHash: 'ip-lock' }, { phone: m.phone, password: 'wrong password' }));
    for (let i = 0; i < 5; i++) expect(await bad()).toEqual({ ok: false, sentence: S.WRONG });
    const err = await withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, (tx) => signInMember(tx, { orgId: l.f.orgId, ipHash: 'ip-lock' }, { phone: m.phone, password: 'correct horse' })).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(RefusalError);
    expect((err as RefusalError).message).toMatch(/sign-in paused/);
    // a wrong phone gets the very same sentence as a wrong password
    const unknown = await withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, (tx) => signInMember(tx, { orgId: l.f.orgId, ipHash: 'ip-other' }, { phone: '09999999999', password: 'whatever pass' }));
    expect(unknown).toEqual({ ok: false, sentence: S.WRONG });
  });
});

describe('T-734 PR #529 audit conditions: the password epoch (C1)', () => {
  const signedInEpoch = async (l: L, phone: string, password: string, ip: string) => {
    const r = await withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, (tx) => signInMember(tx, { orgId: l.f.orgId, ipHash: ip }, { phone, password }));
    if (!r.ok) throw new Error('sign-in refused');
    return r;
  };
  const sentence = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof RefusalError ? e.userMessage : String(e)));

  it('a manager reset makes the cookie issued before it stale: card, link, code and cancel all say "Please sign in again." [kills: a cookie that survives a reset]', async () => {
    const l = await loyal();
    const m = await signUp(l, 'Reset R', 100);
    const t = await openTable(l);
    const old = await whoM(l, m.memberId);
    expect((await asMember(l, m.memberId, t, (tx) => loadMemberCard(tx, old, null))).balance).toBe(100); // a good cookie works
    const { temporaryPassword } = await asOrg(l.f.orgId, (tx) => resetMemberPassword(tx, l.f.admin, m.memberId));
    expect(await epochOf(m.memberId)).not.toBe(old.epoch);
    const runs: ((tx: Tx) => Promise<unknown>)[] = [
      (tx: Tx) => loadMemberCard(tx, old, null),
      (tx: Tx) => linkCardByDiner(tx, old, { storeId: l.f.storeId, sessionId: t }),
      (tx: Tx) => createRedemptionCode(tx, old, { storeId: l.f.storeId, sessionId: t, rewardId: l.rewardId }),
      (tx: Tx) => cancelRedemptionCode(tx, old, { redemptionId: uuid() }),
      (tx: Tx) => changeMemberPassword(tx, old, { currentPassword: temporaryPassword, newPassword: 'my own new password' }),
    ];
    for (const run of runs) expect(await sentence(asMember(l, m.memberId, t, run))).toBe(S.SIGN_IN_AGAIN);
    // the temporary-password sign-in gets the NEW epoch, which may do nothing but set a password
    const tmp = await signedInEpoch(l, m.phone, temporaryPassword, 'ip-r1');
    expect(tmp.epoch).toBe(await epochOf(m.memberId));
    expect(await sentence(asMember(l, m.memberId, t, (tx) => loadMemberCard(tx, { orgId: l.f.orgId, memberId: m.memberId, epoch: tmp.epoch }, null)))).toBe(S.MUST_CHANGE);
  });

  it('a member change makes the cookie before it stale; the change needs the temporary password; the new cookie works [kills: a stale cookie after a change; a change on a stolen cookie alone]', async () => {
    const l = await loyal();
    const m = await signUp(l, 'Change C', 100);
    const t = await openTable(l);
    const { temporaryPassword } = await asOrg(l.f.orgId, (tx) => resetMemberPassword(tx, l.f.admin, m.memberId));
    const tmp = await signedInEpoch(l, m.phone, temporaryPassword, 'ip-c1');
    const me = { orgId: l.f.orgId, memberId: m.memberId, epoch: tmp.epoch };
    const change = (currentPassword: string, newPassword = 'my own new password') => asMember(l, m.memberId, undefined, (tx) => changeMemberPassword(tx, me, { currentPassword, newPassword }));
    // without the temporary password (empty, or a guess, or the member's OLD password): refused, nothing changes
    expect(await sentence(change(''))).toBe(S.CURRENT_WRONG);
    expect(await sentence(change('correct horse'))).toBe(S.CURRENT_WRONG);
    expect(await sentence(change('some other guess'))).toBe(S.CURRENT_WRONG);
    expect(await epochOf(m.memberId)).toBe(tmp.epoch);
    expect((await sql<{ must_change: boolean }[]>`select must_change from loyalty_member_logins where member_id = ${m.memberId}`)[0]!.must_change).toBe(true);
    // with it: the epoch moves, and the cookie of the temporary sign-in is dead
    const done = await change(temporaryPassword);
    expect(done.epoch).not.toBe(tmp.epoch);
    expect(done.epoch).toBe(await epochOf(m.memberId));
    expect(await sentence(asMember(l, m.memberId, t, (tx) => loadMemberCard(tx, me, null)))).toBe(S.SIGN_IN_AGAIN);
    expect(await sentence(asMember(l, m.memberId, t, (tx) => linkCardByDiner(tx, me, { storeId: l.f.storeId, sessionId: t })))).toBe(S.SIGN_IN_AGAIN);
    expect((await asMember(l, m.memberId, t, (tx) => loadMemberCard(tx, { ...me, epoch: done.epoch }, null))).balance).toBe(100);
  });

  it('a deleted member\'s cookie stops working at once [kills: a cookie that outlives its member]', async () => {
    const l = await loyal();
    const m = await signUp(l, 'Gone G', 10);
    const mine = await whoM(l, m.memberId);
    await asOrg(l.f.orgId, (tx) => deleteLoyaltyMember(tx, l.f.admin, m.memberId));
    expect(await sentence(asMember(l, m.memberId, undefined, (tx) => cancelRedemptionCode(tx, mine, { redemptionId: uuid() })))).toBe(S.SIGN_IN_AGAIN);
  });
});

describe('T-734 PR #529 audit conditions: the diner role in every mode (C2)', () => {
  const rowsOf = async (tx: Tx, text: string) => (await q(tx, text)).length;

  it('NO mode reads another member\'s profile, sign-in secret, person or identity; staff identities are invisible in every mode [kills: the auth-mode OR on members / logins / persons / identities]', async () => {
    const l = await loyal();
    const a = await signUp(l, 'Ana A', 10);
    const b = await signUp(l, 'Ben B', 10);
    await sql`update loyalty_members set email = 'ben@example.test', address = '12 Hidden St', birthday = '1990-05-06' where id = ${b.memberId}`;
    const staffPhone = newPhone();
    await sql`insert into person_identities (person_id, kind, value) values (${l.owner.personId}, 'phone', ${staffPhone})`;
    await sql`insert into person_identities (person_id, kind, value) values (${l.owner.personId}, 'email', ${'olive' + uuid() + '@example.test'})`;
    const probe = async (tx: Tx) => ({
      members: await rowsOf(tx, `select id from loyalty_members where id = '${b.memberId}'`),
      pii: await rowsOf(tx, `select email, address, birthday from loyalty_members where email is not null or address is not null or birthday is not null`),
      logins: await rowsOf(tx, `select password_hash from loyalty_member_logins where member_id = '${b.memberId}'`),
      persons: await rowsOf(tx, 'select id from persons'),
      staffIdentities: await rowsOf(tx, `select value from person_identities where person_id = '${l.owner.personId}'`),
      allIdentities: await rowsOf(tx, `select value from person_identities`),
    });
    // sign-in mode: nothing at all (the functions are the only door)
    expect(await withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, probe)).toEqual({ members: 0, pii: 0, logins: 0, persons: 0, staffIdentities: 0, allIdentities: 0 });
    // a plain diner transaction: nothing
    expect(await withDinerPrincipal(l.f.orgId, probe)).toEqual({ members: 0, pii: 0, logins: 0, persons: 0, staffIdentities: 0, allIdentities: 0 });
    // signed in as A: A's own rows only - never B's profile or secret, never a staff identity
    const asA = await asMember(l, a.memberId, undefined, probe);
    expect(asA).toEqual({ members: 0, pii: 0, logins: 0, persons: 1, staffIdentities: 0, allIdentities: 1 });
  });

  it('the diner role cannot create a member, a person or an identity itself; the functions refuse outside sign-in mode and to any other role [kills: INSERT grants; a function open in member mode / to the app role]', async () => {
    const l = await loyal();
    const a = await signUp(l, 'Ana A', 10);
    const ins = [
      `insert into persons (org_id, display_name) values ('${l.f.orgId}', 'Sneaky')`,
      `insert into person_identities (person_id, kind, value) values ('${l.owner.personId}', 'phone', '09170001111')`,
      `insert into loyalty_members (org_id, person_id, display_name, source) values ('${l.f.orgId}', '${l.owner.personId}', 'Sneaky', 'app')`,
      `insert into loyalty_member_logins (member_id, org_id, password_hash) values ('${a.memberId}', '${l.f.orgId}', 'x')`,
    ];
    for (const text of ins) {
      await denied(withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, (tx) => q(tx, text)));
      await denied(asMember(l, a.memberId, undefined, (tx) => q(tx, text)));
    }
    const call = `select * from loyalty_diner_signin_lookup('${normalizePhone(a.phone)}', false)`;
    // sign-in mode: the lookup answers with exactly the sign-in columns
    const keys = await withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, async (tx) => Object.keys((await q(tx, call))[0]!));
    expect(keys).toEqual(['o_member_id', 'o_person_id', 'o_display_name', 'o_status', 'o_source', 'o_consented', 'o_has_login', 'o_password_hash', 'o_must_change', 'o_epoch']);
    // member mode, plain diner mode: refused by the function itself (42501)
    for (const run of [(f: (tx: Tx) => Promise<unknown>) => asMember(l, a.memberId, undefined, f), (f: (tx: Tx) => Promise<unknown>) => withDinerPrincipal(l.f.orgId, f)]) {
      expect(await run((tx) => q(tx, call)).then(() => 'ok', (e: unknown) => String((e as { message?: string }).message))).toMatch(/sign-in context required/);
      expect(await run((tx) => q(tx, `select loyalty_diner_phone_taken('${normalizePhone(a.phone)}')`)).then(() => 'ok', (e: unknown) => String((e as { message?: string }).message))).toMatch(/sign-in context required/);
    }
    // the app role (staff) has no EXECUTE at all
    await denied(asOrg(l.f.orgId, (tx) => q(tx, call)));
    // the definer functions pin their search path and are not executable by PUBLIC
    const fns = await sql<{ proname: string; prosecdef: boolean; cfg: string[] | null; acl: string[] | null }[]>`select proname, prosecdef, proconfig cfg, proacl::text[] acl from pg_proc where proname like 'loyalty_diner_%' and prosecdef order by 1`;
    expect(fns.map((f) => f.proname)).toEqual(['loyalty_diner_claim', 'loyalty_diner_phone_taken', 'loyalty_diner_sign_in_ok', 'loyalty_diner_sign_up', 'loyalty_diner_signin_lookup', 'loyalty_diner_upgrade_v1', 'loyalty_diner_v1_hash']);
    for (const f of fns) {
      expect(f.cfg, f.proname).toEqual(['search_path=public, pg_temp']);
      expect((f.acl ?? []).some((a) => a.startsWith('=')), `${f.proname} executable by PUBLIC`).toBe(false);
      expect((f.acl ?? []).filter((a) => /^shareat_diner=X\//.test(a)).length, f.proname).toBe(1);
      expect((f.acl ?? []).some((a) => /^shareat_app=/.test(a)), f.proname).toBe(false);
    }
  });

  it('a member cannot update another member\'s sign-in or profile in any mode: the row is invisible to the UPDATE [kills: an update policy open to every member]', async () => {
    const l = await loyal();
    const a = await signUp(l, 'Ana A', 10);
    const b = await signUp(l, 'Ben B', 10);
    const before = (await sql<{ password_hash: string; set_at: Date }[]>`select password_hash, set_at from loyalty_member_logins where member_id = ${b.memberId}`)[0]!;
    const hit = async (ctx: () => Promise<number>) => expect(await ctx()).toBe(0);
    await hit(() => asMember(l, a.memberId, undefined, async (tx) => (await q(tx, `update loyalty_member_logins set password_hash = 'hijacked', must_change = false where member_id = '${b.memberId}' returning member_id`)).length));
    await hit(() => withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, async (tx) => (await q(tx, `update loyalty_member_logins set password_hash = 'hijacked' where member_id = '${b.memberId}' returning member_id`)).length));
    await hit(() => asMember(l, a.memberId, undefined, async (tx) => (await q(tx, `update loyalty_members set consent_version = 'hijacked' where id = '${b.memberId}' returning id`)).length));
    await hit(() => withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, async (tx) => (await q(tx, `update loyalty_members set last_activity_at = now() where id = '${b.memberId}' returning id`)).length));
    const after = (await sql<{ password_hash: string; set_at: Date }[]>`select password_hash, set_at from loyalty_member_logins where member_id = ${b.memberId}`)[0]!;
    expect(after).toEqual(before);
    // the member's own row, by contrast, is writable (the control for the zeros above)
    expect(await asMember(l, a.memberId, undefined, async (tx) => (await q(tx, `update loyalty_members set last_activity_at = now() where id = '${a.memberId}' returning id`)).length)).toBe(1);
  });

  it('the audit insert takes only the five diner loyalty actions with the values the routes write, from this member [kills: a free-form audit write]', async () => {
    const l = await loyal();
    const a = await signUp(l, 'Ana A', 10);
    const b = await signUp(l, 'Ben B', 10);
    const personOf = async (id: string) => (await sql<{ person_id: string }[]>`select person_id from loyalty_members where id = ${id}`)[0]!.person_id;
    const [pa, pb] = [await personOf(a.memberId), await personOf(b.memberId)];
    const row = (o: { action?: string; actor?: string | null; severity?: number; retention?: string; category?: string; sensitivity?: string; source?: string }) => {
      const action = o.action ?? 'loyalty.code_created';
      const actor = o.actor === undefined ? pa : o.actor;
      return `insert into audit_log (org_id, actor_person_id, action, entity, entity_id, source, category, sensitivity, severity, retention_class) values ('${l.f.orgId}', ${actor ? `'${actor}'` : 'null'}, '${action}', 'loyalty_redemptions', '${uuid()}', '${o.source ?? 'customer'}', '${o.category ?? 'customer'}', '${o.sensitivity ?? 'normal'}', ${o.severity ?? 5}, '${o.retention ?? 'r10y'}')`;
    };
    const asA = (text: string) => asMember(l, a.memberId, undefined, (tx) => q(tx, text));
    await asA(row({})); // the control: exactly what the routes write is accepted
    await asA(row({ actor: null, action: 'loyalty.member_signed_up' }));
    await asA(row({ action: 'loyalty.card_linked', sensitivity: 'low', severity: 6 }));
    await asA(row({ action: 'loyalty.member_password_changed', category: 'security' }));
    for (const bad of [
      row({ action: 'loyalty.member_deleted' }), // a staff action under a loyalty.% name
      row({ action: 'loyalty.member_points_adjusted' }),
      row({ action: 'loyalty.anything_else' }),
      row({ actor: pb }), // another member's person
      row({ actor: l.owner.personId }), // a staff person
      row({ severity: 2 }),
      row({ severity: 6 }),
      row({ retention: 'r2y' }),
      row({ category: 'security' }),
      row({ sensitivity: 'critical', severity: 2 }),
      row({ source: 'web' }),
    ]) await denied(asA(bad));
  });

  it('a card can be linked only to THIS request\'s table, never to another one [kills: a link to someone else\'s session]', async () => {
    const l = await loyal();
    const a = await signUp(l, 'Ana A', 10);
    const t1 = await openTable(l);
    const t2 = await openTable(l);
    const link = (session: string) => `insert into loyalty_session_links (org_id, store_id, session_id, member_id, link_source) values ('${l.f.orgId}', '${l.f.storeId}', '${session}', '${a.memberId}', 'diner')`;
    await denied(asMember(l, a.memberId, t1, (tx) => q(tx, link(t2)))); // another open table
    await denied(asMember(l, a.memberId, undefined, (tx) => q(tx, link(t1)))); // no table joined at all
    expect(Number((await sql<{ n: string }[]>`select count(*) n from loyalty_session_links where member_id = ${a.memberId}`)[0]!.n)).toBe(0);
    await asMember(l, a.memberId, t1, (tx) => q(tx, link(t1))); // the control: its own table
    expect(Number((await sql<{ n: string }[]>`select count(*) n from loyalty_session_links where member_id = ${a.memberId}`)[0]!.n)).toBe(1);
  });

  it('a diner can cancel a HELD code and nothing else: an applied code is invisible to its UPDATE, and a held one cannot be made applied or released [kills: a diner rewriting a code on a bill]', async () => {
    const l = await loyal();
    const a = await signUp(l, 'Ana A', 200);
    const t = await openTable(l);
    await asMember(l, a.memberId, t, async (tx) => linkCardByDiner(tx, await whoM(l, a.memberId), { storeId: l.f.storeId, sessionId: t }));
    const held = await asMember(l, a.memberId, t, async (tx) => createRedemptionCode(tx, await whoM(l, a.memberId), { storeId: l.f.storeId, sessionId: t, rewardId: l.rewardId }));
    // a held code cannot be moved to anything but cancelled
    await denied(asMember(l, a.memberId, t, (tx) => q(tx, `update loyalty_redemptions set status = 'released', ended_at = now() where id = '${held.redemptionId}'`)));
    await denied(asMember(l, a.memberId, t, (tx) => q(tx, `update loyalty_redemptions set status = 'applied' where id = '${held.redemptionId}'`)));
    // the cashier puts it on the bill: now it is applied
    await asOrg(l.f.orgId, (tx) => applyRedemptionCode(tx, l.f.counter, { storeId: l.f.storeId, sessionId: t, code: held.code, remainingCentavos: 100_000 }));
    expect((await sql<{ status: string }[]>`select status from loyalty_redemptions where id = ${held.redemptionId}`)[0]!.status).toBe('applied');
    // the diner's UPDATE no longer sees the row: zero rows, the bill is untouched
    const touched = await asMember(l, a.memberId, t, async (tx) => (await q(tx, `update loyalty_redemptions set status = 'cancelled', ended_at = now() where id = '${held.redemptionId}' returning id`)).length);
    expect(touched).toBe(0);
    expect((await sql<{ status: string; ended_at: Date | null }[]>`select status, ended_at from loyalty_redemptions where id = ${held.redemptionId}`)[0]).toEqual({ status: 'applied', ended_at: null });
  });
});

describe('T-734 S5b: a replayed v1 member signs in with the v1 password (bcrypt) and is upgraded', () => {
  /** A member the replay made: a person with a phone, a v1_replay member, and a login holding only v1's bcrypt hash. */
  async function v1Member(l: L, v1Password: string) {
    const phone = newPhone();
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${l.f.orgId}, 'Vee One') returning id`;
    await sql`insert into person_identities (person_id, kind, value, is_verified) values (${p!.id}, 'phone', ${normalizePhone(phone)!}, false)`;
    const [m] = await sql<{ id: string }[]>`insert into loyalty_members (org_id, person_id, display_name, source) values (${l.f.orgId}, ${p!.id}, 'Vee One', 'v1_replay') returning id`;
    await sql`insert into loyalty_member_logins (member_id, org_id, password_hash, v1_bcrypt_hash, must_change, set_at) values (${m!.id}, ${l.f.orgId}, null, ${await bcrypt.hash(v1Password, 4)}, false, now() - interval '1 hour')`;
    return { memberId: m!.id, phone };
  }
  const signIn = (l: L, phone: string, password: string, ip: string) =>
    withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, (tx) => signInMember(tx, { orgId: l.f.orgId, ipHash: ip }, { phone, password }));
  const login = async (memberId: string) => (await sql<{ pw: string | null; v1: string | null }[]>`select password_hash pw, v1_bcrypt_hash v1 from loyalty_member_logins where member_id = ${memberId}`)[0]!;

  it('the right v1 password signs in and upgrades: a scrypt hash, the v1 hash cleared, a new epoch; the second sign-in uses scrypt [kills: no upgrade, a kept v1 hash, an unchanged epoch]', async () => {
    const l = await loyal();
    const m = await v1Member(l, 'old v1 password');
    const epochBefore = await epochOf(m.memberId);
    const first = await signIn(l, m.phone, 'old v1 password', 'ip-v1-a');
    expect(first).toMatchObject({ ok: true, memberId: m.memberId, mustChange: false, needsConsent: true });
    const after = await login(m.memberId);
    expect(after.v1).toBeNull();
    expect(after.pw).toMatch(/^scrypt\$/);
    expect(await epochOf(m.memberId)).not.toBe(epochBefore);
    expect(first.ok && first.epoch).toBe(await epochOf(m.memberId));
    const second = await signIn(l, m.phone, 'old v1 password', 'ip-v1-a');
    expect(second).toMatchObject({ ok: true, memberId: m.memberId, epoch: await epochOf(m.memberId) });
    expect((await login(m.memberId)).pw).toBe(after.pw);
  });

  it('a wrong password counts a miss with the one uniform sentence, leaves the v1 hash in place, and the limit then pauses even the right password [kills: a free guess at the v1 hash]', async () => {
    const l = await loyal();
    const m = await v1Member(l, 'old v1 password');
    for (let i = 0; i < 5; i++) expect(await signIn(l, m.phone, 'not the password', 'ip-v1-b')).toEqual({ ok: false, sentence: S.WRONG });
    expect((await login(m.memberId)).v1).not.toBeNull();
    expect((await login(m.memberId)).pw).toBeNull();
    const err = await signIn(l, m.phone, 'old v1 password', 'ip-v1-b').then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(RefusalError);
    expect((err as RefusalError).message).toMatch(/sign-in paused/);
  });

  it('after the upgrade a different password is a plain miss: the v1 hash is gone for good [kills: a v1 hash that survives the upgrade]', async () => {
    const l = await loyal();
    const m = await v1Member(l, 'old v1 password');
    await signIn(l, m.phone, 'old v1 password', 'ip-v1-c');
    expect(await signIn(l, m.phone, 'a different one', 'ip-v1-c')).toEqual({ ok: false, sentence: S.WRONG });
  });
});

describe('T-734 S5c audit LOWs (migration 0342): the claim re-checks the phone inside the function; phone_taken is scoped to the org', () => {
  async function parked(l: L) {
    const phone = newPhone();
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${l.f.orgId}, 'Parked Pat') returning id`;
    await sql`insert into person_identities (person_id, kind, value, is_verified) values (${p!.id}, 'phone', ${normalizePhone(phone)!}, false)`;
    const [m] = await sql<{ id: string }[]>`insert into loyalty_members (org_id, person_id, display_name, source) values (${l.f.orgId}, ${p!.id}, 'Parked Pat', 'v1_legacy_unclaimed') returning id`;
    return { memberId: m!.id, phone: normalizePhone(phone)! };
  }
  const claim = (l: L, memberId: string, phone: string) =>
    withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, (tx) => q(tx, `select loyalty_diner_claim('${memberId}'::uuid, 'scrypt$x', 'v1', '${phone}') as epoch`)).then(() => 'ok', (e: unknown) => String((e as { message?: string }).message ?? e));

  it('a claim naming another phone (or a member id that does not hold the typed phone) is refused by the function itself, and the right phone claims [kills: trusting the caller for the phone]', async () => {
    const l = await loyal();
    const a = await parked(l);
    const b = await parked(l);
    expect(await claim(l, a.memberId, b.phone)).toMatch(/nothing to claim/);
    expect(await sql`select 1 from loyalty_member_logins where member_id = ${a.memberId}`).toHaveLength(0);
    expect(await claim(l, a.memberId, '')).toMatch(/needs a phone/);
    expect(await claim(l, a.memberId, a.phone)).toBe('ok');
    expect(await sql`select 1 from loyalty_member_logins where member_id = ${a.memberId}`).toHaveLength(1);
    expect(await claim(l, a.memberId, a.phone)).toMatch(/nothing to claim/);
  });

  it('phone_taken answers for the caller\'s own organisation only: a phone held by a person of another org reads as not taken [kills: a cross-org existence oracle]', async () => {
    const l1 = await loyal();
    const l2 = await loyal();
    const held = await signUp(l1);
    const taken = (l: L, phone: string) => withDinerMemberPrincipal(l.f.orgId, { mode: 'auth' }, async (tx) => (await q(tx, `select loyalty_diner_phone_taken('${normalizePhone(phone)!}') as t`))[0]!['t']);
    expect(await taken(l1, held.phone)).toBe(true);
    expect(await taken(l2, held.phone)).toBe(false);
  });

  it('signing up on a phone held in ANOTHER organisation is refused in plain words (the unique index answers 23505; the domain maps it), not as a database error [kills: a raw 23505 reaching the route]', async () => {
    const l1 = await loyal();
    const l2 = await loyal();
    const held = await signUp(l1);
    const err = await withDinerMemberPrincipal(l2.f.orgId, { mode: 'auth' }, (tx) =>
      signUpMember(tx, { orgId: l2.f.orgId, ipHash: 'ip-test' }, { phone: held.phone, name: 'Other Org', password: 'correct horse', consentAccepted: true, consentVersion: LOYALTY_CONSENT.version }),
    ).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(RefusalError);
    expect((err as RefusalError).userMessage).toBe(S.PHONE_TAKEN);
  });
});
