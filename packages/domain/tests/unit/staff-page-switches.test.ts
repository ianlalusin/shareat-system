import { describe, expect, it } from 'vitest';
import { RULE_REGISTRY, isBusinessRuleKey } from '../../src/business-rules/registry';
import { buildRuleBook } from '../../src/business-rules/book';
import {
  STAFF_PAGE_RULE_KEYS,
  STAFF_PAGE_SWITCHES,
  staffPageSwitchForRoute,
  staffRouteVisible,
} from '../../src/business-rules/staff-pages';

const LEAVE_KEY = 'pages.leave_visible_to_staff' as const;

describe('staff page switches - registry & pure helpers', () => {
  it('registers pages.leave_visible_to_staff as a flag rule defaulting ON (1) under namespace pages', () => {
    expect(isBusinessRuleKey(LEAVE_KEY)).toBe(true);
    expect(RULE_REGISTRY[LEAVE_KEY]).toMatchObject({
      unit: 'flag',
      default: '1',
      min: '0',
      max: '1',
      capability: 'manage_business_rules',
      namespace: 'pages',
    });
    expect(STAFF_PAGE_RULE_KEYS).toContain(LEAVE_KEY);
    expect(STAFF_PAGE_SWITCHES.find((s) => s.key === 'leave')).toMatchObject({
      ruleKey: LEAVE_KEY,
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
