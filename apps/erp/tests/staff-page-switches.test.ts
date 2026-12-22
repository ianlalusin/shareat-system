import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolveAsyncTree } from './helpers/resolve-async-tree';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  role: 'staff' as 'staff' | 'manager' | 'admin' | 'super_admin',
  /** Each switched page's state, as `readStaffPageStates` returns it. */
  states: new Map<string, { managers: boolean; staff: boolean }>(),
  held: new Set<string>(),
  caches: [] as Array<Map<string, unknown>>,
  flashes: [] as Array<{ to: string; flash: Record<string, unknown> }>,
  leave: {
    requestLeave: vi.fn(async () => undefined),
    recordLeave: vi.fn(async () => undefined),
    approveLeave: vi.fn(async () => undefined),
    rejectLeave: vi.fn(async () => undefined),
    cancelLeave: vi.fn(async () => undefined),
    voidLeave: vi.fn(async () => undefined),
    attachLeaveDocument: vi.fn(async () => undefined),
  },
  leaveGrid: vi.fn(async () => [] as unknown[]),
  leaveCount: vi.fn(async () => 0),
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
vi.mock('@/lib/flash', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  redirectWithFlash: async (to: string, _nav: unknown, flash: Record<string, unknown>) => {
    state.flashes.push({ to, flash });
  },
  withFlash: async (sp: unknown) => ({}),
}));
vi.mock('@/app/expenses/lib', () => ({
  withOrgPrincipal: async (_orgId: string, fn: (tx: unknown) => unknown) => fn({}),
  listStores: async () => [],
}));
vi.mock('@shareat/auth', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@shareat/auth')>();
  return {
    ...orig,
    heldCapabilities: async () => state.held,
  };
});
vi.mock('@/lib/can-read-at-store', () => ({
  isOrgWideRole: async () => state.role === 'admin' || state.role === 'super_admin',
  roleOf: async () => state.role,
}));
vi.mock('@/lib/request-memo', () => ({
  // A REAL per-"request" cache like React.cache (cleared in beforeEach), so a helper that wrongly memoises shows up as a stale answer.
  requestMemo: <T extends (...args: never[]) => unknown>(fn: T) => {
    const cache = new Map<string, unknown>();
    state.caches.push(cache);
    return ((...args: never[]) => {
      const k = JSON.stringify(args);
      if (!cache.has(k)) cache.set(k, fn(...args));
      return cache.get(k);
    }) as T;
  },
}));
vi.mock('@/lib/store-scope', () => ({
  storePageScope: async () => ({ actor: { orgId: 'org-1', personId: 'person-1' }, stores: [{ id: 'store-a', name: 'Alpha' }], storeId: 'store-a' }),
}));
vi.mock('@/components/shell/Page', () => ({ Page: ({ children }: { children: unknown }) => children }));
vi.mock('@/components/shell/PageDescription', () => ({ PageDescription: ({ children }: { children: unknown }) => children }));
vi.mock('../src/app/attendance/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  defaultRange: async () => ({ from: '2026-12-01', to: '2026-12-15', noPolicy: false }),
  loadQueue: async () => [],
  loadRoster: async () => [],
  loadFaceReview: async () => [],
  loadLeaveGrid: () => state.leaveGrid(),
}));
vi.mock('@shareat/db', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@shareat/db')>();
  return {
    ...orig,
    leaveRepo: { ...orig.leaveRepo, countPendingAtStores: () => state.leaveCount() },
    attendanceDaysRepo: { ...orig.attendanceDaysRepo, reviewQueueCount: async () => 3 },
  };
});
vi.mock('@shareat/domain', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@shareat/domain')>();
  return {
    ...orig,
    readStaffPageStates: async () => state.states,
    exportLeaveCsv: async () => 'date,person\n',
    ...state.leave,
  };
});

import { requirePageAccess } from '../src/lib/page-access';
import { canActOnStaffRoute, canSeeStaffRoute, hiddenRoutesForViewer } from '../src/lib/staff-page-visibility';
import { GET as exportLeaveGet } from '../src/app/attendance/leave/export/route';
import * as leaveActions from '../src/app/attendance/leave/actions';
import AttendanceReviewPage from '../src/app/attendance/page';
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


type Role = 'staff' | 'manager' | 'admin' | 'super_admin';
const LEAVE = '/attendance/leave';
const EVERYONE = { managers: true, staff: true };
const MANAGERS_ONLY = { managers: true, staff: false };
const ADMINS_ONLY = { managers: false, staff: false };
const actor = { orgId: 'org-1', personId: 'person-1' } as never;
/** Sets the viewer and the page's switches as a NEW request (the per-request caches are cleared). */
const put = (role: Role, page: { managers: boolean; staff: boolean }) => {
  for (const c of state.caches) c.clear();
  state.role = role;
  state.states = new Map([[LEAVE, page]]);
};

beforeEach(() => {
  state.role = 'staff';
  state.states = new Map([[LEAVE, EVERYONE]]);
  state.held = new Set();
  state.flashes.length = 0;
  for (const c of state.caches) c.clear();
  for (const fn of Object.values(state.leave)) fn.mockClear();
  state.leaveGrid.mockClear();
  state.leaveCount.mockClear();
});

describe('staff page switches - source contracts', () => {
  it('/settings/pages uses requirePageAccess, EditableRecord, the SwitchField pair, FlashBanner, and the domain action', () => {
    const page = read('apps/erp/src/app/settings/pages/page.tsx');
    expect(page).toContain("requirePageAccess('/settings/pages')");
    expect(page).toContain('EditableRecord');
    expect(page).toContain('StaffPageSwitchPair');
    expect(page).toContain('FlashBanner');
    expect(page).toContain('loadStaffPageSwitches');
    expect(page).toContain('setStaffPageSwitchAction');
    expect(page).not.toMatch(/from ['"]@shareat\/db['"]/);

    const pair = read('apps/erp/src/app/settings/pages/StaffPageSwitchPair.tsx');
    expect(pair).toContain('SwitchField');
    expect(pair).toContain('name="managers"');
    expect(pair).toContain('name="staff"');

    const actions = read('apps/erp/src/app/settings/pages/actions.ts');
    expect(actions).toContain('setStaffPageVisible');
    expect(actions).toContain("requireActor(PAGE)");
    expect(actions).not.toMatch(/from ['"]@shareat\/db['"]/);
  });

  it('AppShell filters sidebar links through hiddenRoutesForViewer and staffRouteVisible', () => {
    const shell = read('apps/erp/src/components/shell/AppShell.tsx');
    expect(shell).toContain('hiddenRoutesForViewer(session.actor)');
    expect(shell).toContain('staffRouteVisible(href, hiddenRoutes)');
  });

  it('the leave upload purpose and the daily review link follow the same switch', () => {
    expect(read('apps/erp/src/app/files/upload/route.ts')).toContain("purpose === 'leave_document' && !(await canActOnStaffRoute(actor, '/attendance/leave'))");
    expect(read('apps/erp/src/app/daily-review/page.tsx')).toContain('staffRouteVisible(h.recordHref, hiddenRoutes)');
  });
});

describe('staff page switches - the helper through the real guards (3 states x 4 roles)', () => {
  // [role, everyone, managers and admins, admins only]
  const MATRIX: ReadonlyArray<readonly [Role, boolean, boolean, boolean]> = [
    ['super_admin', true, true, true],
    ['admin', true, true, true],
    ['manager', true, true, false],
    ['staff', true, false, false],
  ];
  const STATES = [EVERYONE, MANAGERS_ONLY, ADMINS_ONLY];

  for (const [role, ...sees] of MATRIX) {
    STATES.forEach((page, k) => {
      it(`${role} with ${['everyone', 'managers and admins', 'admins only'][k]}: ${sees[k] ? 'sees' : 'is refused'} Leave on the page, the guard, the nav set and the action check`, async () => {
        put(role, page);
        const refusal = (await requirePageAccess(LEAVE)).refusal;
        expect(refusal === null, 'requirePageAccess').toBe(sees[k]);
        if (!sees[k]) expect(renderToStaticMarkup(refusal as never)).toContain('Page turned off');
        expect(await canSeeStaffRoute(actor, LEAVE), 'canSeeStaffRoute').toBe(sees[k]);
        expect((await hiddenRoutesForViewer(actor)).has(LEAVE) === false, 'hiddenRoutesForViewer').toBe(sees[k]);
        expect(await canActOnStaffRoute(actor, LEAVE), 'canActOnStaffRoute').toBe(sees[k]);
      });
    });
  }

  it('a manager sees Leave while managers is ON; staff, with only managers ON, does not', async () => {
    put('manager', MANAGERS_ONLY);
    expect((await requirePageAccess(LEAVE)).refusal).toBeNull();
    put('staff', MANAGERS_ONLY);
    expect((await requirePageAccess(LEAVE)).refusal).not.toBeNull();
  });

  it('staff stays out while managers is OFF even when a hand edit left the staff flag ON [kills: staff decided by the staff flag alone]', async () => {
    put('staff', { managers: false, staff: true });
    expect(await canSeeStaffRoute(actor, LEAVE)).toBe(false);
    expect(await canActOnStaffRoute(actor, LEAVE)).toBe(false);
    expect((await hiddenRoutesForViewer(actor)).has(LEAVE)).toBe(true);
  });

  it('only the admin note is shown to an admin, and it names who the page is limited to', async () => {
    const { limitedAudienceForAdmin } = await import('../src/lib/staff-page-visibility');
    put('admin', ADMINS_ONLY);
    expect(await limitedAudienceForAdmin(actor, LEAVE)).toBe('admins');
    put('admin', MANAGERS_ONLY);
    expect(await limitedAudienceForAdmin(actor, LEAVE)).toBe('managers');
    put('admin', EVERYONE);
    expect(await limitedAudienceForAdmin(actor, LEAVE)).toBeNull();
    put('manager', MANAGERS_ONLY);
    expect(await limitedAudienceForAdmin(actor, LEAVE)).toBeNull();
  });

  it('canActOnStaffRoute is NOT cached: a switch toggled mid-request is seen at once, while the memoised page check still holds the old answer [kills: a memoised flag in the action check]', async () => {
    put('staff', EVERYONE);
    expect(await canSeeStaffRoute(actor, LEAVE)).toBe(true);
    expect(await canActOnStaffRoute(actor, LEAVE)).toBe(true);
    state.states = new Map([[LEAVE, ADMINS_ONLY]]); // the admin turns it off
    expect(await canActOnStaffRoute(actor, LEAVE)).toBe(false);
    expect(await canSeeStaffRoute(actor, LEAVE), 'the per-request page read is the cached one').toBe(true);
  });
});

describe('staff page switches - Leave server actions refuse before the domain is touched', () => {
  const SENTENCE = 'Leave is currently turned off for your role.';
  const form = (fields: Record<string, string> = {}) => {
    const fd = new FormData();
    const all = { employmentId: 'e-1', leaveType: 'sil', from: '2026-12-24', to: '2026-12-24', requestId: 'r-1', reason: 'because', certificateFileId: 'f-1', ...fields };
    for (const [k, v] of Object.entries(all)) fd.set(k, v);
    return fd;
  };
  const ACTIONS = [
    ['requestLeaveAction', 'requestLeave'],
    ['recordLeaveAction', 'recordLeave'],
    ['approveLeaveAction', 'approveLeave'],
    ['rejectLeaveAction', 'rejectLeave'],
    ['cancelLeaveAction', 'cancelLeave'],
    ['voidLeaveAction', 'voidLeave'],
    ['attachLeaveDocumentAction', 'attachLeaveDocument'],
  ] as const;

  it('the table names all seven exported Leave actions [kills: an action added without a row here]', () => {
    const exported = Object.keys(leaveActions).filter((k) => k.endsWith('Action')).sort();
    expect(exported).toEqual(ACTIONS.map(([a]) => a).sort());
  });

  for (const [action, call] of ACTIONS) {
    it(`${action}: a manager with Leave off gets the sentence and ${call} is never called`, async () => {
      put('manager', ADMINS_ONLY);
      await leaveActions[action](form());
      expect(state.leave[call]).not.toHaveBeenCalled();
      // approve/reject/void also hand back what was typed (T-767), so the window reopens with it.
      expect(state.flashes).toHaveLength(1);
      expect(state.flashes[0]).toMatchObject({ to: LEAVE, flash: { error: SENTENCE } });
    });
    it(`${action}: staff with only managers ON is refused too, a manager is let through to the domain`, async () => {
      put('staff', MANAGERS_ONLY);
      await leaveActions[action](form());
      expect(state.leave[call]).not.toHaveBeenCalled();
      expect(state.flashes[0]?.flash).toMatchObject({ error: SENTENCE });
      state.flashes.length = 0;
      put('manager', MANAGERS_ONLY);
      await leaveActions[action](form());
      expect(state.leave[call]).toHaveBeenCalledTimes(1);
      expect(state.flashes[0]?.flash).not.toHaveProperty('error');
    });
  }

  it('an admin is not blocked when Leave is off for everyone else', async () => {
    put('admin', ADMINS_ONLY);
    await leaveActions.approveLeaveAction(form());
    expect(state.leave.approveLeave).toHaveBeenCalledTimes(1);
    expect(state.flashes[0]?.flash).not.toHaveProperty('error');
  });
});

describe('staff page switches - export route and attendance review', () => {
  const req = () => new Request('http://localhost/attendance/leave/export?store=00000000-0000-4000-8000-000000000001&from=2026-12-01&to=2026-12-31');

  it('the leave export is 403 for a manager and for staff when Leave is off for them, and 200 for an admin and for a manager while managers is ON', async () => {
    put('manager', ADMINS_ONLY);
    const res = await exportLeaveGet(req());
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('turned off for your role');
    put('staff', MANAGERS_ONLY);
    expect((await exportLeaveGet(req())).status).toBe(403);
    put('admin', ADMINS_ONLY);
    expect((await exportLeaveGet(req())).status).toBe(200);
    put('manager', MANAGERS_ONLY);
    expect((await exportLeaveGet(req())).status).toBe(200);
  });

  const LEAVE_ROW = { requestId: 'r-1', personId: 'p-2', personName: 'Lena Leaveperson', employmentId: 'e-2', date: '2026-12-10', leaveType: 'sick', kind: 'leave', paid: true, status: 'approved', clash: false, hasProof: false, origin: 'x' };
  const attendanceHtml = async () => {
    const out = await AttendanceReviewPage({ searchParams: Promise.resolve({}) });
    return renderToStaticMarkup((await resolveAsyncTree(out as never)) as never);
  };

  it('/attendance with Leave off for a manager loads no leave and draws no leave section, rows, count or link; an admin still gets them', async () => {
    state.leaveGrid.mockResolvedValue([LEAVE_ROW]);
    put('manager', ADMINS_ONLY);
    const off = await attendanceHtml();
    expect(state.leaveGrid).not.toHaveBeenCalled();
    expect(off).not.toContain('Leave in the period');
    expect(off).not.toContain('Lena Leaveperson');
    expect(off).not.toContain('/attendance/leave');

    put('admin', ADMINS_ONLY);
    const admin = await attendanceHtml();
    expect(state.leaveGrid).toHaveBeenCalledTimes(1);
    expect(admin).toContain('Leave in the period');
    expect(admin).toContain('Lena Leaveperson');

    put('manager', EVERYONE);
    expect(await attendanceHtml()).toContain('Lena Leaveperson');
  });
});

describe('staff page switches - dashboard', () => {
  it('Leave tiles and the welcome link are hidden for the role, and the manager Waiting tile drops the Leave row but keeps the others [kills: dropping the `continue` in tiles.tsx]', async () => {
    const hidden = new Set([LEAVE]);
    expect(visibleTiles(new Set()).map((t) => t.id)).toContain('me-leave');
    expect(visibleTiles(new Set(), TILES, hidden).map((t) => t.id)).not.toContain('me-leave');

    const { tx, used } = untouchableTx();
    const ctx = (h: ReadonlySet<string>, can: (c: string) => boolean) =>
      makeCtx({ tx, actor: { orgId: 'org-1', personId: 'p-1' } as never, today: '2026-12-22', fin: null, stores: [STORE_A], hiddenRoutes: h, can: async (_tx, _a, cap) => can(cap) });
    const meLeave = TILES.find((t) => t.id === 'me-leave')!;
    expect(await meLeave.load(ctx(hidden, () => true))).toBeNull();
    expect(used).not.toHaveBeenCalled();

    const mgrWaiting = TILES.find((t) => t.id === 'mgr-waiting')!;
    const attendanceOnly = (c: string) => c === 'manage_attendance';
    const off = (await mgrWaiting.load(ctx(hidden, attendanceOnly))) as unknown as { rows: Array<{ label: string; count: number }> };
    expect(off.rows.map((r) => r.label)).toEqual(['Attendance days to review']);
    expect(state.leaveCount).not.toHaveBeenCalled();
    const on = (await mgrWaiting.load(ctx(new Set(), attendanceOnly))) as unknown as { rows: Array<{ label: string }> };
    expect(on.rows.map((r) => r.label)).toEqual(['Leave to decide', 'Attendance days to review']);
    expect(state.leaveCount).toHaveBeenCalledTimes(1);

    expect(renderToStaticMarkup(WelcomeFallback({}))).toContain(`href="${LEAVE}"`);
    const welcomeOff = renderToStaticMarkup(WelcomeFallback({ hiddenRoutes: hidden }));
    expect(welcomeOff).not.toContain(`href="${LEAVE}"`);
    expect(welcomeOff).toContain('href="/expenses"');
  });

  it('an admin is never blocked on the sidebar or the dashboard when Leave is off for everyone else', async () => {
    put('admin', ADMINS_ONLY);
    const hiddenForAdmin = await hiddenRoutesForViewer(actor);
    expect(hiddenForAdmin.size).toBe(0);
    expect(visibleTiles(new Set(), TILES, hiddenForAdmin).map((t) => t.id)).toContain('me-leave');
    put('manager', ADMINS_ONLY);
    expect((await hiddenRoutesForViewer(actor)).has(LEAVE)).toBe(true);
  });
});
