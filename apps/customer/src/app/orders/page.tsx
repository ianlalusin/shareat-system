'use client';

import Link from 'next/link';
import { RequireSession } from '@/components/app-shell';
import { ServicePanel } from '@/components/service-panel';
import { Button, Card, ErrorLine, PageTitle } from '@/components/ui';
import { useDemoControls } from '@/data/provider';
import type { MenuItem, Order, OrderStatus } from '@/data/types';
import { STEPS, stepOf } from '@/lib/order-steps';
import { useLive } from '@/lib/use-live';

/** T-733 rule 1: a phone order is Sent, then Confirmed, then Served (or Partly served), or Declined (with the reason) or Expired. The sample app's kitchen steps keep their own words. */
const STATUS_LABEL: Record<OrderStatus, string> = {
  waiting: 'Sent',
  confirmed: 'Confirmed',
  declined: 'Declined',
  expired: 'Expired',
  preparing: 'Preparing',
  partly_served: 'Partly served',
  served: 'Served',
  cancelled: 'Cancelled',
};

const STATUS_STYLE: Record<OrderStatus, string> = {
  waiting: 'bg-primary/20',
  confirmed: 'bg-secondary',
  declined: 'bg-destructive/15 text-destructive',
  expired: 'bg-muted text-muted-foreground',
  preparing: 'bg-primary/20',
  partly_served: 'bg-primary/40',
  served: 'bg-secondary',
  cancelled: 'bg-destructive/15 text-destructive',
};

function OrdersScreen() {
  const demo = useDemoControls();
  const orders = useLive<Order[]>((d, id) => d.getOrders(id));
  const menu = useLive<MenuItem[]>((d, id) => d.getMenu(id), false);
  const nameOf = new Map((menu.value ?? []).map((m) => [m.id, m.name]));
  const list = [...(orders.value ?? [])].reverse();

  return (
    <div>
      <PageTitle hint="Updates show up here when your server confirms or the kitchen serves.">Your orders</PageTitle>
      <ServicePanel />
      {orders.error ? <ErrorLine>{orders.error}</ErrorLine> : null}
      {!orders.loading && list.length === 0 && !orders.error ? (
        <Card className="text-center">
          <p className="font-semibold">No orders yet</p>
          <Link href="/menu" className="mt-3 inline-block">
            <span className="inline-flex min-h-[44px] items-center rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground">Browse the menu</span>
          </Link>
        </Card>
      ) : null}
      <div className="space-y-3">
        {list.map((order, i) => (
          <Card key={order.orderId} className="motion-item">
            <div className="flex items-center justify-between">
              <p className="font-semibold">{order.kind === 'refill' ? 'Refill' : 'Order'} {list.length - i}</p>
              <span key={order.status} className={`motion-pop rounded-full px-3 py-2 text-xs font-semibold ${STATUS_STYLE[order.status]}`}>
                {STATUS_LABEL[order.status]}
              </span>
            </div>
            {stepOf(order.status) !== null ? (
              <ol className="mt-2 flex gap-2 text-xs" aria-label="Progress">
                {STEPS.map((s, n) => (
                  <li key={s} aria-current={n === stepOf(order.status) ? 'step' : undefined} className={`flex-1 rounded-full px-2 py-2 text-center ${n <= (stepOf(order.status) ?? 0) ? 'bg-primary/20 font-semibold' : 'bg-muted text-muted-foreground'}`}>
                    {s}
                  </li>
                ))}
              </ol>
            ) : null}
            <ul className="mt-2 space-y-2 text-sm">
              {order.lines.map((l) => (
                <li key={`${l.itemId}|${l.variantId ?? ''}|${(l.optionIds ?? []).join(',')}`} className="flex justify-between gap-2">
                  <span>{l.label ?? nameOf.get(l.itemId) ?? 'Item'}</span>
                  <span className="text-muted-foreground">x {l.qty}</span>
                </li>
              ))}
            </ul>
            {order.status === 'declined' && order.declineReason ? <p className="mt-2 text-sm text-destructive">{order.declineReason}</p> : null}
            {order.status === 'waiting' ? <p className="mt-2 text-xs text-muted-foreground">Your server will confirm it at the table.</p> : null}
            {demo && (order.status === 'preparing' || order.status === 'partly_served') ? (
              <Button variant="secondary" className="mt-3 w-full" onClick={() => void demo.advanceOrder(order.orderId)}>
                Demo: advance
              </Button>
            ) : null}
          </Card>
        ))}
      </div>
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
