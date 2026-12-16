import { describe, expect, it } from 'vitest';
import {
  BRANCH_SALES_KEY,
  NOTE_MAX,
  V1_NESTED_FIELDS,
  V1_SALES_DAY_FIELDS,
  buildDayNote,
  classifySalesDay,
  gapSentence,
  isEmptyValue,
  pesoText,
  ruleFor,
} from '../src/replay/v1-sales-day-fields';

/** T-726 R1a: the v1 salesDays field table sorts every field into one of four classes. A field not in it refuses the day; an empty value never does. */
describe('T-726 v1 salesDay field table: the four classes', () => {
  const clean = { id: '2026-12-01', storeId: 'S1', status: 'open', totalSales: 1000, cashPayments: 400, seniorDiscount: 0, less: 0, remittedAt: null, branchSalesByOrder: {}, coverageEvents: [] };

  it('a day whose only values are own, derived or kept fields has nothing to refuse or check', () => {
    const v = classifySalesDay(clean);
    expect(v.unknown).toEqual([]);
    expect(v.gaps).toEqual([]);
    expect(v.checks).toEqual({});
    expect(v.voided).toBe(false);
  });

  it('classification is total: every table entry has one valid class, a plain note, and a check names the kind that owns it', () => {
    for (const [name, rule] of [...Object.entries(V1_SALES_DAY_FIELDS), ...Object.entries(V1_NESTED_FIELDS)]) {
      expect(rule.note.length, name).toBeGreaterThan(2);
      expect(['mapped', 'derived', 'kept', 'check', 'gap'], name).toContain(rule.disposition);
      if (rule.disposition === 'check') expect(rule.by, name).toBeTruthy();
      else expect(rule.by, name).toBeUndefined();
    }
  });

  it('every field the spec lists lands in the spec class', () => {
    const cls = (f: string) => ruleFor(f)?.disposition ?? V1_NESTED_FIELDS[f]?.disposition;
    const check: Record<string, string> = {
      remittedAt: 'remittance', remittedByUid: 'remittance', actualRemittanceCash: 'remittance', remittanceRefNo: 'remittance', remittanceDiscrepancyCash: 'remittance',
      cashDestAccountId: 'remittance', shortageCharges: 'remittance', shortageChargeVoidReason: 'remittance', shortageChargeVoidedAt: 'remittance', shortageChargeVoidedByUid: 'remittance',
      expectedCash: 'remittance', actualCash: 'remittance', 'less.cashierExpense': 'expense', 'less.onlineDeductionsByAccount': 'expense', 'less.apPaymentsCashier': 'supplier_payment',
      'less.cashRequestReleasedCashier': 'cash_request', 'plus.cashRequestReturnToCashier': 'cash_request', coverageEvents: 'cash_request', coveredCash: 'cash_request',
      'plus.arPaymentsCashier': 'ar_collection', 'plus.vendorRefunds': 'supplier_return', 'less.salaryAdvanceCashier': 'advance',
    };
    for (const [f, by] of Object.entries(check)) {
      expect(cls(f), f).toBe('check');
      expect((ruleFor(f) ?? V1_NESTED_FIELDS[f])?.by, f).toBe(by);
    }
    for (const f of ['hasAdjustments', 'adjustmentCount', 'lastAdjustedAt', 'preAdjustmentSnapshot', 'reportNotes', 'notes', 'flaggedAt', 'flaggedByUid', 'flagReason', 'openingBudget', 'plus.openingBudget', 'vatableSales', 'vatExemptSales', 'coveredOnline']) {
      expect(cls(f), f).toBe('kept');
    }
    for (const f of ['plus.voidCashRetained', 'plus.otherCollections', 'otherPayments', 'otherPaymentSales', 'otherPaymentBreakdown', 'remittanceDiscrepancyOnline']) {
      expect(cls(f), f).toBe('gap');
    }
    for (const f of ['totalSales', 'actualOnlineBreakdown', 'actualRemittanceOnline', 'onlineDestAccountId', BRANCH_SALES_KEY]) expect(['mapped', 'derived']).toContain(cls(f));
  });

  it('CHECKED fields never refuse; their v1 values are saved for the match', () => {
    const v = classifySalesDay({ ...clean, actualRemittanceCash: 900, remittanceRefNo: 'R-1', less: { cashierExpense: 50, apPaymentsCashier: 10 }, plus: { arPaymentsCashier: 5 } });
    expect(v.unknown).toEqual([]);
    expect(v.gaps).toEqual([]);
    expect(v.checks).toEqual({ actualRemittanceCash: 900, remittanceRefNo: 'R-1', 'less.cashierExpense': 50, 'less.apPaymentsCashier': 10, 'plus.arPaymentsCashier': 5 });
    expect(v.checkedBy['less.cashierExpense']).toBe('expense');
    expect(v.checkedBy['actualRemittanceCash']).toBe('remittance');
  });

  it('GAP fields refuse only when non-zero, and name the field and the amount', () => {
    expect(classifySalesDay({ ...clean, otherPayments: 0, plus: { voidCashRetained: 0, otherCollections: null } }).gaps).toEqual([]);
    const v = classifySalesDay({ ...clean, otherPayments: 20, plus: { voidCashRetained: 150.5 } });
    expect(v.gaps.map((x) => x.field)).toEqual(['otherPayments', 'plus.voidCashRetained']);
    expect(gapSentence(v)).toBe('no v2 home for otherPayments (₱20.00); plus.voidCashRetained (₱150.50)');
  });

  it('a GAP breakdown is summed; a non-number value is named without an amount', () => {
    expect(classifySalesDay({ ...clean, otherPaymentBreakdown: { gc: 10, voucher: 5.25 } }).gaps[0]?.amount).toBe('15.25');
    expect(gapSentence(classifySalesDay({ ...clean, remittanceDiscrepancyOnline: 'x' }))).toBe('no v2 home for remittanceDiscrepancyOnline');
  });

  it('a field the table does not know refuses the day, including an unknown key inside less / plus', () => {
    expect(classifySalesDay({ ...clean, brandNewV1Field: 'x' }).unknown).toEqual(['brandNewV1Field']);
    expect(classifySalesDay({ ...clean, less: { mystery: 5 } }).unknown).toEqual(['less.mystery']);
    expect(classifySalesDay({ ...clean, plus: { mystery: 0 } }).unknown).toEqual([]);
    expect(classifySalesDay({ ...clean, brandNewV1Field: null }).unknown).toEqual([]);
  });

  it('a voided v1 day is flagged, with its reason', () => {
    const v = classifySalesDay({ ...clean, status: 'voided', voidReason: 'duplicate' });
    expect(v.voided).toBe(true);
    expect(v.voidReason).toBe('duplicate');
  });

  it('KEPT fields with a value are carried in the verdict for the replay record', () => {
    const v = classifySalesDay({ ...clean, status: 'verified', verifiedByUid: 'u1', hasAdjustments: true, adjustmentCount: 2, vatableSales: 100 });
    expect(v.kept).toMatchObject({ status: 'verified', verifiedByUid: 'u1', hasAdjustments: true, adjustmentCount: 2, vatableSales: 100 });
  });

  it('dotted stray keys: branch_sales is OWN, per-order keys are kept, anything else is unknown', () => {
    expect(ruleFor(BRANCH_SALES_KEY)?.disposition).toBe('mapped');
    expect(ruleFor('branchSalesByOrder.abc')?.disposition).toBe('kept');
    expect(ruleFor('salesChannelBreakdown.something_else')).toBeUndefined();
    expect(ruleFor('totallyUnknown.thing')).toBeUndefined();
  });

  it('OWN figures: branch sales (stray key or nested), per-account online remittance, and the accounts v1 deducted from', () => {
    const v = classifySalesDay({ ...clean, [BRANCH_SALES_KEY]: 300, actualOnlineBreakdown: { a1: 120.5, a2: 0 }, less: { onlineDeductionsByAccount: { a1: 20 } }, actualRemittanceOnline: 120.5 });
    expect(v.own).toEqual({ branchSales: '300.00', onlineByAccount: { a1: '120.50' }, onlineDeductionAccounts: ['a1'], remittanceOnline: '120.50' });
    expect(classifySalesDay({ ...clean, salesChannelBreakdown: { branch_sales: 12 } }).own.branchSales).toBe('12.00');
    expect(classifySalesDay(clean).own.branchSales).toBeNull();
  });

  it('isEmptyValue: null, 0, blank, false, empty containers and containers of empties are empty; anything real is not', () => {
    for (const v of [null, undefined, 0, '', '  ', false, [], {}, [0, null], { a: { b: '' } }, NaN]) expect(isEmptyValue(v)).toBe(true);
    for (const v of [1, 'x', true, [1], { a: 0.01 }]) expect(isEmptyValue(v)).toBe(false);
  });

  it('pesoText rounds to centavos without float drift', () => {
    expect(pesoText(0.1 + 0.2)).toBe('0.30');
    expect(pesoText(-5)).toBe('-5.00');
    expect(pesoText('x')).toBeNull();
  });
});

describe('T-726 the day note', () => {
  const MS = Date.UTC(2026, 11, 1, 4, 0, 0); // 12:00 Manila, 1 Dec 2026
  it('is null when v1 has nothing to say', () => {
    expect(buildDayNote({ totalSales: 5 })).toBeNull();
    expect(buildDayNote({ reportNotes: '  ', notes: '' })).toBeNull();
  });
  it('joins reportNotes, then notes, then the flag line, by a blank line', () => {
    const note = buildDayNote({ notes: 'second', reportNotes: 'first', flaggedAt: MS, flaggedByUid: 'uidX', flagReason: 'cash short' });
    expect(note).toBe('first\n\nsecond\n\nFlagged in v1: cash short (uidX, 2026-12-01)');
  });
  it('a flag with no reason or no person still says it was flagged', () => {
    expect(buildDayNote({ flaggedAt: MS })).toBe('Flagged in v1: no reason given (2026-12-01)');
    expect(buildDayNote({ flagReason: 'odd' })).toBe('Flagged in v1: odd');
  });
  it('is clipped at 1000 characters with an ellipsis, and exactly 1000 is kept whole', () => {
    expect(buildDayNote({ reportNotes: 'a'.repeat(NOTE_MAX) })).toBe('a'.repeat(NOTE_MAX));
    const clipped = buildDayNote({ reportNotes: 'a'.repeat(NOTE_MAX + 50) })!;
    expect(clipped.length).toBe(NOTE_MAX);
    expect(clipped.endsWith('…')).toBe(true);
  });
});
