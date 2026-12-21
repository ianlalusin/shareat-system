import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-771 Slice A - `/settings/attendance` for a store with NO policy shows a "Set up" form (not a dead end), and for a store WITH one still shows the edit form.
 * Data layer mocked, markup asserted. Tests first: the no-policy cases fail until the builder adds the create form.
 *
 * File name note: the spec named `.test.tsx`, but the `unit` project's include globs match `*.test.ts` only (a `.tsx` file is never collected), so this is `.test.ts`
 * and builds its elements with the page's own return value, no JSX.
 */
const STORE = { id: 'store-1', name: 'SharEat Lipa', code: 'LIPA' };
const TEXT_DEFAULTS = {
  requiredHoursPerShift: '9.00', halfDayHours: '5.00', shortShiftHalfDayOt: false, allowedShiftStartHours: [9, 10, 11], anchorWindowMinutes: 30, timeMode: 'open', halfDayOnMissingTap: true,
  autoClockOutHour: null, maxShiftHours: 16, defaultWorkHours: '8.00', defaultBreakHours: '1.00', nightDiffEnabled: false, nightDiffStartHour: 22, nightDiffEndHour: 6, nightDiffMultiplier: '1.10',
  overtimeMultiplier: '1.25', overtimeMode: 'multiplier', overtimeFixedHourly: null, holidayRegularMultiplier: '2.00', holidaySpecialNonWorkingMultiplier: '1.30', holidaySpecialWorkingMultiplier: '1.30',
  payrollPeriodType: 'monthly', semiMonthlyCutoffDay: 15, payoutMode: 'lag', payoutLagDays: 5, payoutDays: [10, 25], lateGraceMinutes: 0, earlyOutGraceMinutes: 0, undertimeGraceMinutes: 0,
  shortConfirmThresholdMinutes: 60, latePolicy: 'record_only', lateChargePerMinute: '0.00', lateInfractionPoints: 0, breakEnabled: false, credentialNfc: true, credentialFingerprint: true, credentialFace: false, clockMode: 'scanner',
};
const ROW = { id: 'cfg-1', orgId: 'org-1', storeId: STORE.id, effectiveFrom: '2026-01-01', supersededAt: null, ...TEXT_DEFAULTS };

const H: { live: Record<string, unknown> | undefined } = { live: undefined };

vi.mock('next/navigation', () => ({
  usePathname: () => '/settings/attendance',
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  notFound: () => { throw new Error('notFound'); },
}));
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));
vi.mock('@/lib/flash', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), withFlash: vi.fn(async (p: Promise<unknown>) => p), redirectWithFlash: vi.fn() }));
vi.mock('../../src/lib/page-access', () => ({ requirePageAccess: vi.fn(async () => ({ actor: { orgId: 'org-1', personId: 'admin-1' }, refusal: null })) }));
vi.mock('@/lib/viewing-store', () => ({ viewingStoreId: vi.fn(async () => 'store-1') }));
vi.mock('../../src/app/settings/attendance/actions', () => ({
  addLeaveTypeAction: vi.fn(), saveLeaveCapAction: vi.fn(), setLeaveTypeActiveAction: vi.fn(), updateAttendanceConfigAction: vi.fn(), createAttendanceConfigAction: vi.fn(),
}));
vi.mock('../../src/app/settings/attendance/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withOrgPrincipal: async (_o: string, fn: (tx: unknown) => unknown) => fn({}),
  listStores: vi.fn(async () => [STORE]),
  liveConfigFor: vi.fn(async () => H.live),
  leaveSettingsFor: vi.fn(async () => null),
}));
// The page asks the domain for the defaults it would seed (previewDefaultConfig); everything else in the domain stays real.
vi.mock('@shareat/domain', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  previewDefaultConfig: vi.fn(async () => ({ id: 'preview', orgId: 'org-1', storeId: STORE.id, effectiveFrom: '2026-12-21', supersededAt: null, ...TEXT_DEFAULTS })),
}));

async function render(): Promise<string> {
  const mod = await import('../../src/app/settings/attendance/page');
  const element = await mod.default({ searchParams: Promise.resolve({}) });
  return renderToStaticMarkup(element as never);
}

beforeEach(() => {
  H.live = undefined;
});

describe('T-771 A - /settings/attendance with no policy', () => {
  it('shows the Set up form with the policy fields and no "no attendance config" dead end', async () => {
    H.live = undefined;
    const html = await render();
    expect(html).not.toContain('no attendance config');
    expect(html).toContain('no attendance policy yet');
    // The submit button is the 1-2 word "Set up".
    expect(html).toMatch(/>\s*Set up\s*</);
    // The same fields the edit form carries are there to fill (Shift & capture is the first group).
    expect(html).toContain('Shift &amp; capture');
    expect(html).toContain('name="requiredHoursPerShift"');
    expect(html).toContain('name="effectiveFrom"');
    // Defaults come from previewDefaultConfig, not a copy in the page.
    expect(html).toContain('value="9.00"');
    // Effective from says "today or later".
    expect(html).toContain('Today or later.');
  });

  it('with a live policy it still renders the edit form (unchanged), not the Set up form', async () => {
    H.live = ROW;
    const html = await render();
    expect(html).not.toContain('no attendance policy yet');
    expect(html).not.toMatch(/>\s*Set up\s*</);
    expect(html).toContain('name="requiredHoursPerShift"');
    expect(html).toContain('Must be after');
  });
});
