import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { describe, expect, it } from 'vitest';
import { classifyExpense } from '../../../etl/src/replay/v1-expense-fields';
import { classifyPayment } from '../../../etl/src/replay/v1-payment-fields';
import { classifyReceipt } from '../../../etl/src/replay/v1-receipt-fields';
import { classifySalesDay } from '../../../etl/src/replay/v1-sales-day-fields';
import { v1TimeRange } from '../../src/pos/v1-erp-feed';
import { buildMatchRows } from '../../src/replay/match-rows';
import { countingLister } from '../../src/replay/drift';
import { supplierInvoiceKind } from '../../src/replay/supplier-invoice';
import { supplierPaymentKind } from '../../src/replay/supplier-payment';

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

describe('WO-28 slice 4 - the supplier payment', () => {
  const full = (sid: string, pid: string) => ({ path: `stores/V1S1/suppliers/${sid}/payments/${pid}`, data: { supplierId: sid, dayKey: '2026-12-05', amount: 10 } });
  const summary = (sid: string, pid: string) => ({ path: `stores/V1S1/paymentsIndex/${pid}`, data: { ...(sid ? { supplierId: sid } : {}), dayKey: '2026-12-05', amount: 10 } });
  const run = (byPath: Record<string, unknown[]>, type: 'string' | 'timestamp' = 'string', suppliers: string[] = []) => {
    const asked: string[] = [];
    const sampled: string[] = [];
    const lister = {
      list: async (p: string) => suppliers.map((id) => ({ path: `${p}/${id}`, data: {} })),
      sampleFieldType: async (p: string) => (sampled.push(p), type),
      listByField: async (p: string) => (asked.push(p), (byPath[p] ?? []) as never[]),
    };
    return { asked, sampled, out: supplierPaymentKind.listV1(lister, store, '2026-12-01', '2026-12-31') };
  };

  it('knows every real field, the allocation id, and isVoided counts as voided', () => {
    const v = classifyPayment({
      supplierId: 'S', dayKey: '2026-12-05', amount: 10, allocatedAmount: 10, paymentSource: 'office', paymentMethodCode: 'cash', accountLabel: 'Office', appliedAt: 1, appliedBy: 'u', paymentDate: 2, isVoided: false,
      allocations: [{ id: 'E1', apId: 'E1', amountApplied: 10 }],
    });
    expect(v.unknown).toEqual([]);
    expect(v.voided).toBe(false);
    expect(classifyPayment({ isVoided: true }).voided).toBe(true);
  });

  it('reads the index, then each supplier once, and proves the text date on both', async () => {
    const r = run({
      'stores/V1S1/paymentsIndex': [summary('A', 'P1'), summary('B', 'P2'), summary('A', 'P3')],
      'stores/V1S1/suppliers/A/payments': [full('A', 'P1'), full('A', 'P3')],
      'stores/V1S1/suppliers/B/payments': [full('B', 'P2')],
    });
    expect((await r.out).map((d) => d.path)).toEqual(['stores/V1S1/suppliers/A/payments/P1', 'stores/V1S1/suppliers/A/payments/P3', 'stores/V1S1/suppliers/B/payments/P2']);
    expect(r.asked).toEqual(['stores/V1S1/paymentsIndex', 'stores/V1S1/suppliers/A/payments', 'stores/V1S1/suppliers/B/payments']);
    expect(r.sampled).toEqual(r.asked);
  });

  it('finds a payment the index has no row for, under a supplier the index does not name', async () => {
    const r = run({ 'stores/V1S1/paymentsIndex': [summary('A', 'P1')], 'stores/V1S1/suppliers/A/payments': [full('A', 'P1')], 'stores/V1S1/suppliers/B/payments': [full('B', 'P2')] }, 'string', ['A', 'B']);
    expect((await r.out).map((d) => d.path)).toEqual(['stores/V1S1/suppliers/A/payments/P1', 'stores/V1S1/suppliers/B/payments/P2']);
  });

  it('refuses the run when an index row has no record, even when the counts agree', async () => {
    const r = run({ 'stores/V1S1/paymentsIndex': [summary('A', 'P1'), summary('A', 'P2')], 'stores/V1S1/suppliers/A/payments': [full('A', 'P1'), full('A', 'P9')] });
    await expect(r.out).rejects.toMatchObject({ userMessage: expect.stringMatching(/1 of the 2 payments .* no record/) });
  });

  it('refuses the run when an index row names no supplier', async () => {
    const r = run({ 'stores/V1S1/paymentsIndex': [summary('A', 'P1'), summary('', 'P2')] });
    await expect(r.out).rejects.toMatchObject({ userMessage: expect.stringMatching(/1 of the 2 payments .* no supplier/) });
  });

  it('refuses when the dates are not text', async () => {
    await expect(run({}, 'timestamp').out).rejects.toMatchObject({ userMessage: expect.stringMatching(/payment date as a timestamp/) });
  });
});

describe('WO-28 - online releases from the wallet of the till: the comparison sums what v1 sums', () => {
  const link = (o: Partial<V1ReplayLinkRow>): V1ReplayLinkRow =>
    ({ id: 'l', orgId: 'o', runId: 'r', kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', v1Path: 'p', v1Hash: 'h', state: 'landed', v2Table: 't', v2Id: 'd', reason: null, v1Amount: '10.00', v1Checks: null, createdAt: new Date(), ...o }) as V1ReplayLinkRow;
  const salesDay = (v1: number) => link({ v1Checks: { 'less.onlineDeductionsByAccount': { TILLWALLET: v1 } } });
  const names = new Map([['s1', 'Lipa']]);
  const accountOf = (_s: string, a: string) => (a === 'TILLWALLET' ? 'acc-1' : undefined);
  const day = { kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', count: 1, amount: '10.00' };
  const totals = (kind: string, extra: Record<string, string>) => ({ kind, storeId: 's1', businessDate: '2026-12-01', count: 1, amount: '10.00', extra });
  const spenders = ['expense', 'supplier_payment', 'cash_request', 'advance'];
  const BUILT = new Set(['sales_day', ...spenders]);
  const covered = [{ kinds: spenders, storeIds: [], dateFrom: '2026-12-01', dateTo: '2026-12-31' }];
  const cell = (links: V1ReplayLinkRow[], v2: Parameters<typeof buildMatchRows>[0]['v2'], coveredRuns = covered) =>
    buildMatchRows({ links, v2, storeNames: names, builtKinds: BUILT, accountOf, coveredRuns }).find((r) => r.kind === 'sales_day')!;
  const four = [day, totals('expense', { 'online.acc-1': '100.00' }), totals('supplier_payment', { 'online.acc-1': '80.00' }), totals('cash_request', { 'online.acc-1': '70.00' }), totals('advance', { 'online.acc-1': '50.00' })];

  it('expenses, supplier payments, cash request releases and advances from the wallet add up to v1', () => {
    expect(cell([salesDay(300)], four)).toMatchObject({ state: 'green', mismatches: [] });
    expect(cell([salesDay(370)], four)).toMatchObject({ state: 'red', mismatches: [{ field: 'less.onlineDeductionsByAccount.TILLWALLET', v1: '370.00', v2: '300.00' }] });
  });

  it("a wallet that is not the cashier's is in no v1 figure, so what left it is not compared", () => {
    expect(cell([salesDay(100)], [day, totals('expense', { 'online.acc-1': '100.00', 'online.office-wallet': '40.00' })])).toMatchObject({ state: 'green' });
  });

  it('short while a contributing kind has not run or still waits is amber; over is red', () => {
    const onlyExpense = [{ kinds: ['expense'], storeIds: [], dateFrom: '2026-12-01', dateTo: '2026-12-31' }];
    expect(cell([salesDay(170)], [day, totals('expense', { 'online.acc-1': '100.00' })], onlyExpense)).toMatchObject({ state: 'amber', waiting: ['advance', 'cash_request', 'supplier_payment'], mismatches: [] });
    const waits = link({ kind: 'cash_request', state: 'refused', reason: 'cash request not replayed yet: later' });
    expect(cell([salesDay(170), waits], [day, totals('expense', { 'online.acc-1': '100.00' })])).toMatchObject({ state: 'amber', waiting: ['cash_request'] });
    expect(cell([salesDay(90)], [day, totals('expense', { 'online.acc-1': '100.00' })], onlyExpense)).toMatchObject({ state: 'red' });
  });
});
