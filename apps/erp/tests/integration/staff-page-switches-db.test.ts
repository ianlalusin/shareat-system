import { afterAll, describe, expect, it } from 'vitest';
import { AuthorizationError } from '@shareat/auth';
import { toBusinessDate } from '@shareat/core/datetime';
import { listStaffPageSwitches, readStaffPageStates, ruleValue, setStaffPageVisible } from '@shareat/domain';
import { auditCount, ruleRows, ruleWorld } from '../../../../packages/domain/tests/integration/_fixtures/t512-rules';
import { asOrg, sql } from './t435-fixture';
import { canActOnStaffRoute } from '../../src/lib/staff-page-visibility';

/**
 * Settings > Staff pages on a REAL Postgres: the two hierarchical switches (Managers, Staff) stored as two flag rules, written in one transaction, audited per changed rule,
 * refused for a manager, and read back live (not cached) by the very check the Leave actions use.
 */
afterAll(async () => {
  const { closeDb } = await import('@shareat/db');
  await closeDb();
  await sql.end({ timeout: 5 });
});

const LEAVE = '/attendance/leave';
const MANAGERS_KEY = 'pages.leave_visible_to_managers';
const STAFF_KEY = 'pages.leave_visible_to_staff';
type Who = { personId: string; orgId: string };

const set = (orgId: string, who: Who, managers: boolean, staff: boolean) => asOrg(orgId, (tx) => setStaffPageVisible(tx, who, { route: LEAVE, managers, staff }));
const states = (orgId: string) => asOrg(orgId, (tx) => readStaffPageStates(tx, orgId));
const flag = async (orgId: string, key: typeof MANAGERS_KEY | typeof STAFF_KEY) => (await asOrg(orgId, (tx) => ruleValue(tx, orgId, key, toBusinessDate()))).flag();
const audits = (orgId: string) =>
  sql<{ key: string; before: string; after: string }[]>`
    select after->>'key' as key, before->>'value' as before, after->>'value' as after
      from audit_log where org_id = ${orgId} and action = 'business_rule.changed' and after->>'key' like 'pages.%' order by occurred_at, after->>'key'`;

describe('staff page switches on a real database', () => {
  it('a manager and a staff member are refused: the setter and the list throw the capability refusal, and nothing is written [the CAPABILITY-MATRIX x case]', async () => {
    const w = await ruleWorld(sql, 'sps-refuse');
    for (const who of [w.manager, w.staff]) {
      await expect(set(w.orgId, who, false, false)).rejects.toBeInstanceOf(AuthorizationError);
      await expect(asOrg(w.orgId, (tx) => listStaffPageSwitches(tx, who))).rejects.toBeInstanceOf(AuthorizationError);
    }
    expect(await ruleRows(sql, w.orgId)).toHaveLength(0);
    expect(await auditCount(sql, w.orgId)).toBe(0);
    const [admin] = await asOrg(w.orgId, (tx) => listStaffPageSwitches(tx, w.admin));
    expect(admin).toMatchObject({ route: LEAVE, managers: true, staff: true, audience: 'everyone' });
  });

  it('the hierarchy holds after every toggle: staff is never stored ON with managers OFF, and managers OFF turns staff OFF [kills: a setter that skips the hierarchy]', async () => {
    const w = await ruleWorld(sql, 'sps-hierarchy');
    const steps: Array<[boolean, boolean, 'everyone' | 'managers' | 'admins']> = [
      [true, false, 'managers'],
      [false, true, 'admins'], // staff ON with managers OFF is contradictory: managers OFF wins
      [true, true, 'everyone'],
      [false, false, 'admins'],
      [true, true, 'everyone'],
      [false, true, 'admins'],
    ];
    for (const [managers, staff, audience] of steps) {
      await set(w.orgId, w.admin, managers, staff);
      const got = (await states(w.orgId)).get(LEAVE);
      expect(got, `${managers}/${staff}`).toEqual({ managers, staff: staff && managers });
      // The STORED flags obey it too, not only the reader: no hand-read of the raw rule may see staff ON under managers OFF.
      expect(await flag(w.orgId, MANAGERS_KEY)).toBe(managers);
      expect(await flag(w.orgId, STAFF_KEY)).toBe(staff && managers);
      const [row] = await asOrg(w.orgId, (tx) => listStaffPageSwitches(tx, w.admin));
      expect(row!.audience).toBe(audience);
    }
  });

  it('off then on on the SAME day: the second write wins when read back live, and each changed rule has one audit row with before and after', async () => {
    const w = await ruleWorld(sql, 'sps-sameday');
    expect(await set(w.orgId, w.admin, false, false)).toMatchObject({ outcome: 'changed', managers: false, staff: false });
    expect(await audits(w.orgId)).toEqual([
      { key: MANAGERS_KEY, before: '1', after: '0' },
      { key: STAFF_KEY, before: '1', after: '0' },
    ]);
    expect((await states(w.orgId)).get(LEAVE)).toEqual({ managers: false, staff: false });

    expect(await set(w.orgId, w.admin, true, true)).toMatchObject({ outcome: 'changed', managers: true, staff: true });
    expect((await states(w.orgId)).get(LEAVE)).toEqual({ managers: true, staff: true });
    expect(await audits(w.orgId)).toHaveLength(4);

    // Saving what is already in force writes nothing.
    expect(await set(w.orgId, w.admin, true, true)).toMatchObject({ outcome: 'unchanged' });
    expect(await audits(w.orgId)).toHaveLength(4);
    // Managers only changes ONE rule (staff goes OFF), so exactly one more audit row.
    await set(w.orgId, w.admin, true, false);
    expect(await audits(w.orgId)).toHaveLength(5);
  });

  it('canActOnStaffRoute reads the live switch for each role: manager sees Leave with managers ON, staff does not, an admin always does, and a toggle shows at once [kills: a cached flag; admin blocked; staff read without managers]', async () => {
    const w = await ruleWorld(sql, 'sps-actcheck');
    const can = (who: Who) => canActOnStaffRoute(who, LEAVE);
    expect([await can(w.admin), await can(w.manager), await can(w.staff)], 'default: everyone').toEqual([true, true, true]);

    await set(w.orgId, w.admin, true, false);
    expect([await can(w.admin), await can(w.manager), await can(w.staff)], 'managers and admins').toEqual([true, true, false]);

    await set(w.orgId, w.admin, false, false);
    expect([await can(w.admin), await can(w.manager), await can(w.staff)], 'admins only').toEqual([true, false, false]);

    await set(w.orgId, w.admin, true, true);
    expect([await can(w.admin), await can(w.manager), await can(w.staff)], 'back to everyone').toEqual([true, true, true]);
  });
});
