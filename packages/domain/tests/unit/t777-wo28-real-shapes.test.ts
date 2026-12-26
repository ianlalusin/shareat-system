import { describe, expect, it } from 'vitest';
import { classifyExpense } from '../../../etl/src/replay/v1-expense-fields';
import { classifyReceipt } from '../../../etl/src/replay/v1-receipt-fields';
import { classifySalesDay } from '../../../etl/src/replay/v1-sales-day-fields';
import { v1TimeRange } from '../../src/pos/v1-erp-feed';
import { countingLister } from '../../src/replay/drift';
import { supplierInvoiceKind } from '../../src/replay/supplier-invoice';

/** T-777 WO-28: the replay reads v1's documents as they really are. Every fixture below is made up; only the field names and types are v1's. */
describe('WO-28 slice 1 - the sales day', () => {
  const real = {
    status: 'remitted',
    totalSales: 1000,
    computedRemittanceCash: 500,
    computedRemittanceOnline: 300,
    actualRemittanceCash: 490,
    less: { cashierExpense: 100, remittanceCash: 500, remittanceOnline: 300 },
  };

  it("v1's own subtraction is a known fact that is kept, never checked or summed", () => {
    const v = classifySalesDay(real);
    expect(v.unknown).toEqual([]);
    expect(v.gaps).toEqual([]);
    expect(v.kept).toMatchObject({ computedRemittanceCash: 500, computedRemittanceOnline: 300, 'less.remittanceCash': 500, 'less.remittanceOnline': 300 });
    expect(v.checks).toEqual({ actualRemittanceCash: 490, 'less.cashierExpense': 100 });
  });
});

const ms = (iso: string) => Date.parse(iso);
const store = { storeId: 's1', name: 'Lipa', v1StoreId: 'V1S1' };
const receiptDoc = (data: Record<string, unknown>) => ({ path: 'stores/V1S1/receipts/r1', data });
const REAL_RECEIPT = {
  supplierId: 'SUP-A',
  supplierNameSnapshot: 'Made Up Meats',
  receiptNo: 'X-1',
  receiptDate: ms('2026-12-05T18:00:00+08:00'),
  dueDate: ms('2026-12-20T15:00:00+08:00'),
  totalAmount: 100,
  status: 'verified',
  proofPath: 'stores/V1S1/receiptProofs/a.jpg',
  proofUrl: 'https://firebasestorage.googleapis.com/v0/b/made-up/o/a.jpg?alt=media&token=made-up-token',
  proofHash: 'abc123',
  aiCheck: { verdict: 'ok', total: 100 },
  localActorId: 'u1',
  localActorName: 'Nobody Real',
  localActorPosition: 'cashier',
  submittedAt: 1,
  submittedByUid: 'u1',
  reviewedAt: 2,
  reviewedByUid: 'u2',
  expenseCount: 1,
  salaryAdvanceCount: 1,
};

describe('WO-28 slice 2 - the supplier invoice', () => {
  it('knows every real field; proofPath is the photo; proofUrl and aiCheck are dropped and never stored', () => {
    const v = classifyReceipt(REAL_RECEIPT);
    expect(v.unknown).toEqual([]);
    expect(v.problems).toEqual([]);
    expect(v.photoRef).toBe('stores/V1S1/receiptProofs/a.jpg');
    expect(Object.keys(v.kept)).toEqual(expect.arrayContaining(['proofHash', 'supplierNameSnapshot', 'localActorPosition', 'reviewedByUid', 'expenseCount', 'salaryAdvanceCount']));
    expect(JSON.stringify([v.kept, v.checks, v.photoRef])).not.toMatch(/token|aiCheck|proofUrl/);
  });

  it('proofUrl alone is not a photo and never counts as a second photo field', () => {
    expect(classifyReceipt({ proofUrl: 'https://x/o/a.jpg?token=t' })).toMatchObject({ unknown: [], photoRef: null, problems: [] });
  });

  it('a timestamp receiptDate is listed by time, as Manila days', async () => {
    const calls: unknown[][] = [];
    const lister = { list: async () => [], sampleFieldType: async () => 'timestamp' as const, listByField: async () => [], listByTime: async (...a: unknown[]) => (calls.push(a), [receiptDoc(REAL_RECEIPT)]) };
    expect(await supplierInvoiceKind.listV1(lister, store, '2026-12-01', '2026-12-31')).toHaveLength(1);
    expect(calls).toEqual([['stores/V1S1/receipts', 'receiptDate', '2026-12-01', '2026-12-31']]);
  });

  it('mixed or unreadable types still refuse the list', async () => {
    for (const t of ['other', 'number'] as const) {
      const lister = { list: async () => [], sampleFieldType: async () => t, listByField: async () => [], listByTime: async () => [] };
      await expect(supplierInvoiceKind.listV1(lister, store, '2026-12-01', '2026-12-31')).rejects.toThrow(/receiptDate/);
    }
  });

  it('23:30 Manila on the last day is in the range, 00:30 the next day is out (a UTC date would get the second one wrong)', () => {
    const late = ms('2026-12-31T23:30:00+08:00');
    const early = ms('2027-01-01T00:30:00+08:00');
    const range = v1TimeRange('2026-12-01', '2026-12-31');
    expect(late >= range.start.getTime() && late < range.end.getTime()).toBe(true);
    expect(early < range.end.getTime()).toBe(false);
    expect(supplierInvoiceKind.v1BusinessDate(receiptDoc({ receiptDate: late }))).toBe('2026-12-31');
    expect(supplierInvoiceKind.v1BusinessDate(receiptDoc({ receiptDate: early }))).toBe('2027-01-01');
    expect(supplierInvoiceKind.v1BusinessDate(receiptDoc({ receiptDate: ms('2026-12-01T00:30:00+08:00') }))).toBe('2026-12-01');
  });

  it('the nightly check counts what listByTime reads', async () => {
    let reads = 0;
    const lister = countingLister({ list: async () => [], listByTime: async () => [receiptDoc(REAL_RECEIPT)] }, (n) => (reads += n));
    await lister.listByTime!('p', 'receiptDate', '2026-12-01', '2026-12-31');
    expect(reads).toBe(1);
  });
});

describe('WO-28 slice 3 - the expense', () => {
  it('knows every real field, and the payment fields account and referenceNo', () => {
    const v = classifyExpense({
      dayKey: '2026-12-05', totalAmount: 10, apStatus: 'closed', creditAmount: 10, paidAmount: 10, outstandingAmount: 1, paidAt: 5,
      createdVia: 'channel_adjustment', platform: 'made-up', projectionState: 'applied', refundOf: 'ref', budgetId: 'b', localActorPosition: 'cashier',
      sourceId: 's', sourceType: 't', sourcePeriod: '2026-12', vatType: 'vatable', vatRate: 12, vatAmount: 1, vatExclusiveAmount: 9,
      payments: [{ method: 'cash', amount: 10, accountId: 'cashier', account: 'Cashier', referenceNo: 'R-9', cashRequestId: 'CR' }],
    });
    expect(v.unknown).toEqual([]);
    expect(v.kept).toMatchObject({ apStatus: 'closed', vatAmount: 1, createdVia: 'channel_adjustment' });
  });
});
