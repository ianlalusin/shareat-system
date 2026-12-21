'use client';

/**
 * T-671 S5 - "Add items" on a server's phone (v1's AddonsPOSModal): add-ons / a la carte to the OPEN table picked on the Refills tab, never a package. The menu comes from a
 * Server Action (a phone holds no snapshot); the picker is the till's own MenuPicker with packages hidden, behind a search box for a long list. Send is one `addLines`
 * (`addAddonsAction`) on a phone (needs the internet), or ONE `lines.added` outbox event on the paired tablet (works offline, like the till; v1 adds add-ons offline); the server prices it and judges the right. A resend after a lost answer carries the SAME line ids, so it is never written twice.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Banner } from '@/components/ui';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import { newDeviceId } from '../_orders/ids';
import { ItemsSoFar, ItemsSoFarTotal } from '../_orders/ItemsSoFar';
import { MenuPicker } from '../_orders/MenuPicker';
import type { MenuLike } from '../_orders/menu-filter';
import type { CartLine } from '../_orders/payloads';
import { addAddonsAction, addonMenuAction } from '../refills/actions';
import { usePos } from '../_shell/pos-context';
import { actingPersonId, addLinesEvent, submitPosEvent } from '../_orders/payloads';
import { addonLines, addonMenu } from './addons';
import { queueOf } from '../_shell/offline-flag';

// Plain literals: the touch-target census reads them.
const SEND = 'min-h-16 w-full inline-flex items-center justify-center rounded-full border border-transparent bg-brand px-6 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:bg-surface-border disabled:text-muted disabled:cursor-not-allowed';
const CLOSE = 'min-h-12 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface px-5 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const FIELD = 'min-h-12 w-full rounded-2xl border border-field-border bg-field px-4 text-base text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

export function PhoneAddons({ storeId, sessionId, label, onClose, onSent }: { storeId: string; sessionId: string; label: string; onClose: () => void; onSent: (text: string) => void }) {
  const pos = usePos();
  const paired = pos?.paired ?? false;
  // The paired tablet reads its cached snapshot (offline too); a phone asks the server.
  const cached = paired ? ((pos?.ordersSnapshot?.menu ?? null) as MenuLike | null) : null;
  const [fetched, setFetched] = useState<MenuLike | null>(null);
  const menu = cached ?? fetched;
  const [cart, setCart] = useState<CartLine[]>([]);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ids = useRef<string[]>([]);

  useEffect(() => {
    if (cached) return;
    let stopped = false;
    void addonMenuAction({ storeId }).then(
      (r) => {
        if (stopped) return;
        if (isNavigating(r)) return;
        if (r.ok) setFetched(r.menu as MenuLike);
        else setProblem(r.error);
      },
      (err) => !stopped && setProblem(actionFailureSentence(err)),
    );
    return () => {
      stopped = true;
    };
  }, [storeId, cached]);

  const shown = useMemo(() => (menu ? addonMenu(menu, search) : null), [menu, search]);
  const change = (next: CartLine[]) => ((ids.current = []), setCart(next)); // a changed cart is a new request: new line ids

  const send = async () => {
    if (!menu) return;
    setBusy(true);
    setProblem(null);
    try {
      let n = 0;
      const lines = addonLines({ cart, menu, newId: () => (ids.current[n++] ??= newDeviceId()) });
      if (paired && pos) {
        let k = 0;
        const personId = actingPersonId(pos.offlineActorPersonId ? { personId: pos.offlineActorPersonId } : null, pos.personId);
        const stored = await submitPosEvent({ enqueue: queueOf(pos), requestDrain: pos.requestDrain }, addLinesEvent({ personId, menu, now: new Date(), sessionId, heads: 1, cart, newId: () => lines[k++]!.lineId }));
        if (!stored.ok) return setProblem(stored.message);
      } else {
        const r = await addAddonsAction({ storeId, sessionId, lines });
        if (isNavigating(r)) return;
        if (!r.ok) return setProblem(r.error);
      }
      ids.current = [];
      onSent(`Sent to the kitchen · ${label}`);
      onClose();
    } catch (err) {
      setProblem(actionFailureSentence(err, pos?.online));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label={`Add items · ${label}`} className="space-y-3 rounded-2xl border border-surface-border bg-canvas p-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base font-semibold">Add items · {label}</h3>
        <button type="button" data-erp-size="free" className={CLOSE} onClick={onClose}>
          Cancel
        </button>
      </div>
      <p className="text-xs text-muted">Add-ons and à la carte only. A package is sold at the till.</p>
      {problem ? <Banner full tone="error">{problem}</Banner> : null}
      <input type="search" data-erp-size="free" className={FIELD} aria-label="Search the menu" placeholder="Search the menu" value={search} onChange={(e) => setSearch(e.target.value)} />
      {shown ? (
        <MenuPicker menu={shown} packageOpen hidePackages heads={null} cart={cart} onChange={change} />
      ) : problem ? null : (
        <p className="text-sm text-muted">Loading the menu…</p>
      )}
      {menu && cart.length > 0 ? <ItemsSoFar cart={cart} menu={menu} heads={null} onChange={change} /> : null}
      <div className="space-y-2">
        {menu && cart.length > 0 ? <ItemsSoFarTotal cart={cart} menu={menu} heads={null} /> : null}
        <button type="button" data-erp-size="free" className={SEND} disabled={cart.length === 0 || busy} onClick={() => void send()}>
          {busy ? 'Sending…' : `Send to kitchen · ${label}`}
        </button>
        {cart.length === 0 ? <p className="text-center text-xs text-muted">Pick at least one item first.</p> : null}
      </div>
    </section>
  );
}
