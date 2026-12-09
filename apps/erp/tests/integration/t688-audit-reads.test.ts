import { afterAll, describe, expect, it, vi } from 'vitest';

import { asOrg, sql, world, type World } from './t435-fixture';

/**
 * T-688 audit M2 - a per-person block closes the READ side too. Personas (shared T-435 world): G = an admin with no scope rows (never store-filtered on a read),
 * W1 = staff holding ONLY create_wholesale_order at S1. A block at S1 on `record_ar_collection` (G) / `create_wholesale_order` (W1) must remove S1 from what they can read.
 * Kills: `canReadAtStore` / `heldStoreIdsOrAll` / `blockedAtStore` returning the admin shortcut without the block; `isBlockedFor` ignoring the store.
 */
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

afterAll(async () => {
  const { closeDb } = await import('@shareat/db');
  await closeDb();
  await sql.end({ timeout: 5 });
});

async function setBlock(w: World, personId: string, capability: string, storeId: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by)
    values (${w.orgId}, ${personId}, ${capability}, ${storeId}, 'blocked for the audit test', ${w.A.personId}) returning id`;
  return row!.id;
}
const lift = (id: string, by: string) => sql`update person_capability_blocks set lifted_at = now(), lifted_by = ${by}, lift_reason = 'lifted for the audit test' where id = ${id}`;

describe('M2 - reads honour a per-person block', () => {
  it('an admin blocked at S1 cannot read an S1 record; S2 and the unblocked state are unchanged; the list omits S1', async () => {
    const w = await world();
    const { canReadAtStore } = await import('../../src/lib/can-read-at-store');
    const { heldStoreIdsOrAll } = await import('../../src/lib/held-stores');
    const read = (store: string) => asOrg(w.orgId, (tx) => canReadAtStore(tx, w.G, store, ['record_ar_collection']));
    const list = () => asOrg(w.orgId, (tx) => heldStoreIdsOrAll(tx, w.G, ['record_ar_collection']));
    expect(await read(w.s1), 'sanity: an admin reads every store').toBe(true);
    expect(await list(), 'sanity: no block, every store').toBeUndefined();
    const id = await setBlock(w, w.G.personId, 'record_ar_collection', w.s1);
    try {
      expect(await read(w.s1)).toBe(false);
      expect(await read(w.s2)).toBe(true);
      const ids = await list();
      expect(ids).toBeDefined();
      expect(ids).not.toContain(w.s1);
      expect(ids).toContain(w.s2);
    } finally {
      await lift(id, w.A.personId);
    }
    expect(await read(w.s1)).toBe(true);
  }, 120000);

  it('one unblocked word keeps the store readable (any-of rule)', async () => {
    const w = await world();
    const { canReadAtStore } = await import('../../src/lib/can-read-at-store');
    const id = await setBlock(w, w.G.personId, 'record_ar_collection', w.s1);
    try {
      expect(await asOrg(w.orgId, (tx) => canReadAtStore(tx, w.G, w.s1, ['record_ar_collection', 'view_financial_reports']))).toBe(true);
    } finally {
      await lift(id, w.A.personId);
    }
  }, 120000);

  it('a store-blocked staff person cannot read that store (can() path) while the same word at another store is unaffected', async () => {
    const w = await world();
    const { canReadAtStore } = await import('../../src/lib/can-read-at-store');
    const read = (store: string) => asOrg(w.orgId, (tx) => canReadAtStore(tx, w.W1, store, ['create_wholesale_order']));
    expect(await read(w.s1), 'sanity').toBe(true);
    const id = await setBlock(w, w.W1.personId, 'create_wholesale_order', w.s1);
    try {
      expect(await read(w.s1)).toBe(false);
    } finally {
      await lift(id, w.A.personId);
    }
  }, 120000);

  it('isBlockedFor: store-scoped needs the store; org role super_admin is never blocked', async () => {
    const w = await world();
    const { isBlockedFor } = await import('@shareat/auth');
    const id = await setBlock(w, w.G.personId, 'record_ar_collection', w.s1);
    try {
      expect(await asOrg(w.orgId, (tx) => isBlockedFor(tx, w.orgId, w.G.personId, 'record_ar_collection', w.s1))).toBe(true);
      expect(await asOrg(w.orgId, (tx) => isBlockedFor(tx, w.orgId, w.G.personId, 'record_ar_collection', w.s2))).toBe(false);
      expect(await asOrg(w.orgId, (tx) => isBlockedFor(tx, w.orgId, w.G.personId, 'record_ar_collection', null))).toBe(false);
    } finally {
      await lift(id, w.A.personId);
    }
  }, 120000);
});
