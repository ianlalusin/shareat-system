import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

/**
 * T-743 (Ian, 18 Dec 2026): overtime is paid ONLY when a manager files it by hand with a written reason.
 * The day page's overtime form: a required Reason box, the clock's pending minutes shown as a hint (never a proposal),
 * and the minutes box NOT pre-filled with them. Data seams mocked, markup asserted.
 */
const DAY = {
  id: 'day-1', employmentId: 'emp-1', shiftDay: '2026-12-17', storeId: 'store-1', personId: 'p-1', personName: 'Maria Santos',
  status: 'computed', computedMinutes: 480, pendingOtMinutes: 95, approvedOtMinutes: null as number | null, isHalfDay: false,
  hasStartAnchor: false, hasEarlyOut: false, hasHalfDayOverride: false, hasWorkedAs: false, workedAs: 'regular',
  timeMode: 'fixed', requiredMinutes: 480, shortConfirmThresholdMinutes: null, anchorMinute: null, endMinute: null,
  frozenAt: null, anomalies: [], narrative: [], reasons: [], explain: [],
};
const H = { overtimeReason: null as string | null, approved: null as number | null };

vi.mock('next/navigation', () => ({ redirect: vi.fn(), notFound: () => { throw new Error('notFound'); } }));
vi.mock('../src/lib/page-access', () => ({ requirePageAccess: vi.fn(async () => ({ actor: { orgId: 'org-1', personId: 'v-1' }, refusal: null })) }));
vi.mock('../src/app/attendance/[dayId]/actions', () => ({
  approveEarlyOutAction: vi.fn(), decideShortDayAction: vi.fn(), approveOvertimeAction: vi.fn(), overrideHalfDayAction: vi.fn(),
  setStartAnchorAction: vi.fn(), setWorkedAsAction: vi.fn(), verifyDayAction: vi.fn(), voidDayAction: vi.fn(),
}));
vi.mock('@/components/shell/Page', async (orig) => ({ ...(await orig<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));
vi.mock('../src/app/attendance/lib', async (orig) => {
  const actual = await orig<typeof import('../src/app/attendance/lib')>();
  return {
    ...actual,
    loadDay: vi.fn(async () => ({
      day: { ...DAY, approvedOtMinutes: H.approved },
      punches: [], frozen: false, lockedReason: null, overtimeReason: H.overtimeReason,
    })),
  };
});

async function html(): Promise<string> {
  const { default: Page } = await import('../src/app/attendance/[dayId]/page');
  const el = await Page({ params: Promise.resolve({ dayId: 'day-1' }), searchParams: Promise.resolve({}) });
  return renderToStaticMarkup(el as never);
}
const form = (h: string) => {
  const start = h.indexOf('name="approvedOtMinutes"');
  const a = h.lastIndexOf('<form', start);
  return h.slice(a, h.indexOf('</form>', start));
};

describe('T-743 — the overtime form asks for a written reason', { timeout: 90_000 }, () => {
  it('has a required Reason box, and the pending minutes are a hint, not a proposal', async () => {
    const f = form(await html());
    expect(f).toMatch(/<input[^>]*name="reason"[^>]*required|<input[^>]*required[^>]*name="reason"/);
    expect(f).toContain('Clock shows 95 min past the shift. Not paid unless you file it here.');
    const minutes = f.match(/<input[^>]*name="approvedOtMinutes"[^>]*>/)![0];
    expect(minutes).not.toMatch(/value="95"/);
    expect(minutes).not.toMatch(/value="/);
  });

  it('shows the filed reason beside an approved decision', async () => {
    H.approved = 30;
    H.overtimeReason = 'Bank errand for the owner';
    expect(form(await html())).toContain('Bank errand for the owner');
    H.approved = null;
    H.overtimeReason = null;
  });
});
