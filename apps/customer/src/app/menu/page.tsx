'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Utensils } from 'lucide-react';
import { RequireSession } from '@/components/app-shell';
import { CallStaffButton } from '@/components/call-staff';
import { CartView } from '@/components/cart-view';
import { PromoBannerCard } from '@/components/promo-banner';
import { Button, EmptyState, SkeletonRows, Stepper, Strip } from '@/components/ui';
import { useCart, useRefillWaitUntil } from '@/data/provider';
import type { MenuItem } from '@/data/types';
import { cartSummary } from '@/lib/cart-view';
import { peso } from '@/lib/format';
import { needsSheet } from '@/lib/menu-pick';
import { MOTION, stagger } from '@/lib/motion';
import { clock } from '@/lib/refill-wait';
import { useCountdown } from '@/lib/use-countdown';
import { useMenu } from '@/lib/use-menu';
import { ItemSheet } from './item-sheet';

const REFILLS = 'Refills';

/** Refills lead (rule 6: it is what a table orders most), every other category keeps the store's order. */
function orderGroups(items: readonly MenuItem[]): [string, MenuItem[]][] {
  const map = new Map<string, MenuItem[]>();
  for (const item of items) map.set(item.category, [...(map.get(item.category) ?? []), item]);
  const all = [...map.entries()];
  return [...all.filter(([n]) => n === REFILLS), ...all.filter(([n]) => n !== REFILLS)];
}

/**
 * T-722 + T-738 rule 6 - the live menu. Package refills first, with a live countdown on the refill button while the server's refill wait runs (never a number written here); category chips
 * stay on screen while the list scrolls; the promo banner closes for the session; the cart bar sits above the tabs, in thumb reach. Rows have a thumbnail and one clear action. A sold-out
 * item stays on the list, greyed, and cannot be added. Prices are display only (the server prices from its own menu).
 */
function MenuScreen() {
  const { cart, addToCart, setCartQty } = useCart();
  const menu = useMenu();
  const waitUntil = useRefillWaitUntil();
  const waitMs = useCountdown(waitUntil);
  const [tab, setTab] = useState<string | null>(null);
  const [sheet, setSheet] = useState<MenuItem | null>(null);

  const groups = useMemo(() => orderGroups(menu.value ?? []), [menu.value]);
  const byId = useMemo(() => new Map((menu.value ?? []).map((m) => [m.id, m])), [menu.value]);
  const current = groups.find(([name]) => name === tab) ?? groups[0];
  const summary = cartSummary(cart.lines, byId);

  return (
    <div className="md:grid md:grid-cols-[minmax(0,1fr)_300px] md:gap-4">
      <div className="min-w-0">
      <h1 className="sr-only">Menu</h1>
      {menu.packageName ? (
        <p className="mb-2 inline-flex max-w-full items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-xs font-semibold text-foreground" aria-label={`Package: ${menu.packageName}`}>
          <span className="text-muted-foreground">Package</span>
          <span className="truncate">{menu.packageName}</span>
        </p>
      ) : null}
      <PromoBannerCard />
      {menu.error && menu.value === null ? (
        <Strip tone="bad" className="mt-4">
          <b>Something went wrong on our side.</b>
          <br />
          {menu.error}
          <div className="mt-4 flex gap-2">
            <Button className="flex-1" onClick={menu.reload}>
              Retry
            </Button>
            <CallStaffButton />
          </div>
        </Strip>
      ) : null}
      {menu.error && menu.value !== null ? (
        <Strip tone="warn" className="mt-4">
          {menu.error} The menu below is from the last time it loaded.
        </Strip>
      ) : null}
      {menu.loading && menu.value === null ? <div className="mt-4"><SkeletonRows rows={5} label="Loading the menu" /></div> : null}
      {!menu.loading && !menu.error && groups.length === 0 ? (
        <EmptyState icon={<Utensils aria-hidden="true" />} title="Nothing here yet" hint="The menu is empty right now. Ask your server." />
      ) : null}

      {groups.length > 0 ? (
        <div className="sticky top-0 z-10 -mx-4 mb-2 mt-2 flex gap-2 overflow-x-auto bg-background px-4 py-2" role="tablist" aria-label="Menu categories">
          {groups.map(([name], idx) => {
            const on = current?.[0] === name;
            return (
              <button
                key={name}
                id={`menu-tab-${idx}`}
                type="button"
                role="tab"
                aria-selected={on}
                aria-controls={`menu-panel-${idx}`}
                tabIndex={on ? 0 : -1}
                onClick={() => setTab(name)}
                onKeyDown={(e) => {
                  let next: number | null = null;
                  if (e.key === 'ArrowRight') next = (idx + 1) % groups.length;
                  else if (e.key === 'ArrowLeft') next = (idx - 1 + groups.length) % groups.length;
                  else if (e.key === 'Home') next = 0;
                  else if (e.key === 'End') next = groups.length - 1;
                  if (next === null) return;
                  e.preventDefault();
                  setTab(groups[next]![0]);
                  e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
                }}
                className={`min-h-[44px] shrink-0 rounded-full border-2 px-4 text-sm font-semibold transition-colors duration-150 ease-out motion-reduce:transition-none ${on ? 'border-foreground bg-foreground text-background' : 'border-border bg-card text-card-foreground'}`}
              >
                {name}
              </button>
            );
          })}
        </div>
      ) : null}

      {current ? (
        <section id={`menu-panel-${Math.max(0, groups.findIndex(([n]) => n === current[0]))}`} role="tabpanel" aria-labelledby={`menu-tab-${Math.max(0, groups.findIndex(([n]) => n === current[0]))}`}>
          <div className="flex items-baseline justify-between pb-2 pt-2">
            <h2 className="font-display text-lg font-bold">{current[0]}</h2>
            <span className="text-sm text-muted-foreground">{current[0] === REFILLS ? 'Included in your package' : 'Billed when confirmed'}</span>
          </div>
          <ul>
            {current[1].map((item, i) => {
              const sheetOnly = needsSheet(item.variants ?? []);
              const only = item.variants?.[0];
              const pick = only ? { variantId: only.id } : undefined;
              const inCart = cart.lines.filter((l) => l.itemId === item.id).reduce((n, l) => n + l.qty, 0);
              const qty = !sheetOnly ? (cart.lines.find((l) => l.itemId === item.id && (l.variantId ?? '') === (pick?.variantId ?? '') && !l.optionIds?.length)?.qty ?? 0) : 0;
              const refill = item.kind === 'refill';
              const waiting = refill && waitMs > 0 && inCart === 0;
              const oneOnly = refill && item.side !== true;
              const sub = item.soldOut
                ? ''
                : waiting
                  ? `Next refill in ${clock(waitMs)}`
                  : refill
                    ? `Included${inCart > 0 ? ` · ${inCart} ordered` : ' · refill'}`
                    : `${(item.variants?.length ?? 0) > 1 ? 'From ' : ''}${peso(item.price)}${inCart > 0 ? ` · ${inCart} in cart` : ''}`;
              return (
                <li key={item.id} aria-label={item.name} style={stagger(i)} className={`motion-item flex min-h-20 items-center gap-4 border-b border-border py-2 last:border-b-0 ${item.soldOut ? 'opacity-60' : ''}`}>
                  {item.photoUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed redirect from our own route; next/image would cache and proxy it
                    <img src={item.photoUrl} alt="" loading="lazy" className="h-14 w-14 shrink-0 rounded-2xl object-cover" />
                  ) : (
                    <span aria-hidden="true" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-thumb text-thumb-foreground">
                      <Utensils className="h-5 w-5" />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold leading-tight">{item.name}</p>
                    {sub ? <p className="text-sm text-muted-foreground">{sub}</p> : null}
                    {item.description && !item.soldOut ? <p className="line-clamp-1 text-sm text-muted-foreground">{item.description}</p> : null}
                  </div>
                  {item.soldOut ? (
                    <span className="rounded-full bg-warn-tint p-2 text-xs font-bold text-warn">Sold out</span>
                  ) : waiting ? (
                    <Button variant="secondary" disabled title={`Next refill in ${clock(waitMs)}`} aria-label={`${item.name}: next refill in ${clock(waitMs)}`} className="tabular-nums">
                      {clock(waitMs)}
                    </Button>
                  ) : !sheetOnly && qty > 0 ? (
                    <span className={MOTION.bump} key={qty}>
                      <Stepper red value={qty} label={item.name} moreDisabled={oneOnly && qty >= 1} onLess={() => setCartQty(item.id, qty - 1, pick)} onMore={() => addToCart(item.id, pick)} />
                    </span>
                  ) : (
                    <Button
                      variant="outline"
                      title={refill ? `Order a refill of ${item.name}` : `Add ${item.name}`}
                      aria-label={refill ? `Order a refill of ${item.name}` : `Add ${item.name}`}
                      onClick={() => (sheetOnly ? setSheet(item) : addToCart(item.id, pick))}
                    >
                      {refill ? 'Order refill' : 'Add'}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {summary.count > 0 ? (
        <div className="fixed inset-x-0 bottom-16 md:hidden z-20 pb-[env(safe-area-inset-bottom)]">
          <div className="mx-auto max-w-md px-2 md:max-w-2xl">
            <div key={summary.count} className={`${MOTION.bump} flex min-h-14 items-center justify-between gap-4 rounded-full bg-foreground py-2 pl-4 pr-2 text-background`}>
              <div className="leading-tight">
                <b className="font-display text-base">
                  {summary.count} item{summary.count === 1 ? '' : 's'}
                </b>
                <span className="block text-sm opacity-90">{summary.addOns > 0 ? peso(summary.total) : 'Included'}</span>
              </div>
              <Link href="/cart" aria-label="Open your cart" title="Open your cart" className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-primary px-4 font-display text-base font-bold text-primary-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                Cart
              </Link>
            </div>
          </div>
        </div>
      ) : null}

      </div>
      <aside aria-label="Your order" className="hidden border-l border-border md:block">
        <div className="sticky top-0">
          <CartView panel />
        </div>
      </aside>

      {sheet ? (
        <ItemSheet
          item={sheet}
          waitMs={waitMs}
          onClose={() => setSheet(null)}
          onAdd={(p, n) => {
            for (let i = 0; i < n; i++) addToCart(sheet.id, p);
            setSheet(null);
          }}
        />
      ) : null}
    </div>
  );
}

export default function Page() {
  return (
    <RequireSession>
      <MenuScreen />
    </RequireSession>
  );
}
