import { describe, expect, it } from 'vitest';
import { checkAll, checkField, defineFieldRules } from '../../src/field-rules';

const FORM = defineFieldRules('test', {
  invoiceDate: { label: 'Invoice date', kind: 'date', required: true },
});

describe('T-811 S1 - field-rules date kind', () => {
  it('accepts typed mm/dd/yyyy spellings and normalizes to YYYY-MM-DD', () => {
    expect(checkAll(FORM, { invoiceDate: '1/2/2027' })).toEqual({ ok: true, values: { invoiceDate: '2027-01-02' } });
    expect(checkAll(FORM, { invoiceDate: '01/02/2027' })).toEqual({ ok: true, values: { invoiceDate: '2027-01-02' } });
    expect(checkAll(FORM, { invoiceDate: '1-2-27' })).toEqual({ ok: true, values: { invoiceDate: '2027-01-02' } });
    expect(checkAll(FORM, { invoiceDate: '01022027' })).toEqual({ ok: true, values: { invoiceDate: '2027-01-02' } });
    expect(checkAll(FORM, { invoiceDate: '2027-1-2' })).toEqual({ ok: true, values: { invoiceDate: '2027-01-02' } });
  });

  it('refuses 13/1/2027 and non-dates with mm/dd/yyyy example', () => {
    const r = checkField(FORM.invoiceDate, '13/1/2027');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.requirement).toBe('Invoice date must be a real date.');
      expect(r.progress).toContain('mm/dd/yyyy');
    }
    expect(checkAll(FORM, { invoiceDate: '2/30/2027' }).ok).toBe(false);
  });
});
