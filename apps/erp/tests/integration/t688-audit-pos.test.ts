/**
 * T-688 audit M2 (real Postgres) - the POS pages close for a person blocked at the tablet's store: `storeRefused` (every /pos page asks it) and the tab list the layout shows
 * (`heldCapabilities` at the paired store). Kills: `storeRefused` without the block check (an admin or a paired tablet reached the page), `heldCapabilities` ignoring `atStoreId`.
 */
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';

config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

const HOLD: { token: string | null } = { token: null };
vi.mock('../../src/lib/session', () => ({ readPosTabletToken: vi.fn(async () => HOLD.token) }));

import { closeDb } from '@shareat/db';
import { heldCapabilities, posTabletTokenHash } from '@shareat/auth';
import { withOrgPrincipal } from '../../src/app/expenses/lib';
import { storeRefused } from '../../src/app/pos/lib';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});
const token = () => Buffer.from(Array.from({ length: 32 }, () => Math.floor(Math.random() * 256))).toString('base64url');

async function fixture() {
  const code = uid('t688p');
  const orgId = (await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`)[0]!.id;
  const store = async (name: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('st')}, ${name}) returning id`)[0]!.id;
  const a = await store('Alpha');
  const b = await store('Bravo');
  const person = async (name: string, role: string) => {
    const id = (await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`)[0]!.id;
    await sql`insert into person_roles (person_id, org_id, role) values (${id}, ${orgId}, ${role})`;
    await sql`update persons set account_status = 'active' where id = ${id}`;
    for (const s of [a, b]) await sql`insert into person_store_scope (person_id, store_id) values (${id}, ${s})`;
    return id;
  };
  const admin = await person('Admin Ann', 'admin');
  const owner = await person('Owner Olu', 'admin');
  const pair = async (storeId: string) => {
    const t = token();
    await sql`insert into pos_tablet_pairings (org_id, store_id, label, cookie_digest, paired_by) values (${orgId}, ${storeId}, 'Counter', ${posTabletTokenHash(t)}, ${owner})`;
    return t;
  };
  const block = (personId: string, capability: string, storeId: string) =>
    sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by) values (${orgId}, ${personId}, ${capability}, ${storeId}, 'blocked for the audit test', ${owner})`;
  return { orgId, a, b, admin, owner, pair, block };
}

describe('M2 - a store block closes the POS page and the tab at that store', () => {
  it('storeRefused: paired at A is refused once blocked at A; paired at B and an unrelated word are not; unpaired ?storeId=A is refused', async () => {
    const f = await fixture();
    const me = { personId: f.admin, orgId: f.orgId };
    HOLD.token = await f.pair(f.a);
    expect(await storeRefused(me, undefined, 'record_sale'), 'sanity: an admin on a paired tablet is let in').toBe(false);
    await f.block(f.admin, 'record_sale', f.a);
    expect(await storeRefused(me, undefined, 'record_sale')).toBe(true);
    expect(await storeRefused(me, undefined, 'serve_pos_ticket'), 'a different word is not blocked').toBe(false);
    HOLD.token = await f.pair(f.b);
    expect(await storeRefused(me, undefined, 'record_sale')).toBe(false);
    HOLD.token = null;
    expect(await storeRefused(me, f.a, 'record_sale')).toBe(true);
    expect(await storeRefused(me, f.b, 'record_sale')).toBe(false);
  }, 120000);

  it('heldCapabilities at the paired store drops the blocked tab; at the other store it stays', async () => {
    const f = await fixture();
    const me = { personId: f.admin, orgId: f.orgId };
    await f.block(f.admin, 'record_sale', f.a);
    const at = (s?: string) => withOrgPrincipal(f.orgId, (tx) => heldCapabilities(tx, me, s));
    expect((await at(f.a)).has('record_sale')).toBe(false);
    expect((await at(f.b)).has('record_sale')).toBe(true);
    expect((await at()).has('record_sale'), 'no store named: the page stays openable and the page itself refuses').toBe(true);
  }, 120000);
});
