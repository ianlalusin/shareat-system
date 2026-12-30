/**
 * DEF-1084 — a super_admin who creates or reactivates a store receives a `fan_out`
 * `person_store_scope` row for it (same org, active account only), so store-scoped
 * `authorize()` succeeds without adding any bypass to `authorize()`.
 */
import { config } from 'dotenv';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { accessRepo, closeDb, withOrgPrincipal } from '@shareat/db';
import { AuthorizationError, authorize, type Actor } from '@shareat/auth';
import { createStore, deactivateStore, reactivateStore } from '../../src/stores/service';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
const sql = postgres(url, { max: 3 });

let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

let orgA: string;
let orgB: string;
let superAdminA: Actor;
let suspendedSuperAdminA: Actor;
let adminA: Actor;
let superAdminB: Actor;

async function person(orgId: string, name: string, role: string, accountStatus = 'active'): Promise<Actor> {
  const [p] = await sql<{ id: string }[]>`
    insert into persons (org_id, display_name, account_status)
    values (${orgId}, ${name}, ${accountStatus}) returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
  return { personId: p!.id, orgId };
}

beforeEach(async () => {
  await sql`
    truncate table person_store_scope, person_grants, person_roles, person_credentials,
      stock_locations, location_types, sales_channels, stores, persons, organizations
      restart identity cascade`;
  const [a] = await sql<{ id: string }[]>`insert into organizations (name, code) values ('Org A','org-a') returning id`;
  const [b] = await sql<{ id: string }[]>`insert into organizations (name, code) values ('Org B','org-b') returning id`;
  orgA = a!.id;
  orgB = b!.id;

  superAdminA = await person(orgA, 'Super A', 'super_admin');
  suspendedSuperAdminA = await person(orgA, 'Suspended Super A', 'super_admin', 'suspended');
  adminA = await person(orgA, 'Admin A', 'admin');
  superAdminB = await person(orgB, 'Super B', 'super_admin');
});

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

describe('DEF-1084 — super_admin receives fan_out store scope on createStore and reactivateStore', () => {
  it('createStore grants fan_out scope to active same-org super_admin and admin only', async () => {
    const { storeId, scopedAdminIds } = await withOrgPrincipal(orgA, (tx) =>
      createStore(tx, superAdminA, { code: uid('ST'), name: 'New Branch' } as never),
    );

    expect(scopedAdminIds).toContain(adminA.personId);
    expect(scopedAdminIds).toContain(superAdminA.personId);
    expect(scopedAdminIds).not.toContain(suspendedSuperAdminA.personId);
    expect(scopedAdminIds).not.toContain(superAdminB.personId);

    // activeAdminPersonIds stays admin-only.
    const adminOnly = await withOrgPrincipal(orgA, (tx) => accessRepo.activeAdminPersonIds(tx, orgA));
    expect(adminOnly).toEqual([adminA.personId]);

    // Store-scoped authorize() now succeeds for superAdminA via real person_store_scope row.
    await expect(
      withOrgPrincipal(orgA, (tx) => authorize(tx, superAdminA, 'enrol_staff', { storeId })),
    ).resolves.toBeUndefined();

    // Another org's super_admin is still refused.
    await expect(
      withOrgPrincipal(orgA, (tx) => authorize(tx, superAdminB, 'enrol_staff', { storeId })),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('reactivateStore fans fan_out scope to a newly appointed active super_admin', async () => {
    const { storeId } = await withOrgPrincipal(orgA, (tx) =>
      createStore(tx, adminA, { code: uid('ST'), name: 'Inactive Branch' } as never),
    );
    await withOrgPrincipal(orgA, (tx) => deactivateStore(tx, adminA, storeId));
    const lateSuper = await person(orgA, 'Late Super A', 'super_admin');

    // Before reactivation, lateSuper has no scope row and is refused.
    await expect(
      withOrgPrincipal(orgA, (tx) => authorize(tx, lateSuper, 'enrol_staff', { storeId })),
    ).rejects.toBeInstanceOf(AuthorizationError);

    await withOrgPrincipal(orgA, (tx) => reactivateStore(tx, adminA, storeId));

    // After reactivation, lateSuper has a fan_out scope row and passes.
    await expect(
      withOrgPrincipal(orgA, (tx) => authorize(tx, lateSuper, 'enrol_staff', { storeId })),
    ).resolves.toBeUndefined();
  });
});
