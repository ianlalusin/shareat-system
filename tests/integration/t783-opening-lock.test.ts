import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@shareat/db';
import { count, errorOf, post, primePool, readyToPost, s2fixture, sentenceOf, sql, asOrg, domain, defer, sleep, type S2Fixture } from './t390-s2-common';

/** T-783: the opening count's draft boxes, Save all = lock, Unlock, and the posting that refuses an unlocked store. */

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const save = (f: S2Fixture, over: { itemId: string; quantity: string; unitCost?: string; costChanged?: boolean; storeId?: string; locationId?: string }, who = f.admin) =>
  asOrg(f.orgId, (tx) =>
    domain.saveOpeningBox(tx, who, {
      storeId: over.storeId ?? f.storeA,
      locationId: over.locationId ?? f.kitA,
      itemId: over.itemId,
      quantity: over.quantity,
      unitCost: over.unitCost ?? '',
      costChanged: over.costChanged ?? false,
    }),
  );
const lock = (f: S2Fixture, confirmed: string[], who = f.admin, storeId = f.storeA) =>
  asOrg(f.orgId, (tx) => domain.lockOpeningCount(tx, who, { storeId, confirmed }));
const unlock = (f: S2Fixture, who = f.admin) => asOrg(f.orgId, (tx) => domain.unlockOpeningCount(tx, who, { storeId: f.storeA }));
const blanks = (f: S2Fixture) => asOrg(f.orgId, (tx) => domain.openingBlanks(tx, f.admin, { storeId: f.storeA }));

const rows = async (f: S2Fixture, itemId: string) =>
  (await sql<{ location_id: string; q: string; c: string | null; src: string | null }[]>`
    select location_id, quantity::text as q, unit_cost::text as c, cost_source as src from opening_counts
    where org_id = ${f.orgId} and store_id = ${f.storeA} and item_id = ${itemId} order by location_id`).map((r) => ({ ...r }));
const lockRows = async (f: S2Fixture) => Number((await sql`select count(*)::int as n from cutover_steps where org_id = ${f.orgId} and step_code = 'B3'`)[0]!.n);
const audit = async (f: S2Fixture, action: string) => sql<{ after: Record<string, unknown> | null }[]>`select after from audit_log where org_id = ${f.orgId} and action = ${action}`;
const say = async (p: Promise<unknown>) => sentenceOf(await errorOf(p));

describe('T-783 opening count - the two boxes of a row', () => {
  it('a cost with no quantity is refused; a typed cost is "typed"; an untouched cost keeps its source; clearing the cost clears the source', async () => {
    const f = await s2fixture('cost', 'none');
    expect(await say(save(f, { itemId: f.raw, quantity: '', unitCost: '5', costChanged: true }))).toMatch(/cost with no quantity/i);
    expect(await rows(f, f.raw)).toHaveLength(0);
    await count(f, { store: f.storeA, room: f.frzA, item: f.raw, qty: '2', cost: '7.0000', source: 'v1_last_delivery' });
    expect((await save(f, { itemId: f.raw, quantity: '3' })).unitCost, 'a new room row inherits the cost').toBe('7.0000');
    expect((await rows(f, f.raw)).map((r) => r.src)).toEqual(['v1_last_delivery', 'v1_last_delivery']);
    await save(f, { itemId: f.raw, quantity: '3', unitCost: '8', costChanged: true });
    expect((await rows(f, f.raw)).map((r) => [r.c, r.src])).toEqual([['8.0000', 'typed'], ['8.0000', 'typed']]);
    expect((await save(f, { itemId: f.raw, quantity: '3', unitCost: '', costChanged: true })).unitCost).toBeNull();
    expect((await rows(f, f.raw)).map((r) => [r.c, r.src])).toEqual([[null, null], [null, null]]);
  });

  it('a typed 0 stays 0; clearing the quantity deletes this room row only', async () => {
    const f = await s2fixture('clear', 'none');
    await save(f, { itemId: f.raw, quantity: '0' });
    await save(f, { itemId: f.raw, quantity: '4', locationId: f.frzA });
    expect((await rows(f, f.raw)).map((r) => r.q).sort()).toEqual(['0.000', '4.000']);
    await save(f, { itemId: f.raw, quantity: '' });
    expect((await rows(f, f.raw)).map((r) => [r.location_id, r.q])).toEqual([[f.frzA, '4.000']]);
  });

  it('✗ no right, another store room: refused and nothing written', async () => {
    const f = await s2fixture('rights', 'none');
    await expect(save(f, { itemId: f.raw, quantity: '1' }, f.staff)).rejects.toThrow();
    await expect(save(f, { itemId: f.raw, quantity: '' }, f.staff)).rejects.toThrow();
    await expect(lock(f, [], f.staff)).rejects.toThrow();
    await expect(unlock(f, f.staff)).rejects.toThrow();

    expect(await say(save(f, { itemId: f.raw, quantity: '1', locationId: f.barB }))).toMatch(/does not belong to this store/);
    expect(await say(save(f, { itemId: f.raw, quantity: '', locationId: f.barB }))).toMatch(/does not belong to this store/);
    expect(await rows(f, f.raw)).toHaveLength(0);
  });
});

describe('T-783 opening count - Save all locks', () => {
  it('blank in every room becomes 0 once in the default room; counted in one room and blank in another is left alone; cleared gives 0; audited', async () => {
    const f = await s2fixture('lock', 'none');
    await save(f, { itemId: f.raw, quantity: '5', locationId: f.frzA });
    await save(f, { itemId: f.sup, quantity: '9' });
    await save(f, { itemId: f.sup, quantity: '' });
    const preview = await blanks(f);
    expect(preview.counted).toBe(1);
    expect(preview.blanks.map((b) => b.key).sort()).toEqual([f.sup, f.ret, f.pinch].sort());
    const done = await lock(f, preview.blanks.map((b) => b.key));
    expect(done).toEqual({ ok: true, zeros: 3 });
    expect((await rows(f, f.sup)).map((r) => [r.location_id, r.q])).toEqual([[f.kitA, '0.000']]);
    expect((await rows(f, f.raw)).map((r) => r.location_id), 'no kitchen zero for an item counted in the freezer').toEqual([f.frzA]);
    expect(await lockRows(f)).toBe(1);
    const log = await audit(f, 'cutover.count_locked');
    expect(log).toHaveLength(1);
    expect(log[0]!.after).toMatchObject({ storeId: f.storeA, zeroCount: 3 });
  });

  it('✗ the confirmed list changed: refused with the new list, no zeros, no lock', async () => {
    const f = await s2fixture('stale', 'none');
    const before = (await blanks(f)).blanks.map((b) => b.key);
    await save(f, { itemId: f.raw, quantity: '1' });
    const out = await lock(f, before);
    expect(out.ok).toBe(false);
    expect(!out.ok && out.blanks.map((b) => b.key).sort()).toEqual([f.sup, f.ret, f.pinch].sort());
    expect(await rows(f, f.sup)).toHaveLength(0);
    expect(await lockRows(f)).toBe(0);
  });

  it('✗ locked: typing, clearing, recordOpeningCount and a second lock refuse; unlock, then typing works; unlock is audited', async () => {
    const f = await s2fixture('locked', 'none');
    await save(f, { itemId: f.raw, quantity: '1' });
    await lock(f, (await blanks(f)).blanks.map((b) => b.key));
    for (const attempt of [() => save(f, { itemId: f.raw, quantity: '2' }), () => save(f, { itemId: f.raw, quantity: '' }), () => count(f, { store: f.storeA, room: f.kitA, item: f.raw, qty: '2' }), () => lock(f, [])]) {
      expect(await say(attempt())).toMatch(/locked this count/);
    }
    expect((await rows(f, f.raw))[0]!.q).toBe('1.000');
    // Another store is not locked by this one.
    await save(f, { itemId: f.raw, quantity: '3', storeId: f.storeB, locationId: f.barB });
    await unlock(f);
    expect(await lockRows(f)).toBe(0);
    await save(f, { itemId: f.raw, quantity: '2' });
    expect((await rows(f, f.raw))[0]!.q).toBe('2.000');
    expect(await audit(f, 'cutover.count_unlocked')).toHaveLength(1);
    expect(await say(unlock(f))).toMatch(/not locked/);
  });

  it('B3 stays a query: a lock row over a missing item does not make it pass', async () => {
    const f = await s2fixture('b3', 'none');
    await lock(f, (await blanks(f)).blanks.map((b) => b.key));
    const b3 = async () => (await asOrg(f.orgId, (tx) => domain.cutoverProgress(tx, f.orgId, [f.storeA]))).steps.find((s) => s.def.code === 'B3')!;
    expect((await b3()).detail).toBeNull();
    await sql`delete from opening_counts where org_id = ${f.orgId} and item_id = ${f.raw}`;
    expect((await b3()).done).toBe(false);
    expect((await b3()).detail).toMatch(/no counted quantity/);
  });

  it('lock and type at the same moment on two connections: the typing is refused and the locked figures stand', async () => {
    const f = await s2fixture('race', 'none');
    await save(f, { itemId: f.raw, quantity: '1' });
    const confirmed = (await blanks(f)).blanks.map((b) => b.key);
    const held = defer();
    const locking = asOrg(f.orgId, async (tx) => {
      const out = await domain.lockOpeningCount(tx, f.admin, { storeId: f.storeA, confirmed });
      await held.promise;
      return out;
    });
    await sleep(500);
    let settled = false;
    const typing = errorOf(save(f, { itemId: f.sup, quantity: '7' })).finally(() => (settled = true));
    await sleep(500);
    expect(settled, 'the save waits for the lock to commit').toBe(false);
    held.resolve();
    expect((await locking).ok).toBe(true);
    expect(sentenceOf(await typing)).toMatch(/locked this count/);
    expect((await rows(f, f.sup)).map((r) => r.q)).toEqual(['0.000']);
  });

  it('the other order: a save in flight makes the lock wait, and the lock then sees the number', async () => {
    const f = await s2fixture('race2', 'none');
    const confirmed = (await blanks(f)).blanks.map((b) => b.key);
    const held = defer();
    const typing = asOrg(f.orgId, async (tx) => {
      await domain.saveOpeningBox(tx, f.admin, { storeId: f.storeA, locationId: f.kitA, itemId: f.raw, quantity: '7', unitCost: '', costChanged: false });
      await held.promise;
    });
    await sleep(500);
    const locking = lock(f, confirmed);
    await sleep(500);
    held.resolve();
    await typing;
    const out = await locking;
    expect(out.ok, 'the list the person confirmed is stale').toBe(false);
    expect((await rows(f, f.raw)).map((r) => r.q)).toEqual(['7.000']);
    expect(await lockRows(f)).toBe(0);
  });
});

describe('T-783 opening count - a draft never reaches the books', () => {
  it('posting refuses a counted store with no lock, by name; locked posts; then nothing unlocks or changes', async () => {
    await primePool(1); // the purge refuses while any organisation left in the test database has opened books
    const f = await s2fixture('post', 'real');
    await readyToPost(f);
    await sql`delete from cutover_steps where org_id = ${f.orgId} and step_code = 'B3' and store_id = ${f.storeB}`;
    expect(await say(post(f))).toContain(`not saved yet at ${f.nameB}.`);
    expect(await sql`select 1 from stock_movements where org_id = ${f.orgId}`).toHaveLength(0);
    await lock(f, (await asOrg(f.orgId, (tx) => domain.openingBlanks(tx, f.admin, { storeId: f.storeB }))).blanks.map((b) => b.key), f.admin, f.storeB);
    await post(f);
    expect(await say(unlock(f))).toMatch(/books were opened/);
    expect(await say(save(f, { itemId: f.raw, quantity: '' }))).toMatch(/books were opened/);
    expect(await say(lock(f, []))).toMatch(/books were opened/);
  });
});
