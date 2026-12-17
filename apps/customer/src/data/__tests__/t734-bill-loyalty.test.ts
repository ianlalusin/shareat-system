import { describe, expect, it } from 'vitest';
import { billFromWire, type WireBill } from '@/data/http-customer-data';

/** T-734: the phone's running bill carries the loyalty reward lines the server sends (already inside the total); an older server sends none. */
const wire = (over: Partial<WireBill> = {}): WireBill => ({
  lines: [], charges: [], subtotal: '1000.00', discountTotal: '0.00', total: '950.00', vatAmount: '101.79', chargeTotal: '0.00', amountDue: '950.00', vatRegistered: true, ...over,
});

describe('billFromWire - loyalty', () => {
  it('maps each reward to a line with its amount and leaves the total as the server priced it [kills: the reward dropped from the phone bill]', () => {
    const b = billFromWire(wire({ loyalty: [{ name: '50 pesos off', amount: '50.00' }] }));
    expect(b.loyalty).toEqual([{ name: '50 pesos off', amount: '50.00' }]);
    expect(b.subtotal).toBe('950.00');
    expect(b.amountDue).toBe('950.00');
  });
  it('an older server (no loyalty field) or an empty list gives no loyalty key at all', () => {
    expect(billFromWire(wire()).loyalty).toBeUndefined();
    expect(billFromWire(wire({ loyalty: [] })).loyalty).toBeUndefined();
  });
});

describe('the bill page', () => {
  it('shows a reward line from the bill [kills: page ignoring bill.loyalty]', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const src = readFileSync(resolve(__dirname, '../../components/bill-view.tsx'), 'utf8');
    expect(src).toContain('b.loyalty');
    expect(src).toContain('Loyalty reward');
  });
});
