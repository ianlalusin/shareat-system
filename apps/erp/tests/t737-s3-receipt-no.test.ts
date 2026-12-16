import { describe, expect, it } from 'vitest';
import { parseReceiptNo, manilaDayStart } from '../src/app/sales-days/receipts/receipt-no';
import { thisMonthRange } from '../src/lib/list-params';

describe('T-737 S3 receipt number and month helpers', () => {
  it('parses the printed number, with or without the store code', () => {
    expect(parseReceiptNo('LIP-01-000123')).toEqual({ storeCode: 'LIP', terminalNo: 1, terminalSeq: 123 });
    expect(parseReceiptNo(' lip-01-000123 ')).toEqual({ storeCode: 'LIP', terminalNo: 1, terminalSeq: 123 });
    expect(parseReceiptNo('02-000045')).toEqual({ storeCode: '', terminalNo: 2, terminalSeq: 45 });
    expect(parseReceiptNo('A-B-01-000007')?.storeCode).toBe('A-B');
  });
  it('refuses text that is not a receipt number', () => {
    for (const t of ['', 'abc', '12345', 'LIP-xx-000123', 'LIP-01-0000000', 'LIP-00-000001', 'LIP-01-000000']) expect(parseReceiptNo(t), t).toBeNull();
  });
  it('this month runs first to last day; a Manila day starts 16:00 UTC the day before', () => {
    expect(thisMonthRange('2026-12-16')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(thisMonthRange('2028-02-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(manilaDayStart('2026-12-01').toISOString()).toBe('2026-11-30T16:00:00.000Z');
  });
});
