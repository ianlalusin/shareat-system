/**
 * T-759 (DEF-1065, audit S-23) — an administrator makes a person's email login, and the rank rule on link / unlink / invite / new link.
 * Real PostgreSQL; the Firebase half is a STAND-IN driver that records its calls. Nothing here ever reaches Google.
 */
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';

config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} — name must contain "_test".`);
}

import { closeDb, transaction, APP_ROLE, type Tx } from '@shareat/db';
import { sql as dsql } from 'drizzle-orm';
import { logger } from '@shareat/core/logger';
import {
  inviteEmailLogin,
  linkFirebaseCredential,
  newPasswordLink,
  signInWithFirebase,
  unlinkCredential,
  type Actor,
  type LoginInviteDriver,
} from '@shareat/auth';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;
/** A fresh email every call: `person_identities` outlives a run, so a fixed address would collide with the last one. */
const em = (p: string) => `${p}-${uniqueStamp()}-${++seq}@example.com`.toLowerCase();
const REASON = 'They have left the company.';
const LINK_MARK = 'LINKSECRET';

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

/** A stand-in for Firebase that records every call. */
function standIn(opts: { existingEmails?: string[]; fixedUid?: string; linkThrows?: Error; signedIn?: boolean; emailOf?: 'none' | Error } = {}) {
  const calls: { fn: string; arg: string }[] = [];
  const accounts = new Map<string, string>(); // email -> uid
  for (const e of opts.existingEmails ?? []) accounts.set(e, uid('pre'));
  let signedIn = opts.signedIn ?? false;
  const driver: LoginInviteDriver = {
    async createUser(email) {
      calls.push({ fn: 'createUser', arg: email });
      if (accounts.has(email)) throw Object.assign(new Error('The email address is already in use by another account.'), { code: 'auth/email-already-exists' });
      const made = opts.fixedUid ?? uid('fb');
      accounts.set(email, made);
      return { uid: made };
    },
    async passwordLink(email) {
      calls.push({ fn: 'passwordLink', arg: email });
      if (opts.linkThrows) throw opts.linkThrows;
      return `https://stand-in.invalid/reset?oobCode=${LINK_MARK}-${calls.length}`;
    },
    async hasSignedIn(u) {
      calls.push({ fn: 'hasSignedIn', arg: u });
      return signedIn;
    },
    async emailOf(u) {
      calls.push({ fn: 'emailOf', arg: u });
      if (opts.emailOf instanceof Error) throw opts.emailOf;
      if (opts.emailOf === 'none') return null;
      for (const [e, id] of accounts) if (id === u) return e;
      return null;
    },
    async deleteUser(u) {
      calls.push({ fn: 'deleteUser', arg: u });
    },
  };
  return { driver, calls, called: (fn: string) => calls.filter((c) => c.fn === fn), setSignedIn: (v: boolean) => (signedIn = v) };
}

interface Fixture {
  orgId: string;
  admin: Actor;
  admin2Id: string;
  superId: string;
  managerId: string;
  staffId: string;
  roleless: string;
  manager: Actor;
}

async function setup(hint: string): Promise<Fixture> {
  const code = uid(`c-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const mk = async (name: string, role?: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${`${hint} ${name}`}) returning id`;
    if (role) await sql`insert into person_roles (org_id, person_id, role, granted_by) values (${orgId}, ${p!.id}, ${role}, null)`;
    return p!.id;
  };
  const adminId = await mk('Admin', 'admin');
  const managerActorId = await mk('ManagerActor', 'manager');
  return {
    orgId,
    admin: { personId: adminId, orgId },
    admin2Id: await mk('Admin2', 'admin'),
    superId: await mk('Super', 'super_admin'),
    managerId: await mk('Manager', 'manager'),
    staffId: await mk('Staff', 'staff'),
    roleless: await mk('Roleless'),
    manager: { personId: managerActorId, orgId },
  };
}

const credCount = async (personId: string, kind = 'firebase') => {
  const [r] = await sql<{ n: number }[]>`select count(*)::int n from person_credentials where person_id = ${personId} and kind = ${kind} and revoked_at is null`;
  return r!.n;
};
const auditRows = (personId: string, action?: string) =>
  action
    ? sql<{ action: string; after: unknown; before: unknown }[]>`select action, after, before from audit_log where entity_id = ${personId} and action = ${action}`
    : sql<{ action: string; after: unknown; before: unknown }[]>`select action, after, before from audit_log where entity_id = ${personId}`;
const allAuditText = async (personId: string) => JSON.stringify(await auditRows(personId));

beforeAll(async () => {
  await sql`truncate table sessions, person_credentials, person_store_scope restart identity cascade`;
});
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

describe('T-759 inviteEmailLogin — every refusal fires and the driver is NOT called', () => {
  it('no manage_users (a manager)', async () => {
    const f = await setup('inv-cap');
    const s = standIn();
    await expect(inviteEmailLogin(f.manager, s.driver, { personId: f.managerId, email: em('a') })).rejects.toThrow();
    expect(s.calls).toEqual([]);
  });

  it('another org', async () => {
    const f = await setup('inv-org');
    const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values ('Other', ${uid('o')}) returning id`;
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${org!.id}, 'Elsewhere') returning id`;
    await sql`insert into person_roles (org_id, person_id, role, granted_by) values (${org!.id}, ${p!.id}, 'manager', null)`;
    const s = standIn();
    await expect(inviteEmailLogin(f.admin, s.driver, { personId: p!.id, email: em('a') })).rejects.toThrow();
    expect(s.calls).toEqual([]);
  });

  it('yourself', async () => {
    const f = await setup('inv-self');
    const s = standIn();
    await expect(inviteEmailLogin(f.admin, s.driver, { personId: f.admin.personId, email: em('a') })).rejects.toThrow(/yourself/);
    expect(s.calls).toEqual([]);
  });

  it('a person who outranks the actor (admin inviting a super admin)', async () => {
    const f = await setup('inv-rank');
    const s = standIn();
    await expect(inviteEmailLogin(f.admin, s.driver, { personId: f.superId, email: em('a') })).rejects.toThrow(/outranks you/);
    expect(s.calls).toEqual([]);
    expect(await credCount(f.superId)).toBe(0);
  });

  it('a staff-role person', async () => {
    const f = await setup('inv-staff');
    const s = standIn();
    await expect(inviteEmailLogin(f.admin, s.driver, { personId: f.staffId, email: em('a') })).rejects.toThrow(/PIN/);
    expect(s.calls).toEqual([]);
  });

  it('a person who already has an email login', async () => {
    const f = await setup('inv-has');
    await sql`insert into person_credentials (person_id, kind, external_id) values (${f.managerId}, 'firebase', ${uid('have')})`;
    const s = standIn();
    await expect(inviteEmailLogin(f.admin, s.driver, { personId: f.managerId, email: em('a') })).rejects.toThrow(/already has an email login/);
    expect(s.calls).toEqual([]);
  });

  it('a bad email', async () => {
    const f = await setup('inv-bad');
    const s = standIn();
    for (const bad of ['', 'nobody', 'a@b', 'a b@example.com', `${'x'.repeat(250)}@example.com`]) {
      await expect(inviteEmailLogin(f.admin, s.driver, { personId: f.managerId, email: bad })).rejects.toThrow(/real email/);
    }
    expect(s.calls).toEqual([]);
  });

  it('an email that belongs to another person', async () => {
    const f = await setup('inv-other');
    const taken = em('taken');
    await sql`insert into person_identities (person_id, kind, value) values (${f.admin2Id}, 'email', ${taken})`;
    const s = standIn();
    await expect(inviteEmailLogin(f.admin, s.driver, { personId: f.managerId, email: ` ${taken.toUpperCase()} ` })).rejects.toThrow(/belongs to somebody else/);
    expect(s.calls).toEqual([]);
  });
});

describe('T-759 inviteEmailLogin — the happy path and its failures', () => {
  it('⭐ makes the account, links it, saves the email, audits it, returns the link, and the link is in NO audit row', async () => {
    const f = await setup('inv-ok');
    const s = standIn();
    const mail = em('new.manager');
    const r = await inviteEmailLogin(f.admin, s.driver, { personId: f.managerId, email: `  ${mail.toUpperCase()} ` });

    expect(s.called('createUser')).toHaveLength(1);
    expect(s.called('createUser')[0]!.arg).toBe(mail);
    expect(r.link).toContain(LINK_MARK);
    expect(await credCount(f.managerId)).toBe(1);
    const [cred] = await sql<{ external_id: string }[]>`select external_id from person_credentials where person_id = ${f.managerId} and kind = 'firebase'`;
    expect(cred!.external_id).toBe((await sql<{ external_id: string }[]>`select external_id from person_credentials where id = ${r.credentialId}`)[0]!.external_id);
    const ids = await sql<{ value: string }[]>`select value from person_identities where person_id = ${f.managerId} and kind = 'email'`;
    expect(ids.map((i) => i.value)).toEqual([mail]);

    const linked = await auditRows(f.managerId, 'credential.linked');
    expect(linked).toHaveLength(1);
    expect((linked[0]!.after as { via: string }).via).toBe('invite');
    const made = await auditRows(f.managerId, 'credential.invite_link_made');
    expect(made).toHaveLength(1);
    expect(made[0]!.after).toEqual({ which: 'first' });

    const text = await allAuditText(f.managerId);
    expect(text).not.toContain(LINK_MARK);
    expect(text).not.toContain('oobCode');
    expect(text).not.toContain(mail);
    expect(text).not.toContain(cred!.external_id);
  });

  it('an email already saved as THIS person’s own is not saved twice', async () => {
    const f = await setup('inv-mine');
    const mine = em('mine');
    await sql`insert into person_identities (person_id, kind, value) values (${f.managerId}, 'email', ${mine})`;
    await inviteEmailLogin(f.admin, standIn().driver, { personId: f.managerId, email: mine.toUpperCase() });
    const ids = await sql`select 1 from person_identities where person_id = ${f.managerId} and kind = 'email'`;
    expect(ids).toHaveLength(1);
  });

  it('sign-in with the invited uid resolves to the person (the existing path, unchanged)', async () => {
    const f = await setup('inv-signin');
    const s = standIn();
    await inviteEmailLogin(f.admin, s.driver, { personId: f.managerId, email: em('signin') });
    const made = (await sql<{ external_id: string }[]>`select external_id from person_credentials where person_id = ${f.managerId} and kind = 'firebase'`)[0]!.external_id;
    // The same call `resolveVerifiedSignIn` makes.
    const session = await signInWithFirebase(null, { verifiedUid: made });
    expect(session.personId).toBe(f.managerId);
  });

  it('the email already has a Firebase account: refused, nothing written', async () => {
    const f = await setup('inv-exists');
    const dup = em('dup');
    const s = standIn({ existingEmails: [dup] });
    await expect(inviteEmailLogin(f.admin, s.driver, { personId: f.managerId, email: dup })).rejects.toThrow(/already has an account.*link it by hand/);
    expect(s.called('deleteUser')).toHaveLength(0);
    expect(s.called('passwordLink')).toHaveLength(0);
    expect(await credCount(f.managerId)).toBe(0);
    expect(await auditRows(f.managerId)).toHaveLength(0);
    expect(await sql`select 1 from person_identities where person_id = ${f.managerId}`).toHaveLength(0);
  });

  it('(c) fails (the uid is already linked elsewhere): deleteUser gets exactly that uid, no credential row, no audit row', async () => {
    const f = await setup('inv-c');
    const clash = uid('clash');
    await sql`insert into person_credentials (person_id, kind, external_id) values (${f.admin2Id}, 'firebase', ${clash})`;
    const s = standIn({ fixedUid: clash });
    await expect(inviteEmailLogin(f.admin, s.driver, { personId: f.managerId, email: em('cfail') })).rejects.toThrow(/was not made/);
    expect(s.called('deleteUser')).toEqual([{ fn: 'deleteUser', arg: clash }]);
    expect(s.called('passwordLink')).toHaveLength(0);
    expect(await credCount(f.managerId)).toBe(0);
    expect(await auditRows(f.managerId)).toHaveLength(0);
    expect(await sql`select 1 from person_identities where person_id = ${f.managerId}`).toHaveLength(0);
  });

  it('(c) fails and the delete fails too: says a stray account was left, and logs the uid', async () => {
    const f = await setup('inv-c2');
    const clash = uid('clash2');
    await sql`insert into person_credentials (person_id, kind, external_id) values (${f.admin2Id}, 'firebase', ${clash})`;
    const s = standIn({ fixedUid: clash });
    s.driver.deleteUser = async () => {
      throw Object.assign(new Error('nope'), { code: 'auth/internal-error' });
    };
    const spy = vi.spyOn(logger, 'error');
    await expect(inviteEmailLogin(f.admin, s.driver, { personId: f.managerId, email: em('cfail2') })).rejects.toThrow(/stray account was left behind/);
    expect(JSON.stringify(spy.mock.calls)).toContain(clash);
    spy.mockRestore();
  });

  it('(d) fails: the login stays and the answer is "press New link"', async () => {
    const f = await setup('inv-d');
    const s = standIn({ linkThrows: Object.assign(new Error(`boom https://x/?oobCode=${LINK_MARK}`), { code: 'auth/internal-error' }) });
    const r = await inviteEmailLogin(f.admin, s.driver, { personId: f.managerId, email: em('dfail') });
    expect(r.link).toBeNull();
    expect(await credCount(f.managerId)).toBe(1);
    expect(await auditRows(f.managerId, 'credential.invite_link_made')).toHaveLength(0);
    expect(s.called('deleteUser')).toHaveLength(0);
  });
});

describe('T-759 newPasswordLink', () => {
  async function invited(hint: string) {
    const f = await setup(hint);
    const s = standIn();
    await inviteEmailLogin(f.admin, s.driver, { personId: f.managerId, email: em(hint) });
    return { f, s };
  }

  it('allowed while the account has never signed in; one audit row each time', async () => {
    const { f, s } = await invited('nl-ok');
    const r = await newPasswordLink(f.admin, s.driver, { personId: f.managerId });
    expect(r.link).toContain(LINK_MARK);
    expect(s.called('hasSignedIn')).toHaveLength(1);
    const rows = await auditRows(f.managerId, 'credential.invite_link_made');
    expect(rows.map((x) => (x.after as { which: string }).which).sort()).toEqual(['first', 'new']);
    expect(await allAuditText(f.managerId)).not.toContain(LINK_MARK);
  });

  it('⭐ the link is made from the login’s own email, not an older saved one', async () => {
    const f = await setup('nl-own');
    const older = em('older');
    await sql`insert into person_identities (person_id, kind, value) values (${f.managerId}, 'email', ${older})`;
    const s = standIn();
    const own = em('own');
    await inviteEmailLogin(f.admin, s.driver, { personId: f.managerId, email: own });
    const [cred] = await sql<{ external_id: string }[]>`select external_id from person_credentials where person_id = ${f.managerId} and kind = 'firebase'`;
    const linksBefore = s.called('passwordLink').length;

    await newPasswordLink(f.admin, s.driver, { personId: f.managerId });

    const made = s.called('passwordLink').slice(linksBefore);
    expect(made.map((c) => c.arg)).toEqual([own]);
    expect(s.called('passwordLink').map((c) => c.arg)).not.toContain(older);
    expect(s.called('emailOf').map((c) => c.arg)).toEqual([cred!.external_id]);
  });

  it('refused when the login holds no email: no link, no audit row', async () => {
    const { f, s } = await invited('nl-noemail');
    const none = standIn({ emailOf: 'none' });
    await expect(newPasswordLink(f.admin, none.driver, { personId: f.managerId })).rejects.toThrow(
      'This login has no email on file, so a link cannot be made from here.',
    );
    expect(none.called('passwordLink')).toHaveLength(0);
    expect(await auditRows(f.managerId, 'credential.invite_link_made')).toHaveLength(1);
    expect(s.called('emailOf')).toHaveLength(0);
  });

  it('a failing email read is a plain refusal; only the error code is logged; no link', async () => {
    const { f } = await invited('nl-emailerr');
    const spies = (['warn', 'error'] as const).map((l) => vi.spyOn(logger, l));
    const bad = standIn({ emailOf: Object.assign(new Error(`lookup failed https://x/?oobCode=${LINK_MARK}-LEAK3`), { code: 'auth/user-not-found' }) });
    await expect(newPasswordLink(f.admin, bad.driver, { personId: f.managerId })).rejects.toThrow(/Could not check this login/);
    expect(bad.called('passwordLink')).toHaveLength(0);
    expect(await auditRows(f.managerId, 'credential.invite_link_made')).toHaveLength(1);
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls), (_k, v: unknown) => (v instanceof Error ? { ...v, message: v.message, stack: v.stack } : v));
    expect(logged).toContain('auth/user-not-found');
    expect(logged).not.toContain(LINK_MARK);
    spies.forEach((s) => s.mockRestore());
  });

  it('⭐ refused once the person has signed in — no link is made', async () => {
    const { f, s } = await invited('nl-used');
    s.setSignedIn(true);
    const before = s.called('passwordLink').length;
    await expect(newPasswordLink(f.admin, s.driver, { personId: f.managerId })).rejects.toThrow(/already signed in/);
    expect(s.called('passwordLink').length).toBe(before);
    expect(await auditRows(f.managerId, 'credential.invite_link_made')).toHaveLength(1);
  });

  it('refused for a person who now outranks the actor', async () => {
    const { f, s } = await invited('nl-rank');
    await sql`update person_roles set role = 'super_admin' where person_id = ${f.managerId} and revoked_at is null`;
    const before = s.calls.length;
    await expect(newPasswordLink(f.admin, s.driver, { personId: f.managerId })).rejects.toThrow(/outranks you/);
    expect(s.calls.length).toBe(before);
  });

  it('refused for a login that was linked by hand (the saved email may not be that account’s)', async () => {
    const f = await setup('nl-hand');
    await asOrg(f.orgId, (tx) => linkFirebaseCredential(tx, f.admin, { personId: f.managerId, uid: uid('hand') }));
    const s = standIn();
    await expect(newPasswordLink(f.admin, s.driver, { personId: f.managerId })).rejects.toThrow(/linked by hand/);
    expect(s.calls).toEqual([]);
  });

  it('refused with no email login, and for yourself', async () => {
    const f = await setup('nl-none');
    const s = standIn();
    await expect(newPasswordLink(f.admin, s.driver, { personId: f.managerId })).rejects.toThrow(/no email login/);
    await expect(newPasswordLink(f.admin, s.driver, { personId: f.admin.personId })).rejects.toThrow(/yourself/);
    expect(s.calls).toEqual([]);
  });
});

describe('T-759 c — a server whose sign-in project is not the configured one', () => {
  const OFF = 'Email invites are switched off on this server for now.';
  const gateError = () => Object.assign(new Error('not allowed'), { code: 'invite/project-not-allowed' });
  /** A stand-in whose chosen methods throw the gate error (the real driver throws it from every method). */
  function gated(methods: ('createUser' | 'passwordLink' | 'hasSignedIn' | 'emailOf')[], base: LoginInviteDriver = standIn().driver) {
    const driver: LoginInviteDriver = { ...base };
    for (const m of methods) (driver as unknown as Record<string, () => Promise<never>>)[m] = async () => { throw gateError(); };
    return driver;
  }

  it('inviteEmailLogin says invites are switched off: no credential row, no link, no audit row', async () => {
    const f = await setup('gate-inv');
    const spies = (['warn', 'error'] as const).map((l) => vi.spyOn(logger, l));
    await expect(inviteEmailLogin(f.admin, gated(['createUser']), { personId: f.managerId, email: em('gate') })).rejects.toThrow(OFF);
    expect(await credCount(f.managerId)).toBe(0);
    expect(await auditRows(f.managerId)).toHaveLength(0);
    expect(JSON.stringify(spies.flatMap((x) => x.mock.calls))).toContain('invite/project-not-allowed');
    spies.forEach((x) => x.mockRestore());
  });

  it.each([
    ['passwordLink', ['passwordLink'] as const],
    ['emailOf', ['emailOf'] as const],
    ['hasSignedIn', ['hasSignedIn'] as const],
  ])('newPasswordLink shows the switched-off sentence, not the generic one, when %s is gated', async (_name, methods) => {
    const f = await setup('gate-nl');
    const ok = standIn();
    await inviteEmailLogin(f.admin, ok.driver, { personId: f.managerId, email: em('gate-nl') });
    const before = (await auditRows(f.managerId, 'credential.invite_link_made')).length;
    const err = await newPasswordLink(f.admin, gated([...methods], ok.driver), { personId: f.managerId }).catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(OFF);
    expect((err as Error).message).not.toContain('Could not check this login');
    expect(await auditRows(f.managerId, 'credential.invite_link_made')).toHaveLength(before);
  });
});

describe('T-759 S-23 — the rank rule on the existing link and unlink', () => {
  it('an admin linking an account to a super admin is refused and nothing is written', async () => {
    const f = await setup('s23-link');
    await expect(asOrg(f.orgId, (tx) => linkFirebaseCredential(tx, f.admin, { personId: f.superId, uid: uid('x') }))).rejects.toThrow(/outranks you/);
    expect(await credCount(f.superId)).toBe(0);
    expect(await auditRows(f.superId)).toHaveLength(0);
  });

  it('an admin unlinking a super admin’s login is refused and nothing changes', async () => {
    const f = await setup('s23-unlink');
    const [c] = await sql<{ id: string }[]>`insert into person_credentials (person_id, kind, external_id) values (${f.superId}, 'firebase', ${uid('su')}) returning id`;
    await expect(
      asOrg(f.orgId, (tx) => unlinkCredential(tx, f.admin, { personId: f.superId, credentialId: c!.id, reason: REASON })),
    ).rejects.toThrow(/outranks you/);
    expect(await credCount(f.superId)).toBe(1);
    expect(await auditRows(f.superId)).toHaveLength(0);
  });

  it('equal rank is allowed for both (admin → admin)', async () => {
    const f = await setup('s23-equal');
    await sql`insert into person_credentials (person_id, kind, external_id) values (${f.admin2Id}, 'firebase', ${uid('keep')})`;
    const { credentialId } = await asOrg(f.orgId, (tx) => linkFirebaseCredential(tx, f.admin, { personId: f.admin2Id, uid: uid('eq') }));
    expect(credentialId).toBeTruthy();
    const r = await asOrg(f.orgId, (tx) => unlinkCredential(tx, f.admin, { personId: f.admin2Id, credentialId, reason: REASON }));
    expect(r.credentialId).toBe(credentialId);
  });
});

describe('T-759 the link appears in no log line', () => {
  it('across the happy path and a thrown driver error whose message holds a link', async () => {
    const spies = (['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const).map((l) => vi.spyOn(logger, l));
    const f = await setup('log');
    const ok = await inviteEmailLogin(f.admin, standIn().driver, { personId: f.managerId, email: em('log1') });
    const f2 = await setup('log2');
    const bad = standIn({ linkThrows: Object.assign(new Error(`failed for https://x/?oobCode=${LINK_MARK}-LEAK`), { code: 'auth/internal-error' }) });
    await inviteEmailLogin(f2.admin, bad.driver, { personId: f2.managerId, email: em('log2') });
    const throwing = standIn();
    throwing.driver.createUser = async () => {
      throw Object.assign(new Error(`create failed https://x/?oobCode=${LINK_MARK}-LEAK2`), { code: 'auth/internal-error' });
    };
    const f3 = await setup('log3');
    await expect(inviteEmailLogin(f3.admin, throwing.driver, { personId: f3.managerId, email: em('log3') })).rejects.toThrow();

    // An Error stringifies to {} by default; spell out its message and stack so a leaked message cannot hide.
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls), (_k, v: unknown) => (v instanceof Error ? { ...v, message: v.message, stack: v.stack } : v));
    expect(logged).not.toContain(LINK_MARK);
    expect(logged).not.toContain(ok.link!);
    expect(logged).toContain('auth/internal-error');
    spies.forEach((s) => s.mockRestore());
  });
});
