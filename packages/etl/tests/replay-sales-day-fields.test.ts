import { describe, expect, it } from 'vitest';
import { V1_SALES_DAY_FIELDS, classifySalesDay, isEmptyValue, noHomeSentence, ruleFor } from '../src/replay/v1-sales-day-fields';

/** T-725 R0: the v1 salesDays field table. A field that is not in it refuses the day; an empty value never does. */
describe('T-725 v1 salesDay field table', () => {
  const clean = { id: '2026-12-01', storeId: 'S1', status: 'open', totalSales: 1000, cashPayments: 400, seniorDiscount: 0, less: 0, remittedAt: null, branchSalesByOrder: {}, coverageEvents: [] };

  it('a day whose only values are mapped, derived or audit fields has nothing without a home', () => {
    const v = classifySalesDay(clean);
    expect(v.unknown).toEqual([]);
    expect(v.noHome).toEqual([]);
    expect(v.voided).toBe(false);
  });

  it('a value in a field v2 has no home for is named, with the kind that will carry it', () => {
    const v = classifySalesDay({ ...clean, less: 250, remittanceRefNo: 'R-1', shortageCharges: [{ amount: 5 }] });
    expect(v.noHome.map((x) => x.field)).toEqual(['less', 'remittanceRefNo', 'shortageCharges']);
    expect(noHomeSentence(v)).toBe('no v2 home for less, remittanceRefNo, shortageCharges (planned: R1 cash_remittance; R1 staff_charge)');
  });

  it('a field the table does not know refuses the day (a new v1 field is never dropped silently)', () => {
    const v = classifySalesDay({ ...clean, brandNewV1Field: 'x' });
    expect(v.unknown).toEqual(['brandNewV1Field']);
  });

  it('an unknown field with an empty value is ignored', () => {
    expect(classifySalesDay({ ...clean, brandNewV1Field: null }).unknown).toEqual([]);
  });

  it('a voided v1 day is flagged, with its reason', () => {
    const v = classifySalesDay({ ...clean, status: 'voided', voidReason: 'duplicate' });
    expect(v.voided).toBe(true);
    expect(v.voidReason).toBe('duplicate');
  });

  it('provenance fields with a value are carried for the audit row', () => {
    const v = classifySalesDay({ ...clean, status: 'verified', verifiedByUid: 'u1' });
    expect(v.audit).toMatchObject({ status: 'verified', verifiedByUid: 'u1' });
  });

  it('dotted stray keys take their parent rule; a stray salesChannelBreakdown channel has no home', () => {
    expect(ruleFor('branchSalesByOrder.abc')?.disposition).toBe('no_home');
    expect(ruleFor('salesChannelBreakdown.branch_sales')?.disposition).toBe('no_home');
    expect(ruleFor('totallyUnknown.thing')).toBeUndefined();
  });

  it('isEmptyValue: null, 0, blank, false, empty containers and containers of empties are empty; anything real is not', () => {
    for (const v of [null, undefined, 0, '', '  ', false, [], {}, [0, null], { a: { b: '' } }, NaN]) expect(isEmptyValue(v)).toBe(true);
    for (const v of [1, 'x', true, [1], { a: 0.01 }]) expect(isEmptyValue(v)).toBe(false);
  });

  it('every rule has a plain note and a valid disposition', () => {
    for (const [name, rule] of Object.entries(V1_SALES_DAY_FIELDS)) {
      expect(rule.note.length, name).toBeGreaterThan(2);
      expect(['mapped', 'derived', 'audit', 'no_home']).toContain(rule.disposition);
    }
  });
});
