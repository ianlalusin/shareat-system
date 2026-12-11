import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ReviewDayDetail } from '@shareat/domain';

/**
 * T-698 (BUILDER, 11 Dec 2026) - the "Admin bypass" button on the day detail, rendered with a made-up detail (no database): shown only to a holder of override_period_lock,
 * only for a day held by `earlier_day_open` and nothing else; the modal lists the earlier days; a booked day shows the reason. Hiding is never the control: the domain
 * re-checks (t698-admin-bypass.test.ts, integration).
 */
vi.mock('../src/app/channel-settlements/review/actions', () => {
  const noop = async (): Promise<void> => undefined;
  return { approveDayAction: noop, bookChargeAction: noop, rejectDayAction: noop, reopenDayAction: noop, overrideLoanAllocationAction: noop, adminBypassAction: noop };
});
vi.mock('@/lib/flash', () => ({ redirectWithFlash: async () => undefined }));

const LINE = '00000000-0000-4000-8000-0000000000a1';
const EARLIER = { code: 'earlier_day_open', sentence: 'An earlier day of this channel has not been booked or rejected yet. Decide the earlier days first.' } as const;
const base: ReviewDayDetail = {
  lineId: LINE, storeId: 's1', storeName: 'Lipa', platform: 'foodpanda', salesDate: '2026-10-13', reviewState: 'pending', decisionReason: null, changedSinceBooked: false,
  fileFigure: '8000.00', staffFigure: '8000.00', difference: '0.00', differenceLarge: false, orders: [], salesCorrection: null, loan: { check: null, lines: [] },
  charges: { commission: '1600.00', marketing: '0.00', platformFee: '0.00', vendorDiscount: '0.00', grossInfo: '8000.00' }, otherLines: [], vatOnFees: '0.00', vatOnFeesUnreadable: false,
  feeMonthNote: null, blockers: [EARLIER], willPostOn: null, postNote: null, canApprove: true, approveWhy: null, isCarrier: false, carrierNote: null, earlierCharges: [], priorItems: [],
  invoiceCharges: [], bookedOn: null, undoNote: null, earlierOpenDays: [{ date: '2026-10-12', state: 'pending' }],
};
const owner = { canReject: true, canReopen: true, canOverrideLoans: false, canAdminBypass: true };
const manager = { canReject: true, canReopen: false, canOverrideLoans: false, canAdminBypass: false };

async function render(detail: Partial<ReviewDayDetail>, access: typeof owner | typeof manager): Promise<string> {
  const { DayDetail } = await import('../src/app/channel-settlements/review/DayDetail');
  return renderToStaticMarkup(h(DayDetail, { detail: { ...base, ...detail }, access, loans: [], backHref: '/channel-settlements/review', filters: {}, ack: null }));
}

describe('T-698 Admin bypass on the day detail', () => {
  it('an administrator sees the button on a day held only by the earlier days, with the earlier day listed in the modal [kills: no way in]', async () => {
    const html = await render({}, owner);
    expect(html).toContain('>Admin bypass<');
    expect(html).toContain('Book this day now');
    expect(html).toContain('Earlier days still waiting');
    expect(html).toContain('12 Oct 2026');
    expect(html).toContain('name="reason"');
    expect(html).not.toContain('Approve and book');
  });

  it('a person without override_period_lock never sees it [kills: the button shown to everyone]', async () => {
    const html = await render({}, manager);
    expect(html).not.toContain('Admin bypass');
    expect(html).not.toContain('Book this day now');
  });

  it('a day held by another blocker as well never offers it [kills: bypass offered past other blockers]', async () => {
    const html = await render({ blockers: [EARLIER, { code: 'not_paid', sentence: 'Not paid yet: Grab still shows this payout as processing.' }] }, owner);
    expect(html).not.toContain('Admin bypass');
  });

  it('a day nothing holds, or one that cannot be approved by this person, does not offer it', async () => {
    expect(await render({ blockers: [] }, owner)).not.toContain('Admin bypass');
    expect(await render({ canApprove: false, approveWhy: 'x' }, owner)).not.toContain('Admin bypass');
  });

  it('a booked day shows the reason, who and when [kills: reason not shown to the owner]', async () => {
    const html = await render({ reviewState: 'booked', blockers: [], canApprove: false, bookedOn: '2026-10-20', adminBypass: { reason: 'Owner asked for it first', byName: 'Ana Admin', on: '2026-10-20' } }, manager);
    expect(html).toContain('Booked before earlier days: Owner asked for it first');
    expect(html).toContain('Ana Admin');
    expect(html).toContain('20 Oct 2026');
  });
});
