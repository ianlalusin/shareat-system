/**
 * T-693 - what the licensor is shown after pressing the look button. SALES ONLY: gross, discounts, comps, refunds, net per store and day. No payment kinds, channels, staff, costs or stock
 * exist in what the database returns. Plain server-rendered elements; money is added with the money type. Only VERIFIED days count in the totals (the same days the fee counts).
 */
import { add, ZERO } from '@shareat/core/money';
import type { LicenceSalesLine } from '@shareat/domain';
import { peso } from '../../../lib/format';
import { Banner, NumTd, Table, Td, Th } from '@/components/ui';

export function LicenseeSalesRefused({ words }: { words: string }) {
  return <Banner tone="error">{words}</Banner>;
}

export function LicenseeSalesResult({ lines }: { lines: LicenceSalesLine[] }) {
  if (lines.length === 0) return <p className="text-sm text-muted">No sales days in that range.</p>;
  const verified = lines.filter((l) => l.dayStatus === 'verified');
  const sum = (pick: (l: LicenceSalesLine) => LicenceSalesLine['grossSales']) => add(ZERO, ...verified.map(pick));
  return (
    <section className="space-y-4" aria-label="Sales looked at">
      <h2 className="text-lg font-semibold">Sales looked at</h2>
      <Table dense card={{ title: 'Day', keys: ['Status', 'Gross', 'Net'] }}>
        <thead>
          <tr>
            <Th>Day</Th>
            <Th>Store</Th>
            <Th>Status</Th>
            <Th numeric>Gross</Th>
            <Th numeric>Discounts</Th>
            <Th numeric>Comps</Th>
            <Th numeric>Refunds</Th>
            <Th numeric>Net</Th>
          </tr>
        </thead>
        <tbody>
          {lines.map((d) => (
            <tr key={`${d.storeId}-${d.businessDate}`}>
              <Td>{d.businessDate}</Td>
              <Td>{d.storeName}</Td>
              <Td>{d.dayStatus === 'verified' ? 'Verified' : `Not verified (${d.dayStatus})`}</Td>
              <NumTd>{peso(d.grossSales)}</NumTd>
              <NumTd>{peso(d.discounts)}</NumTd>
              <NumTd>{peso(d.comps)}</NumTd>
              <NumTd>{peso(d.refunds)}</NumTd>
              <NumTd>{peso(d.netSales)}</NumTd>
            </tr>
          ))}
        </tbody>
      </Table>
      <div className="rounded-[20px] border border-surface-border p-4 text-sm">
        <p className="font-medium">
          Totals of the {verified.length} verified {verified.length === 1 ? 'day' : 'days'} only
          {lines.length > verified.length ? ` (${lines.length - verified.length} not verified, left out)` : ''}
        </p>
        <p className="mt-2 tabular-nums">
          Gross {peso(sum((l) => l.grossSales))} - Net {peso(sum((l) => l.netSales))}
        </p>
      </div>
    </section>
  );
}
