import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-695 second fix job, ruling 2 - `assertMayGiveCapability` is store-TRUE: giving X at store S needs the actor to hold X AT S (a grant at another store does not count; a block at S means not held);
 * giving X for all stores needs it at EVERY active store; a super admin always passes. Kills: the check falls back to "held anywhere" (heldCapabilities with no store).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { transaction, APP_ROLE, type Tx } from '@shareat/db';
import { assertMayGiveCapability, AuthorizationError, CAPABILITIES, CAPABILITY_MATRIX, CAPABILITY_SCOPE, grantCapabilityAsActor, grantsConfer, type Actor, type Capability } from '@shareat/auth';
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
const CAP = CAPABILITIES.find((c) => CAPABILITY_SCOPE[c] === 'store' && grantsConfer(c) && !CAPABILITY_MATRIX[c].staff && !CAPABILITY_MATRIX[c].manager)!;

async function fixture(hint: string) {
  const code = uid(`t695f2-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`T695F2 ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const store = async (n: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(n)}, ${n}) returning id`)[0]!.id;
  const A = await store('A');
  const B = await store('B');
  const person = async (name: string, role: string, scope: string[]) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${uid(name)}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const s of scope) await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${s}, 'manual')`;
    await sql`update persons set account_status = 'active' where id = ${p!.id}`;
    return p!.id;
  };
  const superId = await person('Owner', 'super_admin', [A, B]);
  const mgrId = await person('Mgr', 'manager', [A, B]);
  const grant = (personId: string, storeId: string | null) =>
    sql`insert into person_grants (person_id, grant_name, granted_by, grant_source, store_id) values (${personId}, ${CAP}, ${superId}, 'grant', ${storeId})`;
  const block = (personId: string, storeId: string) =>
    sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by) values (${orgId}, ${personId}, ${CAP}, ${storeId}, 'Handled the cash drawer badly', ${superId})`;
  const give = (who: string, at: string | null) =>
    asOrg(orgId, (tx) => assertMayGiveCapability(tx, { personId: who, orgId } as Actor, CAP as Capability, at)).then(
      () => true,
      (e: unknown) => {
        if (e instanceof AuthorizationError) return false;
        throw e;
      },
    );
  // A job that gives CAP at the named stores, and a staff target holding it from that job ('position' rows) - raw rows, the way t336 seeds them.
  const targetWithJob = async (stores: string[]) => {
    const tgtId = await person('Tgt', 'staff', [A, B]);
    const [pos] = await sql<{ id: string }[]>`insert into positions (org_id, store_id, name, is_canonical, is_active) values (${orgId}, null, ${uid('Job')}, true, true) returning id`;
    const rows: Record<string, string> = {};
    for (const storeId of stores) {
      const [def] = await sql<{ id: string }[]>`insert into position_capability_defaults (org_id, position_id, store_id, capability, set_by) values (${orgId}, ${pos!.id}, ${storeId}, ${CAP}, ${superId}) returning id`;
      const [pg] = await sql<{ id: string }[]>`insert into person_grants (person_id, grant_name, granted_by, grant_source, source_ref, store_id) values (${tgtId}, ${CAP}, ${superId}, 'position', ${def!.id}, ${storeId}) returning id`;
      rows[storeId] = pg!.id;
    }
    return { tgtId, rows };
  };
  const holdOwnRight = (who: string, personId: string, positionGrantId: string) =>
    asOrg(orgId, (tx) => grantCapabilityAsActor(tx, { personId: who, orgId } as Actor, { personId, capability: CAP, positionGrantId }));
  return { A, B, superId, mgrId, grant, block, give, targetWithJob, holdOwnRight };
}

describe('assertMayGiveCapability is store-true (ruling 2)', () => {
  it('holds X only at A: giving X at B is refused; giving X at A is allowed', async () => {
    const f = await fixture('a');
    await f.grant(f.mgrId, f.A);
    expect(await f.give(f.mgrId, f.B)).toBe(false);
    expect(await f.give(f.mgrId, f.A)).toBe(true);
  }, 120000);

  it('holds X only at A: giving X for all stores is refused', async () => {
    const f = await fixture('b');
    await f.grant(f.mgrId, f.A);
    expect(await f.give(f.mgrId, null)).toBe(false);
  }, 120000);

  it('blocked at A (holds it org-wide otherwise): giving X for all stores is refused; at B (not blocked) it is allowed', async () => {
    const f = await fixture('c');
    await f.grant(f.mgrId, null);
    expect(await f.give(f.mgrId, null)).toBe(true);
    await f.block(f.mgrId, f.A);
    expect(await f.give(f.mgrId, null)).toBe(false);
    expect(await f.give(f.mgrId, f.A)).toBe(false);
    expect(await f.give(f.mgrId, f.B)).toBe(true);
  }, 120000);

  it('a super admin always passes, at one store and for all stores', async () => {
    const f = await fixture('d');
    expect(await f.give(f.superId, f.A)).toBe(true);
    expect(await f.give(f.superId, null)).toBe(true);
  }, 120000);

  it('holds X at every store but one - whichever one it is - giving X for all stores is refused', async () => {
    const onlyA = await fixture('e1');
    await onlyA.grant(onlyA.mgrId, onlyA.A);
    expect(await onlyA.give(onlyA.mgrId, null)).toBe(false);
    const onlyB = await fixture('e2');
    await onlyB.grant(onlyB.mgrId, onlyB.B);
    expect(await onlyB.give(onlyB.mgrId, null)).toBe(false);
  }, 120000);

  it('hold in their own right is checked at the position row\'s store: holds X at A only - pinning the job\'s grant at A is allowed, at B is refused', async () => {
    const f = await fixture('f');
    await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source) values (${f.mgrId}, 'grant_capability', ${f.superId}, 'grant')`;
    await f.grant(f.mgrId, f.A);
    const t = await f.targetWithJob([f.A, f.B]);
    await expect(f.holdOwnRight(f.mgrId, t.tgtId, t.rows[f.B]!)).rejects.toBeInstanceOf(AuthorizationError);
    const ok = await f.holdOwnRight(f.mgrId, t.tgtId, t.rows[f.A]!);
    expect(ok.wrote).toBe(true);
  }, 120000);
});
