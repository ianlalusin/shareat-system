/** T-805 slice 4 - the tablet's receipt uses the server's `receiptName`; a cached body without it prints the name; the Pay screen's bill keeps the flavour. */
import { describe, expect, it } from 'vitest';
import { projectBill, receiptLinesOf, toPriceLines } from '@/app/pos/_payment/bill';
import { priceBill } from '@/app/pos/_payment/logic';

const line = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'item', name: 'Pork belly - Large + Garlic', qty: 1, unitPrice: '250.00', kitchenStatus: 'served', bundleHeads: null, menuItemId: 'm', discounts: [], ...over });
const bill = (server: Record<string, unknown>) =>
  projectBill({
    sessionId: 's',
    view: { lines: [{ id: 'l1', name: 'Pork belly - Large + Garlic', qty: 1, unitPrice: '250.00', cancelled: false, pending: false }] } as never,
    body: { lines: [server] } as never,
    pending: [],
    menu: null,
    presets: [],
  }).lines;
const printed = (server: Record<string, unknown>) => {
  const lines = bill(server);
  const priced = priceBill({ lines: toPriceLines(lines), rules: { vatPercentBasisPoints: 1200, scPwdPercentBasisPoints: 2000 }, vatRegistered: false });
  return receiptLinesOf(lines, priced).map((l) => l.name);
};

describe('the tablet\'s receipt', () => {
  it('prints the receipt name, and the name when a cached body has none', () => {
    expect(printed(line('l1', { receiptName: 'Pork belly - Large' }))).toEqual(['Pork belly - Large']);
    expect(printed(line('l1'))).toEqual(['Pork belly - Large + Garlic']);
    expect(bill(line('l1', { receiptName: 'Pork belly - Large' }))[0]!.name).toBe('Pork belly - Large + Garlic');
  });
});
