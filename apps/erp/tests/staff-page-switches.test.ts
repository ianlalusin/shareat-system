import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  orgRole: 'staff' as 'staff' | 'manager' | 'admin' | 'super_admin',
  hiddenRoutes: new Set<string>(),
  held: new Set<string>(),
  leaveActionAllowed: true,
}));

vi.mock('next/link', () => ({
  default: ({ href, children, className }: { href: string; children: unknown; className?: string }) => {
    const React = require('react') as typeof import('react');
    return React.createElement('a', { href, className }, children as never);
  },
}));
vi.mock('@/lib/session', () => ({
  requireSession: async () => ({ actor: { orgId: 'org-1', personId: 'person-1' } }),
  requireActor: async () => ({ orgId: 'org-1', personId: 'person-1' }),
}));
vi.mock('@/app/expenses/lib', () => ({
  withOrgPrincipal: async (_orgId: string, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock('@shareat/auth', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@shareat/auth')>();
  return {
    ...orig,
    heldCapabilities: async () => state.held,
  };
});
vi.mock('@/lib/can-read-at-store', () => ({
  isOrgWideRole: async () => state.orgRole === 'admin' || state.orgRole === 'super_admin',
}));
vi.mock('@/lib/request-memo', () => ({
  // Disable memoization across test cases so each assertion sees current state.
  requestMemo: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));
vi.mock('@shareat/domain', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@shareat/domain')>();
  return {
    ...orig,
    readHiddenStaffRoutes: async () => state.hiddenRoutes,
    isRouteHiddenForNonAdmins: async (_tx: unknown, _orgId: string, route: string) => state.hiddenRoutes.has(route),
    exportLeaveCsv: async () => 'date,person\n',
  };
});

import { requirePageAccess } from '../src/lib/page-access';
import { GET as exportLeaveGet } from '../src/app/attendance/leave/export/route';
import { TILES, makeCtx, visibleTiles, type StoreRef } from '../src/app/dashboard/tiles';
import { WelcomeFallback } from '../src/components/dashboard/WelcomeFallback';

const ROOT = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const STORE_A: StoreRef = { id: 'store-a', name: 'Alpha', code: 'ALP' };

function untouchableTx() {
  const used = vi.fn();
  const tx = new Proxy({}, {
    get(_t, prop) {
      used(String(prop));
      throw new Error(`unexpected db call: ${String(prop)}`);
    },
  });
  return { tx: tx as never, used };
}

beforeEach(() => {
  state.orgRole = 'staff';
  state.hiddenRoutes = new Set();
  state.held = new Set();
  state.leaveActionAllowed = true;
});

describe('staff page switches - source contracts', () => {
  it('/settings/pages uses requirePageAccess, EditableRecord, SwitchField, FlashBanner, and domain action', () => {
    const page = read('apps/erp/src/app/settings/pages/page.tsx');
    expect(page).toContain("requirePageAccess('/settings/pages')");
    expect(page).toContain('EditableRecord');
    expect(page).toContain('SwitchField');
    expect(page).toContain('FlashBanner');
    expect(page).toContain('loadStaffPageSwitches');
    expect(page).toContain('setStaffPageSwitchAction');
    expect(page).not.toMatch(/from ['"]@shareat\/db['"]/);

    const actions = read('apps/erp/src/app/settings/pages/actions.ts');
    expect(actions).toContain('setStaffPageVisible');
    expect(actions).toContain("requireActor(PAGE)");
    expect(actions).not.toMatch(/from ['"]@shareat\/db['"]/);
  });

  it('every exported Leave server action guards with canActOnStaffRoute', () => {
    const src = read('apps/erp/src/app/attendance/leave/actions.ts');
    const actionNames = [
      'requestLeaveAction',
      'recordLeaveAction',
      'approveLeaveAction',
      'rejectLeaveAction',
      'cancelLeaveAction',
      'voidLeaveAction',
      'attachLeaveDocumentAction',
    ];
    for (const name of actionNames) {
      const start = src.indexOf(`export async function ${name}(`);
      expect(start, name).toBeGreaterThan(-1);
      const next = src.indexOf('export async function ', start + 1);
      const body = src.slice(start, next === -1 ? undefined : next);
      expect(body, `${name} checks canActOnStaffRoute`).toContain('canActOnStaffRoute(actor, BACK)');
    }
  });

  it('AppShell filters sidebar links through hiddenRoutesForViewer and staffRouteVisible', () => {
    const shell = read('apps/erp/src/components/shell/AppShell.tsx');
    expect(shell).toContain('hiddenRoutesForViewer(session.actor)');
    expect(shell).toContain('staffRouteVisible(href, hiddenRoutes)');
  });
});

describe('staff page switches - runtime enforcement', () => {
  it('requirePageAccess allows Leave when ON, blocks non-admins when OFF, and allows admins when OFF', async () => {
    state.hiddenRoutes = new Set();
    expect((await requirePageAccess('/attendance/leave')).refusal).toBeNull();

    state.hiddenRoutes = new Set(['/attendance/leave']);
    state.orgRole = 'staff';
    const staffRes = await requirePageAccess('/attendance/leave');
    expect(staffRes.refusal).not.toBeNull();
    expect(renderToStaticMarkup(staffRes.refusal as never)).toContain('Page turned off');

    state.orgRole = 'manager';
    expect((await requirePageAccess('/attendance/leave')).refusal).not.toBeNull();

    state.orgRole = 'admin';
    expect((await requirePageAccess('/attendance/leave')).refusal).toBeNull();

    state.orgRole = 'super_admin';
    expect((await requirePageAccess('/attendance/leave')).refusal).toBeNull();
  });

  it('leave export route returns 403 for non-admins when Leave is turned off', async () => {
    state.hiddenRoutes = new Set(['/attendance/leave']);
    state.orgRole = 'manager';
    const req = new Request('http://localhost/attendance/leave/export?store=00000000-0000-4000-8000-000000000001&from=2026-12-01&to=2026-12-31');
    const res = await exportLeaveGet(req);
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('turned off for non-admin staff');

    state.orgRole = 'admin';
    const adminRes = await exportLeaveGet(req);
    expect(adminRes.status).toBe(200);
  });

  it('dashboard hides Leave tiles and skips Leave DB queries when Leave is in hiddenRoutes', async () => {
    const hidden = new Set(['/attendance/leave']);
    expect(visibleTiles(new Set()).map((t) => t.id)).toContain('me-leave');
    expect(visibleTiles(new Set(), TILES, hidden).map((t) => t.id)).not.toContain('me-leave');

    const { tx, used } = untouchableTx();
    const ctx = makeCtx({
      tx,
      actor: { orgId: 'org-1', personId: 'p-1' } as never,
      today: '2026-12-22',
      fin: null,
      stores: [STORE_A],
      hiddenRoutes: hidden,
      can: async () => true,
    });

    const meLeave = TILES.find((t) => t.id === 'me-leave')!;
    expect(await meLeave.load(ctx)).toBeNull();
    expect(used).not.toHaveBeenCalled();

    const mgrWaiting = TILES.find((t) => t.id === 'mgr-waiting')!;
    const mgrCtx = makeCtx({
      tx,
      actor: { orgId: 'org-1', personId: 'p-1' } as never,
      today: '2026-12-22',
      fin: null,
      stores: [STORE_A],
      hiddenRoutes: hidden,
      can: async (_tx, _a, cap) => cap === 'manage_attendance',
    });
    // With only manage_attendance, attendance row will hit the untouchable tx, NOT leaveRepo.countPendingAtStores.
    await expect(mgrWaiting.load(mgrCtx)).rejects.toThrow();

    const welcomeOn = renderToStaticMarkup(WelcomeFallback({}));
    expect(welcomeOn).toContain('href="/attendance/leave"');
    const welcomeOff = renderToStaticMarkup(WelcomeFallback({ hiddenRoutes: hidden }));
    expect(welcomeOff).not.toContain('href="/attendance/leave"');
    expect(welcomeOff).toContain('href="/expenses"');
  });
});
