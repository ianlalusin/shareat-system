/**
 * POS-FIX (Ian, 30 Nov 2026, Lipa test tablet): after /tablet-setup replaced a pairing that owned a register, the tablet stayed on
 * "needs the internet once to load the menu". This builds the snapshot for the NEW pairing, sends it through the same JSON the route
 * sends, and runs the client's `isSnapshotBody` on it - for a store with odd staff and an odd menu.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { setUpStoreTablet } from '../../../../packages/domain/src/pos/tablet-setup';
import { buildPosSnapshot, readPosState } from '../../../../packages/domain/src/pos/snapshot';
import { POS_NOT_SWITCHED_ON } from '../../../../packages/domain/src/pos/inbox';
import { isSnapshotBody, snapshotRefusal } from '../../src/app/pos/_shell/snapshot-sync';
import { asOrg, closeAll, fixture, makeStaff, RATES, sql, type Fx } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';

afterAll(closeAll);

async function replaceAndSnapshot(f: Fx) {
  const [live] = await sql<{ label: string }[]>`select label from pos_tablet_pairings where id = ${f.pairingId}`;
  const out = await asOrg(f.orgId, (tx) => setUpStoreTablet(tx, f.manager, { storeId: f.storeId, label: 'Counter 1', deviceToken: null, replacePairingId: f.pairingId, replaceConfirm: live!.label }));
  const snap = await asOrg(f.orgId, (tx) => buildPosSnapshot(tx, { pairing: { pairingId: out.pairingId, orgId: f.orgId, storeId: f.storeId } }, RATES));
  const wire = JSON.parse(JSON.stringify({ ok: true, ...snap.body })) as unknown; // what the route's json() sends
  return { out, wire };
}

describe('POS-FIX the snapshot a freshly set-up tablet receives is one the shell accepts', () => {
  it('replacing a pairing that owned the register: register moves, snapshot is valid', async () => {
    const f = await fixture();
    const { out, wire } = await replaceAndSnapshot(f);
    expect(out.terminalNo).toBe(1);
    expect(snapshotRefusal(wire), 'the shell would reject this body').toBeNull();
    expect(isSnapshotBody(wire)).toBe(true);
  });

  it('odd staff: no PIN, ended employment, two employments, a manager with every capability', async () => {
    const f = await fixture();
    const base = { orgId: f.orgId, storeId: f.storeId, adminId: f.adminId };
    const noPin = await makeStaff(base, 'No Pin Person');
    const ended = await makeStaff(base, 'Ended Person');
    await sql`update employments set ended_on = '2025-06-01', employment_status = 'resigned' where person_id = ${ended}`;
    const two = await makeStaff(base, 'Two Jobs');
    await sql`insert into employments (org_id, store_id, person_id, staff_code, employment_status, started_on, ended_on)
              values (${f.orgId}, ${f.storeId}, ${two}, 'SE-950', 'resigned', '2024-02-01', '2024-12-01')`;
    const { wire } = await replaceAndSnapshot(f);
    const staff = (wire as { staff: { personId: string }[] }).staff.map((s) => s.personId);
    expect(staff).toContain(noPin);
    expect(staff).not.toContain(ended);
    expect(snapshotRefusal(wire)).toBeNull();
    expect(isSnapshotBody(wire)).toBe(true);
  });

  it('a menu item with no price and no station, and a store in test mode', async () => {
    const f = await fixture('test');
    await sql`delete from kitchen_routes where menu_item_id = ${f.menu.pork.itemId}`;
    const { wire } = await replaceAndSnapshot(f);
    expect(snapshotRefusal(wire)).toBeNull();
  });

  // THE FIELD CAUSE (only deterministic explanation that fits Ian's report): a store whose POS switch is off (or has no row) refuses the
  // snapshot with 409 forever, while the Orders poll (state) keeps answering "0 open" - so the tablet looks alive and the menu never loads.
  it('store switched OFF: the snapshot refuses with a sentence while the state poll still answers ok', async () => {
    const f = await fixture('off');
    const err = await asOrg(f.orgId, (tx) => buildPosSnapshot(tx, { pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId } }, RATES)).then(() => null, (e: unknown) => e);
    expect((err as { userMessage?: string } | null)?.userMessage).toBe(POS_NOT_SWITCHED_ON);
    const state = await readPosState(f.counter, { storeId: f.storeId, since: -1 });
    expect(state.status, 'Orders loads fine on the same store').toBe('ok');
  });
});
