import { describe, expect, it } from 'vitest';
import { checkAll, checkField, defineFieldRules } from '../../src/field-rules';

const FORM = defineFieldRules('test', {
  invoiceDate: { label: 'Invoice date', kind: 'date', required: true },
});

describe('T-811 S1 Round 2 - field-rules date kind stays strict YYYY-MM-DD', () => {
  it('accepts YYYY-MM-DD on the server', () => {
    expect(checkAll(FORM, { invoiceDate: '2027-01-02' })).toEqual({ ok: true, values: { invoiceDate: '2027-01-02' } });
  });

  it('refuses non-ISO spellings including 1/2/2027 and 13/1/2027 with mm/dd/yyyy progress text', () => {
    for (const bad of ['1/2/2027', '13/1/2027', '2/30/2027']) {
      const r = checkField(FORM.invoiceDate, bad);
      expect(r.ok, bad).toBe(false);
      if (!r.ok) {
        expect(r.requirement).toBe('Invoice date must be a real date.');
        expect(r.progress).toContain('mm/dd/yyyy');
      }
    }
  });
});
