import { describe, expect, it } from 'vitest';
import { RULE_REGISTRY, isBusinessRuleKey } from '../../src/business-rules/registry';
import { buildRuleBook } from '../../src/business-rules/book';
import {
  STAFF_PAGE_RULE_KEYS,
  STAFF_PAGE_SWITCHES,
  canSeeStaffPage,
  hiddenRoutesForRole,
  normaliseStaffPageState,
  staffPageAudience,
  staffPageSwitchForRoute,
  staffRouteVisible,
  type StaffPageState,
} from '../../src/business-rules/staff-pages';

const LEAVE_KEY = 'pages.leave_visible_to_staff' as const;
const LEAVE_MANAGERS_KEY = 'pages.leave_visible_to_managers' as const;

describe('staff page switches - registry & pure helpers', () => {
  it('registers the managers and staff Leave switches as flag rules defaulting ON (1) under namespace pages', () => {
    for (const key of [LEAVE_KEY, LEAVE_MANAGERS_KEY]) {
      expect(isBusinessRuleKey(key)).toBe(true);
      expect(RULE_REGISTRY[key]).toMatchObject({
        unit: 'flag',
        default: '1',
        min: '0',
        max: '1',
        capability: 'manage_business_rules',
        namespace: 'pages',
      });
      expect(STAFF_PAGE_RULE_KEYS).toContain(key);
    }
    expect(STAFF_PAGE_SWITCHES.find((s) => s.key === 'leave')).toMatchObject({
      ruleKey: LEAVE_KEY,
      managersRuleKey: LEAVE_MANAGERS_KEY,
      route: '/attendance/leave',
      label: 'Leave',
    });
  });

  it('staffPageSwitchForRoute matches exact route, query strings, and nested paths only', () => {
    expect(staffPageSwitchForRoute('/attendance/leave')?.key).toBe('leave');
    expect(staffPageSwitchForRoute('/attendance/leave?request=123')?.key).toBe('leave');
    expect(staffPageSwitchForRoute('/attendance/leave/export')?.key).toBe('leave');
    expect(staffPageSwitchForRoute('/attendance')).toBeNull();
    expect(staffPageSwitchForRoute('/attendance/leave-other')).toBeNull();
    expect(staffPageSwitchForRoute('/expenses')).toBeNull();
  });

  it('staffRouteVisible hides switched routes and their nested paths when listed in hiddenRoutes', () => {
    const hidden = new Set(['/attendance/leave']);
    expect(staffRouteVisible('/attendance/leave')).toBe(true);
    expect(staffRouteVisible('/attendance/leave', new Set())).toBe(true);
    expect(staffRouteVisible('/attendance/leave', hidden)).toBe(false);
    expect(staffRouteVisible('/attendance/leave?request=abc', hidden)).toBe(false);
    expect(staffRouteVisible('/attendance/leave/export', hidden)).toBe(false);
    expect(staffRouteVisible('/attendance', hidden)).toBe(true);
    expect(staffRouteVisible('/expenses', hidden)).toBe(true);
  });

  it('buildRuleBook defaults Leave to ON and respects dated OFF/ON overrides', () => {
    expect(buildRuleBook([]).valueOn(LEAVE_KEY, '2026-12-22').flag()).toBe(true);

    const book = buildRuleBook([
      {
        id: '00000000-0000-4000-8000-000000000001',
        key: LEAVE_KEY,
        value: '0.000000',
        effectiveFrom: '2026-12-22',
        createdAt: new Date('2026-12-22T01:00:00.000Z'),
      },
      {
        id: '00000000-0000-4000-8000-000000000002',
        key: LEAVE_KEY,
        value: '1.000000',
        effectiveFrom: '2026-12-25',
        createdAt: new Date('2026-12-22T02:00:00.000Z'),
      },
    ]);
    expect(book.valueOn(LEAVE_KEY, '2026-12-21').flag()).toBe(true);
    expect(book.valueOn(LEAVE_KEY, '2026-12-22').flag()).toBe(false);
    expect(book.valueOn(LEAVE_KEY, '2026-12-24').flag()).toBe(false);
    expect(book.valueOn(LEAVE_KEY, '2026-12-25').flag()).toBe(true);
  });
});

describe('staff page switches - the hierarchy (3 states x 4 roles)', () => {
  const EVERYONE: StaffPageState = { managers: true, staff: true };
  const MANAGERS: StaffPageState = { managers: true, staff: false };
  const ADMINS: StaffPageState = { managers: false, staff: false };
  // [state, super_admin, admin, manager, staff]
  const MATRIX: ReadonlyArray<readonly [string, StaffPageState, boolean, boolean, boolean, boolean]> = [
    ['everyone', EVERYONE, true, true, true, true],
    ['managers and admins', MANAGERS, true, true, true, false],
    ['admins only', ADMINS, true, true, false, false],
  ];

  it.each(MATRIX)('%s: super_admin, admin, manager, staff', (_name, state, superAdmin, admin, manager, staff) => {
    expect(canSeeStaffPage('super_admin', state)).toBe(superAdmin);
    expect(canSeeStaffPage('admin', state)).toBe(admin);
    expect(canSeeStaffPage('manager', state)).toBe(manager);
    expect(canSeeStaffPage('staff', state)).toBe(staff);
  });

  it('a person with no active role is treated as staff', () => {
    expect(canSeeStaffPage(undefined, ADMINS)).toBe(false);
    expect(canSeeStaffPage(null, MANAGERS)).toBe(false);
    expect(canSeeStaffPage(undefined, EVERYONE)).toBe(true);
  });

  it('staff never sees a page while managers is OFF, even if a hand-edited staff flag says ON [kills: staff read without the managers flag]', () => {
    expect(canSeeStaffPage('staff', { managers: false, staff: true })).toBe(false);
    expect(normaliseStaffPageState(false, true)).toEqual({ managers: false, staff: false });
    expect(normaliseStaffPageState(true, true)).toEqual({ managers: true, staff: true });
    expect(normaliseStaffPageState(true, false)).toEqual({ managers: true, staff: false });
  });

  it('staffPageAudience gives the one plain line per state', () => {
    expect(staffPageAudience(EVERYONE)).toBe('everyone');
    expect(staffPageAudience(MANAGERS)).toBe('managers');
    expect(staffPageAudience(ADMINS)).toBe('admins');
  });

  it('hiddenRoutesForRole lists exactly the routes the role may not see', () => {
    const states = new Map([['/attendance/leave', MANAGERS]]);
    expect([...hiddenRoutesForRole('staff', states)]).toEqual(['/attendance/leave']);
    expect(hiddenRoutesForRole('manager', states).size).toBe(0);
    expect(hiddenRoutesForRole('admin', new Map([['/attendance/leave', ADMINS]])).size).toBe(0);
    expect([...hiddenRoutesForRole('manager', new Map([['/attendance/leave', ADMINS]]))]).toEqual(['/attendance/leave']);
  });
});

