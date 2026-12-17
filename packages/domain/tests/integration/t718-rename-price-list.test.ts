import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-718 - `renamePriceList`: renames a list, writes one `price_list.renamed` audit row (before/after) only on a real change, refuses a blank name,
 * a name another list already holds, a missing / other-org list and a person without the gate.
 * MUTANTS: duplicate check removed (taken test); audit row dropped (audit test); gate removed (gate test); org filter removed (other-org test).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} — the database name must contain "_test".`);
}

import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { closeDb, transaction, APP_ROLE, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { createPriceList, renamePriceList } from '@shareat/domain';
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

const actor = (orgId: string, personId: string): Actor => ({ personId, orgId });

async function fixture(hint: string) {
  const code = uid(`t718-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  const [store] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(hint)}, ${`Store ${hint}`}) returning id`;
  const mkPerson = async (name: string, role: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${store!.id})`;
    return p!.id;
  };
  const adminId = await mkPerson('Admin', 'admin');
  const staffId = await mkPerson('Staff', 'staff');
  return { orgId, storeId: store!.id, adminId, admin: actor(orgId, adminId), staff: actor(orgId, staffId) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const newList = (f: Fixture, name = 'List') => asOrg(f.orgId, (tx) => createPriceList(tx, f.admin, { name: uid(name) }));
const rename = (f: Fixture, priceListId: string, name: string, who = f.admin) => asOrg(f.orgId, (tx) => renamePriceList(tx, who, { priceListId, name }));
const nameOf = async (id: string) => (await sql<{ name: string }[]>`select name from price_lists where id = ${id}`)[0]!.name;

/** The sentence a person is shown: `userMessage` when the refusal carries one, else the plain message. */
async function sentence(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as { userMessage?: string }).userMessage ?? (e as Error).message;
  }
  return '(did not refuse)';
}

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

describe('renamePriceList', () => {
  it('renames the list, trimming the name, and writes one audit row with before and after', async () => {
    const f = await fixture('rename');
    const a = await newList(f);
    const before = await nameOf(a.id);
    const to = uid('Wholesale');
    await rename(f, a.id, `  ${to}  `);
    expect(await nameOf(a.id)).toBe(to);
    const rows = await sql<{ before: { name: string }; after: { name: string }; actor_person_id: string; entity_id: string }[]>`
      select before, after, actor_person_id, entity_id from audit_log where org_id = ${f.orgId} and action = 'price_list.renamed'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_person_id: f.adminId, entity_id: a.id, before: { name: before }, after: { name: to } });
  });

  it('the same name again changes nothing and writes no audit row', async () => {
    const f = await fixture('same');
    const a = await newList(f);
    await rename(f, a.id, await nameOf(a.id));
    const rows = await sql<{ n: string }[]>`select count(*)::text as n from audit_log where org_id = ${f.orgId} and action = 'price_list.renamed'`;
    expect(rows[0]!.n).toBe('0');
  });

  it('a blank name is refused with a sentence and the name stays', async () => {
    const f = await fixture('blank');
    const a = await newList(f);
    const was = await nameOf(a.id);
    expect(await sentence(rename(f, a.id, '   '))).toMatch(/needs a name/);
    expect(await nameOf(a.id)).toBe(was);
  });

  it('a name another list already holds is refused with a sentence; a retired list keeps its name claimed', async () => {
    const f = await fixture('taken');
    const a = await newList(f);
    const b = await newList(f);
    const bName = await nameOf(b.id);
    expect(await sentence(rename(f, a.id, bName))).toMatch(/already called/);
    await sql`update price_lists set retired_at = now() where id = ${b.id}`;
    expect(await sentence(rename(f, a.id, bName))).toMatch(/already called/);
    expect(await nameOf(a.id)).not.toBe(bName);
  });

  it('a missing list, another org\'s list and a person without the gate are refused', async () => {
    const f = await fixture('refusals');
    const other = await fixture('other');
    const a = await newList(f);
    const theirs = await newList(other);
    const was = await nameOf(theirs.id);
    await expect(rename(f, '00000000-0000-4000-8000-000000000000', uid('X'))).rejects.toThrow(/does not exist/);
    await expect(rename(f, theirs.id, uid('X'))).rejects.toThrow(/does not exist/);
    await expect(rename(f, a.id, uid('X'), f.staff)).rejects.toThrow();
    expect(await nameOf(theirs.id)).toBe(was);
  });
});
