import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-741 S1 - the ERP lobby check-in record, on real PostgreSQL. docs/tasks/741-erp-doors-lobby-limits-reasons.md S1 "Tests".
 * MUTANT INDEX: authorize removed from either function; the unchanged check removed (a repeat audits); the row not created on first save; range or switch judging removed;
 * the audit written on a no-change save; the ERP save breaking the POS pause door.
 */
import { AuthorizationError } from '@shareat/auth';
import { RefusalError } from '@shareat/db';
import { getLobbySettings, setLobbySettings } from '../../src/lobby/settings';
import { setLobbyPaused } from '../../src/lobby/staff';
import { asOrg, closeAll, fixture, makeStaff, sql, type Fx } from './_fixtures/t525-pos';

afterAll(closeAll);

const ALL = { enabled: true, paused: false, maxLiveEntries: 25, birthdayEnabled: false, claimsEnabled: true };
const save = (f: Fx, who: Fx['admin'], o: Record<string, unknown> = {}, storeId: string = f.storeId) => asOrg(f.orgId, (tx) => setLobbySettings(tx, who, { storeId, ...ALL, ...o }));
const rowOf = async (f: Fx) => (await sql<{ enabled: boolean; paused: boolean; max_live_entries: number; birthday_enabled: boolean; claims_enabled: boolean; updated_at: Date | null }[]>`
  select enabled, paused, max_live_entries, birthday_enabled, claims_enabled, updated_at from lobby_stores where org_id = ${f.orgId} and store_id = ${f.storeId}`)[0];
const audits = async (f: Fx) => (await sql<{ n: number }[]>`select count(*)::int n from audit_log where org_id = ${f.orgId} and action = 'lobby.settings_set'`)[0]!.n;
async function sentence(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal').toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}

describe('T-741 S1 - lobby settings', () => {
  it('an admin saves all five on a store with no row: row created, exactly 1 audit; the same save again is unchanged with 0 new audits', async () => {
    const f = await fixture();
    expect(await rowOf(f)).toBeUndefined();
    expect(await asOrg(f.orgId, (tx) => getLobbySettings(tx, f.admin, { storeId: f.storeId }))).toMatchObject({ hasRow: false, enabled: false, maxLiveEntries: 60 });
    expect(await save(f, f.admin)).toEqual({ outcome: 'changed' });
    expect(await rowOf(f)).toMatchObject({ enabled: true, paused: false, max_live_entries: 25, birthday_enabled: false, claims_enabled: true });
    expect(await audits(f)).toBe(1);
    expect(await save(f, f.admin)).toEqual({ outcome: 'unchanged' });
    expect(await audits(f)).toBe(1);
    expect(await asOrg(f.orgId, (tx) => getLobbySettings(tx, f.admin, { storeId: f.storeId }))).toMatchObject({ hasRow: true, ...ALL });
  });

  it('a later change audits only the changed fields', async () => {
    const f = await fixture();
    await save(f, f.admin);
    await save(f, f.admin, { maxLiveEntries: 40 });
    const [a] = await sql<{ before: unknown; after: unknown }[]>`select before, after from audit_log where org_id = ${f.orgId} and action = 'lobby.settings_set' order by occurred_at desc, id desc limit 1`;
    expect(a!.before).toEqual({ maxLiveEntries: 25 });
    expect(a!.after).toEqual({ maxLiveEntries: 40 });
  });

  it('✗ a manager without the grant, a cashier, and a holder at ANOTHER store are refused by both functions: nothing written, 0 audits', async () => {
    const f = await fixture();
    const other = { orgId: f.orgId, personId: await makeStaff({ ...f, storeId: f.store2Id }, 'Other Store Holder', ['manage_customer_app']) };
    for (const who of [f.manager, f.counter, other]) {
      await expect(save(f, who)).rejects.toBeInstanceOf(AuthorizationError);
      await expect(asOrg(f.orgId, (tx) => getLobbySettings(tx, who, { storeId: f.storeId }))).rejects.toBeInstanceOf(AuthorizationError);
    }
    expect(await rowOf(f)).toBeUndefined();
    expect(await audits(f)).toBe(0);
  });

  it('refuses a bad most-waiting number with the exact sentence, and writes nothing', async () => {
    const f = await fixture();
    for (const bad of [0, 501, 2.5, 'abc']) {
      expect(await sentence(save(f, f.admin, { maxLiveEntries: bad }))).toBe('Most waiting parties must be a whole number from 1 to 500.');
    }
    expect(await rowOf(f)).toBeUndefined();
    expect(await audits(f)).toBe(0);
  });

  it('refuses a switch that is not on or off', async () => {
    const f = await fixture();
    expect(await sentence(save(f, f.admin, { claimsEnabled: 'yes' }))).toBe('Choose on or off.');
    expect(await audits(f)).toBe(0);
  });

  it('after an ERP save of paused=true, the POS resume still works on the same row', async () => {
    const f = await fixture();
    await save(f, f.admin, { paused: true });
    expect((await rowOf(f))!.paused).toBe(true);
    await expect(asOrg(f.orgId, (tx) => setLobbyPaused(tx, f.counter, { storeId: f.storeId, paused: false }))).resolves.toEqual({ paused: false });
    expect((await rowOf(f))!.paused).toBe(false);
  });
});
