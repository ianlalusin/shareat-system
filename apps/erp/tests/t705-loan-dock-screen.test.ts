import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ReviewDayDetail } from '@shareat/domain';

/**
 * T-705 - the Grab loan section of the day detail: the "Rest paid by another store" button (only with an offer, only on a pending day) and the recorded row with its Reverse.
 * Rendered with a made-up detail (no database). Hiding is never the control: the domain re-checks (t705-loan-dock-statement.test.ts, integration).
 */
vi.mock('../src/app/channel-settlements/review/actions', () => {
  const noop = async (): Promise<void> => undefined;
  return { approveDayAction: noop, bookChargeAction: noop, rejectDayAction: noop, reopenDayAction: noop, overrideLoanAllocationAction: noop, recordLoanDockAction: noop, reverseLoanDockAction: noop };
});
vi.mock('@/lib/flash', () => ({ redirectWithFlash: async () => undefined }));

const base = {
  lineId: '00000000-0000-4000-8000-0000000000a1', storeId: 's1', storeName: 'Lipa', platform: 'grab', salesDate: '2026-10-15', reviewState: 'pending', decisionReason: null, changedSinceBooked: false,
  fileFigure: '11000.00', staffFigure: '11000.00', difference: '0.00', differenceLarge: false, orders: [], salesCorrection: null,
  loan: { check: { status: 'mismatch', blocking: true, sentence: 'x', ownLines: [] }, lines: [] },
  charges: { commission: '0.00', marketing: '0.00', platformFee: '0.00', vendorDiscount: '0.00', grossInfo: '0.00' }, otherLines: [], vatOnFees: null, vatOnFeesUnreadable: false,
  feeMonthNote: null, blockers: [], willPostOn: null, postNote: null, canApprove: true, approveWhy: null, isCarrier: false, carrierNote: null, earlierCharges: [], priorItems: [],
  invoiceCharges: [], bookedOn: null, undoNote: null,
} as unknown as ReviewDayDetail;
const access = { canReject: true, canReopen: true, canOverrideLoans: true, canAdminBypass: true };
const offer = { loanId: 'L1', loanName: 'Grab Quick Cash', ownerStoreId: 's1', amount: '383.63', stores: [{ storeId: 's2', storeName: 'Malvar' }] };
const recorded = { id: 'S1', loanId: 'L1', payingStoreId: 's2', payingStoreName: 'Malvar', amount: '383.63', recordedByName: 'Ana Admin', reason: 'Grab took it from Malvar' };

async function render(detail: Partial<ReviewDayDetail>, dock: { offers: unknown[]; recorded: unknown[] }): Promise<string> {
  const { DayDetail } = await import('../src/app/channel-settlements/review/DayDetail');
  return renderToStaticMarkup(h(DayDetail, { detail: { ...base, ...detail }, access, dock, loans: [], backHref: '/x', filters: {}, ack: null } as never));
}

describe('T-705 loan dock on the day detail', () => {
  it('shows the button with the amount and the store when there is an offer [kills: no way in]', async () => {
    const html = await render({}, { offers: [offer], recorded: [] });
    expect(html).toContain('>Other store<');
    expect(html).toContain('Rest paid by another store');
    expect(html).toContain('383.63');
    expect(html).toContain('Malvar');
    expect(html).toContain('name="payingStoreId"');
    expect(html).not.toContain('name="amount"');
  });
  it('shows nothing without an offer, with no store to pick, or on a booked day [kills: button always shown]', async () => {
    expect(await render({}, { offers: [], recorded: [] })).not.toContain('>Other store<');
    expect(await render({}, { offers: [{ ...offer, stores: [] }], recorded: [] })).not.toContain('>Other store<');
    expect(await render({ reviewState: 'booked' }, { offers: [offer], recorded: [] })).not.toContain('>Other store<');
  });
  it('shows the recorded row with its Reverse [kills: record not shown]', async () => {
    const html = await render({}, { offers: [], recorded: [recorded] });
    expect(html).toContain("taken from Malvar&#x27;s payout, recorded by Ana Admin");
    expect(html).toContain('>Reverse<');
    expect(html).toContain('name="statementId"');
  });
});
