/**
 * T-688 audit L8 - the POS snapshot reflects a per-person block: a cashier blocked from `record_sale` at the store loses that word in `snapshot.body.staff[].posCapabilities`
 * (the tablet greys the buttons), their other words stay, and the lift restores it. Also: the block bumps the store's state_version, which is what makes a polling tablet refetch.
 * Kills: the snapshot reading the matrix/grants without `can()`'s block check; the block not bumping state_version.
 * Fixture: the T-525 POS fixture (`counter` has an open employment at store A and holds the Orders word).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { blockCapabilityAsActor, unblockCapabilityAsActor } from '@shareat/auth';
import { buildPosSnapshot } from '../../src/pos/snapshot';
import { asOrg, closeAll, fixture, RATES, sql } from './_fixtures/t525-pos';

afterAll(closeAll);

describe('T-688 - the POS snapshot follows a per-person block', () => {
  it('block removes the word from that person only; the lift restores it; state_version moves', async () => {
    const f = await fixture();
    const pairing = { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId };
    const caps = async (personId: string) => {
      const s = await asOrg(f.orgId, (tx) => buildPosSnapshot(tx, { pairing }, RATES));
      return s.body.staff.find((x) => x.personId === personId)?.posCapabilities ?? null;
    };
    const version = async () => (await sql<{ v: number }[]>`select state_version::int as v from pos_stores where store_id = ${f.storeId}`)[0]!.v;
    const kitchenBefore = await caps(f.kitchenId);
    expect(await caps(f.counterId), 'control: the counter person holds record_sale').toContain('record_sale');
    const v0 = await version();

    await asOrg(f.orgId, (tx) => blockCapabilityAsActor(tx, f.admin, { personId: f.counterId, capability: 'record_sale', storeId: f.storeId, reason: 'Till shortages this week' }));
    expect(await caps(f.counterId)).not.toContain('record_sale');
    expect(await caps(f.kitchenId), 'nobody else is touched').toEqual(kitchenBefore);
    expect(await version(), 'a polling tablet sees a new version').toBeGreaterThan(v0);

    const [row] = await sql<{ id: string }[]>`select id from person_capability_blocks where person_id = ${f.counterId} and lifted_at is null`;
    const v1 = await version();
    await asOrg(f.orgId, (tx) => unblockCapabilityAsActor(tx, f.admin, { blockId: row!.id, reason: 'Counted and cleared' }));
    expect(await caps(f.counterId)).toContain('record_sale');
    expect(await version()).toBeGreaterThan(v1);
  }, 120000);
});
