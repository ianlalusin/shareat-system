import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-667 S2 - `resolvePosTabletState`: live | dead (with why) | null, so the sign-in screen can tell the truth about a tablet.
 * A revoked row returns its LABEL and REASON only; replaced / removed / unused are told apart; a malformed or unknown token is null.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error('Refusing to run: the database name must contain "_test".');

import { APP_ROLE, closeDb, transaction, type Tx } from '@shareat/db';
import {
  AuthorizationError,
  AuthenticationError,
  BAD_ID_OR_PIN,
  STAFF_CODE_PAUSED,
  TABLET_NOT_PAIRED,
  flushSecurityEvents,
  hashPin,
  pairPosTablet,
  pinLookupHash,
  posTabletTokenHash,
  resolveActor,
  resolvePosTablet,
  resolvePosTabletState,
  signInOnPairedTablet,
  signInWithStaffCodeAndPin,
  unpairPosTablet,
} from '@shareat/auth';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;
let pinSeq = 0;
const nextPin = () => String(640100 + ++pinSeq);

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

async function fixture() {
  const code = uid('t464a');
  const orgId = (await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`)[0]!.id;
  const mkStore = async () => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('S')}, 'Lipa') returning id`)[0]!.id;
  const storeA = await mkStore();
  const storeB = await mkStore();
  const mkPerson = async (name: string, role: string | null, scopeStore?: string) => {
    const id = (await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`)[0]!.id;
    if (role) await sql`insert into person_roles (person_id, org_id, role) values (${id}, ${orgId}, ${role})`;
    if (scopeStore) await sql`insert into person_store_scope (person_id, store_id, source) values (${id}, ${scopeStore}, 'manual')`;
    return id;
  };
  const admin = await mkPerson('Admin', 'admin', storeA);
  const managerA = await mkPerson('Manager A', 'manager', storeA);
  const managerB = await mkPerson('Manager B', 'manager', storeB);
  const staffPerson = await mkPerson('Plain Staff', 'staff', storeA);
  /** A cashier employed at `storeId` under `staffCode`, with a live PIN (or none). */
  const employee = async (name: string, storeId: string, staffCode: string, opts: { pin?: boolean; ended?: boolean } = {}) => {
    const personId = await mkPerson(name, 'staff');
    await sql`insert into employments (org_id, store_id, person_id, staff_code, employment_status, started_on, ended_on)
              values (${orgId}, ${storeId}, ${personId}, ${staffCode}, ${opts.ended ? 'terminated' : 'regular'}, '2026-01-01', ${opts.ended ? '2026-02-01' : null})`;
    const pin = nextPin();
    if (opts.pin !== false) {
      await sql`insert into person_credentials (person_id, kind, store_id, secret_hash, lookup_hash)
                values (${personId}, 'pin', ${storeId}, ${await hashPin(pin)}, ${pinLookupHash(orgId, pin)})`;
    }
    return { personId, pin };
  };
  const actor = (personId: string) => ({ personId, orgId });
  const pair = (who: string, storeId: string, label = 'Lipa counter') => asOrg(orgId, (tx) => pairPosTablet(tx, actor(who), { storeId, label }));
  return { orgId, storeA, storeB, admin, managerA, managerB, staffPerson, employee, actor, pair };
}

const err = (p: Promise<unknown>) => p.then(() => null, (e: Error & { userMessage?: string }) => e);
const sessionCount = async (orgId: string) =>
  (await sql<{ n: number }[]>`select count(*)::int as n from sessions s join persons p on p.id = s.person_id where p.org_id = ${orgId}`)[0]!.n;
const attemptCount = async (storeId: string) => (await sql<{ n: number }[]>`select count(*)::int as n from sign_in_attempts where store_id = ${storeId}`)[0]!.n;

describe('resolvePosTabletState (T-667 S2)', () => {
  it('live: kind live with the identity; unknown, malformed, null and undefined tokens are null', async () => {
    const f = await fixture();
    const p = await f.pair(f.managerA, f.storeA);
    const s = await resolvePosTabletState(null, p.token);
    expect(s, 'mutant: live not recognised').toEqual({ kind: 'live', pairing: { pairingId: p.pairingId, orgId: f.orgId, storeId: f.storeA, label: 'Lipa counter', pairedAt: expect.any(Date), posEnabled: true } });
    expect(await resolvePosTabletState(null, 'A'.repeat(43))).toBeNull();
    expect(await resolvePosTabletState(null, 'not-a-token')).toBeNull();
    expect(await resolvePosTabletState(null, null)).toBeNull();
    expect(await resolvePosTabletState(null, undefined)).toBeNull();
  });

  it('dead: replaced (by a new tablet, and by this browser moving store), removed (by a manager), unused (30 days) - each says why, with label and reason only', async () => {
    const f = await fixture();
    await sql`insert into person_store_scope (person_id, store_id, source) values (${f.admin}, ${f.storeB}, 'manual')`;
    // replaced: pairing a second tablet that NAMES the first as the one it replaces revokes the first (T-676: adding another tablet no longer does)
    const first = await f.pair(f.managerA, f.storeA, 'Counter 1');
    await asOrg(f.orgId, (tx) => pairPosTablet(tx, f.actor(f.managerA), { storeId: f.storeA, label: 'Counter 2', replacePairingId: first.pairingId }));
    // replaced: the browser holding store A's cookie is re-paired to store B
    const moved = await f.pair(f.admin, f.storeA, 'Counter M');
    await asOrg(f.orgId, (tx) => pairPosTablet(tx, { personId: f.admin, orgId: f.orgId }, { storeId: f.storeB, label: 'Counter B', previousToken: moved.token }));
    // removed
    const removed = await f.pair(f.managerB, f.storeB, 'Counter R');
    await asOrg(f.orgId, (tx) => unpairPosTablet(tx, f.actor(f.managerB), { pairingId: removed.pairingId, confirmLabel: 'Counter R' }));
    // unused
    const unused = await f.pair(f.admin, f.storeA, 'Counter U');
    await sql`update pos_tablet_pairings set paired_at = now() - interval '31 days', last_used_at = now() - interval '31 days' where id = ${unused.pairingId}`;

    for (const [what, token, dead, label] of [
      ['replaced by a new tablet', first.token, 'replaced', 'Counter 1'],
      ['moved to another store', moved.token, 'replaced', 'Counter M'],
      ['removed by a manager', removed.token, 'removed', 'Counter R'],
      ['unused for 31 days', unused.token, 'unused', 'Counter U'],
    ] as const) {
      const s = await resolvePosTabletState(null, token);
      expect(s, `${what} (mutant: reasons not told apart)`).toEqual({ kind: 'dead', dead, label });
      expect(Object.keys(s!).sort(), `${what}: no org, store or pairing id for a dead row`).toEqual(['dead', 'kind', 'label']);
    }
    // the old door still treats every one of them as nothing
    expect(await resolvePosTablet(null, first.token)).toBeNull();
    expect(await resolvePosTablet(null, unused.token)).toBeNull();
    // 29 days idle is still live
    await sql`update pos_tablet_pairings set last_used_at = now() - interval '29 days' where id = ${unused.pairingId}`;
    expect((await resolvePosTabletState(null, unused.token))?.kind).toBe('live');
  });

  it('a dead cookie survives: nothing is written or deleted by looking it up, twice', async () => {
    const f = await fixture();
    const p = await f.pair(f.managerA, f.storeA);
    await sql`update pos_tablet_pairings set revoked_at = now(), revoked_by = ${f.managerA}, revoke_reason = 'un-paired by a manager' where id = ${p.pairingId}`;
    const before = await sql`select * from pos_tablet_pairings where id = ${p.pairingId}`;
    await resolvePosTabletState(null, p.token);
    expect((await resolvePosTabletState(null, p.token))?.kind).toBe('dead');
    expect(await sql`select * from pos_tablet_pairings where id = ${p.pairingId}`).toEqual(before);
  });
});
