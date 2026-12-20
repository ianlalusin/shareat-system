import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-754 slice 3 - a change to a PERSON (account status, adding them to another store, their name, an organisation-wide permission exception)
 * is judged against the whole person, not one store. Each rule has its refused case, its allowed twin, and a check that nothing was written.
 *  R1 changeStatus: a staff target needs enrol_staff at EVERY store where they have an open job.
 *  R2 createEmployment (existing person): also enrol_staff at the other store(s) or manage_users, and never over someone who outranks the actor.
 *  R3 renamePerson: the job must be open, and never someone who outranks the actor.
 *  R4 applyPermissionReset: an organisation-wide line needs the organisation-wide permission; a refused line refuses the whole batch.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { closeDb, transaction, APP_ROLE, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { applyPermissionReset, createEmployment, renamePerson, seedCanonicalPositions, suspendAccount } from '@shareat/domain';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

async function fixture() {
  const code = uid('t754s6');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const mkStore = async (n: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(n)}, ${`Store ${n}`}) returning id`)[0]!.id;
  const storeA = await mkStore('a');
  const storeB = await mkStore('b');
  await asOrg(orgId, (tx) => seedCanonicalPositions(tx, orgId));
  const mkPerson = async (name: string, role: string | null, scope: string[]) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    if (role) await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const s of scope) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
    return p!.id;
  };
  const adminB = await mkPerson('Admin at B', 'admin', [storeB]);
  const adminBoth = await mkPerson('Admin at A and B', 'admin', [storeA, storeB]);
  const managerA = await mkPerson('Manager A', 'manager', [storeA]);
  const managerB = await mkPerson('Manager B', 'manager', [storeB]);
  const managerBoth = await mkPerson('Manager AB', 'manager', [storeA, storeB]);
  let n = 0;
  const mkEmp = async (personId: string, storeId: string, endedOn: string | null = null) =>
    (
      await sql<{ id: string }[]>`
      insert into employments (org_id, person_id, store_id, staff_code, started_on, ended_on, employment_status, created_by)
      values (${orgId}, ${personId}, ${storeId}, ${`SE-${Date.now()}${++n}${Math.floor(Math.random() * 1e6)}`}, '2026-01-01', ${endedOn}, ${endedOn ? 'resigned' : 'regular'}, ${adminBoth}) returning id`
    )[0]!.id;
  const actor = (personId: string): Actor => ({ personId, orgId });
  return { orgId, storeA, storeB, adminB, adminBoth, managerA, managerB, managerBoth, mkPerson, mkEmp, actor };
}

const status = async (id: string) => (await sql<{ account_status: string }[]>`select account_status from persons where id = ${id}`)[0]!.account_status;
const nameOf = async (id: string) => (await sql<{ display_name: string }[]>`select display_name from persons where id = ${id}`)[0]!.display_name;
const employmentCount = async (personId: string) => Number((await sql<{ n: string }[]>`select count(*)::text as n from employments where person_id = ${personId}`)[0]!.n);
const trail = async (orgId: string, actions: string[]) =>
  Number((await sql<{ n: string }[]>`select count(*)::text as n from audit_log where org_id = ${orgId} and action = any(${actions})`)[0]!.n);

/** A refusal's sentence: `userMessage` on an authorisation refusal, `userReason` on an employment refusal. */
async function expectSentence(attempt: Promise<unknown>, sentence: RegExp): Promise<void> {
  const err = await attempt.then(() => null, (e: unknown) => e ?? new Error('rejected with nothing'));
  expect(err, 'the call was not refused').not.toBeNull();
  const said = (err as { userMessage?: string }).userMessage ?? (err as { userReason?: string }).userReason ?? '';
  expect(said).toMatch(sentence);
}

afterAll(async () => {
  await sql.end();
  await closeDb();
});

describe('T-754 R1 account status of a person who works at two stores', () => {
  it('refuses the manager of one store, changing nothing and writing no audit row', async () => {
    const f = await fixture();
    const worker = await f.mkPerson('Worker', 'staff', []);
    const atA = await f.mkEmp(worker, f.storeA);
    await f.mkEmp(worker, f.storeB);
    await expectSentence(asOrg(f.orgId, (tx) => suspendAccount(tx, f.actor(f.managerA), { employmentId: atA, reason: 'Left without notice' })), /also works at another store/);
    expect(await status(worker)).toBe('active');
    expect(await trail(f.orgId, ['account.suspended', 'session.ended_all'])).toBe(0);
  });

  it('refuses the manager of the OTHER store too (acting through the job at their own store)', async () => {
    const f = await fixture();
    const worker = await f.mkPerson('Worker', 'staff', []);
    await f.mkEmp(worker, f.storeA);
    const atB = await f.mkEmp(worker, f.storeB);
    await expectSentence(asOrg(f.orgId, (tx) => suspendAccount(tx, f.actor(f.managerB), { employmentId: atB, reason: 'Left without notice' })), /also works at another store/);
    expect(await status(worker)).toBe('active');
  });

  it('allows someone who manages staff at both stores', async () => {
    const f = await fixture();
    const worker = await f.mkPerson('Worker', 'staff', []);
    const atA = await f.mkEmp(worker, f.storeA);
    await f.mkEmp(worker, f.storeB);
    await asOrg(f.orgId, (tx) => suspendAccount(tx, f.actor(f.managerBoth), { employmentId: atA, reason: 'Left without notice' }));
    expect(await status(worker)).toBe('suspended');
    expect(await trail(f.orgId, ['account.suspended'])).toBe(1);
  });

  it('still lets a store manager suspend a person who works only at their store (an ended job elsewhere does not count)', async () => {
    const f = await fixture();
    const worker = await f.mkPerson('Worker', 'staff', []);
    const atA = await f.mkEmp(worker, f.storeA);
    await f.mkEmp(worker, f.storeB, '2026-02-01');
    await asOrg(f.orgId, (tx) => suspendAccount(tx, f.actor(f.managerA), { employmentId: atA, reason: 'Left without notice' }));
    expect(await status(worker)).toBe('suspended');
  });
});

describe('T-754 R2 adding an existing person to another store', () => {
  const sentence = /already works at another store/;

  it("refuses the other store's manager, adding no employment", async () => {
    const f = await fixture();
    const worker = await f.mkPerson('Worker', 'staff', []);
    await f.mkEmp(worker, f.storeA);
    await expectSentence(
      asOrg(f.orgId, (tx) => createEmployment(tx, f.actor(f.managerB), { storeId: f.storeB, personId: worker, employmentStatus: 'regular', startedOn: '2026-03-01' })),
      sentence,
    );
    expect(await employmentCount(worker)).toBe(1);
    expect(await trail(f.orgId, ['employment.created'])).toBe(0);
  });

  it('allows someone who manages staff at both stores', async () => {
    const f = await fixture();
    const worker = await f.mkPerson('Worker', 'staff', []);
    await f.mkEmp(worker, f.storeA);
    await asOrg(f.orgId, (tx) => createEmployment(tx, f.actor(f.managerBoth), { storeId: f.storeB, personId: worker, employmentStatus: 'regular', startedOn: '2026-03-01' }));
    expect(await employmentCount(worker)).toBe(2);
  });

  it('allows an administrator who has the user-management permission, even without scope at the first store', async () => {
    const f = await fixture();
    const worker = await f.mkPerson('Worker', 'staff', []);
    await f.mkEmp(worker, f.storeA);
    await asOrg(f.orgId, (tx) => createEmployment(tx, f.actor(f.adminB), { storeId: f.storeB, personId: worker, employmentStatus: 'regular', startedOn: '2026-03-01' }));
    expect(await employmentCount(worker)).toBe(2);
  });

  it('still lets a store manager hire a person who works nowhere else (an ended job elsewhere does not count)', async () => {
    const f = await fixture();
    const worker = await f.mkPerson('Worker', 'staff', []);
    await f.mkEmp(worker, f.storeA, '2026-02-01');
    await asOrg(f.orgId, (tx) => createEmployment(tx, f.actor(f.managerB), { storeId: f.storeB, personId: worker, employmentStatus: 'regular', startedOn: '2026-03-01' }));
    expect(await employmentCount(worker)).toBe(2);
  });

  it('refuses adding a person whose role outranks the actor, even where the stores are fine', async () => {
    const f = await fixture();
    const boss = await f.mkPerson('Boss', 'admin', []);
    await f.mkEmp(boss, f.storeA);
    await expectSentence(
      asOrg(f.orgId, (tx) => createEmployment(tx, f.actor(f.managerBoth), { storeId: f.storeB, personId: boss, employmentStatus: 'regular', startedOn: '2026-03-01' })),
      /administrator/,
    );
    expect(await employmentCount(boss)).toBe(1);
    expect(await trail(f.orgId, ['employment.created'])).toBe(0);
  });

  it('refuses the same for a person with no job anywhere yet', async () => {
    const f = await fixture();
    const boss = await f.mkPerson('Boss', 'admin', []);
    await expectSentence(
      asOrg(f.orgId, (tx) => createEmployment(tx, f.actor(f.managerB), { storeId: f.storeB, personId: boss, employmentStatus: 'regular', startedOn: '2026-03-01' })),
      /administrator/,
    );
    expect(await employmentCount(boss)).toBe(0);
  });

  it('allows an administrator to add another administrator', async () => {
    const f = await fixture();
    const boss = await f.mkPerson('Boss', 'admin', []);
    await f.mkEmp(boss, f.storeA);
    await asOrg(f.orgId, (tx) => createEmployment(tx, f.actor(f.adminBoth), { storeId: f.storeB, personId: boss, employmentStatus: 'regular', startedOn: '2026-03-01' }));
    expect(await employmentCount(boss)).toBe(2);
  });
});

describe('T-754 R3 renaming a person', () => {
  const rename = { lastName: 'Newname', firstName: 'Fresh' };

  it('refuses an ended employment, keeping the name and writing no audit row', async () => {
    const f = await fixture();
    const worker = await f.mkPerson('Old Name', 'staff', []);
    const ended = await f.mkEmp(worker, f.storeA, '2026-02-01');
    await expectSentence(asOrg(f.orgId, (tx) => renamePerson(tx, f.actor(f.managerA), { employmentId: ended, ...rename })), /no longer works at this store/);
    expect(await nameOf(worker)).toBe('Old Name');
    expect(await trail(f.orgId, ['person.renamed'])).toBe(0);
  });

  it('refuses renaming a person who outranks the actor', async () => {
    const f = await fixture();
    const boss = await f.mkPerson('Old Boss', 'admin', []);
    const job = await f.mkEmp(boss, f.storeA);
    await expectSentence(asOrg(f.orgId, (tx) => renamePerson(tx, f.actor(f.managerA), { employmentId: job, ...rename })), /administrator/);
    expect(await nameOf(boss)).toBe('Old Boss');
    expect(await trail(f.orgId, ['person.renamed'])).toBe(0);
  });

  it('allows a store manager to rename a current member of staff', async () => {
    const f = await fixture();
    const worker = await f.mkPerson('Old Name', 'staff', []);
    const job = await f.mkEmp(worker, f.storeA);
    await asOrg(f.orgId, (tx) => renamePerson(tx, f.actor(f.managerA), { employmentId: job, ...rename }));
    expect(await nameOf(worker)).toBe('Newname, Fresh');
    expect(await trail(f.orgId, ['person.renamed'])).toBe(1);
  });

  it('allows an administrator to rename an administrator', async () => {
    const f = await fixture();
    const boss = await f.mkPerson('Old Boss', 'admin', []);
    const job = await f.mkEmp(boss, f.storeA);
    await asOrg(f.orgId, (tx) => renamePerson(tx, f.actor(f.adminBoth), { employmentId: job, ...rename }));
    expect(await nameOf(boss)).toBe('Newname, Fresh');
  });
});

describe('T-754 R4 resetting permission exceptions in a batch', () => {
  async function blockRows(f: Awaited<ReturnType<typeof fixture>>, personId: string) {
    const mk = async (capability: string, storeId: string | null) =>
      (
        await sql<{ id: string }[]>`
        insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by)
        values (${f.orgId}, ${personId}, ${capability}, ${storeId}, 'Blocked for the test', ${f.adminBoth}) returning id`
      )[0]!.id;
    return { atA: await mk('record_adjustment', f.storeA), orgWide: await mk('manage_stores', null), atB: await mk('record_adjustment', f.storeB) };
  }
  const lifted = async (id: string) => (await sql<{ lifted_at: Date | null }[]>`select lifted_at from person_capability_blocks where id = ${id}`)[0]!.lifted_at !== null;

  it('lifts a store line and an organisation-wide line together for someone who holds the organisation-wide permission', async () => {
    const f = await fixture();
    const worker = await f.mkPerson('Worker', 'staff', [f.storeA]);
    await f.mkEmp(worker, f.storeA);
    const b = await blockRows(f, worker);
    await asOrg(f.orgId, (tx) =>
      applyPermissionReset(tx, f.actor(f.adminBoth), {
        storeId: f.storeA,
        items: [
          { personId: worker, kind: 'block', id: b.atA },
          { personId: worker, kind: 'block', id: b.orgWide },
        ],
        reason: 'Back to the job defaults',
      }),
    );
    expect(await lifted(b.atA)).toBe(true);
    expect(await lifted(b.orgWide)).toBe(true);
  });

  it('refuses the whole batch, lifting nothing, when one line is not this store to reset', async () => {
    const f = await fixture();
    const worker = await f.mkPerson('Worker', 'staff', [f.storeA]);
    await f.mkEmp(worker, f.storeA);
    const b = await blockRows(f, worker);
    await expect(
      asOrg(f.orgId, (tx) =>
        applyPermissionReset(tx, f.actor(f.adminBoth), {
          storeId: f.storeA,
          items: [
            { personId: worker, kind: 'block', id: b.orgWide },
            { personId: worker, kind: 'block', id: b.atB },
          ],
          reason: 'Back to the job defaults',
        }),
      ),
    ).rejects.toThrow();
    expect(await lifted(b.orgWide)).toBe(false);
    expect(await lifted(b.atB)).toBe(false);
    expect(await trail(f.orgId, ['permissions.reset_applied'])).toBe(0);
  });

  it('refuses a manager, who holds the permission at no scope at all', async () => {
    const f = await fixture();
    const worker = await f.mkPerson('Worker', 'staff', [f.storeA]);
    await f.mkEmp(worker, f.storeA);
    const b = await blockRows(f, worker);
    await expect(
      asOrg(f.orgId, (tx) =>
        applyPermissionReset(tx, f.actor(f.managerA), { storeId: f.storeA, items: [{ personId: worker, kind: 'block', id: b.orgWide }], reason: 'Back to the job defaults' }),
      ),
    ).rejects.toThrow();
    expect(await lifted(b.orgWide)).toBe(false);
  });
});
