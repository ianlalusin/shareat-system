'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Check, Utensils, X } from 'lucide-react';
import { Button, buttonClass, EmptyState, Stepper, Strip } from './ui';
import { useCart, useCustomerData, useRefillWaitUntil, useSession } from '@/data/provider';
import type { MenuItem, OrderLine } from '@/data/types';
import { cartSummary, lineUnit } from '@/lib/cart-view';
import { lineKey, toOrderLines } from '@/lib/cart';
import { peso } from '@/lib/format';
import { newUuid } from '@/lib/ids';
import { MOTION, stagger } from '@/lib/motion';
import { clock } from '@/lib/refill-wait';
import { useCountdown } from '@/lib/use-countdown';
import { useLive } from '@/lib/use-live';
import { useOnline } from '@/lib/use-online';

type Kind = 'addon' | 'refill';
/** After a send the "Sent" card shows this long, then the Orders screen opens (a tap on its button goes sooner). */
const SENT_HOLD_MS = 1600;

/** The size and choices of a line in words ("Large, Spicy"), from the menu the phone already holds. Empty when there is nothing to say. */
function lineNote(item: MenuItem | undefined, line: OrderLine): string {
  const v = item?.variants?.find((x) => x.id === line.variantId);
  if (!v) return '';
  const picked = new Set(line.optionIds ?? []);
  const names = v.optionGroups.flatMap((g) => g.values.filter((o) => picked.has(o.id)).map((o) => o.name));
  return [(item?.variants?.length ?? 0) > 1 ? v.label : null, ...names].filter((x): x is string => !!x).join(', ');
}

/**
 * T-723 + T-738 rule 8 - the cart, its own screen with ONE red button and a line saying what happens next. Sending does NOT order food: it ASKS the store. A server confirms the request at the table
 * (it is added to the bill when they do); until then it is "Waiting for staff" on Orders. Add-ons and refills go as two separate requests (the store handles them differently). One id per kind per
 * attempt: a retry after a bad connection reuses it, so the store never gets two orders. A refill meat is one at a time. The phone never sends or shows a price it decided: the figures are the menu's, display only.
 */
export function CartView({ panel = false }: { panel?: boolean }) {
  const router = useRouter();
  const data = useCustomerData();
  const online = useOnline();
  const { session } = useSession();
  const { cart, addToCart, setCartQty, clearCart, removeFromCart } = useCart();
  const menu = useLive<MenuItem[]>((d, id) => d.getMenu(id), false);
  const waitUntil = useRefillWaitUntil();
  const waitMs = useCountdown(waitUntil);
  // `cooldown` travels with the error: the boxes below follow the error itself, never the running countdown (which belongs to an earlier try).
  const [error, setError] = useState<{ text: string; cooldown: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [addOnsSent, setAddOnsSent] = useState(false); // the add-ons went through but the refills after them did not
  // The id belongs to exactly these lines: a retry of the same lines keeps it, changed lines are a new order.
  const requestIds = useRef<Partial<Record<Kind, { lines: string; id: string }>>>({});
  useEffect(() => {
    if (!sent) return;
    // Full screen: Orders opens by itself. Side panel (tablet): the panel just clears for the next order.
    const t = window.setTimeout(() => (panel ? setSent(false) : router.push('/orders')), SENT_HOLD_MS);
    return () => window.clearTimeout(t);
  }, [sent, router, panel]);

  const byId = new Map((menu.value ?? []).map((m) => [m.id, m]));
  const kindOf = (l: OrderLine): Kind => byId.get(l.itemId)?.kind ?? 'addon';
  const sections = (['addon', 'refill'] as const).map((kind) => ({ kind, lines: cart.lines.filter((l) => kindOf(l) === kind) })).filter((s) => s.lines.length > 0);
  const summary = cartSummary(cart.lines, byId);
  const refillOnly = sections.length === 1 && sections[0]?.kind === 'refill';
  const refillWaiting = waitMs > 0 && sections.some((s) => s.kind === 'refill');

  async function send() {
    if (!session || busy || cart.lines.length === 0) return;
    setBusy(true);
    setError(null);
    setAddOnsSent(false);
    let allSent = true;
    const done: OrderLine[] = [];
    for (const s of sections) {
      const lines = toOrderLines({ lines: s.lines });
      const key = JSON.stringify(lines);
      const known = requestIds.current[s.kind];
      const id = known?.lines === key ? known.id : newUuid();
      requestIds.current[s.kind] = { lines: key, id };
      const r = await data.placeOrder(session.sessionId, lines, id, s.kind);
      if (!r.ok) {
        setError({ text: r.reason, cooldown: r.retryAfterMs !== undefined });
        allSent = false;
        break;
      }
      delete requestIds.current[s.kind];
      done.push(...s.lines);
    }
    // What was sent leaves the cart at once, or the next press would order and bill it again.
    if (!allSent && done.length > 0) {
      for (const l of done) removeFromCart(l.itemId, l);
      setAddOnsSent(true);
    }
    setBusy(false);
    if (allSent) {
      clearCart();
      setSent(true);
    }
  }

  if (sent) {
    return (
      <div className="pt-4">
        <div className="flex flex-col items-center gap-2 px-4 py-8 text-center" aria-live="polite">
          <span className={`${MOTION.checkPop} flex h-20 w-20 items-center justify-center rounded-full bg-ok text-primary-foreground`}>
            <Check className="h-10 w-10" strokeWidth={3} aria-hidden="true" />
          </span>
          <p className="mt-2 font-display text-2xl font-bold">Sent to your server</p>
          <p className="max-w-[30ch] text-sm text-muted-foreground">They will confirm it at your table. You can follow it on Orders.</p>
          <Button className="mt-4" title="See your orders" onClick={() => router.push('/orders')}>
            Orders
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className={`flex flex-col ${panel ? '' : 'min-h-dvh'}`}>
      <header className="flex min-h-14 items-center justify-between gap-2 py-2 pl-4 pr-2">
        <h1 className={`font-display font-bold leading-tight ${panel ? 'text-lg' : 'text-2xl'}`}>Your order</h1>
        {panel ? null : (
          <Link href="/menu" aria-label="Close cart" title="Close cart" className="inline-flex h-11 w-11 items-center justify-center rounded-full hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <X className="h-5 w-5" aria-hidden="true" />
          </Link>
        )}
      </header>

      {cart.lines.length === 0 ? (
        <div className="flex-1">
          {!online ? (
            <Strip tone="off" className="mb-4">
              No signal. Your order is saved here.
            </Strip>
          ) : null}
          <EmptyState icon={<Utensils aria-hidden="true" />} title="Your order is empty" hint="Add something from the menu and it shows up here.">
            <Link href="/menu" className={buttonClass('secondary')}>
              Menu
            </Link>
          </EmptyState>
        </div>
      ) : (
        <>
          <div className="flex-1 px-4 pb-4">
            <p className="text-sm text-muted-foreground">Check this over before it goes to the kitchen.</p>
            <ul className="mt-2">
              {cart.lines.map((line, i) => {
                const item = byId.get(line.itemId);
                const unit = lineUnit(item, line);
                const oneOnly = item?.kind === 'refill' && item.side !== true; // a meat refill is one at a time
                const note = lineNote(item, line);
                return (
                  <li key={lineKey(line)} style={stagger(i)} className="motion-item flex min-h-20 items-center justify-between gap-4 border-b border-border py-2 last:border-b-0">
                    <div className="min-w-0">
                      <p className="font-semibold leading-tight">{item?.name ?? 'Item'}</p>
                      {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
                    </div>
                    <div className="flex flex-col items-end gap-2">
                      <span className="text-sm font-semibold tabular-nums">{item ? (unit === null ? 'Included' : peso(unit)) : ''}</span>
                      <Stepper value={line.qty} label={item?.name ?? 'item'} moreDisabled={oneOnly && line.qty >= 1} onLess={() => setCartQty(line.itemId, line.qty - 1, line)} onMore={() => addToCart(line.itemId, line)} />
                    </div>
                  </li>
                );
              })}
            </ul>

            <dl className="mt-4 text-base">
              {summary.addOns > 0 ? (
                <div className="flex justify-between py-2">
                  <dt>Add-ons</dt>
                  <dd className="tabular-nums">{peso(summary.total)}</dd>
                </div>
              ) : null}
              {summary.refills > 0 ? (
                <div className="flex justify-between py-2">
                  <dt>Refills</dt>
                  <dd>Included</dd>
                </div>
              ) : null}
              <div className="mt-2 flex justify-between border-t-2 border-foreground pt-2 font-display text-xl font-bold">
                <dt>To bill</dt>
                <dd className="tabular-nums">{peso(summary.total)}</dd>
              </div>
            </dl>

            {addOnsSent ? (
              <Strip tone="ok" className="mt-4">
                Your add-ons were sent to your server.
              </Strip>
            ) : null}
            {refillWaiting ? (
              <Strip tone="warn" className="mt-4">
                <b>Next refill in {clock(waitMs)}.</b>
                <br />
                Your last one is on its way to the table.
              </Strip>
            ) : null}
            {error && !error.cooldown ? (
              <div className="motion-item mt-4">
                <Strip tone="bad">
                  <b>{addOnsSent ? 'Your refills were not sent.' : 'Your order was not sent.'}</b>
                  <br />
                  {error.text}
                </Strip>
              </div>
            ) : null}
            {error?.cooldown && !refillWaiting ? (
              <Strip tone="warn" className="mt-4">
                {error.text}
              </Strip>
            ) : null}
          </div>

          <div className="sticky bottom-0 border-t border-border bg-card p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            {!online ? (
              <Strip tone="off" className="mb-4">
                No signal. Your order is saved here.
              </Strip>
            ) : null}
            <p className="mb-4 text-sm text-muted-foreground">Your server confirms it, then it is on your bill. Final total at the cashier.</p>
            <Button
              className="w-full"
              title={online ? 'Send your order to your server' : 'Send when you are back online'}
              onClick={() => void send()}
              disabled={busy || !online || (refillOnly && refillWaiting)}
            >
              {busy ? 'Sending...' : 'Send order'}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
