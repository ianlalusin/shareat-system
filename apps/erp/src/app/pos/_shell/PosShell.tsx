'use client';

/**
 * T-526 R3 - the POS frame: top bar (store, status pill, who is signed in, Switch cashier, ERP), the tab strip, and the page body.
 * The server layout decides what this person may see and passes it in; everything here is presentation plus the schedulers in
 * `use-pos-state.ts` and `use-device-sync.ts`. T-527 hands that state down to the tabs through `PosContext` (`pos-context.tsx`): the Orders tab is
 * built on it; the other tab bodies are still placeholders.
 * Touch size is `min-h-12` (3rem) on every control. No state library: React state only.
 */
import Link from 'next/link';
import { startTransition, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { Badge, Banner, Button } from '@/components/ui';
import { signOutAction } from '@/app/sign-in/actions';
import { supersededSentence } from '@/app/sign-in/tablet-copy';
import { printerMode } from '@/lib/pos-print/adapter';
import { installPrinterBridge } from '@/lib/pos-print/native';
import { purgePosShell, registerPosServiceWorker } from './offline-sw';
import { POS_CONFLICT_MESSAGE, POS_STORE_ACCESS_LOST, POS_TABLET_UNPAIRED_MESSAGE, POS_UPDATE_HELD, posHeldSalesMessage, posHttpErrorMessage, testBandText } from './messages';
import { makeShellEnqueue } from './offline-flag';
import { SnapshotBanner } from './SnapshotBanner';
import { autoPrintTableSlips } from './auto-table-slip';
import { SwitchCashierDialog } from './SwitchCashierDialog';
import { posOfflineBandText } from './offline-band';
import { showUnsentWarning, unsentSalesCentavos, unsentWarningText } from './unsent-total';
import { asStoreMenu, type MenuLike } from '../_orders/menu-filter';
import { projectOrders, refusalNotices, type SessionBody, type ServerStand } from '../_orders/project';
import { PosContext } from './pos-context';
import { statusPillLabel, statusPillShort } from './status-pill';
import { isStuck, stuckBannerText } from './send-stuck';
import { tabCount, visibleTabs } from './tabs';
import { useDeviceSync } from './use-device-sync';
import { useMenuClock } from './use-menu-clock';
import { marksHoldingNow } from './sold-out-client';
import { usePosState } from './use-pos-state';
import { openStandsFailed } from './pos-state';
import { useUpdateGate } from './use-update-gate';
import { useOfflineXSlip } from './use-offline-xslip';
import { useOutageReplay } from '../_kitchen/use-outage-replay';
import { AppSwitch } from '../../../components/shell/AppSwitch';
import { BirthdayPrompt } from '../_lobby/BirthdayPrompt';
import { reasonRowsOf } from '../_orders/payloads';
import { songGutterClass } from '../_lobby/song-gutter';
import { useLobbyPoll } from '../_lobby/use-lobby-poll';
import { useFeedbackCount } from '../_feedback/use-feedback-count';
import { toActCount, type OnlineFacts } from '../_online/online-state';
import { useOnlinePoll } from '../_online/use-online-poll';


/** One stable empty list, so the memo below does not recompute on every render. */
const NO_EVENTS: never[] = [];
export interface PosShellProps {
  person: { personId: string; displayName: string };
  /** The POS capabilities the signed-in person holds (from the server). Offline, the offline actor's own list replaces them. */
  heldPos: string[];
  /** The stores this person may work at. */
  stores: { id: string; name: string; mode?: 'off' | 'test' | 'live'; online?: OnlineFacts }[];
  /** The store of this tablet's live pairing; null on a phone or a kitchen browser. */
  pairedStoreId: string | null;
  /** Where the ERP button goes (the person's normal landing); null when they hold no ERP screen. */
  erpHref: string | null;
  children: ReactNode;
}

// Phone (below sm): the tabs are a fixed bottom bar, every tab the same width, label always visible, 3rem tall. From sm up it is the strip under the top bar.
const NAV = 'fixed inset-x-0 bottom-0 z-30 flex gap-0.5 border-t border-surface-border bg-canvas px-2 pt-1 pb-[env(safe-area-inset-bottom)] sm:static sm:z-auto sm:gap-1 sm:overflow-x-auto sm:border-b sm:border-t-0 sm:bg-transparent sm:px-3 sm:py-1';
const TAB = 'relative min-h-12 min-w-0 flex-1 inline-flex items-center justify-center gap-1 hyphens-auto rounded-full px-0.5 text-center text-xs font-semibold leading-tight sm:whitespace-nowrap sm:flex-none sm:gap-2 sm:px-4 sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const MENU_ITEM = 'min-h-12 flex w-full items-center rounded-xl px-3 text-left text-sm font-semibold hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
// T-532 S4: the saved offline page belongs to whoever is signed in; it goes before they do.
const signOut = () =>
  startTransition(async () => {
    await purgePosShell();
    await signOutAction();
  });
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => (w[0] ?? '').toUpperCase()).join('');

export function PosShell({ person, heldPos, stores, pairedStoreId, erpHref, children }: PosShellProps) {
  const pathname = usePathname();
  const requested = useSearchParams().get('storeId');
  const storeId = pairedStoreId ?? stores.find((s) => s.id === requested)?.id ?? (stores.length === 1 ? (stores[0]?.id ?? null) : null);
  const store = stores.find((s) => s.id === storeId);
  const state = usePosState(storeId);
  const sync = useDeviceSync({ paired: pairedStoreId !== null, personId: person.personId, online: state.online });
  // T-559 R3: the daypart clock. It ticks at each window boundary, on resume and when back online, so the priced views follow the tablet's own clock offline.
  const snapshotMenu = sync.ordersSnapshot?.menu;
  const menuHours = useMemo(() => (snapshotMenu ? asStoreMenu(snapshotMenu as MenuLike).hours : undefined), [snapshotMenu]);
  const clockAt = useMenuClock(menuHours, sync.ordersSnapshot?.nextChangeAt ?? null);
  // T-529 R3: orders saved in the ~6 s before the poll says Offline still print, once.
  useOutageReplay({ paired: pairedStoreId !== null, online: state.online, snapshot: sync.ordersSnapshot, pending: sync.pendingEvents, loaded: sync.pendingLoaded, openStands: state.body?.openStands ?? null });
  // T-621 S1: a deploy's new code waits until nothing is waiting to send, no payment screen is open and the till is online.
  const sendable = sync.sendableEvents ?? NO_EVENTS; // test doubles of useDeviceSync may omit it
  const updateHeld = useUpdateGate({ waiting: sendable.length, online: state.online });
  const [switching, setSwitching] = useState(false);
  const [offlineSince, setOfflineSince] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const avatarRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const signingOut = useRef(false);
  // The real printer path, read once the page is in the browser (the APK plugin is a window object): never a guess.
  const [printer, setPrinter] = useState<'plugin' | 'browser' | null>(null);
  useEffect(() => {
    void registerPosServiceWorker(); // T-532 S4: offline cold start; production only, never throws
    installPrinterBridge(); // T-532 S1: defines window.ShareatPrinter inside the Android shell; a no-op in a browser
    setPrinter(printerMode());
  }, []);
  const bodiesRef = useRef<Record<string, SessionBody | undefined>>({});
  const [notices, setNotices] = useState<string[]>([]);

  const offline = !state.online;
  const actor = sync.offlineActor;
  // T-755 S2: read at the moment an event is queued (the latest sign-in state), so an event made under the offline cashier carries the flag on its stored row.
  const actorRef = useRef(false);
  actorRef.current = actor !== null;
  const shellEnqueue = useMemo(() => makeShellEnqueue(() => actorRef.current), []);
  const caps = new Set(actor ? actor.posCapabilities : heldPos);
  const songShown = pairedStoreId !== null && caps.has('record_sale'); // T-644: the music button exists here; POS-FIX: the page leaves it a gutter
  // T-644: the waiting-line poll runs on EVERY tab of the store tablet (online, signed in as a person who holds record_sale, not an offline sign-in): each answer stamps
  // `pos_seen_at`, which is the only thing that lets diners check in. A phone or a kitchen browser never polls, so it can never make the lobby look open.
  const lobby = useLobbyPoll({ enabled: pairedStoreId !== null && state.online && !actor && caps.has('record_sale'), storeId, signal: state.signals?.l ?? null });
  // T-731: the Feedback tab's badge (a manager only; online, not an offline sign-in).
  const feedbackWaiting = useFeedbackCount({ enabled: state.online && !actor && caps.has('manage_diner_feedback'), storeId, signalCount: state.signals?.f ?? null });
  // T-778: a new website order does not move the state version, so the list has its own poller, on every tab of the store tablet.
  const siteOrders = useOnlinePoll({ facts: store?.online, paired: pairedStoreId !== null, online: state.online, offlineActor: actor !== null, recordSale: caps.has('record_sale') });
  const tabs = visibleTabs(caps, siteOrders.shown);
  const [payRequest, setPayRequest] = useState<string | null>(null);
  useEffect(() => {
    if (pathname !== '/pos' && pathname !== '/pos/online') setPayRequest(null);
  }, [pathname]);
  const query = !pairedStoreId && stores.length > 1 && storeId ? `?storeId=${storeId}` : '';

  // How long the pill says we have been offline; re-read every 30 s so the minutes move.
  useEffect(() => {
    if (!offline) return setOfflineSince(null);
    setOfflineSince((t) => t ?? Date.now());
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [offline]);

  // The phone's avatar panel (a plain disclosure, not an ARIA menu): opening it puts focus on its first item; Escape or a tap outside closes it and
  // hands focus back to the avatar button.
  useEffect(() => {
    if (!menuOpen) return;
    menuRef.current?.querySelector<HTMLElement>('[data-menu-item]')?.focus();
    const close = () => {
      setMenuOpen(false);
      avatarRef.current?.focus();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    const onDown = (e: PointerEvent) => menuRef.current && !menuRef.current.contains(e.target as Node) && close();
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [menuOpen]);

  // Back online with someone else still signed in on the server: send what they queued, then ask the real holder to sign in online (R5).
  useEffect(() => {
    if (actor && actor.personId === person.personId) sync.setOfflineActor(null);
    else if (actor && state.online && sync.pending === 0 && !sync.sending && !signingOut.current) {
      signingOut.current = true;
      sync.setOfflineActor(null);
      signOut();
    }
  }, [actor, person.personId, state.online, sync]);

  const sinceMs = state.failingSinceMs ?? offlineSince;
  // T-621 S3: the sales waiting to send, in exact centavos; offline at or above the rule, everyone at the till sees the warning (the manager is the one called).
  const unsentCentavos = useMemo(() => unsentSalesCentavos(sendable), [sendable]);
  // DEF-985: the last send was refused (not a network stop) and sales are waiting; the pill, the warning and a banner say so even though the till is online.
  const stuck = isStuck(sync.pending, sync.stuck ?? null) ? sync.stuck : null;
  const unsentWarn = showUnsentWarning({ online: state.online, stuck: stuck !== null, unsentCentavos, warnCentavos: sync.ordersSnapshot?.offlineUnsentWarnCentavos ?? null });
  // T-621 S4: an offline X-slip every N hours offline, once per period (remembered in the device meta store, so a reload never reprints).
  const xslip = useOfflineXSlip({ paired: pairedStoreId !== null, online: state.online, offlineSinceMs: offline ? sinceMs : null, hours: sync.ordersSnapshot?.offlineXSlipHours ?? null, pendingEvents: sync.pendingEvents, payment: sync.ordersSnapshot?.payment, printer });
  const pillInput = { online: state.online, sending: sync.sending, pending: sync.pending, stuck: stuck !== null, offlineForMs: sinceMs === null ? 0 : Math.max(0, now - sinceMs), signedOut: state.signedOut === true };
  const pill = statusPillLabel(pillInput);
  const pillShort = statusPillShort(pillInput);
  const pillTone = state.signedOut ? 'danger' : offline || stuck ? 'warning' : sync.sending ? 'info' : 'success';
  const name = actor?.displayName ?? person.displayName;
  const switchCashier = () => (offline ? setSwitching(true) : signOut());
  const signInAgain = () => signOut();
  const showErp = erpHref && !offline;
  // T-527: a refusal is told on EVERY tab, not only Orders. The drain's send wrapper hands the results over before the outbox drops those events, so the
  // view (which still holds them) can name the stand. Read through a ref: the handler is registered once and must see the latest lists.
  const latestNow = { openStands: state.body?.openStands ?? null, pending: sync.pendingEvents ?? [], snapshot: sync.ordersSnapshot ?? null, storeId, signedIn: !state.signedOut && !actor };
  const latest = useRef(latestNow);
  latest.current = latestNow;
  const setResultsHandler = sync.setResultsHandler;
  useEffect(() => {
    setResultsHandler?.((sent, results) => {
      const { openStands, pending, snapshot } = latest.current;
      const view = projectOrders({ openStands: openStands as ServerStand[] | null, sessions: bodiesRef.current }, pending, snapshot ? { stands: snapshot.stands, menu: snapshot.menu as MenuLike } : null);
      const found = refusalNotices(sent, results, view);
      if (found.length > 0) setNotices((n) => [...n, ...found]);
      // T-805: the same answers say which tables started. Inside this handler: a second one would replace it and drop the notices.
      const { storeId: at, signedIn } = latest.current;
      void autoPrintTableSlips(sent, results, { storeId: at, signedIn, on: snapshot !== null && snapshot.payment?.store.autoPrintTableCode !== false, notify: (m) => setNotices((n) => [...n, m]) });
    });
    return () => setResultsHandler?.(null);
  }, [setResultsHandler]);

  const pos = {
    bodiesRef,
    storeId,
    paired: pairedStoreId !== null,
    personId: person.personId,
    offlineActorPersonId: actor?.personId ?? null,
    personName: name,
    online: state.online,
    stuck: Boolean(stuck),
    openStands: state.body?.openStands ?? null,
    openStandsFailed: openStandsFailed(state),
    kitchenQueue: state.body?.kitchenQueue ?? null,
    refillQueue: state.body?.refillQueue ?? null,
    refillTables: state.body?.refillTables ?? null,
    changeRequests: state.body?.changeRequests ?? null,
    // the poll's list while it answers, the cached snapshot's otherwise; either is dropped when it belongs to a business day the tablet's own clock has left behind
    soldOut: state.body?.soldOut
      ? marksHoldingNow(state.body.soldOut, state.body.soldOutDate, clockAt ?? Date.now(), sync.ordersSnapshot?.businessDayStartHour)
      : marksHoldingNow(sync.ordersSnapshot?.soldOut ?? [], sync.ordersSnapshot?.soldOutBusinessDate, clockAt ?? Date.now(), sync.ordersSnapshot?.businessDayStartHour),
    held: caps,
    stateVersion: state.body?.stateVersion ?? null,
    pendingEvents: sync.pendingEvents,
    ordersSnapshot: sync.ordersSnapshot,
    clockAt,
    enqueue: shellEnqueue,
    requestDrain: sync.requestDrain,
    setResultsHandler: sync.setResultsHandler,
    lobby,
    pollSignals: state.signals ?? null,
    siteOrders,
    payRequest,
    requestPay: setPayRequest,
  };

  return (
    <>
      <a href="#pos-main" className="erp-skip-link">Skip to content</a>
      <div className="flex min-h-dvh flex-col bg-canvas text-ink">
        <header className="flex items-center gap-2 border-b border-surface-border px-3 py-2 sm:gap-4 sm:px-4">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <span className="shrink-0 font-display text-xl font-bold">
              Shar<span className="text-brand-ink">E</span>at <span className="hidden text-sm font-semibold text-muted lg:inline">POS</span>
            </span>
            {store ? <span className="min-w-0 truncate rounded-full bg-closed-soft px-3 py-1 text-sm font-semibold text-closed">{store.name}</span> : null}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
            {printer ? (
              <Link href="/pos/printer" className="hidden min-h-12 items-center lg:inline-flex" aria-label="Printer settings">
                <Badge tone={printer === 'plugin' ? 'success' : 'info'} label={printer === 'plugin' ? 'Printer ready' : 'Browser print'} />
              </Link>
            ) : null}
            <Badge tone={pillTone} label={pillShort} className="lg:hidden" />
            <Badge tone={pillTone} label={pill} className="hidden lg:inline-flex" />
            {/* 401: the session ended. The outbox keeps sending (events ride the device cookie); only a person can sign in again. */}
            {state.signedOut ? (
              <Button icon={null} className="hidden min-h-12 sm:inline-flex" onClick={signInAgain}>
                Sign in again
              </Button>
            ) : null}
            {/* Tablet and up: the person, Switch cashier and ERP sit in the bar. */}
            <div className="hidden items-center gap-3 sm:flex">
              <div className="flex items-center gap-2">
                <span aria-hidden="true" className="hidden h-10 w-10 items-center justify-center rounded-full bg-brand text-sm font-bold text-white lg:flex">
                  {initials(name)}
                </span>
                <div className="leading-tight">
                  <p className="text-sm font-semibold">{name}</p>
                  {actor ? <p className="text-xs text-warning-ink">offline sign-in</p> : null}
                </div>
              </div>
              <Button icon={null} className="min-h-12" onClick={switchCashier}>
                Switch cashier
              </Button>
              {showErp ? <AppSwitch current="pos" erpHref={erpHref} /> : null}
            </div>
            {/* Phone: one round avatar button; the person, Switch cashier and ERP live in its small menu so the bar stays one row. */}
            <div ref={menuRef} className="relative sm:hidden">
              <button
                ref={avatarRef}
                type="button"
                aria-label={`${name}: account`}
                aria-controls={menuId}
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((o) => !o)}
                className="flex min-h-12 min-w-12 items-center justify-center rounded-full bg-brand text-sm font-bold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
              >
                {initials(name)}
              </button>
              {menuOpen ? (
                <div id={menuId} role="region" aria-label="Account" className="absolute right-0 top-full z-40 mt-2 w-64 rounded-2xl border border-surface-border bg-surface p-2 shadow-lg">
                  <p className="px-3 py-2 text-sm font-semibold">
                    {name}
                    {actor ? <span className="block text-xs font-normal text-warning-ink">offline sign-in</span> : null}
                  </p>
                  {state.signedOut ? (
                    <button type="button" data-menu-item className={MENU_ITEM} onClick={signInAgain}>
                      Sign in again
                    </button>
                  ) : null}
                  <button type="button" data-menu-item className={MENU_ITEM} onClick={() => (setMenuOpen(false), switchCashier())}>
                    Switch cashier
                  </button>
                  {showErp ? <div className="flex justify-center px-3 py-2"><AppSwitch current="pos" erpHref={erpHref} menuItems /></div> : null}
                </div>
              ) : null}
            </div>
          </div>
        </header>

        {/* T-676 R5: signed out because another tablet's cashier signed in. One plain line; the Sign in again button is in the bar. */}
        {state.signedOut && state.signedOutReason === 'superseded' ? (
          <div role="status" className="w-full bg-warning-soft px-4 py-2 text-center text-sm font-bold text-warning-ink">
            {supersededSentence(state.signedOutBy)}
          </div>
        ) : null}

        {/* T-601 S3: a TEST store says so on every screen (the mode is the server's, read in the layout). */}
        {testBandText(store?.mode) ? (
          <div role="status" className="w-full bg-info-soft px-4 py-2 text-center text-sm font-bold text-info">
            {testBandText(store?.mode)}
          </div>
        ) : null}

        {/* T-526b: while offline, one full-width amber band says what still works (orders-offline.png). The time is the first failed poll. */}
        {offline ? (
          <div role="status" className="w-full bg-warning-soft px-4 py-3 text-sm font-semibold text-warning-ink">
            {posOfflineBandText(sinceMs ?? now)}
          </div>
        ) : null}
        {/* T-621 S3: unsent offline sales at or above the rule. A warning only; selling never stops. */}
        {unsentWarn ? (
          <div role="alert" className="w-full bg-danger-surface px-4 py-3 text-sm font-bold text-danger">
            {unsentWarningText(unsentCentavos)}
          </div>
        ) : null}

        {/* T-621 S1: a quiet note while a new version is held back. Never a modal; selling goes on. */}
        {updateHeld ? (
          <p role="status" className="w-full px-4 py-1 text-center text-xs text-muted">
            {POS_UPDATE_HELD}
          </p>
        ) : null}

        {tabs.length > 0 ? (
          <nav aria-label="POS sections" className={NAV}>
            {tabs.map((t) => {
              const active = t.href === '/pos' ? pathname === '/pos' : pathname.startsWith(t.href);
              const count = tabCount(t.key, state.body, lobby.list?.entries.length ?? null, feedbackWaiting, toActCount(siteOrders.orders));
              return (
                <Link key={t.key} href={`${t.href}${query}`} aria-current={active ? 'page' : undefined} className={`${TAB} ${active ? 'bg-ink text-canvas' : 'text-muted hover:text-ink'}`}>
                  {t.key === 'reservations' ? 'Reser\u00advations' : t.label}
                  {count ? <span className="rounded-full bg-brand px-2 text-xs font-bold text-white max-sm:absolute max-sm:right-0 max-sm:top-0">{count}</span> : null}
                </Link>
              );
            })}
          </nav>
        ) : null}

        <main id="pos-main" tabIndex={-1} className={`min-w-0 flex-1 space-y-3 p-4 pb-24 sm:pb-4 ${songGutterClass(songShown)}`}>
          {state.forbidden ? <Banner full tone="error">{state.forbiddenMessage ?? POS_STORE_ACCESS_LOST}</Banner> : null}
          {state.serverError ? <Banner full tone="error">{state.serverError}</Banner> : null}
          {state.httpError ? <Banner full tone="error">{posHttpErrorMessage(state.httpError, state.httpMessage)}</Banner> : null}
          {sync.unpaired ? <Banner full tone="error">{POS_TABLET_UNPAIRED_MESSAGE}</Banner> : null}
          {stuck ? <Banner full tone="warning">{stuckBannerText(sync.pending, stuck)}</Banner> : null}
          {sync.storageFault ? <Banner full tone="error">{sync.storageFault}</Banner> : null}
          {sync.needsInternet ? <SnapshotBanner reason={sync.snapshotReason} /> : null}
          {notices.map((n, i) => (
            <Banner full key={`${i}-${n}`} tone="warning">
              {n}{' '}
              <Button icon={null} className="min-h-12" data-erp-size="free" onClick={() => setNotices((all) => all.filter((_, j) => j !== i))}>
                OK
              </Button>
            </Banner>
          ))}
          {sync.heldSales > 0 ? <Banner full tone="warning">{posHeldSalesMessage(sync.heldSales, sync.heldMessage)}</Banner> : null}
          {/* T-621 S4: no printer (or it failed): the offline X-slip on screen, with Print. Selling goes on around it. */}
          {xslip.onScreen ? (
            <section aria-label="Offline X-slip" className="rounded-2xl border border-surface-border bg-surface p-4">
              <pre className="relative overflow-x-auto font-mono text-xs leading-snug text-ink">{xslip.onScreen.join('\n')}</pre>
              <div className="mt-3 flex gap-2">
                <Button icon={null} className="min-h-12" onClick={xslip.printOnScreen}>
                  Print
                </Button>
                <Button icon={null} className="min-h-12" onClick={xslip.dismiss}>
                  Close
                </Button>
              </div>
            </section>
          ) : null}
          {sync.conflicts > 0 ? (
            <Banner full tone="warning">
              {POS_CONFLICT_MESSAGE}{' '}
              <Button icon={null} className="min-h-12" onClick={sync.clearConflicts}>
                OK
              </Button>
            </Banner>
          ) : null}
          {storeId || stores.length === 0 ? (
            // No store at all: the page below shows its own refusal card for this person, not a sentence from the shell.
            <PosContext.Provider value={pos}>{children}</PosContext.Provider>
          ) : (
            <section aria-labelledby="pos-pick-store" className="mx-auto max-w-md rounded-2xl border border-surface-border bg-surface p-5">
              <h1 id="pos-pick-store" className="text-lg font-semibold">
                Choose a store
              </h1>
              <ul className="mt-3 space-y-2">
                {stores.map((s) => (
                  <li key={s.id}>
                    <Link href={`${pathname}?storeId=${s.id}`} className="flex min-h-12 items-center rounded-xl border border-field-border px-4 text-base font-semibold hover:bg-canvas">
                      {s.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </main>
      </div>
      {/* T-644 S3: birthday-song requests, on every tab of the store tablet. The scheduler runs for anyone who holds record_sale there (an offline sign-in too); the poll and the answers need the internet and the signed-in person. */}
      <PosContext.Provider value={pos}>
        <BirthdayPrompt storeId={songShown ? storeId : null} online={state.online && !actor} reasons={reasonRowsOf(sync.ordersSnapshot, 'birthday_decline')} />
      </PosContext.Provider>
      <SwitchCashierDialog open={switching} onClose={() => setSwitching(false)} onSwitched={sync.setOfflineActor} />
    </>
  );
}
