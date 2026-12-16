'use client';

import { useMemo, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { RequireSession } from '@/components/app-shell';
import { Button, ErrorLine, PageTitle } from '@/components/ui';
import { useCart, useSession } from '@/data/provider';
import type { MenuItem } from '@/data/types';
import { peso } from '@/lib/format';
import { needsSheet } from '@/lib/menu-pick';
import { useMenu } from '@/lib/use-menu';
import { OptionSheet } from './option-sheet';

/**
 * T-722 - the live menu (v1's layout): category tabs, item cards with an optional square photo, an option sheet. The store's own menu, kept fresh by a 30-second hash check.
 * A sold-out item stays on the list, greyed, and cannot be added. A card with no photo is a clean text card. Prices are display only.
 */
function MenuScreen() {
  const { session } = useSession();
  const { cart, addToCart, setCartQty } = useCart();
  const menu = useMenu();
  const [tab, setTab] = useState<string | null>(null);
  const [sheet, setSheet] = useState<MenuItem | null>(null);

  const groups = useMemo(() => {
    const map = new Map<string, MenuItem[]>();
    for (const item of menu.value ?? []) map.set(item.category, [...(map.get(item.category) ?? []), item]);
    return [...map.entries()];
  }, [menu.value]);
  const current = groups.find(([name]) => name === tab) ?? groups[0];

  return (
    <div>
      <PageTitle hint={session ? `${session.store.name} - ${session.tableLabel}` : undefined}>Menu</PageTitle>
      {menu.error ? <ErrorLine>{menu.error}</ErrorLine> : null}
      {menu.loading ? <p className="py-4 text-center text-sm text-muted-foreground">Loading the menu...</p> : null}
      {!menu.loading && !menu.error && groups.length === 0 ? <p className="py-4 text-center text-sm text-muted-foreground">Nothing to order from here right now. Ask your server.</p> : null}
      {groups.length > 0 ? (
        <div className="sticky top-0 z-10 -mx-1 mb-2 flex gap-2 overflow-x-auto bg-background px-2 py-2" role="tablist" aria-label="Menu categories">
          {groups.map(([name]) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={current?.[0] === name}
              onClick={() => setTab(name)}
              className={`min-h-[44px] shrink-0 rounded-md border px-2 text-sm font-semibold ${current?.[0] === name ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-secondary text-secondary-foreground'}`}
            >
              {name}
            </button>
          ))}
        </div>
      ) : null}
      {current ? (
        <section aria-label={current[0]} className="space-y-2">
          {current[1].map((item) => {
            const plain = !needsSheet(item.variants ?? []);
            const only = item.variants?.[0];
            const pick = only ? { variantId: only.id } : undefined;
            const qty = plain ? (cart.lines.find((l) => l.itemId === item.id && (l.variantId ?? '') === (pick?.variantId ?? '') && !l.optionIds?.length)?.qty ?? 0) : 0;
            return (
              <article key={item.id} aria-label={item.name} className={`motion-item flex items-center gap-2 rounded-lg border border-border bg-card p-2 text-card-foreground ${item.soldOut ? 'opacity-60' : ''}`}>
                {item.photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed redirect from our own route; next/image would cache and proxy it
                  <img src={item.photoUrl} alt="" loading="lazy" className="h-16 w-16 shrink-0 rounded-md object-cover" />
                ) : null}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">{item.name}</p>
                  {item.description ? <p className="line-clamp-2 text-xs text-muted-foreground">{item.description}</p> : null}
                  <p className="text-sm text-muted-foreground">{item.soldOut ? 'Sold out' : item.kind === 'refill' ? 'Included' : `${(item.variants?.length ?? 0) > 1 ? 'From ' : ''}${peso(item.price)}`}</p>
                </div>
                {item.soldOut ? (
                  <Button variant="secondary" disabled aria-label={`${item.name} is sold out`}>
                    Sold out
                  </Button>
                ) : plain && qty > 0 ? (
                  <div className="flex items-center gap-2">
                    <Button variant="secondary" aria-label={`One less ${item.name}`} className="w-11 px-0" onClick={() => setCartQty(item.id, qty - 1, pick)}>
                      <Minus className="h-4 w-4" />
                    </Button>
                    <span key={qty} className="motion-pop w-6 text-center font-semibold">
                      {qty}
                    </span>
                    <Button aria-label={`One more ${item.name}`} className="w-11 px-0" onClick={() => addToCart(item.id, pick)}>
                      <Plus className="h-4 w-4" />
                    </Button>
                  </div>
                ) : (
                  <Button aria-label={`Add ${item.name}`} onClick={() => (plain ? addToCart(item.id, pick) : setSheet(item))}>
                    Add
                  </Button>
                )}
              </article>
            );
          })}
        </section>
      ) : null}
      {sheet ? (
        <OptionSheet
          item={sheet}
          onClose={() => setSheet(null)}
          onAdd={(p) => {
            addToCart(sheet.id, p);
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
