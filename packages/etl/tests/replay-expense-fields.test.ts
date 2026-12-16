import { describe, expect, it } from 'vitest';
import { classifyExpense, systemOtherKind, V1_EXPENSE_FIELDS } from '../src/replay/v1-expense-fields';

/** T-732 R1b S2: the v1 expense field table is total - every field has a class, and a field not in the table is "unknown". */
describe('v1 expense field classification', () => {
  const base = { dayKey: '2026-12-05', totalAmount: 400, receiptId: 'R1', supplierId: 'S', expenseEntryGroup: 'COGS', category: 'Meat', particulars: 'x', payments: [{ method: 'cash', amount: 400 }], status: 'posted' };

  it('every table row has a class; a clean expense has nothing unknown', () => {
    for (const [name, rule] of Object.entries(V1_EXPENSE_FIELDS)) expect(['own', 'check', 'kept'], name).toContain(rule.disposition);
    for (const [name, rule] of Object.entries(V1_EXPENSE_FIELDS)) if (rule.disposition === 'check') expect(rule.by, name).toBeTruthy();
    expect(classifyExpense(base)).toMatchObject({ unknown: [], voided: false });
  });

  it('an unknown field, and an unknown field inside a payment, are named; empty values are never a problem', () => {
    expect(classifyExpense({ ...base, brandNew: 5, noise: '', zero: 0 }).unknown).toEqual(['brandNew']);
    expect(classifyExpense({ ...base, payments: [{ method: 'cash', amount: 400, surprise: 'y' }] }).unknown).toEqual(['payments.surprise']);
  });

  it('voided / deleted flags are "voided in v1"; CHECKED fields are carried for the later kinds', () => {
    expect(classifyExpense({ ...base, status: 'voided', voidReason: 'typo' })).toMatchObject({ voided: true, voidReason: 'typo' });
    expect(classifyExpense({ ...base, deleted: true }).voided).toBe(true);
    expect(classifyExpense({ ...base, isDeleted: true }).voided).toBe(true);
    expect(classifyExpense({ ...base, assetId: 'A1', deliveryId: 'D1' }).checks).toEqual({ assetId: 'A1', deliveryId: 'D1' });
  });

  it('the three v1 system `other` kinds are recognised; a hand-typed other is not', () => {
    expect(systemOtherKind('depreciation')).toBe('depreciation');
    expect(systemOtherKind('Amortization - prepaid')).toBe('amortization');
    expect(systemOtherKind('Disposal of asset')).toBe('disposal');
    expect(systemOtherKind('gift')).toBeNull();
    expect(systemOtherKind(undefined)).toBeNull();
  });
});
