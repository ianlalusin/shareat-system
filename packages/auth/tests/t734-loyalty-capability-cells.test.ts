import { describe, expect, it } from 'vitest';
import { CAPABILITY_AREA, CAPABILITY_LABEL, CAPABILITY_MATRIX, CAPABILITY_SCOPE, ROLE_ONLY_CAPABILITIES, SUPER_ADMIN_ONLY_CAPABILITIES } from '../src/capabilities';

/**
 * T-734 (Ian, 14-16 Dec 2026): the three loyalty capabilities, org scope, area customers. Pinned by hand, because the matrix test only proves code = document: a wrong cell written
 * into BOTH would pass it. The refusals against the real functions are in packages/domain/tests/integration/t734-loyalty-s1.test.ts.
 */
describe('loyalty capability cells, pinned by hand', () => {
  it('manage_loyalty and view_loyalty_members: super admin and admin yes; manager and staff no [kills: a manager allowed to edit rewards or read phones]', () => {
    expect(CAPABILITY_MATRIX.manage_loyalty).toEqual({ super_admin: true, admin: true, manager: false, staff: false });
    expect(CAPABILITY_MATRIX.view_loyalty_members).toEqual({ super_admin: true, admin: true, manager: false, staff: false });
  });
  it('adjust_loyalty_points: super admin only [kills: an admin allowed to move points by hand]', () => {
    expect(CAPABILITY_MATRIX.adjust_loyalty_points).toEqual({ super_admin: true, admin: false, manager: false, staff: false });
    expect(SUPER_ADMIN_ONLY_CAPABILITIES).toContain('adjust_loyalty_points');
    expect(ROLE_ONLY_CAPABILITIES.has('adjust_loyalty_points')).toBe(false);
  });
  it('org scope, area customers, and a label each [kills: store scope (a store grant would widen it); a missing label]', () => {
    for (const c of ['manage_loyalty', 'view_loyalty_members', 'adjust_loyalty_points'] as const) {
      expect(CAPABILITY_SCOPE[c]).toBe('org');
      expect(CAPABILITY_AREA[c]).toBe('customers');
      expect(CAPABILITY_LABEL[c].length).toBeGreaterThan(10);
    }
  });
});
