import { describe, expect, it } from 'vitest';
import { CAPABILITY_AREA, CAPABILITY_LABEL, CAPABILITY_MATRIX, CAPABILITY_SCOPE, ROLE_ONLY_CAPABILITIES, SUPER_ADMIN_ONLY_CAPABILITIES } from '../src/capabilities';

/**
 * T-729 (Ian, 15 Dec 2026): `manage_vouchers` is org scope, OWNER (super admin) only, area sales. Pinned by hand, because the matrix test only proves code = document: a wrong
 * cell written into BOTH would pass it. The refusals for admin, manager and cashier against the real voucher functions are in packages/domain/tests/integration/t729-vouchers.test.ts.
 */
describe('manage_vouchers cell, pinned by hand', () => {
  it('super admin yes; admin, manager and staff no [kills: an admin or manager allowed to issue vouchers]', () => {
    expect(CAPABILITY_MATRIX.manage_vouchers).toEqual({ super_admin: true, admin: false, manager: false, staff: false });
  });
  it('org scope, area sales, and it has a label [kills: store scope (a store grant would widen it); a missing label]', () => {
    expect(CAPABILITY_SCOPE.manage_vouchers).toBe('org');
    expect(CAPABILITY_AREA.manage_vouchers).toBe('sales');
    expect(CAPABILITY_LABEL.manage_vouchers.length).toBeGreaterThan(10);
  });
  it('it is in the derived super-admin-only set, so new owners get it at creation and migration 0327 backfills the old ones [kills: a cell edit that silently drops it from the set]', () => {
    expect(SUPER_ADMIN_ONLY_CAPABILITIES).toContain('manage_vouchers');
  });
  it('it is NOT role-only (the owner holds it as an owner grant, so role-only would lock the owner out) [kills: role-only]', () => {
    expect(ROLE_ONLY_CAPABILITIES.has('manage_vouchers')).toBe(false);
  });
});
