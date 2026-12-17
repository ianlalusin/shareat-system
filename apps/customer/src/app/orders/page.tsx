'use client';

import Link from 'next/link';
import { Timer } from 'lucide-react';
import { RequireSession } from '@/components/app-shell';
import { BillView } from '@/components/bill-view';
import { RefillsRow } from '@/components/refills-row';
import { ServicePanel } from '@/components/service-panel';
import { Button, buttonClass, EmptyState, PageTitle, SkeletonRows, Strip } from '@/components/ui';
import { useDemoControls } from '@/data/provider';
import type { MenuItem, Order } from '@/data/types';
import { isInProgress, STEPS4, stepOf4 } from '@/lib/order-steps';
import { stagger } from '@/lib/motion';
import { viewOrders, type NumberedOrder } from '@/lib/order-view';
import { useLive } from '@/lib/use-live';

/** "7:42 pm" in the phone's own clock. */
const timeOf = (ms: number): string => new Date(ms).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' }).toLowerCase();

/** The four-step line (T-738 rule 9): steps before the current one are green, the current one is lit, the rest wait. It fills in over 300 ms (transition, gated for reduced motion). */
function StatusLine({ step, served }: { step: number; served: boolean }) {
  return (
    <ol className="mt-2 grid grid-cols-4" aria-label="Progress">
      {STEPS4.map((s, n) => {
        const done = served || n < step;
        const now = !served && n === step;
        return (
          <li key={s} aria-current={now ? 'step' : undefined} className={`relative flex flex-col items-center gap-2 text-center text-xs font-semibold ${done || now ? 'text-foreground' : 'text-muted-foreground'}`}>
            {n > 0 ? <span aria-hidden="true" className={`absolute left-[-50%] top-3 h-[3px] w-full transition-colors duration-300 ease-out motion-reduce:transition-none ${done || now ? 'bg-ok' : 'bg-muted'}`} /> : null}
            <span
              aria-hidden="true"
              className={`relative z-[1] h-[26px] w-[26px] rounded-full border-2 border-card transition-colors duration-300 ease-out motion-reduce:transition-none ${done ? 'bg-ok' : now ? 'bg-gold ring-4 ring-warn-tint' : 'bg-muted'}`}
            />
            {s}
          </li>
        );
      })}
    </ol>
  );
}

/** Why an order that did not happen did not: the reason staff gave if there is one, and that nothing was charged. */
function EndedNote({ order, n }: { order: Order; n: number }) {
  const what = order.status === 'declined' ? 'declined' : order.status === 'expired' ? 'expired' : 'cancelled';
  return (
    <Strip tone="bad" className="mt-2">
      <b>{`Order ${n} was ${what}.`}</b>
      <br />
      {order.declineReason ? `${order.declineReason} ` : order.status === 'expired' ? 'Nobody confirmed it in time. ' : ''}
      You were not charged.
    </Strip>
  );
}

function OrderCard({ row, i, names, onAdvance }: { row: NumberedOrder; i: number; names: Map<string, string>; onAdvance?: (id: string) => void }) {
  const { order, n } = row;
  const step = stepOf4(order.status);
  const refill = order.kind === 'refill';
  return (
    <li style={stagger(i)} className="motion-item border-b border-border py-4 last:border-b-0">
      <div className="flex items-baseline justify-between gap-2">
        <b className="font-display text-base">{`Order ${n}`}</b>
        <span className="text-sm text-muted-foreground">{timeOf(order.placedAt)}</span>
      </div>
      {step !== null ? <StatusLine step={step} served={order.status === 'served'} /> : null}
      <ul className="mt-2 grid gap-2 text-sm">
        {order.lines.map((l) => (
          <li key={`${l.itemId}|${l.variantId ?? ''}|${(l.optionIds ?? []).join(',')}`} className="flex justify-between gap-2">
            <span>{`${l.label ?? names.get(l.itemId) ?? 'Item'} ×${l.qty}`}</span>
            {refill ? <span className="rounded-full bg-muted px-2 text-xs font-semibold text-muted-foreground">refill</span> : null}
          </li>
        ))}
      </ul>
      {step === null ? <EndedNote order={order} n={n} /> : null}
      {order.status === 'waiting' ? <p className="mt-2 text-xs text-muted-foreground">Your server confirms it at the table.</p> : null}
      {onAdvance && (order.status === 'preparing' || order.status === 'partly_served') ? (
        <Button variant="secondary" className="mt-2 w-full" title="Demo: advance this order" onClick={() => onAdvance(order.orderId)}>
          Advance
        </Button>
      ) : null}
    </li>
  );
}

function OrdersScreen() {
  const demo = useDemoControls();
  const orders = useLive<Order[]>((d, id) => d.getOrders(id));
  const menu = useLive<MenuItem[]>((d, id) => d.getMenu(id), false);
  const names = new Map((menu.value ?? []).map((m) => [m.id, m.name]));
  const view = viewOrders(orders.value ?? [], menu.value);
  const progress = view.rows.filter((r) => isInProgress(r.order.status));
  const done = view.rows.filter((r) => !isInProgress(r.order.status));
  const nothing = !orders.loading && !orders.error && view.rows.length === 0 && view.refillCount === 0;
  const advance = demo ? (id: string) => void demo.advanceOrder(id) : undefined;

  return (
    <div className="md:grid md:grid-cols-2 md:gap-4">
      <div className="min-w-0">
        <PageTitle>Orders</PageTitle>
        <div className="md:hidden">
          <ServicePanel />
        </div>
        {orders.error ? (
          <Strip tone="bad">
            <b>Something went wrong on our side.</b>
            <br />
            {orders.error}
          </Strip>
        ) : null}
        {orders.loading && !orders.value && !orders.error ? <SkeletonRows rows={3} label="Loading your orders" /> : null}
        {nothing ? (
          <EmptyState icon={<Timer aria-hidden="true" />} title="Nothing ordered yet" hint="Your server's package order and your own add-ons show up here.">
            <Link href="/menu" className={buttonClass()}>
              Menu
            </Link>
          </EmptyState>
        ) : null}
        {progress.length > 0 ? (
          <section aria-label="In progress">
            <h3 className="pt-2 font-display text-lg font-bold">In progress</h3>
            <ul>
              {progress.map((r, i) => (
                <OrderCard key={r.order.orderId} row={r} i={i} names={names} onAdvance={advance} />
              ))}
            </ul>
          </section>
        ) : null}
        {done.length > 0 || view.refillCount > 0 ? (
          <section aria-label="Done">
            <h3 className="pt-2 font-display text-lg font-bold">Done</h3>
            <ul>
              {done.map((r, i) => (
                <OrderCard key={r.order.orderId} row={r} i={i} names={names} />
              ))}
            </ul>
            <RefillsRow count={view.refillCount} totals={view.refillTotals} />
          </section>
        ) : null}
      </div>
      <aside aria-label="Your bill" className="hidden border-l border-border pl-4 md:block">
        <BillView side />
      </aside>
    </div>
  );
}

export default function Page() {
  return (
    <RequireSession>
      <OrdersScreen />
    </RequireSession>
  );
}
