/**
 * T-669 S2 - a store's refill TIMINGS (cooldown seconds 60, still-in-kitchen minutes 10, first-serving-pending minutes 20), STORE SCOPED (Ian, 30 Nov 2026).
 * Storage and screen only: the POS warns on them in T-670. Capability `manage_store_settings` at the store, checked FIRST. Raw SQL builds the world (the t525 fixture).
 */
import { afterAll, describe, expect, it } from 'vitest';

import { AuthorizationError } from '@shareat/auth';
import { asOrg, auditRows, closeAll, fixture, sql, stateVersionOf, type Fx } from './_fixtures/t525-pos';
import { copyRefillTimings, getRefillTimings, refillTimingsAreSet, REFILL_TIMING_DEFAULTS, setRefillTimings } from '../../src/pos/refill-timings';

afterAll(closeAll);

const NOW = new Date('2026-12-01T10:00:00Z');
const read = (f: Fx, storeId: string) => asOrg(f.orgId, (tx) => getRefillTimings(tx, f.orgId, storeId, NOW));
const save = (f: Fx, actor: Fx['admin'], storeId: string, v: [unknown, unknown, unknown]) =>
  asOrg(f.orgId, (tx) => setRefillTimings(tx, actor, { storeId, cooldownSeconds: v[0], kitchenMinutes: v[1], firstServingMinutes: v[2] }));
const copy = (f: Fx, actor: Fx['admin'], sourceStoreId: string, targetStoreId: string) => asOrg(f.orgId, (tx) => copyRefillTimings(tx, actor, { sourceStoreId, targetStoreId }));
const userMessage = async (p: Promise<unknown>) => ((await p.then(() => null, (e: unknown) => e)) as { userMessage?: string } | null)?.userMessage;
async function expectAuthRefusal(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected an authorization refusal, got success').not.toBeNull();
  expect(err, `expected AuthorizationError, got ${String((err as Error)?.message)}`).toBeInstanceOf(AuthorizationError);
}

describe('T-669 S2 refill timings', () => {
  it('defaults when unset: 60 s, 10 min, 20 min, for a store with no switch row AND one whose row was never set', async () => {
    const f = await fixture();
    expect(REFILL_TIMING_DEFAULTS).toEqual({ cooldownSeconds: 60, kitchenMinutes: 10, firstServingMinutes: 20 });
    expect(await read(f, f.store2Id)).toEqual(REFILL_TIMING_DEFAULTS); // store B has no pos_stores row
    expect(await read(f, f.storeId)).toEqual(REFILL_TIMING_DEFAULTS); // store A has a row, never set
    expect(await asOrg(f.orgId, (tx) => refillTimingsAreSet(tx, f.orgId, f.storeId))).toBe(false);
  });

  it('per-store values are isolated: saving at A leaves B on the defaults, and saving at B (which had no row) leaves A alone', async () => {
    const f = await fixture();
    await save(f, f.admin, f.storeId, [90, 15, 30]);
    expect(await read(f, f.storeId)).toEqual({ cooldownSeconds: 90, kitchenMinutes: 15, firstServingMinutes: 30 });
    expect(await read(f, f.store2Id)).toEqual(REFILL_TIMING_DEFAULTS);
    await save(f, f.admin, f.store2Id, [0, 5, 6]);
    expect(await read(f, f.store2Id)).toEqual({ cooldownSeconds: 0, kitchenMinutes: 5, firstServingMinutes: 6 }); // 0 = no pacing is allowed
    expect(await read(f, f.storeId)).toEqual({ cooldownSeconds: 90, kitchenMinutes: 15, firstServingMinutes: 30 });
    expect(await asOrg(f.orgId, (tx) => refillTimingsAreSet(tx, f.orgId, f.store2Id))).toBe(true);
  });

  it('a save is audited with before and after and bumps state_version', async () => {
    const f = await fixture();
    const v0 = await stateVersionOf(f);
    await save(f, f.admin, f.storeId, [120, 12, 25]);
    const rows = await auditRows(f, 'pos.refill_timings_set');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.store_id).toBe(f.storeId);
    expect(rows[0]!.before).toMatchObject({ cooldownSeconds: 60, kitchenMinutes: 10, firstServingMinutes: 20, set: false });
    expect(rows[0]!.after).toMatchObject({ cooldownSeconds: 120, kitchenMinutes: 12, firstServingMinutes: 25, set: true });
    expect(await stateVersionOf(f)).toBe(v0 + 1);
  });

  it('out-of-range and non-whole numbers are refused in words and nothing changes', async () => {
    const f = await fixture();
    const msg = (v: [unknown, unknown, unknown]) => userMessage(save(f, f.admin, f.storeId, v));
    expect(await msg([601, 10, 20])).toBe('The wait between refills (seconds) must be a whole number from 0 to 600.');
    expect(await msg([-1, 10, 20])).toContain('from 0 to 600');
    expect(await msg([60, 0, 20])).toBe('The minutes a refill may stay in the kitchen must be a whole number from 1 to 120.');
    expect(await msg([60, 10, 121])).toBe('The minutes the first serving may stay pending must be a whole number from 1 to 120.');
    expect(await msg([60.5, 10, 20])).toContain('whole number');
    expect(await msg(['60', 10, 20])).toContain('whole number');
    expect(await read(f, f.storeId)).toEqual(REFILL_TIMING_DEFAULTS);
    expect(await auditRows(f, 'pos.refill_timings_set')).toHaveLength(0);
  });

  it('the database CHECKs say the same bounds', async () => {
    const f = await fixture();
    await expect(sql`update pos_stores set refill_cooldown_seconds = 601 where store_id = ${f.storeId}`).rejects.toThrow(/pos_stores_refill_cooldown_check/);
    await expect(sql`update pos_stores set refill_kitchen_minutes = 0 where store_id = ${f.storeId}`).rejects.toThrow(/pos_stores_refill_kitchen_check/);
    await expect(sql`update pos_stores set refill_first_serving_minutes = 121 where store_id = ${f.storeId}`).rejects.toThrow(/pos_stores_refill_first_serving_check/);
  });

  it('copy from another store replaces the target and marks it set; a source never set copies its defaults; the source is untouched', async () => {
    const f = await fixture();
    await save(f, f.admin, f.storeId, [45, 8, 16]);
    await copy(f, f.admin, f.storeId, f.store2Id);
    expect(await read(f, f.store2Id)).toEqual({ cooldownSeconds: 45, kitchenMinutes: 8, firstServingMinutes: 16 });
    expect(await read(f, f.storeId)).toEqual({ cooldownSeconds: 45, kitchenMinutes: 8, firstServingMinutes: 16 });
    const audit = await auditRows(f, 'pos.refill_timings_set');
    expect(audit.filter((r) => r.store_id === f.store2Id)).toHaveLength(1);
    // a source never set: the target gets the defaults (and counts as set, a deliberate choice)
    const g = await fixture();
    await save(g, g.admin, g.store2Id, [200, 30, 40]);
    await copy(g, g.admin, g.storeId, g.store2Id);
    expect(await read(g, g.store2Id)).toEqual(REFILL_TIMING_DEFAULTS);
  });

  it('copy to the same store is refused in words', async () => {
    const f = await fixture();
    expect(await userMessage(copy(f, f.admin, f.storeId, f.storeId))).toBe('Pick a different store to copy from.');
  });

  it('manage_store_settings: admin and the store manager may save; a cashier, a kitchen cook and another stores manager may not, and nothing is written', async () => {
    const f = await fixture();
    await save(f, f.manager, f.storeId, [70, 11, 21]); // manager of store A: allowed
    expect(await read(f, f.storeId)).toEqual({ cooldownSeconds: 70, kitchenMinutes: 11, firstServingMinutes: 21 });
    for (const who of [f.counter, f.kitchen, f.managerOther]) {
      await expectAuthRefusal(save(f, who, f.storeId, [1, 1, 1]));
      await expectAuthRefusal(save(f, who, f.storeId, ['junk', 'junk', 'junk'])); // authorize comes before the parse
      await expectAuthRefusal(copy(f, who, f.store2Id, f.storeId));
    }
    // the manager of A cannot copy onto B (no right at B) nor read B as a source
    await expectAuthRefusal(copy(f, f.manager, f.storeId, f.store2Id));
    await expectAuthRefusal(copy(f, f.manager, f.store2Id, f.storeId));
    expect(await read(f, f.storeId)).toEqual({ cooldownSeconds: 70, kitchenMinutes: 11, firstServingMinutes: 21 });
    expect(await read(f, f.store2Id)).toEqual(REFILL_TIMING_DEFAULTS);
  });
});
