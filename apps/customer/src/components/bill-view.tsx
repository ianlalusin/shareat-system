'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Receipt, Star } from 'lucide-react';
import { buttonClass, Card, EmptyState, ErrorLine, PageTitle, SkeletonRows, Strip } from '@/components/ui';
import { ServicePanel } from '@/components/service-panel';
import { RefillsRow } from '@/components/refills-row';
import type { Bill, MenuItem, Order, ServiceState } from '@/data/types';
import { peso } from '@/lib/format';
import { viewOrders } from '@/lib/order-view';
import { useLive } from '@/lib/use-live';

export const BILL_REQUESTED = "Bill requested. Pay at the cashier when you're ready.";

/**
 * T-733 rule 2 + T-738 rule 10 - the running bill, read-only: the table's bill as the till shows it (lines, package heads, discounts already applied, store charges, VAT, the total), with the free refills
 * grouped into the same one "Refills xN" row as Orders (the bill has no refill lines, so it is counted from the orders). The phone calculates nothing and takes no payment. The request UI is the existing
 * service panel (a Call-staff request with the bill reason; S3 replaces it); once one is open the diner reads only that the bill is requested and to pay at the cashier. Never any staff steps.
 */
export function BillView({ side = false }: { side?: boolean }) {
  const bill = useLive<Bill>((d, id) => d.getBill(id));
  const orders = useLive<Order[]>((d, id) => d.getOrders(id));
  const menu = useLive<MenuItem[]>((d, id) => d.getMenu(id), false);
  const service = useLive<ServiceState>((d, id) => d.getServiceState(id));
  const b = bill.value;
  const refills = viewOrders(orders.value ?? [], menu.value);
  const [asked, setAsked] = useState(false);
  const requested = asked || (service.value?.requests ?? []).some((r) => r.kind === 'call_staff' && r.reason === 'bill_out' && r.status === 'open');
  const empty = b !== null && b.lines.length === 0 && (b.charges ?? []).length === 0 && refills.refillCount === 0;

  return (
    <div>
      {side ? <h3 className="mb-2 font-display text-lg font-bold">Your bill</h3> : <PageTitle hint="What the table has so far.">Your bill</PageTitle>}
      {bill.error ? <ErrorLine>{bill.error}</ErrorLine> : null}
      {bill.loading && !b && !bill.error ? <SkeletonRows rows={3} label="Loading your bill" /> : null}
      {empty ? (
        <EmptyState icon={<Receipt aria-hidden="true" />} title="Nothing to add up yet" hint="Food is added once your server confirms it.">
          <Link href="/menu" className={buttonClass('secondary')}>
            Menu
          </Link>
        </EmptyState>
      ) : null}
      {b && !empty ? (
        <Card className="motion-item">
          <ul className="space-y-2 text-sm">
            {b.lines.map((l, i) => (
              <li key={`${l.name}|${i}`} className="flex justify-between gap-4">
                <span>
                  {l.name} <span className="text-muted-foreground">{`×${l.qty}`}</span>
                  {l.heads ? <span className="text-muted-foreground">{` (${l.heads} heads)`}</span> : null}
                  {l.discount !== undefined && l.discount !== '0.00' ? <span className="block text-xs text-muted-foreground">{`Discount ${peso(l.discount)}`}</span> : null}
                </span>
                <span className="tabular-nums">{peso(l.amount)}</span>
              </li>
            ))}
            {(b.charges ?? []).map((c, i) => (
              <li key={`${c.name}|${i}`} className="flex justify-between gap-4">
                <span>
                  {c.name} <span className="text-muted-foreground">{`×${c.qty}`}</span>
                </span>
                <span className="tabular-nums">{peso(c.amount)}</span>
              </li>
            ))}
          </ul>
          <RefillsRow count={refills.refillCount} totals={refills.refillTotals} />
          {b.discountTotal !== undefined && b.discountTotal !== '0.00' ? (
            <div className="mt-4 flex justify-between border-t border-border pt-4 text-sm">
              <span>Discounts already applied</span>
              <span className="tabular-nums">{peso(b.discountTotal)}</span>
            </div>
          ) : null}
          {(b.loyalty ?? []).map((l, n) => (
            <div key={`${l.name}-${n}`} className="mt-2 flex justify-between text-sm">
              <span>{`Loyalty reward: ${l.name}`}</span>
              <span className="tabular-nums">{`-${peso(l.amount)}`}</span>
            </div>
          ))}
          {b.vatAmount !== undefined ? (
            <div className="mt-2 flex justify-between text-sm text-muted-foreground">
              <span>VAT included</span>
              <span className="tabular-nums">{peso(b.vatAmount)}</span>
            </div>
          ) : null}
          <div className="mt-4 flex justify-between border-t-2 border-foreground pt-2 font-display text-xl font-bold">
            <span>{b.amountDue !== undefined ? 'Total' : 'So far'}</span>
            <span key={b.amountDue ?? b.subtotal} className="motion-pop tabular-nums">
              {peso(b.amountDue ?? b.subtotal)}
            </span>
          </div>
        </Card>
      ) : null}
      <p className="mt-4 text-sm text-muted-foreground">Refills are included in your package. Pay at the cashier. Nothing is charged from your phone.</p>
      {requested ? (
        <Strip tone="ok" className="motion-item mt-4">
          {BILL_REQUESTED}
        </Strip>
      ) : null}
      <div className="mt-4">
        <ServicePanel presetReason="bill_out" onRequested={() => setAsked(true)} />
      </div>
      {side ? null : (
        <Link href="/feedback" className={`${buttonClass('ghost', 'w-full')}`} title="Rate your visit">
          <Star className="h-4 w-4" aria-hidden="true" />
          Rate us
        </Link>
      )}
    </div>
  );
}
