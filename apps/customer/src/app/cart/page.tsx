'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Check, Minus, Plus, Trash2 } from 'lucide-react';
import { RequireSession } from '@/components/app-shell';
import { Button, Card, ErrorLine, PageTitle } from '@/components/ui';
import { useCart, useCustomerData, useSession } from '@/data/provider';
import type { MenuItem, OrderLine } from '@/data/types';
import { newId } from '@/lib/ids';
import { peso } from '@/lib/format';
import { lineKey, toOrderLines } from '@/lib/cart';
import { useLive } from '@/lib/use-live';

type Kind = 'addon' | 'refill';
const SECTION: Record<Kind, string> = { addon: 'Add-ons', refill: 'Refills' };
/** After a send the "Sent" card shows this long, then the Orders screen opens (a tap on its button goes sooner). */
const SENT_HOLD_MS = 1600;

/**
 * T-723 - the cart. Sending does NOT order food: it ASKS the store. A server confirms the request at the table (it is added to the bill when they do); until then it is "Waiting for staff" on
 * the Orders screen. Add-ons and refills go as two separate requests (the store handles them differently). One id per kind per attempt: a retry after a bad connection reuses it, so the
 * store never gets two orders (a kind that already went through is simply recognised again). A refill meat is one at a time (the store says so too); the phone never sends or shows a price it decided.
 */
function CartScreen() {
  const router = useRouter();
  const data = useCustomerData();
  const { session } = useSession();
  const { cart, addToCart, setCartQty, removeFromCart, clearCart } = useCart();
  const menu = useLive<MenuItem[]>((d, id) => d.getMenu(id), false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const requestIds = useRef<Partial<Record<Kind, string>>>({});
  // A changed cart is a new order, so it must get new ids.
  useEffect(() => {
    requestIds.current = {};
  }, [cart]);
  useEffect(() => {
    if (!sent) return;
    const t = window.setTimeout(() => router.push('/orders'), SENT_HOLD_MS);
    return () => window.clearTimeout(t);
  }, [sent, router]);

  const byId = new Map((menu.value ?? []).map((m) => [m.id, m]));
  const kindOf = (l: OrderLine): Kind => byId.get(l.itemId)?.kind ?? 'addon';
  const sections = (['addon', 'refill'] as const).map((kind) => ({ kind, lines: cart.lines.filter((l) => kindOf(l) === kind) })).filter((s) => s.lines.length > 0);

  async function send() {
    if (!session || busy || cart.lines.length === 0) return;
    setBusy(true);
    setError(null);
    let allSent = true;
    for (const s of sections) {
      const id = (requestIds.current[s.kind] ??= newId('req'));
      const r = await data.placeOrder(session.sessionId, toOrderLines({ lines: s.lines }), id, s.kind);
      if (!r.ok) {
        setError(r.reason);
        allSent = false;
        break;
      }
    }
    setBusy(false);
    if (allSent) {
      clearCart();
      setSent(true);
    }
  }

  if (sent) {
    return (
      <Card className="motion-pop mt-4 text-center" aria-live="polite">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <Check className="h-6 w-6" />
        </span>
        <p className="mt-2 font-semibold">Sent to your server</p>
        <p className="mt-1 text-sm text-muted-foreground">They will confirm it at your table. You can follow it on Orders.</p>
        <Button className="mt-4 w-full" onClick={() => router.push('/orders')}>
          See my orders
        </Button>
      </Card>
    );
  }

  if (cart.lines.length === 0) {
    return (
      <Card className="mt-4 text-center">
        <p className="font-semibold">Your cart is empty</p>
        <p className="mt-1 text-sm text-muted-foreground">Add something from the menu.</p>
        <Link href="/menu" className="mt-4 inline-block">
          <span className="inline-flex min-h-[44px] items-center rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground">Back to the menu</span>
        </Link>
      </Card>
    );
  }

  return (
    <div>
      <PageTitle hint="Your server confirms it at the table. It is added to your bill when they do.">Your cart</PageTitle>
      {sections.map((s) => (
        <section key={s.kind} aria-label={SECTION[s.kind]} className="mb-3">
          {sections.length > 1 ? <h3 className="px-1 pb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{SECTION[s.kind]}</h3> : null}
          <div className="space-y-2">
            {s.lines.map((line) => {
              const item = byId.get(line.itemId);
              const oneOnly = item?.kind === 'refill' && item.side !== true; // a meat refill is one at a time
              return (
                <Card key={lineKey(line)} className="motion-item flex items-center justify-between gap-3 p-3">
                  <div>
                    <p className="font-medium">{item?.name ?? 'Item'}</p>
                    <p className="text-sm text-muted-foreground">{item ? (item.kind === 'refill' ? 'Included' : peso(item.price)) : ''}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button variant="secondary" aria-label="One less" className="w-11 px-0" onClick={() => setCartQty(line.itemId, line.qty - 1, line)}>
                      <Minus className="h-4 w-4" />
                    </Button>
                    <span key={line.qty} className="motion-pop w-6 text-center font-semibold">
                      {line.qty}
                    </span>
                    <Button variant="secondary" aria-label="One more" className="w-11 px-0" disabled={oneOnly && line.qty >= 1} onClick={() => addToCart(line.itemId, line)}>
                      <Plus className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" aria-label="Remove" className="w-11 px-0" onClick={() => removeFromCart(line.itemId, line)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        </section>
      ))}
      <p className="mt-3 text-sm text-muted-foreground">Prices are set by the store when your server confirms.</p>
      {error ? (
        <div className="motion-item mt-3">
          <ErrorLine>{error}</ErrorLine>
        </div>
      ) : null}
      <Button className="mt-4 w-full" onClick={() => void send()} disabled={busy}>
        {busy ? 'Sending...' : sections.length > 1 ? 'Send to my server' : sections[0]?.kind === 'refill' ? 'Ask for a refill' : 'Send to my server'}
      </Button>
    </div>
  );
}

export default function Page() {
  return (
    <RequireSession>
      <CartScreen />
    </RequireSession>
  );
}
