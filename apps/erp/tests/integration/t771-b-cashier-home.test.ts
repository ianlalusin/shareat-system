import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-771 Slice B - confirm DEF-1082 ("the cashier Home is empty"). Tester only: this tests EXISTING code and records what it does.
 * Case 1 is the real path: `createStore`, then hire a cashier the way `/staff/hire` does (`createPerson` + `createEmployment`), then `heldCapabilities` + `visibleTiles`.
 * Case 2 is the path Lipa probably took: a store row inserted directly (no `createStore`: no access defaults, no policy), the same hire, the same check.
 * Each case prints what the cashier holds and which tiles show (lines starting `T771B`), so the result can be copied into the report.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { APP_ROLE, closeDb, transaction, type Tx } from '@shareat/db';
import { heldCapabilities, type Actor } from '@shareat/auth';
import { activateAccount, createEmployment, createPerson, createStore, seedCanonicalPositions } from '@shareat/domain';
import { visibleTiles } from '../../src/app/dashboard/tiles';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});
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

/** An org with the canonical positions and an admin (who may create stores and hire; createStore fans store scope to role admin). No store yet. */
async function orgWithAdmin(hint: string) {
  const code = uid(`t771b-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name, account_status) values (${orgId}, 'Org Admin', 'active') returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, 'admin')`;
  await asOrg(orgId, (tx) => seedCanonicalPositions(tx, orgId));
  return { orgId, admin: actor(orgId, p!.id), adminId: p!.id };
}

/** Hire a cashier at the store exactly as `hireAction` does: a new person (starts pending), then an employment with the Cashier position. */
async function hireCashier(orgId: string, admin: Actor, storeId: string, name: string, activate: boolean) {
  const [cashierPosition] = await sql<{ id: string }[]>`select id from positions where org_id = ${orgId} and name = 'Cashier'`;
  const employment = await asOrg(orgId, async (tx) => {
    const person = await createPerson(tx, admin, { storeId, name: { lastName: name, firstName: 'Cora' } });
    return createEmployment(tx, admin, {
      storeId,
      personId: person.id,
      employmentStatus: 'probationary',
      startedOn: '2026-12-01',
      positionIds: [cashierPosition!.id],
      primaryPositionId: cashierPosition!.id,
    });
  });
  if (activate) await asOrg(orgId, (tx) => activateAccount(tx, admin, { employmentId: employment.id }));
  const [row] = await sql<{ person_id: string; account_status: string }[]>`select e.person_id, p.account_status from employments e join persons p on p.id = e.person_id where e.id = ${employment.id}`;
  return { cashier: actor(orgId, row!.person_id), accountStatus: row!.account_status, employmentId: employment.id };
}

async function homeOf(orgId: string, who: Actor, storeId: string) {
  return asOrg(orgId, async (tx) => {
    const held = await heldCapabilities(tx, who, storeId);
    const tiles = visibleTiles(held).map((t) => (t as unknown as { id: string }).id);
    return { held: [...held].sort(), tiles };
  });
}
const REQUIRED_TILES = ['cash-sales', 'cash-till', 'cash-tables', 'cash-mine', 'cash-receive', 'floor-kitchen', 'floor-refills'];
const say = (label: string, status: string, h: { held: string[]; tiles: string[] }) => {
  console.log(`T771B ${label} account=${status} held(${h.held.length})=${h.held.join(',') || '-'}`);
  console.log(`T771B ${label} tiles(${h.tiles.length})=${h.tiles.join(',') || '-'}`);
};

describe('T-771 B - what a hired cashier sees on Home (DEF-1082)', () => {
  it('1. real path: createStore, hire a cashier, activate the account; the cashier holds the sales/till/receive/floor words and the 7 tiles show', async () => {
    const { orgId, admin } = await orgWithAdmin('c1');
    const created = await asOrg(orgId, (tx) => createStore(tx, admin, { code: uid('real'), name: 'Real Store' }));
    const { cashier, accountStatus, employmentId } = await hireCashier(orgId, admin, created.storeId, uid('Cruz'), false);
    // As hired (the way /staff/hire leaves them): record the state BEFORE the account is activated.
    const pending = await homeOf(orgId, cashier, created.storeId);
    say('case1-as-hired', accountStatus, pending);
    // Then the account is activated (the step that follows a hire) and the check is the one the spec names.
    await asOrg(orgId, (tx) => activateAccount(tx, admin, { employmentId }));
    const home = await homeOf(orgId, cashier, created.storeId);
    say('case1-activated', 'active', home);
    for (const id of REQUIRED_TILES) expect(home.tiles, `tile ${id}`).toContain(id);
  });

  it('2. the path Lipa probably took: a store row inserted directly (no createStore), hire a cashier there; records what is held and which tiles show', async () => {
    const { orgId, admin, adminId } = await orgWithAdmin('c2');
    // No createStore: no access defaults, no attendance policy, no default room. The admin is scoped to it by hand so the hire is allowed.
    const [store] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('direct')}, 'Direct Store') returning id`;
    await sql`insert into person_store_scope (person_id, store_id) values (${adminId}, ${store!.id})`;
    const { cashier, accountStatus } = await hireCashier(orgId, admin, store!.id, uid('Dela'), true);
    const home = await homeOf(orgId, cashier, store!.id);
    say('case2-direct-store', accountStatus, home);
    const missing = REQUIRED_TILES.filter((id) => !home.tiles.includes(id));
    console.log(`T771B case2-direct-store missing-required-tiles(${missing.length})=${missing.join(',') || '-'}`);
    // The result BOSS expects (DEF-1082): a store made outside createStore leaves the cashier with none of the seven tiles.
    expect(missing).toEqual(REQUIRED_TILES);
  });
});
