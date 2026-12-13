import { describe, expect, it } from 'vitest';
import { stageFoodpandaDays } from '../../src/settlement-intake/stage';
import { cents, fmt, readFpFixture } from './t511-s4-helpers';

/**
 * T-716 - Foodpanda stages the "Cancelled Orders (Wastage)" amount of its Customer Refund (Wastage)=Y orders as a `compensation` line, so the settlement approve can
 * resolve the channel-day's platform-paid wastage. The money is already inside the day's Balance, so the line is booked as nothing and no day total moves.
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

describe('T-716 Foodpanda wastage compensation staging', () => {
  for (const f of WANT) {
    it(`${f.file}: ${f.lines.length} compensation line(s), booked as nothing, equal to the wastage orders' balance; no day total moves [kills: line booked into a bucket; sign; a line on a day with no wastage order]`, async () => {
      const inv = await readFpFixture(f.file);
      const staged = stageFoodpandaDays(inv, MATCHED);
      const got = staged.days.flatMap((d) => d.otherLines.filter((l) => l.kind === 'compensation').map((l) => [d.salesDate, l.amount, l.bookedAs, l.lineDate] as const));
      expect(got.map(([date, amount]) => [date, amount])).toEqual(f.lines);
      for (const [date, , bookedAs, lineDate] of got) {
        expect(bookedAs).toBe('none');
        expect(lineDate).toBe(date);
      }
      // the same orders, summed from the reader's own flags: the wastage column of Y orders, per day
      const fromOrders = new Map<string, bigint>();
      for (const o of inv.orders) if (o.customerRefund) fromOrders.set(o.orderDate, (fromOrders.get(o.orderDate) ?? 0n) + cents(o.cancelledWastage));
      expect([...fromOrders].map(([d, c]) => [d, fmt(-c)]).sort()).toEqual(f.lines.map(([d, a]) => [d, a]).sort());
      // totals: the same invoice with the wastage column blanked stages the very same day figures, and every day still explains itself
      const blanked = stageFoodpandaDays({ ...inv, orders: inv.orders.map((o) => ({ ...o, cancelledWastage: '0.00' as typeof o.cancelledWastage })) }, MATCHED);
      const figures = (st: typeof staged) => st.days.map(({ otherLines: _o, ...rest }) => rest);
      expect(figures(staged)).toEqual(figures(blanked));
      for (const d of staged.days) expect(d.unexplained, d.salesDate).toBe('0.00');
    });
  }
});
