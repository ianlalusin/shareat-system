import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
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
import { cancelRedemptionCode, createRedemptionCode, linkCardByDiner, loadMemberCard, openStand, saveLoyaltyReward, setLoyaltyStoreSwitch, signInMember, signUpMember, adjustPoints, LOYALTY_CONSENT, LOYALTY_SENTENCES as S } from '../../src';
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
      'INSERT:address', 'INSERT:birthday', 'INSERT:consent_version', 'INSERT:consented_at', 'INSERT:display_name', 'INSERT:email', 'INSERT:org_id', 'INSERT:person_id', 'INSERT:source',
      'SELECT:address', 'SELECT:birthday', 'SELECT:consent_version', 'SELECT:consented_at', 'SELECT:created_at', 'SELECT:display_name', 'SELECT:email', 'SELECT:id', 'SELECT:last_activity_at', 'SELECT:org_id', 'SELECT:person_id', 'SELECT:source', 'SELECT:status',
      'UPDATE:consent_version', 'UPDATE:consented_at', 'UPDATE:last_activity_at',
    ]);
    expect((await privs('loyalty_member_logins')).filter((p) => p.startsWith('UPDATE'))).toEqual(['UPDATE:must_change', 'UPDATE:password_hash', 'UPDATE:set_at', 'UPDATE:v1_bcrypt_hash']);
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
    expect(await privs('persons')).toEqual(['INSERT:display_name', 'INSERT:org_id', 'SELECT:id', 'SELECT:org_id']);
    expect(await privs('person_identities')).toEqual(['INSERT:is_verified', 'INSERT:kind', 'INSERT:person_id', 'INSERT:value', 'SELECT:kind', 'SELECT:person_id', 'SELECT:value']);
    const audit = await privs('audit_log');
    expect(audit.filter((p) => p.startsWith('SELECT'))).toEqual(['SELECT:id', 'SELECT:recorded_at']);
    expect(audit.some((p) => p.startsWith('UPDATE') || p.startsWith('DELETE'))).toBe(false);
  });

  it('every loyalty table the role touches has a RESTRICTIVE policy for it; the business-rule policy admits loyalty.% and nothing else new [kills: a policy dropped]', async () => {
    const pol = await sql<{ t: string; n: string; permissive: string }[]>`select tablename t, policyname n, permissive from pg_policies where 'shareat_diner' = any (roles) and (tablename like 'loyalty%' or tablename in ('persons', 'person_identities', 'audit_log')) order by 1, 2`;
    expect(pol.every((p) => p.permissive === 'RESTRICTIVE')).toBe(true);
    expect(pol.map((p) => p.t).sort()).toEqual(['audit_log', 'audit_log', 'loyalty_login_attempts', 'loyalty_ledger', 'loyalty_member_logins', 'loyalty_members', 'loyalty_redemptions', 'loyalty_session_links', 'person_identities', 'persons'].sort());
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
    await asMember(l, m.memberId, t, (tx) => linkCardByDiner(tx, { orgId: l.f.orgId, memberId: m.memberId }, { storeId: l.f.storeId, sessionId: t }));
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
    await asMember(l, a.memberId, t1, (tx) => linkCardByDiner(tx, { orgId: l.f.orgId, memberId: a.memberId }, { storeId: l.f.storeId, sessionId: t1 }));
    await asMember(l, b.memberId, t2, (tx) => linkCardByDiner(tx, { orgId: l.f.orgId, memberId: b.memberId }, { storeId: l.f.storeId, sessionId: t2 }));
    await asMember(l, b.memberId, t2, (tx) => createRedemptionCode(tx, { orgId: l.f.orgId, memberId: b.memberId }, { storeId: l.f.storeId, sessionId: t2, rewardId: l.rewardId }));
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
    expect(signedIn).toMatchObject({ ok: true, memberId: m.memberId });

    const before = await asMember(l, m.memberId, t, (tx) => loadMemberCard(tx, { orgId: l.f.orgId, memberId: m.memberId }, { storeId: l.f.storeId, sessionId: t }));
    expect(before).toMatchObject({ balance: 100, held: 0, available: 100, table: { link: 'none', loyaltyOn: true } });
    expect(before.rewards.map((r) => [r.name, r.missing])).toEqual([['50 pesos off', 0]]);

    await asMember(l, m.memberId, t, (tx) => linkCardByDiner(tx, { orgId: l.f.orgId, memberId: m.memberId }, { storeId: l.f.storeId, sessionId: t }));
    const made = await asMember(l, m.memberId, t, (tx) => createRedemptionCode(tx, { orgId: l.f.orgId, memberId: m.memberId }, { storeId: l.f.storeId, sessionId: t, rewardId: l.rewardId }));
    const during = await asMember(l, m.memberId, t, (tx) => loadMemberCard(tx, { orgId: l.f.orgId, memberId: m.memberId }, { storeId: l.f.storeId, sessionId: t }));
    expect(during).toMatchObject({ balance: 100, held: 60, available: 40, table: { link: 'mine_by_diner' } });
    expect(during.codes.map((c) => [c.code, c.status])).toEqual([[made.code, 'held']]);
    expect(during.rewards[0]!.missing).toBe(20);

    await asMember(l, m.memberId, undefined, (tx) => cancelRedemptionCode(tx, { orgId: l.f.orgId, memberId: m.memberId }, { redemptionId: made.redemptionId }));
    const after = await asMember(l, m.memberId, t, (tx) => loadMemberCard(tx, { orgId: l.f.orgId, memberId: m.memberId }, { storeId: l.f.storeId, sessionId: t }));
    expect(after).toMatchObject({ held: 0, available: 100, codes: [] });
    const audits = await sql<{ action: string }[]>`select action from audit_log where org_id = ${l.f.orgId} and action like 'loyalty.%' and source = 'customer' order by recorded_at`;
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['loyalty.member_signed_up', 'loyalty.card_linked', 'loyalty.code_created', 'loyalty.code_cancelled']));
  });

  it('the card on a table that is another member\'s shows as "other" and cannot spend [kills: second member allowed; session-scope policy missing]', async () => {
    const l = await loyal();
    const t = await openTable(l);
    const a = await signUp(l, 'Ana A', 100);
    const b = await signUp(l, 'Ben B', 100);
    await asMember(l, a.memberId, t, (tx) => linkCardByDiner(tx, { orgId: l.f.orgId, memberId: a.memberId }, { storeId: l.f.storeId, sessionId: t }));
    const cardB = await asMember(l, b.memberId, t, (tx) => loadMemberCard(tx, { orgId: l.f.orgId, memberId: b.memberId }, { storeId: l.f.storeId, sessionId: t }));
    expect(cardB.table?.link).toBe('other');
    const err = await asMember(l, b.memberId, t, (tx) => linkCardByDiner(tx, { orgId: l.f.orgId, memberId: b.memberId }, { storeId: l.f.storeId, sessionId: t })).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(RefusalError);
    expect((err as RefusalError).userMessage).toBe(S.ALREADY_CARD);
    const e2 = await asMember(l, b.memberId, t, (tx) => createRedemptionCode(tx, { orgId: l.f.orgId, memberId: b.memberId }, { storeId: l.f.storeId, sessionId: t, rewardId: l.rewardId })).then(() => null, (e: unknown) => e);
    expect((e2 as RefusalError).userMessage).toBe(S.CARD_NOT_LINKED);
  });

  it('the per-store cap counts OTHER members\' codes though the diner cannot read them [kills: cap counted from own rows only]', async () => {
    const l = await loyal({ cap: 1 });
    const a = await signUp(l, 'Ana A', 100);
    const b = await signUp(l, 'Ben B', 100);
    const t1 = await openTable(l);
    const t2 = await openTable(l);
    await asMember(l, a.memberId, t1, (tx) => linkCardByDiner(tx, { orgId: l.f.orgId, memberId: a.memberId }, { storeId: l.f.storeId, sessionId: t1 }));
    await asMember(l, b.memberId, t2, (tx) => linkCardByDiner(tx, { orgId: l.f.orgId, memberId: b.memberId }, { storeId: l.f.storeId, sessionId: t2 }));
    await asMember(l, a.memberId, t1, (tx) => createRedemptionCode(tx, { orgId: l.f.orgId, memberId: a.memberId }, { storeId: l.f.storeId, sessionId: t1, rewardId: l.rewardId }));
    const err = await asMember(l, b.memberId, t2, (tx) => createRedemptionCode(tx, { orgId: l.f.orgId, memberId: b.memberId }, { storeId: l.f.storeId, sessionId: t2, rewardId: l.rewardId })).then(() => null, (e: unknown) => e);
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
