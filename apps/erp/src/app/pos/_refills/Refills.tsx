'use client';

/**
 * T-529 R2 - the Refills tab (refill.png). Left: the refill lines not yet served. Right: ask for a refill (pick the stand, step the meats, Send) and, on a
 * server's phone, confirm a table's head count. Refills carry no price. On the store TABLET a refill goes through the outbox (`refill.requested`), so it
 * works offline and prints one slip when it does; on a PHONE it is a Server Action and needs the internet. Every write is judged again by the domain.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Banner, Input } from '@/components/ui';
import { standShortLabel } from '@shareat/domain/pos/stand-label';
import { firstServingWarning, meatWarnings } from '@shareat/domain/pos/refill-pacing';
import { enqueue } from '@/lib/pos-device';
import { actingPersonId, submitPosEvent } from '../_orders/payloads';
import { newDeviceId } from '../_orders/ids';
import { usePos } from '../_shell/pos-context';
import { SoldOutControl } from '../_shell/SoldOutControl';
import { blocksVariant } from '../_shell/sold-out-client';
import type { KitchenTicket } from '../_kitchen/cards';
import { OutageBanner } from '../_kitchen/outage-jobs';
import { useMenuMeta } from '../_kitchen/use-menu-meta';
import { useOutagePrint } from '../_kitchen/use-outage-print';
import { serveAllAction } from '../kitchen/actions';
import { confirmHeadsAction, requestRefillAction } from '../refills/actions';
import { refillAccess } from './access';
import { addonAccess, addonTables } from './addons';
import { PhoneAddons } from './PhoneAddons';
import { headsRows, typedHeads, type HeadsSource } from './heads';
import { refillEvent, refillRequestInput, splitCart, stepQty } from './payloads';
import { buildRefillRows } from './queue';
import { RefillStandRow } from './RefillStandRow';
import { refillTables, type RefillTableSource } from './tables';
import { flavoursLedBy } from './meats';

const CLOCK_MS = 15_000;
const NO_CONNECTION = 'That did not send. Check the internet and try again.';
// Plain literals: the touch-target census reads them.
const STEP = 'min-h-12 min-w-12 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface text-xl font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const SEND = 'min-h-16 w-full inline-flex items-center justify-center rounded-full border border-transparent bg-brand px-6 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:bg-surface-border disabled:text-muted disabled:cursor-not-allowed';
const SERVED = 'min-h-12 min-w-12 shrink-0 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
// T-566: one flavour per meat, a pill like the stand picker's (aria-pressed, 48 px).
const CHIP = 'min-h-12 min-w-12 rounded-full border px-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
// T-671 S1: the server's blank heads pad (48 px, numeric keyboard).
const PAD = 'min-h-12 w-24 rounded-xl border border-surface-border bg-surface px-3 text-center text-xl font-semibold tabular-nums text-ink placeholder:text-base placeholder:font-normal placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const CONFIRM = 'min-h-12 shrink-0 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface px-5 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';

export function Refills() {
  const pos = usePos();
  const meta = useMenuMeta(pos);
  const [selected, setSelected] = useState<string | null>(null);
  const [qtys, setQtys] = useState<Record<string, number>>({});
  const [flavours, setFlavours] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  // T-670 S3: the pacing warning has been shown once before Send; the next tap sends ("Warn staff, let them send").
  const [warned, setWarned] = useState(false);
  // T-671 S1: what the server typed, per table (the pad starts blank).
  const [heads, setHeads] = useState<Record<string, string>>({});
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  // T-671 S5: the open table whose "Add items" panel is open (any open dine-in table, like v1's SessionCard).
  const [adding, setAdding] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  // The line ids of the cart being sent. A resend after "no connection" or a lost answer must carry the SAME ids, or the server writes the refill twice.
  const pendingIds = useRef<string[]>([]);
  const rawTables = (pos?.refillTables ?? null) as (RefillTableSource & HeadsSource)[] | null;
  const tables = useMemo(() => refillTables(rawTables ?? []), [rawTables]);
  const openStands = (pos?.openStands ?? null) as Parameters<typeof addonTables>[0];
  const openTables = useMemo(() => addonTables(openStands), [openStands]);
  const tickets = (pos?.refillQueue ?? null) as KitchenTicket[] | null;
  const labels = () => Object.fromEntries(tables.map((t) => [t.sessionId, standShortLabel({ number: t.standNumber, name: t.standName }) ?? String(t.standNumber)]));
  const printOutage = useOutagePrint(pos, labels);

  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(t);
  }, []);
  // A table that was paid or voided leaves the picker: forget a stand that is no longer there.
  useEffect(() => {
    if (selected !== null && !tables.some((t) => t.sessionId === selected)) setSelected(null);
  }, [tables, selected]);
  // A refill the server no longer lists is served for good: forget it, so the hidden set never grows over a shift.
  useEffect(() => {
    if (!tickets) return;
    const live = new Set(tickets.map((t) => t.lineId));
    setGone((g) => (g.size === 0 || [...g].every((id) => live.has(id)) ? g : new Set([...g].filter((id) => live.has(id)))));
  }, [tickets]);

  const rows = useMemo(() => buildRefillRows((tickets ?? []).filter((t) => !gone.has(t.lineId)), now), [tickets, gone, now]);
  if (!pos) return null;
  const storeId = pos.storeId;
  const access = refillAccess({ held: pos.held ?? new Set(), paired: pos.paired, online: pos.online });
  const addon = addonAccess({ held: pos.held ?? new Set(), paired: pos.paired, online: pos.online });
  const table = tables.find((t) => t.sessionId === selected) ?? null;
  // Every package on the table offers its refills; a meat two packages share is listed once.
  const meats = table ? [...new Map((table.packageVariantIds ?? [table.packageVariantId]).flatMap((v) => meta?.refillCatalog[v] ?? []).reverse().map((m) => [m.itemId, m])).values()].reverse() : []; // T-670 S5: the FIRST package that lists a meat sets its flavours (reversed so the first entry wins the Map)
  const meatRows = meats.filter((m) => !m.isSide);
  const sideRows = meats.filter((m) => m.isSide);
  // T-670: the most of one side a request may ask for is the store's business rule (pos.refill_side_max), read from the snapshot; unknown -> one (the server judges again).
  const sideMax = pos.ordersSnapshot?.refillSideMax ?? 1;
  const picked = meats.reduce((n, m) => n + (qtys[m.itemId] ?? 0), 0);
  // The chosen flavour of a meat, only while the menu still offers it.
  const flavourOf = (m: (typeof meats)[number]) => m.flavours.find((f) => f.id === flavours[m.itemId])?.id ?? null;
  const needsFlavour = meats.some((m) => (qtys[m.itemId] ?? 0) > 0 && m.flavourRequired && flavourOf(m) === null);
  // T-670 S3 (Ian, 1 Dec 2026: "Warn staff, let them send"): advisory pacing warnings from the table's facts and the store's timings. They never disable anything.
  const warnFor = (m: (typeof meats)[number]): string[] => (!m.isSide && now > 0 && table?.timings ? meatWarnings(m.name, table.pacing ?? undefined, m.itemId, table.timings, now) : []);
  const firstWarn = now > 0 && table?.timings ? firstServingWarning(table.pacing ?? undefined, table.timings, now) : null;
  const pickedWarnings = [...(picked > 0 && firstWarn ? [firstWarn] : []), ...meats.filter((m) => (qtys[m.itemId] ?? 0) > 0).flatMap(warnFor)];
  const personId = actingPersonId(pos.offlineActorPersonId ? { personId: pos.offlineActorPersonId } : null, pos.personId);

  // One meat (a toggle: selected = one) or one side (a - / + stepper up to the side maximum), with its flavour pills and an optional note once it is picked.
  const renderRow = (m: (typeof meats)[number]) => {
    // T-654 S2: a meat the store marked sold out today ("may pork po") cannot be asked for: greyed here, and refused by the server too.
    const sold = blocksVariant(pos.soldOut ?? [], m.itemId, m.defaultVariantId);
    const qty = qtys[m.itemId] ?? 0;
    const reset = () => ((pendingIds.current = []), setWarned(false));
    const warns = warnFor(m);
    return (
      <li key={m.itemId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1">
        {m.isSide ? (
          <span className={`min-w-0 text-base ${sold ? 'text-muted line-through' : ''}`}>
            {m.name}
            {sold ? <span className="ml-2 text-sm font-semibold no-underline">Sold out today</span> : null}
          </span>
        ) : (
          <button type="button" data-erp-size="free" aria-pressed={qty > 0} disabled={sold} className={`${CHIP} min-w-0 text-left text-base ${qty > 0 ? 'border-ink bg-ink text-canvas' : 'border-surface-border bg-surface text-ink hover:bg-canvas'} ${sold ? 'text-muted line-through' : ''}`} onClick={() => (reset(), setQtys((q) => ({ ...q, [m.itemId]: qty > 0 ? 0 : 1 })))}>
            {m.name}
            {sold ? <span className="ml-2 text-sm font-semibold no-underline">Sold out today</span> : null}
            {warns.map((w) => (
              <span key={w} className="block text-xs font-normal">{w}</span>
            ))}
          </button>
        )}
        {(pos.held?.has('record_sale') ?? false) && pos.paired && pos.online ? <SoldOutControl itemId={m.itemId} itemName={m.name} marks={pos.soldOut ?? []} onNote={setProblem} /> : null}
        {m.isSide ? (
          <span className="flex items-center gap-3" role="group" aria-label={m.name}>
            <button type="button" data-erp-size="free" className={STEP} aria-label={`Fewer ${m.name}`} disabled={qty === 0} onClick={() => (reset(), setQtys((q) => ({ ...q, [m.itemId]: stepQty(q[m.itemId] ?? 0, -1, sideMax) })))}>
              −
            </button>
            <span className="min-w-8 text-center text-xl font-semibold tabular-nums">{qty}</span>
            <button type="button" data-erp-size="free" className={STEP} aria-label={`More ${m.name}`} disabled={sold || qty >= sideMax} onClick={() => (reset(), setQtys((q) => ({ ...q, [m.itemId]: stepQty(q[m.itemId] ?? 0, 1, sideMax) })))}>
              +
            </button>
          </span>
        ) : null}
        {qty > 0 && m.flavours.length > 0 ? (
          <div className="flex w-full flex-wrap gap-2" role="group" aria-label={`Flavour for ${m.name}${m.flavourRequired ? ' (required)' : ''}`}>
            {flavoursLedBy(m.flavours, table?.seatFlavours ?? [], table?.seatFlavourIds ?? []).map(({ flavour: f, seat }) => {
              const on = flavourOf(m) === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  data-erp-size="free"
                  aria-pressed={on}
                  aria-label={`Flavour ${f.name}${seat ? " (table's pick)" : ''}, ${m.name}`}
                  className={`${CHIP} ${on ? 'border-ink bg-ink text-canvas' : 'border-surface-border bg-surface text-ink hover:bg-canvas'}`}
                  onClick={() => (reset(), setFlavours((c) => (c[m.itemId] === f.id ? Object.fromEntries(Object.entries(c).filter(([k]) => k !== m.itemId)) : { ...c, [m.itemId]: f.id })))}
                >
                  {f.name}
                  {seat ? <span className="ml-1 text-xs font-normal opacity-80">· Table&apos;s pick</span> : null}
                </button>
              );
            })}
          </div>
        ) : null}
        {qty > 0 ? <input type="text" aria-label={`Note for ${m.name}`} placeholder="Note for the cook (optional)" value={notes[m.itemId] ?? ''} onChange={(e) => (reset(), setNotes((c) => ({ ...c, [m.itemId]: e.target.value })))} className="min-h-12 w-full rounded-lg border border-surface-border bg-surface px-3 text-sm" /> : null}
      </li>
    );
  };

  const send = async () => {
    if (!table || !storeId) return;
    setBusy(true);
    setProblem(null);
    setSent(null);
    try {
      const cart = meats.map((m) => ({ itemId: m.itemId, qty: qtys[m.itemId] ?? 0, optionValueId: flavourOf(m), isSide: m.isSide, note: notes[m.itemId] ?? null }));
      let n = 0;
      const newId = () => {
        const i = n++;
        return (pendingIds.current[i] ??= newDeviceId());
      };
      // A meat and a side are never in one request (v1): two requests, meats first, one millisecond apart so the queue shows two rows.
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
      setSent(`Sent to the kitchen · ${table.label}`);
    } catch (e) {
      setProblem(e instanceof Error && e.message !== '' && !/fetch|network/i.test(e.message) ? e.message : NO_CONNECTION);
    } finally {
      setBusy(false);
    }
  };
  const serve = async (lineIds: string[]) => {
    if (!storeId) return;
    setProblem(null);
    setGone((g) => new Set([...g, ...lineIds]));
    const undo = (ids: string[]) => setGone((g) => new Set([...g].filter((id) => !ids.includes(id))));
    try {
      const r = await serveAllAction({ storeId, lineIds });
      if (r.failed.length > 0) {
        undo(r.failed.map((f) => f.lineId));
        setProblem(r.failed[0]!.error);
      }
    } catch {
      undo(lineIds);
      setProblem(NO_CONNECTION);
    }
  };
  const confirm = async (sessionId: string, count: number) => {
    if (!storeId) return;
    setBusy(true);
    setProblem(null);
    try {
      const r = await confirmHeadsAction({ storeId, sessionId, headsServer: count });
      if (!r.ok) setProblem(r.error);
      else setHeads(({ [sessionId]: _done, ...rest }) => rest);
    } catch {
      setProblem(NO_CONNECTION);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {problem ? <Banner tone="error">{problem}</Banner> : null}
      {access.note ? <Banner tone="info">{access.note}</Banner> : null}
      <OutageBanner />
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <section aria-labelledby="refill-queue" className="order-2 min-w-0 flex-1 space-y-3 lg:order-1">
          <div>
            <h1 id="refill-queue" className="font-display text-3xl font-bold">
              Refills
            </h1>
            <p className="text-sm text-muted">Servers ask here; the grill sees them at once. Refills carry no price.</p>
          </div>
          {tickets === null ? (
            <p className="text-sm text-muted">Waiting for the refills…</p>
          ) : rows.length === 0 ? (
            <p className="rounded-2xl border border-surface-border bg-surface px-4 py-6 text-base text-muted">No refills waiting.</p>
          ) : (
            <ul className="divide-y divide-surface-border overflow-hidden rounded-2xl border border-surface-border bg-surface">
              {rows.map((r) => (
                <li key={r.key} className="flex items-center gap-3 px-4 py-2">
                  <span className="w-14 max-w-32 shrink-0 truncate text-lg font-bold">{r.standLabel.replace(/^Stand /, '')}</span>
                  <div className="min-w-0 flex-1 py-1">
                    <p className="text-base">{r.itemsText}</p>
                    <p className="text-sm text-muted">
                      {r.askedLabel} ago{r.askedBy ? ` · ${r.askedBy}` : ''}
                    </p>
                  </div>
                  {access.canServe ? (
                    <button type="button" data-erp-size="free" className={SERVED} aria-label={`Served: ${r.standLabel}, ${r.itemsText}`} onClick={() => void serve(r.lineIds)}>
                      Served
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside aria-label="Ask for a refill" className="order-1 w-full space-y-5 rounded-2xl border border-surface-border bg-surface p-4 lg:order-2 lg:w-96 lg:shrink-0">
          {access.canAsk ? (
            <div className="space-y-4">
              <div>
                <h2 className="text-lg font-semibold">Ask for a refill</h2>
                <p className="text-sm text-muted">Pick the stand, then the meats</p>
              </div>
              {rawTables === null ? (
                <p className="text-sm text-muted">Waiting for the open tables…</p>
              ) : tables.length === 0 ? (
                <p className="text-sm text-muted">No table with a package is open.</p>
              ) : (
                <RefillStandRow tables={tables} selectedSessionId={selected} onSelect={(id) => (setSelected(id), pendingIds.current = [],setWarned(false), setQtys({}), setFlavours({}), setNotes({}), setSent(null))} />
              )}
              {table ? (
                <>
                {table.seatFlavours.length > 0 ? <p className="text-sm text-muted">Flavours: {table.seatFlavours.join(', ')}</p> : null}
                {table.served ? <p className="text-sm text-muted">Served so far: {table.served.meats.map((m) => `${m.name} ${m.servedQty}`).join(', ')}</p> : null}
                <ul className="space-y-1" aria-label={`Meats for ${table.label}`}>
                  {meatRows.map((m) => renderRow(m))}
                  {meats.length === 0 ? <li className="text-sm text-muted">This package lists no refills.</li> : null}
                </ul>
                {sideRows.length > 0 ? (
                  <>
                    <h3 className="text-sm font-semibold text-muted">Other</h3>
                    <ul className="space-y-1" aria-label={`Other refills for ${table.label}`}>
                      {sideRows.map((m) => renderRow(m))}
                    </ul>
                  </>
                ) : null}
                </>
              ) : null}
              {needsFlavour ? <p className="text-sm text-muted">Choose a flavour for each meat that needs one.</p> : null}
              {sent ? <p role="status" className="text-sm font-semibold text-success">{sent}</p> : null}
              {pickedWarnings.length > 0 ? (
                <ul aria-label="Pacing warnings" className="space-y-0.5 rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning-ink">
                  {pickedWarnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              ) : null}
              <button type="button" data-erp-size="free" className={SEND} disabled={!table || picked === 0 || busy || needsFlavour} onClick={() => (pickedWarnings.length > 0 && !warned ? setWarned(true) : void send())}>
                {table ? `${pickedWarnings.length > 0 && warned ? 'Send anyway' : 'Send refill'} · ${table.label}` : 'Pick a stand'}
              </button>
            </div>
          ) : (
            <p className="text-sm text-muted">{access.note ? 'Asking for a refill is paused until the internet is back.' : 'Your sign-in cannot ask for refills.'}</p>
          )}

          {addon.canAdd && storeId ? (
            <section aria-label="Add items" className="space-y-3 border-t border-surface-border pt-4">
              <h2 className="text-lg font-semibold">Add items</h2>
              <p className="text-sm text-muted">Add-ons for any open table.</p>
              {openStands === null ? (
                <p className="text-sm text-muted">Waiting for the open tables…</p>
              ) : openTables.length === 0 ? (
                <p className="text-sm text-muted">No table is open.</p>
              ) : (
                <RefillStandRow tables={openTables} selectedSessionId={adding} onSelect={(id) => (setSent(null), setAdding(id))} />
              )}
              {adding && openTables.some((t) => t.sessionId === adding) ? (
                <PhoneAddons key={adding} storeId={storeId} sessionId={adding} label={openTables.find((t) => t.sessionId === adding)!.label} onClose={() => setAdding(null)} onSent={setSent} />
              ) : null}
            </section>
          ) : null}

          {access.canConfirmHeads && rawTables !== null ? (
            <section aria-label="Heads" className="space-y-3 border-t border-surface-border pt-4">
              <h2 className="text-lg font-semibold">Heads</h2>
              {headsRows(rawTables).length === 0 ? <p className="text-sm text-muted">No table with a package is open.</p> : null}
              <ul className="space-y-2">
                {headsRows(rawTables).map((h) => {
                  // T-671 S1: the pad starts BLANK (v1): the server types what they counted; the cashier's number is never shown here.
                  const typed = heads[h.sessionId] ?? (h.current === null ? '' : String(h.current));
                  const count = typedHeads(typed);
                  return (
                    <li key={h.sessionId} className="flex flex-wrap items-center gap-2">
                      <span className="w-20 shrink-0 text-base font-semibold">{h.label}</span>
                      <Input
                        type="tel"
                        data-erp-size="free"
                        className={PAD}
                        aria-label={`Heads counted, ${h.label}`}
                        placeholder="Count"
                        value={typed}
                        onChange={(e) => setHeads((c) => ({ ...c, [h.sessionId]: e.target.value.replace(/[^0-9]/g, '').slice(0, 3) }))}
                      />
                      <button type="button" data-erp-size="free" className={CONFIRM} disabled={busy || count === null || (h.confirmed && count === h.current)} onClick={() => count !== null && void confirm(h.sessionId, count)}>
                        {h.confirmed && count === h.current ? 'Confirmed' : 'Confirm'}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
