import { describe, expect, it } from 'vitest';
import { stageFoodpandaDays } from '../../src/settlement-intake/stage';
import { normaliseOrderRef } from '../../src/settlement-intake/order-ref';
import { cents, fmt, readFpFixture } from './t511-s4-helpers';

/**
 * T-716 - Foodpanda stages each order's "Cancelled Orders (Wastage)" (its Customer Refund (Wastage)=Y orders: the balance paid back) as ONE line per order: kind `cancelled_order`
 * (money paid, negative) or `chargeback` (money taken back, positive), carrying the order's Order Code as `orderRef`, so the settlement approve can match a wastage to ITS order.
 * It is never a day-sum `compensation` line: a whole refunded order must not cover an unrelated item-removal wastage. The money is already inside the day's Balance, so the lines
 * are booked as nothing and no day total moves.
 * Real files: Customer Refund = Y on 5 orders over 3 invoices, each with the wastage column equal to the balance (docs/discovery/grab-foodpanda-settlement-files.md section 10).
 */
const MATCHED = { channelId: '00000000-0000-4000-8000-0000000000c1', storeId: '00000000-0000-4000-8000-0000000000a1', storeName: 'Lipa', channelName: 'Foodpanda', platform: 'foodpanda' as const, code: 'O6JZ' };

const WANT: { file: string; lines: [string, string][] }[] = [
  { file: 'foodpanda-lipa-oct5-34col.zip', lines: [['2026-09-25', '-359.36'], ['2026-09-29', '-253.48']] },
  { file: 'foodpanda-lipa-oct19-34col-feerow.zip', lines: [['2026-10-08', '-177.45'], ['2026-10-15', '-237.08']] },
  { file: 'foodpanda-lipa-jul15-32col.zip', lines: [['2026-07-10', '-557.68']] },
  { file: 'foodpanda-banay-oct19-34col.zip', lines: [] },
  { file: 'foodpanda-malvar-oct12-34col.zip', lines: [] },
];

const WASTAGE_KINDS = ['cancelled_order', 'chargeback'];

describe('T-716 Foodpanda wastage order staging', () => {
  for (const f of WANT) {
    it(`${f.file}: ${f.lines.length} cancelled-order line(s) with the order ref, booked as nothing, equal to each wastage order's balance; no day total moves [kills: line booked into a bucket; sign; a line on a day with no wastage order; a day-sum line; a missing ref]`, async () => {
      const inv = await readFpFixture(f.file);
      const staged = stageFoodpandaDays(inv, MATCHED);
      const got = staged.days.flatMap((d) => d.otherLines.filter((l) => WASTAGE_KINDS.includes(l.kind)).map((l) => [d.salesDate, l.amount, l.bookedAs, l.lineDate, l.kind, l.orderRef] as const));
      expect(got.map(([date, amount]) => [date, amount])).toEqual(f.lines);
      expect(staged.days.flatMap((d) => d.otherLines).filter((l) => l.kind === 'compensation')).toEqual([]);
      for (const [date, , bookedAs, lineDate, kind, orderRef] of got) {
        expect(bookedAs).toBe('none');
        expect(lineDate).toBe(date);
        expect(kind).toBe('cancelled_order');
        expect(orderRef).toMatch(/^[A-Z0-9-]{1,40}$/);
      }
      // the same orders, from the reader's own flags: the wastage column of Y orders, per day, and each staged ref is that order's normalised Order Code
      const fromOrders = new Map<string, bigint>();
      for (const o of inv.orders) if (o.customerRefund) fromOrders.set(o.orderDate, (fromOrders.get(o.orderDate) ?? 0n) + cents(o.cancelledWastage));
      expect([...fromOrders].map(([d, c]) => [d, fmt(-c)]).sort()).toEqual(f.lines.map(([d, a]) => [d, a]).sort());
      expect(got.map((g) => g[5]).sort()).toEqual(inv.orders.filter((o) => o.customerRefund).map((o) => normaliseOrderRef(o.orderRef ?? null)).sort());
      // totals: the same invoice with the wastage column blanked stages the very same day figures, and every day still explains itself
      const blanked = stageFoodpandaDays({ ...inv, orders: inv.orders.map((o) => ({ ...o, cancelledWastage: '0.00' as typeof o.cancelledWastage })) }, MATCHED);
      const figures = (st: typeof staged) => st.days.map(({ otherLines: _o, ...rest }) => rest);
      expect(figures(staged)).toEqual(figures(blanked));
      for (const d of staged.days) expect(d.unexplained, d.salesDate).toBe('0.00');
    });
  }
});
