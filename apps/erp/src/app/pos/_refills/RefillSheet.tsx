'use client';

/**
 * T-681 S2 - the refill form for ONE table, as v1's "Order Refill" (RefillPOSModal): the package's meats only, tap = select, tap again = deselect; the FOCUSED meat shows its flavour choice (one per meat) and a note
 * at once; the "Other refill" tab holds rice, cheese and the like with - / +. No price, and no kitchen queue here (the Kitchen board keeps the tickets). On the store TABLET a refill goes through the outbox
 * (`refill.requested`), so it works offline and prints one slip; on a PHONE it is a Server Action. Every write is judged again by the domain. v2 safeguards stay: sold-out marks, the side maximum, advisory pacing warnings.
 */
import { useRef, useState } from 'react';
import { Banner } from '@/components/ui';
import { firstServingWarning, meatWarnings } from '@shareat/domain/pos/refill-pacing';
import { enqueue } from '@/lib/pos-device';
import { actingPersonId, submitPosEvent } from '../_orders/payloads';
import { newDeviceId } from '../_orders/ids';
import { usePos } from '../_shell/pos-context';
import { SoldOutControl } from '../_shell/SoldOutControl';
import { blocksVariant } from '../_shell/sold-out-client';
import { useOutagePrint } from '../_kitchen/use-outage-print';
import { requestRefillAction } from '../refills/actions';
import { flavoursLedBy, type RefillMeat } from './meats';
import { refillEvent, refillRequestInput, splitCart, stepQty } from './payloads';
import type { RefillTable } from './tables';

const NO_CONNECTION = 'That did not send. Check the internet and try again.';
export const NO_FLAVOUR_ON_SALE = 'No flavour is on sale for this meat at this store. Tell a manager.';
// Plain literals: the touch-target census reads them.
const STEP = 'min-h-12 min-w-12 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface text-xl font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const SEND = 'min-h-16 w-full inline-flex items-center justify-center rounded-full border border-transparent bg-brand px-6 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:bg-surface-border disabled:text-muted disabled:cursor-not-allowed';
const CHIP = 'min-h-12 min-w-12 rounded-full border px-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const TAB = 'min-h-12 flex-1 rounded-full border px-4 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const CLOSE = 'min-h-12 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface px-5 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

export function RefillSheet({ table, meats, now, onClose, onSent }: { table: RefillTable; meats: RefillMeat[]; now: number; onClose: () => void; onSent: (text: string) => void }) {
  const pos = usePos();
  const printOutage = useOutagePrint(pos, () => ({ [table.sessionId]: table.label }));
  const [tab, setTab] = useState<'meats' | 'other'>('meats');
  const [focus, setFocus] = useState<string | null>(null);
  const [qtys, setQtys] = useState<Record<string, number>>({});
  const [flavours, setFlavours] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  // The pacing warning has been shown once before Send; the next tap sends ("Warn staff, let them send").
  const [warned, setWarned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The line ids of the cart being sent. A resend after "no connection" or a lost answer must carry the SAME ids, or the server writes the refill twice.
  const pendingIds = useRef<string[]>([]);
  if (!pos) return null;
  const storeId = pos.storeId;
  const meatRows = meats.filter((m) => !m.isSide);
  const otherRows = meats.filter((m) => m.isSide);
  const sideMax = pos.ordersSnapshot?.refillSideMax ?? 1;
  const picked = meats.reduce((n, m) => n + (qtys[m.itemId] ?? 0), 0);
  const flavourOf = (m: RefillMeat) => m.flavours.find((f) => f.id === flavours[m.itemId])?.id ?? null;
  const needsFlavour = meats.some((m) => (qtys[m.itemId] ?? 0) > 0 && m.flavourRequired && flavourOf(m) === null);
  const warnFor = (m: RefillMeat): string[] => (!m.isSide && now > 0 && table.timings ? meatWarnings(m.name, table.pacing ?? undefined, m.itemId, table.timings, now) : []);
  const firstWarn = now > 0 && table.timings ? firstServingWarning(table.pacing ?? undefined, table.timings, now) : null;
  const pickedWarnings = [...(picked > 0 && firstWarn ? [firstWarn] : []), ...meats.filter((m) => (qtys[m.itemId] ?? 0) > 0).flatMap(warnFor)];
  const personId = actingPersonId(pos.offlineActorPersonId ? { personId: pos.offlineActorPersonId } : null, pos.personId);
  const reset = () => ((pendingIds.current = []), setWarned(false));
  const focused = meatRows.find((m) => m.itemId === focus && (qtys[m.itemId] ?? 0) > 0) ?? null;

  const tapMeat = (m: RefillMeat) => {
    reset();
    const on = (qtys[m.itemId] ?? 0) > 0;
    if (on && focus !== m.itemId) return setFocus(m.itemId); // a picked meat that is not in focus: bring it into focus; the next tap deselects
    setQtys((q) => ({ ...q, [m.itemId]: on ? 0 : 1 }));
    setFocus(on ? null : m.itemId);
  };

  const send = async () => {
    if (!storeId) return;
    setBusy(true);
    setProblem(null);
    try {
      const cart = meats.map((m) => ({ itemId: m.itemId, qty: qtys[m.itemId] ?? 0, optionValueId: flavourOf(m), isSide: m.isSide, note: notes[m.itemId] ?? null }));
      let n = 0;
      const newId = () => {
        const i = n++;
        return (pendingIds.current[i] ??= newDeviceId());
      };
      // A meat and an Other refill are never in one request (v1): two requests, meats first, one millisecond apart so the board shows two rows.
      const at = Date.now();
      for (const [i, part] of splitCart(cart).entries()) {
        if (pos.paired) {
          const stored = await submitPosEvent({ enqueue, requestDrain: pos.requestDrain }, refillEvent({ personId, sessionId: table.sessionId, cart: part, now: new Date(at + i), newId }));
          if (!stored.ok) return setProblem(stored.message);
          void printOutage(stored.event);
        } else {
          const r = await requestRefillAction({ storeId, ...refillRequestInput({ sessionId: table.sessionId, cart: part, newId }) });
          if (!r.ok) return setProblem(r.error);
        }
      }
      pendingIds.current = [];
      setWarned(false);
      setQtys({});
      setFlavours({});
      setNotes({});
      setFocus(null);
      onSent(`Sent to the kitchen · ${table.label}`);
    } catch (e) {
      setProblem(e instanceof Error && e.message !== '' && !/fetch|network/i.test(e.message) ? e.message : NO_CONNECTION);
    } finally {
      setBusy(false);
    }
  };

  const soldBadge = <span className="ml-2 text-sm font-semibold no-underline">Sold out today</span>;
  const soldControl = (m: RefillMeat) => ((pos.held?.has('record_sale') ?? false) && pos.paired && pos.online ? <SoldOutControl itemId={m.itemId} itemName={m.name} marks={pos.soldOut ?? []} onNote={setProblem} /> : null);

  return (
    <section aria-label={`Refill for ${table.label}`} className="space-y-3">
      {problem ? <Banner tone="error">{problem}</Banner> : null}
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{`Refill · ${table.label}`}</h2>
        <button type="button" data-erp-size="free" className={CLOSE} onClick={onClose}>
          Close
        </button>
      </div>
      {table.seatFlavours.length > 0 ? <p className="text-sm text-muted">Table&apos;s flavours: {table.seatFlavours.join(', ')}</p> : null}
      {table.served ? <p className="text-sm text-muted">Served so far: {table.served.meats.map((m) => `${m.name} ${m.servedQty}`).join(', ')}</p> : null}
      <div role="tablist" aria-label="Kind of refill" className="flex gap-2">
        {([['meats', 'Meats'], ['other', 'Other refill']] as const).map(([k, label]) => (
          <button key={k} type="button" role="tab" data-erp-size="free" aria-selected={tab === k} className={`${TAB} ${tab === k ? 'border-ink bg-ink text-canvas' : 'border-surface-border bg-surface text-ink hover:bg-canvas'}`} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'meats' ? (
        <>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" aria-label={`Meats for ${table.label}`}>
            {meatRows.map((m) => {
              // A meat the store marked sold out today cannot be asked for: greyed here, and refused by the server too.
              const sold = blocksVariant(pos.soldOut ?? [], m.itemId, m.defaultVariantId);
              const qty = qtys[m.itemId] ?? 0;
              const chosen = m.flavours.find((f) => f.id === flavours[m.itemId]);
              const warns = warnFor(m);
              return (
                <li key={m.itemId} className="flex items-center gap-2">
                  <button type="button" data-erp-size="free" aria-pressed={qty > 0} disabled={sold} className={`${CHIP} min-w-0 flex-1 text-left text-base ${qty > 0 ? 'border-ink bg-ink text-canvas' : 'border-surface-border bg-surface text-ink hover:bg-canvas'} ${sold ? 'text-muted line-through' : ''}`} onClick={() => tapMeat(m)}>
                    {m.name}
                    {chosen ? <span className="block text-xs font-normal">{chosen.name}</span> : qty > 0 && m.flavourRequired ? <span className="block text-xs font-normal">Choose a flavour</span> : null}
                    {sold ? soldBadge : null}
                    {warns.map((w) => (
                      <span key={w} className="block text-xs font-normal">{w}</span>
                    ))}
                  </button>
                  {soldControl(m)}
                </li>
              );
            })}
            {meatRows.length === 0 ? <li className="text-sm text-muted">This package lists no meat refills.</li> : null}
          </ul>
          {focused ? (
            <div className="space-y-2 rounded-2xl border border-surface-border bg-canvas p-3" aria-label={`Customize ${focused.name}`}>
              <h3 className="text-base font-semibold">{focused.name}</h3>
              {focused.flavours.length > 0 ? (
                <div className="flex flex-wrap gap-2" role="group" aria-label={`Flavour for ${focused.name}${focused.flavourRequired ? ' (required)' : ''}`}>
                  {flavoursLedBy(focused.flavours, table.seatFlavours, table.seatFlavourIds).map(({ flavour: f, seat }) => {
                    const on = flavourOf(focused) === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        data-erp-size="free"
                        aria-pressed={on}
                        aria-label={`Flavour ${f.name}${seat ? " (table's pick)" : ''}, ${focused.name}`}
                        className={`${CHIP} ${on ? 'border-ink bg-ink text-canvas' : 'border-surface-border bg-surface text-ink hover:bg-canvas'}`}
                        onClick={() => (reset(), setFlavours((c) => (c[focused.itemId] === f.id ? Object.fromEntries(Object.entries(c).filter(([k]) => k !== focused.itemId)) : { ...c, [focused.itemId]: f.id })))}
                      >
                        {f.name}
                        {seat ? <span className="ml-1 text-xs font-normal opacity-80">· Table&apos;s pick</span> : null}
                      </button>
                    );
                  })}
                </div>
              ) : focused.flavoursNotOnSale ? (
                <p role="status" className="text-sm text-muted">{NO_FLAVOUR_ON_SALE}</p>
              ) : null}
              <input type="text" aria-label={`Note for ${focused.name}`} placeholder="Note for the cook (optional)" value={notes[focused.itemId] ?? ''} onChange={(e) => (reset(), setNotes((c) => ({ ...c, [focused.itemId]: e.target.value })))} className="min-h-12 w-full rounded-lg border border-surface-border bg-surface px-3 text-sm" />
            </div>
          ) : null}
        </>
      ) : (
        <ul className="space-y-2" aria-label={`Other refills for ${table.label}`}>
          {otherRows.map((m) => {
            const sold = blocksVariant(pos.soldOut ?? [], m.itemId, m.defaultVariantId);
            const qty = qtys[m.itemId] ?? 0;
            return (
              <li key={m.itemId} className="flex flex-wrap items-center justify-between gap-2">
                <span className={`min-w-0 text-base ${sold ? 'text-muted line-through' : ''}`}>
                  {m.name}
                  {sold ? soldBadge : null}
                </span>
                {soldControl(m)}
                <span className="flex items-center gap-3" role="group" aria-label={m.name}>
                  <button type="button" data-erp-size="free" className={STEP} aria-label={`Fewer ${m.name}`} disabled={qty === 0} onClick={() => (reset(), setQtys((q) => ({ ...q, [m.itemId]: stepQty(q[m.itemId] ?? 0, -1, sideMax) })))}>
                    −
                  </button>
                  <span className="min-w-8 text-center text-xl font-semibold tabular-nums">{qty}</span>
                  <button type="button" data-erp-size="free" className={STEP} aria-label={`More ${m.name}`} disabled={sold || qty >= sideMax} onClick={() => (reset(), setQtys((q) => ({ ...q, [m.itemId]: stepQty(q[m.itemId] ?? 0, 1, sideMax) })))}>
                    +
                  </button>
                </span>
              </li>
            );
          })}
          {otherRows.length === 0 ? <li className="text-sm text-muted">This package lists no other refills.</li> : null}
        </ul>
      )}

      {needsFlavour ? <p className="text-sm text-muted">Choose a flavour for each meat that needs one.</p> : null}
      {pickedWarnings.length > 0 ? (
        <ul aria-label="Pacing warnings" className="space-y-0.5 rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning-ink">
          {pickedWarnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      ) : null}
      <button type="button" data-erp-size="free" className={SEND} disabled={picked === 0 || busy || needsFlavour} onClick={() => (pickedWarnings.length > 0 && !warned ? setWarned(true) : void send())}>
        {`${pickedWarnings.length > 0 && warned ? 'Send anyway' : 'Send refill'} · ${table.label}`}
      </button>
    </section>
  );
}
