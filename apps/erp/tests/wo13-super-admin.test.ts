import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CAPABILITY_MATRIX } from '@shareat/auth';

const mocks = vi.hoisted(() => ({
  withOrgPrincipal: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
  listWithAccessPage: vi.fn(),
  anyDefaultAtStore: vi.fn(),
  attendanceFindLive: vi.fn(),
  listPendingOfStore: vi.fn(),
  listQuarantinedEvents: vi.fn(),
  listForOrg: vi.fn(),
  getPosStore: vi.fn(),
  listLinks: vi.fn(),
  healthGet: vi.fn(),
}));

vi.mock('../src/app/expenses/lib', () => ({
  withOrgPrincipal: mocks.withOrgPrincipal,
}));

vi.mock('@shareat/db', () => ({
  personsRepo: { listWithAccessPage: mocks.listWithAccessPage },
  positionDefaultsRepo: { anyDefaultAtStore: mocks.anyDefaultAtStore },
  attendanceConfigRepo: { findLive: mocks.attendanceFindLive },
  posApprovalRequestRepo: { listPendingOfStore: mocks.listPendingOfStore },
  posV2Repo: {
    getPosStore: mocks.getPosStore,
    listQuarantinedEvents: mocks.listQuarantinedEvents,
  },
  posV1Repo: { listLinks: mocks.listLinks },
  storesRepo: { listForOrg: mocks.listForOrg },
}));

vi.mock('../src/app/api/health/route', () => ({
  GET: mocks.healthGet,
}));

import { capabilitiesForRoute, navHrefAllowed } from '../src/lib/route-capability';
import { loadSuperAdminOverview } from '../src/app/admin/lib';

const ORG_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const S1 = { id: '11111111-1111-4111-8111-111111111111', code: 'LIPA', name: 'Lipa', isActive: true };
const S2 = { id: '22222222-2222-4222-8222-222222222222', code: 'MALVAR', name: 'Malvar', isActive: true };

const heldForRole = (role: 'super_admin' | 'admin' | 'manager' | 'staff') =>
  new Set(Object.entries(CAPABILITY_MATRIX).filter(([, m]) => m[role]).map(([c]) => c));

describe('T-781 WO-13 — super admin page access and data', () => {
  it('allows only super_admin on /admin (page and menu); refuses admin, manager, and staff', () => {
    expect(capabilitiesForRoute('/admin')).toEqual(['cross_org_access']);
    expect(navHrefAllowed('/admin', heldForRole('super_admin'))).toBe(true);
    expect(navHrefAllowed('/admin', heldForRole('admin'))).toBe(false);
    expect(navHrefAllowed('/admin', heldForRole('manager'))).toBe(false);
    expect(navHrefAllowed('/admin', heldForRole('staff'))).toBe(false);

    // Existing /admin/* child routes keep their own longer keys untouched.
    expect(capabilitiesForRoute('/admin/users')).toEqual(['manage_users']);
    expect(capabilitiesForRoute('/admin/stores')).toEqual(['manage_stores']);
    expect(capabilitiesForRoute('/admin/access-defaults')).toEqual(['grant_capability']);
    expect(capabilitiesForRoute('/admin/pos-tablets')).toEqual(['provision_clock_terminal']);
  });

  it('matches each reader list count and reports store modes and last day on v1', async () => {
    mocks.listForOrg.mockResolvedValue([S1, S2]);
    mocks.listWithAccessPage.mockResolvedValue({ rolelessTotal: 3, rows: [], total: 10, page: 1, pageSize: 50 });
    mocks.anyDefaultAtStore.mockImplementation(async (_tx: unknown, id: string) => id === S1.id);
    mocks.attendanceFindLive.mockImplementation(async (_tx: unknown, id: string) => (id === S2.id ? { id: 'p1' } : undefined));
    mocks.listPendingOfStore.mockImplementation(async (_tx: unknown, _org: string, id: string) => (id === S1.id ? [{ id: 'e1' }, { id: 'e2' }] : []));
    mocks.listQuarantinedEvents.mockImplementation(async (_tx: unknown, _org: string, id: string) => (id === S1.id ? [{ id: 'q1' }] : [{ id: 'q2' }, { id: 'q3' }]));
    mocks.getPosStore.mockImplementation(async (_tx: unknown, _org: string, id: string) => (id === S1.id ? { mode: 'live' } : { mode: 'test' }));
    mocks.listLinks.mockResolvedValue([{ storeId: S1.id, unlinkedAt: null, v1LastDay: '2027-01-31' }]);
    mocks.healthGet.mockResolvedValue(
      new Response(JSON.stringify({ status: 'ok', database: 'reachable', revision: { sha: 'abc1234', builtAt: '2026-12-27T00:00:00Z' } }), { status: 200 }),
    );

    const out = await loadSuperAdminOverview(ORG_ID);
    expect(out.attention).toEqual({
      peopleWithNoRole: 3,
      storesNoAccessDefaults: 1,
      storesNoAttendancePolicy: 1,
      approvalsWaiting: 2,
      salesSetAside: 3,
    });
    expect(out.system).toEqual({
      database: 'reachable',
      version: 'abc1234',
      builtAt: '2026-12-27T00:00:00Z',
    });
    expect(out.stores).toEqual([
      { storeId: S1.id, code: 'LIPA', name: 'Lipa', mode: 'live', v1LastDay: '2027-01-31' },
      { storeId: S2.id, code: 'MALVAR', name: 'Malvar', mode: 'test', v1LastDay: null },
    ]);
  });

  it('the page shows the set-aside count in its own row under approvals, linking to /pos-fixes', () => {
    const page = readFileSync(join(__dirname, '../src/app/admin/page.tsx'), 'utf8');
    const row = page.indexOf('<RowLink href="/pos-fixes">POS sales set aside for a manager</RowLink>');
    expect(row).toBeGreaterThan(page.indexOf('POS approvals waiting for a manager'));
    expect(page.indexOf('countCell(attention.salesSetAside)')).toBeGreaterThan(row);
  });

  it('returns null (not 0) when a reader fails while keeping the other counts', async () => {
    mocks.listForOrg.mockResolvedValue([S1]);
    mocks.listWithAccessPage.mockRejectedValue(new Error('db boom'));
    mocks.anyDefaultAtStore.mockResolvedValue(true);
    mocks.attendanceFindLive.mockRejectedValue(new Error('policy boom'));
    mocks.listPendingOfStore.mockResolvedValue([{ id: 'e1' }]);
    mocks.listQuarantinedEvents.mockRejectedValue(new Error('events boom'));
    mocks.getPosStore.mockResolvedValue(undefined);
    mocks.listLinks.mockResolvedValue([]);
    mocks.healthGet.mockRejectedValue(new Error('health boom'));

    const out = await loadSuperAdminOverview(ORG_ID);
    expect(out.attention.peopleWithNoRole).toBeNull();
    expect(out.attention.storesNoAccessDefaults).toBe(0);
    expect(out.attention.storesNoAttendancePolicy).toBeNull();
    expect(out.attention.approvalsWaiting).toBe(1);
    expect(out.attention.salesSetAside).toBeNull();
    expect(out.system).toBeNull();
    expect(out.stores).toEqual([{ storeId: S1.id, code: 'LIPA', name: 'Lipa', mode: 'off', v1LastDay: null }]);
  });
});
