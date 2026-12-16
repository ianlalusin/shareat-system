'use client';

import { RequireSession } from '@/components/app-shell';
import { ServicePanel } from '@/components/service-panel';
import { Card, ErrorLine, PageTitle } from '@/components/ui';
import type { Bill } from '@/data/types';
import { peso } from '@/lib/format';
import { useLive } from '@/lib/use-live';

/**
 * T-733 rule 2 - the running bill, read-only: the table's bill as the till shows it (lines, package heads, discounts already applied, store charges, VAT, the total). The phone calculates nothing
 * and takes no payment, tip or split: it tells the diner to ask their server to bill out. The sample app's bill carries only the add-ons served so far (its fields are a subset).
 */
function BillScreen() {
  const bill = useLive<Bill>((d, id) => d.getBill(id));
  const b = bill.value;

  return (
    <div>
      <PageTitle hint="This is your table's bill so far. Ask your server to bill out.">Your bill so far</PageTitle>
      {bill.error ? <ErrorLine>{bill.error}</ErrorLine> : null}
      {b ? (
        <Card className="motion-item">
          {b.lines.length === 0 && (b.charges ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing to add up yet. Food is added once your server confirms it.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {b.lines.map((l, i) => (
                <li key={`${l.name}|${i}`} className="flex justify-between gap-4">
                  <span>
                    {l.name} <span className="text-muted-foreground">x {l.qty}</span>
                    {l.heads ? <span className="text-muted-foreground">{` (${l.heads} heads)`}</span> : null}
                    {l.discount !== undefined && l.discount !== '0.00' ? <span className="block text-xs text-muted-foreground">{`Discount ${peso(l.discount)}`}</span> : null}
                  </span>
                  <span>{peso(l.amount)}</span>
                </li>
              ))}
              {(b.charges ?? []).map((c, i) => (
                <li key={`${c.name}|${i}`} className="flex justify-between gap-4">
                  <span>
                    {c.name} <span className="text-muted-foreground">x {c.qty}</span>
                  </span>
                  <span>{peso(c.amount)}</span>
                </li>
              ))}
            </ul>
          )}
          {b.discountTotal !== undefined && b.discountTotal !== '0.00' ? (
            <div className="mt-4 flex justify-between border-t border-border pt-4 text-sm">
              <span>Discounts already applied</span>
              <span>{peso(b.discountTotal)}</span>
            </div>
          ) : null}
          {(b.loyalty ?? []).map((l, n) => (
            <div key={`${l.name}-${n}`} className="mt-2 flex justify-between text-sm">
              <span>{`Loyalty reward: ${l.name}`}</span>
              <span>{`-${peso(l.amount)}`}</span>
            </div>
          ))}
          {b.vatAmount !== undefined ? (
            <div className="mt-2 flex justify-between text-sm text-muted-foreground">
              <span>VAT included</span>
              <span>{peso(b.vatAmount)}</span>
            </div>
          ) : null}
          <div className="mt-4 flex justify-between border-t border-border pt-4 font-bold">
            <span>{b.amountDue !== undefined ? 'Total' : 'Add-ons so far'}</span>
            <span key={b.amountDue ?? b.subtotal} className="motion-pop">
              {peso(b.amountDue ?? b.subtotal)}
            </span>
          </div>
        </Card>
      ) : null}
      <p className="mt-4 text-xs text-muted-foreground">Refills are included in your package and are not added here. You pay at the till, not on your phone.</p>
      <div className="mt-4">
        <ServicePanel presetReason="bill_out" />
      </div>
    </div>
  );
}

export default function Page() {
  return (
    <RequireSession>
      <BillScreen />
    </RequireSession>
  );
}
