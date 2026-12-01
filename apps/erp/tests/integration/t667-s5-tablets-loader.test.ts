import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { config } from 'dotenv';
import { afterAll, describe, expect, it, vi } from 'vitest';

/**
 * T-667 S5 - the Tablets page's reads, end to end against Postgres (`loadTabletsPage`). Every rule below reads the REAL database and the REAL gates:
 *   - a manager sees only their own store's tablets and people; another store's manager and a cashier get no store on the page;
 *   - the status of each person: Ready (may sell, has a PIN), No PIN yet (may sell, no PIN), Cannot use the POS (a position without record_sale);
 *   - a tablet unused for 30 days reads "unused"; one used today reads "ready"; its cash register and printer paper ride on its row;
 *   - a person capped by five wrong manager PINs reads locked, and only an administrator is offered Clear.
 * Mutants (each run red by hand, then reverted): drop the `record_sale` check; read the status from the wrong person; skip the gate on the registers read.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error('Refusing to run: the database name must contain "_test".');

vi.mock('next/navigation', () => ({
  redirect: () => {
    throw new Error('redirect');
  },
  notFound: () => {
    throw new Error('notFound');
  },
}));

import { staffStoresFor } from '../../src/app/staff/lib';
import { loadTabletsPage } from '../../src/app/settings/tablets/lib';
import { closeAll, fixture, pinOf, sql } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';

afterAll(closeAll);

type Fx = Awaited<ReturnType<typeof fixture>>;
const page = async (f: Fx, personId: string) => {
  const actor = { personId, orgId: f.orgId };
  const stores = await staffStoresFor(actor, ['pair_pos_tablet']);
  return { stores, view: await loadTabletsPage(actor, stores) };
};

describe('S5 the Tablets page reads', () => {
  it('a manager sees their own store only, with its tablet, register and people in the right states', async () => {
    const f = await fixture();
    await pinOf(f, f.counterId); // the cashier has a PIN; the kitchen person does not
    const { stores, view } = await page(f, f.managerId);
    expect(stores.map((s) => s.id)).toEqual([f.storeId]);
    expect(view.stores).toHaveLength(1);
    const v = view.stores[0]!;
    expect(v.tablets).toHaveLength(1);
    expect(v.tablets[0]).toMatchObject({ id: f.pairingId, state: 'ready' });
    expect(v.tablets[0]!.register, 'its cash register and paper ride on the row').toMatchObject({ terminalNo: 1, paperMm: 58, copies: 1 });
    const byId = new Map((v.staff ?? []).map((s) => [s.personId, s]));
    expect(byId.get(f.counterId), 'mutant: record_sale check dropped / status read from the wrong person').toMatchObject({ status: 'ready', jobs: ['Cashier'] });
    expect(byId.get(f.kitchenId), 'a position without record_sale').toMatchObject({ status: 'cannot', jobs: [] });
    expect(byId.get(f.counterId)!.employeeId, 'the number, not SE-nnn').toMatch(/^[0-9]{1,3}$/);
  });

  it('a person who may sell but has no PIN reads "no_pin", and the list puts them first', async () => {
    const f = await fixture();
    const { view } = await page(f, f.managerId);
    const rows = view.stores[0]!.staff!;
    expect(rows.filter((r) => r.status === 'no_pin').length, 'the cashier has no PIN yet in a fresh fixture').toBeGreaterThanOrEqual(1);
    expect(rows[0]!.status, 'the ones who need a PIN come first').toBe('no_pin');
  });

  it('✗ another store manager and a cashier have no store on the page; the loader refuses a store handed to it', async () => {
    const f = await fixture();
    for (const who of [f.managerOtherId, f.counterId]) {
      const stores = await staffStoresFor({ personId: who, orgId: f.orgId }, ['pair_pos_tablet']);
      expect(stores.map((s) => s.id), 'mutant: the page listed a store the viewer does not hold').not.toContain(f.storeId);
    }
    const err = await loadTabletsPage({ personId: f.managerOtherId, orgId: f.orgId }, [{ id: f.storeId, name: 'x' }]).then(() => null, (e: unknown) => e);
    expect(err, 'mutant: no gate on the registers read').not.toBeNull();
  });

  it('a tablet not used for 30 days reads "unused"; one used today reads "ready"', async () => {
    const f = await fixture();
    const read = async () => (await page(f, f.adminId)).view.stores.find((x) => x.store.id === f.storeId)!.tablets[0]!.state;
    await sql`update pos_tablet_pairings set last_used_at = now() where id = ${f.pairingId}`;
    expect(await read()).toBe('ready');
    await sql`update pos_tablet_pairings set last_used_at = now() - interval '31 days' where id = ${f.pairingId}`;
    expect(await read(), 'mutant: the 30-day rule differs from the sign-in rule').toBe('unused');
  });

  it('a removed tablet is under "earlier", never in the live list', async () => {
    const f = await fixture();
    await sql`update pos_tablet_pairings set revoked_at = now(), revoked_by = ${f.adminId}, revoke_reason = 'un-paired by a manager' where id = ${f.pairingId}`;
    const v = (await page(f, f.adminId)).view.stores.find((x) => x.store.id === f.storeId)!;
    expect(v.tablets).toHaveLength(0);
    expect(v.earlier.map((e) => e.id)).toContain(f.pairingId);
  });

  it('five wrong manager PINs lock the person; a manager sees the lock but is not offered Clear, an administrator is', async () => {
    const f = await fixture();
    await sql`insert into pin_attempt_throttle (org_id, actor_person_id, fail_count, stopped_at) values (${f.orgId}, ${f.counterId}, 5, now())`;
    const lockedFor = (v: Awaited<ReturnType<typeof page>>['view']) => v.stores.find((x) => x.store.id === f.storeId)!.staff!.find((s) => s.personId === f.counterId)!.locked.capped;
    const asManager = (await page(f, f.managerId)).view;
    const asAdmin = (await page(f, f.adminId)).view;
    expect(lockedFor(asAdmin)).toBe(true);
    expect(lockedFor(asManager), 'a manager still SEES the lock on a person at their store').toBe(true);
    expect(asManager.canClearLock, 'but is not offered Clear (it needs manage_users)').toBe(false);
    expect(asAdmin.canClearLock).toBe(true);
  });
});
