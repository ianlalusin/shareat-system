import { describe, expect, it } from 'vitest';
import { classifyAdvance, V1_ADVANCE_FIELDS } from '../../../etl/src/replay/v1-advance-fields';

/** T-777 S7: the field table is total and the classifier judges a v1 salary advance record. Pure: made-up documents only. */
const pay = (over: Record<string, unknown> = {}) => ({ method: 'cash', amount: 500, ...over });
const record = (over: Record<string, unknown> = {}) => ({
  id: 'A1', storeId: 'V1LIPA', staffId: 'S1', staffName: 'Test Person', txType: 'salary_advance', dayKey: '2026-12-05', txDate: 1, totalAmount: 500, payments: [pay()],
  reason: 'Test reason', createdAt: 1, updatedAt: 1, createdByUid: 'u', updatedByUid: 'u', ...over,
});

describe('classifyAdvance', () => {
  it('knows every field v1 writes', () => {
    for (const f of ['reason', 'notes', 'payments', 'updatedByUid', 'cashRequestId', 'cashRequestIds', 'txType', 'storeId', 'dayKey', 'totalAmount', 'createdAt', 'chargeCounterAccountId', 'staffName',
      'voided', 'id', 'voidedByUid', 'receiptId', 'voidedAt', 'staffId', 'createdByUid', 'txDate', 'updatedAt', 'localActorId', 'localActorName', 'localActorPosition']) {
      expect(Object.hasOwn(V1_ADVANCE_FIELDS, f), f).toBe(true);
    }
  });

  it('a normal advance has no problem', () => {
    expect(classifyAdvance(record())).toMatchObject({ voided: false, unknown: [], problem: null, paidFromFloat: false, method: 'cash', accountId: null });
  });

  it('names an unknown field, in the record or in the payment, and ignores an empty one', () => {
    expect(classifyAdvance(record({ mystery: 'x' })).unknown).toEqual(['mystery']);
    expect(classifyAdvance(record({ payments: [pay({ odd: 1 })] })).unknown).toEqual(['payments.odd']);
    expect(classifyAdvance(record({ mystery: null, other: '' })).unknown).toEqual([]);
  });

  it('voided', () => {
    expect(classifyAdvance(record({ voided: true })).voided).toBe(true);
    expect(classifyAdvance(record({ voidedAt: 123 })).voided).toBe(true);
  });

  it('paid from a cash request float, however v1 says so', () => {
    for (const over of [{ cashRequestId: 'CR' }, { cashRequestIds: ['CR'] }, { payments: [pay({ cashRequestId: 'CR' })] }, { payments: [pay({ accountId: 'staff' })] }]) {
      expect(classifyAdvance(record(over)).paidFromFloat, JSON.stringify(over)).toBe(true);
    }
  });

  it('refuses zero or two payments, payments that do not add up, and a charge with money', () => {
    expect(classifyAdvance(record({ payments: [] })).problem).toMatch(/no payment/);
    expect(classifyAdvance(record({ payments: [pay({ amount: 200 }), pay({ amount: 300 })] })).problem).toMatch(/2 payments/);
    expect(classifyAdvance(record({ payments: [pay({ amount: 499 })] })).problem).toBe('its payments add up to ₱499.00 but the record says ₱500.00');
    expect(classifyAdvance(record({ txType: 'repayment', payments: [] })).problem).toMatch(/no payment/);
    expect(classifyAdvance(record({ txType: 'charge', payments: [] })).problem).toBeNull();
    expect(classifyAdvance(record({ txType: 'charge' })).problem).toMatch(/moves no money/);
    expect(classifyAdvance(record({ totalAmount: 0, payments: [pay({ amount: 0 })] })).problem).toMatch(/greater than zero/);
    expect(classifyAdvance(record({ txType: 'loan' })).problem).toBe('unknown v1 transaction type "loan"');
  });
});
