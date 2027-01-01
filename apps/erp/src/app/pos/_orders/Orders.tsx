'use client';

/**
 * T-527 - the Orders tab: reads what the shell polled, fetches each open table's lines, applies the outbox's pending events on top (`projectOrders`), and
 * turns every tap into ONE outbox event through `submitPosEvent` (enqueue, then ask for a send). Nothing is written straight to a server (A2, one path).
 * Only a paired store tablet may write (row 447); a phone reads. The store always comes from the shell, which takes it from the pairing first.
 */
import { standLabel, standShortLabel } from '@shareat/domain/pos/stand-label';
import { useEffect, useMemo, useRef, useState } from 'react';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import type { PosEvent } from '@/lib/pos-device';
import { Banner } from '@/components/ui';
import { reserveTerminalSeq } from '@/lib/pos-device';
import { lastPrintFailure, printFailedNotice, printLines, type PrintResult } from '@/lib/pos-print/adapter';
import { useDeviceLayout } from '@/lib/pos-print/device-layout';
import { formatReceipt } from '@/lib/pos-print/receipt-text';
import type { PrintLayout, ReceiptView } from '@/lib/pos-print/types';
import { projectBill } from '../_payment/bill';
import { lineApprovalMode, resolveApproval } from '../_shell/line-approval';
import { extraHeadsId } from '../_payment/uuidv5';
import { printSettingsOf, SENTENCES } from '../_payment/logic';
import { PaymentPanel } from '../_payment/PaymentPanel';
import { voucherOnBill } from '../_payment/voucher-on-bill';
import { ReceiptScreen } from '../_payment/ReceiptScreen';
import { usePos } from '../_shell/pos-context';
import { OutageBanner } from '../_kitchen/outage-jobs';
import { useOutagePrint } from '../_kitchen/use-outage-print';
import { newDeviceId } from './ids';
import { OrderDialog, CancelLineDialog, VoidStandDialog, UnlockHeadsDialog, VoucherDialog, VOUCHER_OFFLINE, LoyaltyDialog, LOYALTY_OFFLINE, DetailsDialog, type OrderDialogMode, type OrderSend } from './OrderDialogs';
import type { MenuLike } from './menu-filter';
import { onlineMenu } from './online-menu';
import { OrdersView } from './OrdersView';
import { TableCodeDialog, TABLE_CODE_OFFLINE } from './TableCodeDialog';
import { checkVoucherAction, redeemVoucherAction, removeVoucherAction } from '../vouchers/actions';
import { applyLoyaltyCodeAction, findLoyaltyMembersAction, issueCardCodeAction, linkLoyaltyCardAction, readLoyaltyBillAction, removeLoyaltyCardAction, removeLoyaltyRewardAction } from '../loyalty/actions';
import { ApprovalQueue, type ChangeRequestRow } from './ApprovalQueue';
import { PhoneRequests } from './PhoneRequests';
import { serveLineAction } from '../kitchen/actions';
import { checkPendingOrders } from './pending';
import { actingPersonId, addLinesEvent, cancelLineEvent, ordersAccess, seatEvent, submitPosEvent, takeOutEvent, sessionDetailsEvent, voidSessionEvent, headsMaxOf, HEADS_UNLOCK_OFFLINE, reasonsOf } from './payloads';
import { seatingCountLabels } from './seating';
import { openTablesOf, projectOrders, WAITING_TABLES, type GhostLine, type ServerStand, type SessionBody } from './project';
import { droppedEvents, SETTLE_MAX_MS, stillSettling, type Settling } from './settle';
import { depositForSession, type ReservationRow } from '../_reservations/logic';
import { unlockHeadsAction } from '../refills/actions';
import { queueOf } from '../_shell/offline-flag';
import { payRequestStep } from '../_online/online-state';

/** How many table reads run at once when the list changes. */
const FETCH_AT_ONCE = 4;
/** C-08: some tables' lines did not load. What shows for them is what this tablet last knew, not necessarily what is on the table. */
export const ORDERS_LOAD_FAILED = "Some tables' lines could not be loaded, so what shows may be out of date.";
const CLOCK_MS = 30_000;
const EMPTY: PosEvent[] = [];

/** T-734 S4: one loyalty call as the dialog wants it: the server's answer, or the till's own sentence when the call itself failed (offline, a dropped connection). A page navigation answers as a quiet failure. */
async function loyaltyCall<T extends { ok: boolean }>(call: () => Promise<T>, online: boolean): Promise<T | { ok: false; error: string }> {
  try {
    const r = await call();
    return isNavigating(r) ? { ok: false, error: '' } : r;
  } catch (err) {
    return { ok: false, error: actionFailureSentence(err, online) };
  }
}

export function Orders() {
  const pos = usePos();
  const [bodies, setBodies] = useState<Record<string, SessionBody | undefined>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [dialog, setDialog] = useState<OrderDialogMode | null>(null);
  const [cancelling, setCancelling] = useState<{ lineId: string; name: string } | null>(null);
  const [unlocking, setUnlocking] = useState<{ sessionId: string; label: string } | null>(null);
  const [voiding, setVoiding] = useState<{ sessionId: string; label: string } | null>(null);
  const [detailing, setDetailing] = useState<string | null>(null);
  const [tableCode, setTableCode] = useState<{ sessionId: string; label: string } | null>(null);
  const [voucher, setVoucher] = useState<{ sessionId: string; label: string } | null>(null);
  const [loyalty, setLoyalty] = useState<{ sessionId: string; label: string } | null>(null); // T-734 S4
  const [landed, setLanded] = useState<Record<string, number | null>>({});
  const [settling, setSettling] = useState<Settling[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [serving, setServing] = useState<string | null>(null);
  const [paying, setPaying] = useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = useState<{ view: ReceiptView; layout: PrintLayout; receiptNo: string } | null>(null);
  // The receipt screen after Finish. It lives HERE, not in the Payment panel: the panel goes when the paid table leaves the open list (the poll), the receipt stays until Done.
  const [receipt, setReceipt] = useState<{ view: ReceiptView; layout: PrintLayout; receiptNo: string; lines: string[]; notice: string | null; printed: boolean } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [extraIds, setExtraIds] = useState<Record<string, string>>({}); // a bundle's extra-heads line id, derived like the server does (uuidv5)
  const [now, setNow] = useState(0);
  // C-08: tables whose lines could not be read (a failure, not an empty table); `reload` re-reads them.
  const [loadFailed, setLoadFailed] = useState<Record<string, true>>({});
  const [reload, setReload] = useState(0);
  const opener = useRef<HTMLElement | null>(null); // the control that opened the seat/add panel: focus goes back to it on close
  const lastSeen = useRef(new Map<string, GhostLine>()); // every line a table body ever held, so a cancelled one can stay on screen until the server confirms
  const seen = useRef<{ events: PosEvent[]; sessionOf: (e: PosEvent) => string | null }>({ events: [], sessionOf: () => null });

  const stands = (pos?.openStands ?? null) as ServerStand[] | null;
  const standKey = stands?.map((s) => s.sessionId).join(',') ?? '';
  const version = pos?.stateVersion ?? null;
  const storeId = pos?.storeId ?? null;
  const snapshot = pos?.ordersSnapshot ?? null;
  const menu = (snapshot?.menu ?? null) as MenuLike | null;
  const webMenu = useMemo(() => (menu ? onlineMenu(menu) : null), [menu]); // T-778: what a website order's table is priced from
  // T-576: the store's rule for a manager PIN on a line cancel / line discount; offline the till goes ahead and flags it.
  const approvalMode = lineApprovalMode(snapshot?.requirePinLineActions, pos?.online ?? false);
  const clockAt = pos?.clockAt;
  const menuAt = useMemo(() => (clockAt === undefined ? undefined : new Date(clockAt)), [clockAt]); // T-559: the picker's "now" follows the shell's menu clock

  // What is drawn: the dropped-but-not-yet-caught-up events (settling) first, then the outbox as it stands.
  const outbox = pos?.pendingEvents ?? EMPTY;
  const applied = useMemo(() => [...settling.map((s) => s.event), ...outbox.filter((e) => !settling.some((s) => s.event.seq === e.seq))], [settling, outbox]);
  const view = useMemo(() => {
    const cancelling = new Set(applied.filter((e) => e.kind === 'line.cancelled').map((e) => (e.payload as { lineId?: unknown }).lineId));
    const ghosts = [...lastSeen.current.values()].filter((g) => cancelling.has(g.line.id));
    return projectOrders({ openStands: stands, sessions: bodies }, applied, snapshot && menu ? { stands: snapshot.stands, menu } : null, ghosts);
  }, [stands, bodies, applied, snapshot, menu]);
  // T-529 R3: offline, a sent order also goes out on paper (one ticket per station). The tables' labels come from the view, which includes tables opened offline.
  const printOutage = useOutagePrint(
    pos,
    () => Object.fromEntries(view.tiles.map((t) => [t.sessionId, standShortLabel({ number: t.standNumber, name: t.standName })])),
    // T-775: the counts go on the table's first order only; a table whose lines are not loaded is left out rather than guessed.
    () =>
      Object.fromEntries(
        view.tiles.flatMap((t) => {
          const s = view.sessions[t.sessionId];
          return s?.loaded ? [[t.sessionId, { counts: t.seatingCounts, note: t.seatingNote, firstAt: s.lines.map((l) => l.addedAtDevice).find((a) => a !== null) ?? undefined }]] : [];
        }),
      ),
  );
  const sessionOf = (e: PosEvent): string | null => {
    const p = e.payload as { sessionId?: unknown; lineId?: unknown };
    if (typeof p.sessionId === 'string') return p.sessionId;
    // a cancelled line the server body already dropped is in no view any more: its table is where it was last seen
    return (typeof p.lineId === 'string' ? lastSeen.current.get(p.lineId)?.sessionId : undefined) ?? Object.keys(view.sessions).find((id) => view.sessions[id]!.lines.some((l) => l.id === p.lineId)) ?? null;
  };
  seen.current.sessionOf = sessionOf;

  // An event the outbox dropped starts settling; the bodies' versions and the poll's version decide when it lets go.
  useEffect(() => {
    const dropped = droppedEvents(seen.current.events, outbox);
    seen.current.events = outbox;
    if (dropped.length === 0) return;
    const at = Date.now();
    setSettling((cur) => [...cur, ...dropped.map((event) => ({ event, sessionId: seen.current.sessionOf(event), versionAtDrop: version, droppedAtMs: at }))]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the version at the moment of the drop is the one wanted, not a trigger
  }, [outbox]);
  useEffect(() => {
    if (settling.length === 0) return;
    const check = () =>
      setSettling((cur) => {
        const kept = stillSettling(cur, { version, landed, nowMs: Date.now() });
        return kept.length === cur.length ? cur : kept;
      });
    check();
    const t = setTimeout(check, SETTLE_MAX_MS);
    return () => clearTimeout(t);
  }, [settling, version, landed]);

  useEffect(() => {
    if (dialog === null && opener.current) {
      opener.current.focus();
      opener.current = null;
    }
  }, [dialog]);

  // The shell's refusal notice names a cancelled line's stand from these bodies.
  const bodiesRef = pos?.bodiesRef;
  useEffect(() => {
    if (bodiesRef) bodiesRef.current = bodies;
  }, [bodiesRef, bodies]);

  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(t);
  }, []);

  // T-801: after a voucher is used the table is read before the window closes, so Pay never opens on the old bill. A failed read keeps the last body, as the poll's does.
  const readTable = async (id: string) => {
    if (!storeId) return;
    try {
      const res = await fetch(`/api/pos/session/${id}?storeId=${encodeURIComponent(storeId)}`, { credentials: 'same-origin' });
      if (!res.ok) return;
      const body = (await res.json()) as SessionBody;
      setBodies((b) => ({ ...b, [id]: body }));
    } catch (err) {
      console.error('[pos orders] could not read table', id, err);
    }
  };

  // A table that left the open list takes its last-seen lines with it.
  useEffect(() => {
    const open = new Set(standKey.split(','));
    for (const [lineId, g] of lastSeen.current) if (!open.has(g.sessionId)) lastSeen.current.delete(lineId);
  }, [standKey]);

  // One read per open table whenever the list changes. A failed read (offline, signed out) keeps the last body, which is what the tablet knows.
  useEffect(() => {
    if (!storeId || !standKey) return;
    let stopped = false;
    const ids = standKey.split(',');
    void (async () => {
      for (let i = 0; i < ids.length; i += FETCH_AT_ONCE) {
        await Promise.all(
          ids.slice(i, i + FETCH_AT_ONCE).map(async (id) => {
            try {
              const res = await fetch(`/api/pos/session/${id}?storeId=${encodeURIComponent(storeId)}`, { credentials: 'same-origin' });
              const body = res.ok ? ((await res.json()) as SessionBody) : undefined;
              if (!stopped && !body && res.status !== 404) {
                console.error('[pos orders] could not read table', id, res.status);
                setLoadFailed((f) => ({ ...f, [id]: true }));
              }
              if (!stopped && (body || res.status === 404)) {
                setLoadFailed((f) => {
                  if (!f[id]) return f;
                  const { [id]: _gone, ...rest } = f;
                  return rest;
                });
                for (const line of body?.lines ?? []) lastSeen.current.set(line.id, { sessionId: id, line });
                setBodies((b) => ({ ...b, [id]: body }));
                setLanded((l) => ({ ...l, [id]: version })); // this body was read for THIS state version
              }
            } catch (err) {
              // offline or a broken answer: keep the last body, and say the table did not load rather than that it is empty
              console.error('[pos orders] could not read table', id, err);
              if (!stopped) setLoadFailed((f) => ({ ...f, [id]: true }));
            }
          }),
        );
      }
    })();
    return () => {
      stopped = true;
    };
  }, [storeId, standKey, version, reload]);

  // The bill of the table being paid. A pending bundle with extra heads needs the server's derived line id first (async), so the bill is built here, in
  // front of the early return, and an effect fills the ids in.
  const payingOnline = view.tiles.some((t) => t.sessionId === paying && t.online);
  const draftBill = useMemo(
    () => (paying && snapshot?.payment ? projectBill({ sessionId: paying, view: view.sessions[paying], body: bodies[paying], pending: applied, menu: payingOnline ? (webMenu ?? menu) : menu, presets: snapshot.payment.discountPresets, chargePresets: snapshot.payment.chargePresets, extraIds }) : null),
    [paying, snapshot, view, bodies, applied, menu, webMenu, payingOnline, extraIds],
  );
  const missingExtra = draftBill?.needsExtraFor.join(',') ?? '';
  useEffect(() => {
    if (!missingExtra) return;
    let stopped = false;
    void Promise.all(missingExtra.split(',').map(async (id) => [id, await extraHeadsId(id)] as const)).then((pairs) => {
      if (!stopped) setExtraIds((cur) => ({ ...cur, ...Object.fromEntries(pairs) }));
    });
    return () => {
      stopped = true;
    };
  }, [missingExtra]);

  // T-778: the Online tab's Pay asks for one table's Pay screen; it opens once that table's lines are here.
  const payRequest = pos?.payRequest ?? null;
  const requestPay = pos?.requestPay;
  const payTile = view.tiles.find((t) => t.sessionId === payRequest);
  const payStep =
    payRequest === null
      ? 'wait'
      : payRequestStep({ loaded: view.sessions[payRequest]?.loaded === true, listed: payTile !== undefined, paid: payTile?.paid === true, busy: paying !== null || dialog !== null || selected !== null });
  useEffect(() => {
    if (payStep === 'wait') return;
    if (payStep === 'open') {
      setSelected(payRequest);
      setPaying(payRequest);
    }
    requestPay?.(null);
  }, [payStep, payRequest, requestPay]);

  if (!pos) return null;
  const access = ordersAccess({ paired: pos.paired });
  const personId = actingPersonId(pos.offlineActorPersonId ? { personId: pos.offlineActorPersonId } : null, pos.personId);
  const submit = async (event: ReturnType<typeof seatEvent>): Promise<string | null> => {
    const result = await submitPosEvent({ enqueue: queueOf(pos), requestDrain: pos.requestDrain }, event);
    setProblem(result.ok ? null : result.message);
    if (result.ok) void printOutage(result.event);
    return result.ok ? null : result.message;
  };
  const build = async (make: () => ReturnType<typeof seatEvent>): Promise<string | null> => {
    try {
      return await submit(make());
    } catch (e) {
      return e instanceof Error ? e.message : 'That could not be sent.';
    }
  };

  const open = (mode: OrderDialogMode) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDialog(mode);
  };
  const tileOf = (id: string) => view.tiles.find((t) => t.sessionId === id);
  const labelOf = (id: string) => {
    const t = tileOf(id);
    return standLabel({ number: t?.standNumber, name: t?.standName });
  };
  const send = (o: OrderSend): Promise<string | null> => {
    const priceList = dialog?.kind === 'add' && dialog.online ? webMenu : menu;
    if (!priceList || !dialog) return Promise.resolve('The menu is not on this tablet yet.');
    const base = { personId, menu: priceList, now: new Date(), newId: newDeviceId, cart: o.cart };
    if (dialog.kind === 'seat') return build(() => seatEvent({ ...base, standId: o.standId!, heads: o.heads, seating: o.seating }));
    if (dialog.kind === 'take_out') return build(() => takeOutEvent({ ...base, name: o.name }));
    return build(() => addLinesEvent({ ...base, sessionId: dialog.sessionId, heads: o.heads }));
  };

  // T-787: false while offline, while sales are not going through, or under an offline sign-in: the server's list of this table cannot be trusted or read.
  const kitchenAskable = pos.online && !pos.stuck && !pos.offlineActorPersonId;
  // T-787: asks the server for a dine-in table's pending orders, and (T-778) whether a website order's table still stands as shown. Undefined = nothing to ask.
  const pendingCheck = (sessionId: string, forVoid = false) => {
    const tile = tileOf(sessionId);
    if (!storeId || !kitchenAskable || !(tile?.mode === 'dine_in' || tile?.online)) return undefined;
    return async () => {
      const checked = await checkPendingOrders({ storeId, sessionId, fetch: (...x) => fetch(...x), online: tile.online ? (bodies[sessionId]?.online ?? null) : null, forVoid });
      if (checked.kind === 'stopped' && checked.reread) setReload((n) => n + 1);
      return checked;
    };
  };
  // T-671 S2: any cashier voids a whole table with a reason only, online or offline (saved to the outbox like any action).
  const confirmVoid = async (v: { sessionId: string }, reason: string): Promise<string | null> => {
    const checked = await pendingCheck(v.sessionId, true)?.();
    if (checked?.kind === 'stopped') return checked.sentence;
    return build(() => voidSessionEvent({ personId, sessionId: v.sessionId, reason, now: new Date(), offline: !kitchenAskable || checked?.kind === 'unreachable' }));
  };
  // T-787: the kitchen forgot to tap. Online only, the same action the Kitchen tab uses (all that is left on the line).
  const serve = async (lineId: string) => {
    setServing(lineId);
    try {
      const r = await serveLineAction({ storeId: storeId ?? '', lineId });
      if (isNavigating(r)) return;
      setProblem(r.ok ? null : r.error);
      if (r.ok) setReload((n) => n + 1);
    } catch (err) {
      setProblem(actionFailureSentence(err, pos.online));
    } finally {
      setServing(null);
    }
  };

  const payment = snapshot?.payment ?? null;
  const deviceLayout = useDeviceLayout();
  const payingTile = paying ? tileOf(paying) : undefined;
  const reprint = async () => {
    if (!lastReceipt) return;
    const result: PrintResult = await printLines(formatReceipt({ ...lastReceipt.view, reprint: true }, lastReceipt.layout), { copies: payment?.store.receiptCopies ?? 1 });
    setNotice(result === 'failed' ? printFailedNotice(SENTENCES.printFailed) : null);
  };
  const reprintFromScreen = async () => {
    if (!receipt) return;
    // T-671 S3: the first print of a receipt the register did not print at payment is the ORIGINAL, not a REPRINT.
    const result: PrintResult = await printLines(formatReceipt({ ...receipt.view, reprint: receipt.printed }, receipt.layout), { copies: payment?.store.receiptCopies ?? 1 });
    setReceipt((r) => (r ? { ...r, notice: result === 'failed' ? printFailedNotice(SENTENCES.printFailed) : null, printed: result === 'failed' ? r.printed : true } : r));
  };
  // T-801: the voucher already on the bill the window is open for, priced as the Pay screen prices it.
  const onBill =
    voucher && payment
      ? voucherOnBill(
          projectBill({ sessionId: voucher.sessionId, view: view.sessions[voucher.sessionId], body: bodies[voucher.sessionId], pending: applied, menu, presets: payment.discountPresets, chargePresets: payment.chargePresets, extraIds }),
          payment.rules,
          payment.store.vatRegistered,
        )
      : null;
  if (paying && payingTile) {
    const session = view.sessions[paying];
    return (
      <div className="space-y-3">
        {payment && draftBill ? (
          <PaymentPanel
            key={paying}
            sessionId={paying}
            label={labelOf(paying)}
            heads={Math.max(session?.headsCashier ?? 0, session?.headsServer ?? 0)}
            isTakeOut={payingTile.mode === 'take_out'}
            {...(payingTile.online ? { onlineOrder: bodies[paying]?.online ?? null } : {})}
            billRequestedAt={payingTile.billRequestedAt ?? null}
            customer={{ name: payingTile.customerName ?? null, tin: payingTile.customerTin ?? null, address: payingTile.customerAddress ?? null }}
            bill={draftBill}
            loadFailed={loadFailed[paying] === true}
            onRetryLoad={() => setReload((n) => n + 1)}
            presets={payment.discountPresets}
            chargePresets={payment.chargePresets}
            deposit={depositForSession(snapshot?.reservations as ReservationRow[] | undefined, pos?.pendingEvents, paying)}
            tenders={payment.tenders}
            rules={payment.rules}
            vatRegistered={payment.store.vatRegistered}
            terminalNo={payment.store.terminalNo}
            storeCode={payment.store.code}
            storeName={payment.store.name}
            identity={payment.store.identity}
            storeMode={payment.store.mode}
            cashierName={pos.personName ?? payment.staff.find((s) => s.personId === personId)?.displayName ?? ''}
            personId={personId}
            online={pos.online}
            checkPending={pendingCheck(paying)}
            approvalMode={approvalMode}
            loadLobbyClaims={pos.lobby?.approvedClaims}
            layout={deviceLayout}
            copies={printSettingsOf(payment.store, deviceLayout).copies}
            autoPrint={payment.store.autoPrintReceipt === true}
            deps={{ reserveTerminalSeq, newId: newDeviceId, enqueue: queueOf(pos), requestDrain: pos.requestDrain, print: printLines, lastPrintFailure }}
            sendEvent={async (event) => (await submitPosEvent({ enqueue: queueOf(pos), requestDrain: pos.requestDrain }, event).then((r) => (r.ok ? null : r.message)))}
            newId={newDeviceId}
            onBack={() => setPaying(null)}
            onPaid={(done) => {
              setLastReceipt({ view: done.view, layout: done.layout, receiptNo: done.receiptNo });
              setReceipt({ view: done.view, layout: done.layout, receiptNo: done.receiptNo, lines: done.lines, notice: done.notice, printed: done.print !== 'skipped' });
              setNotice(null);
              setPaying(null);
              setSelected(null);
            }}
          />
        ) : (
          <Banner full tone="warning">This tablet has not loaded its price list yet. Connect it to the internet once, then try again.</Banner>
        )}
        {payment && draftBill ? null : (
          <button type="button" data-erp-size="free" className="min-h-12 inline-flex items-center rounded-full border border-surface-border bg-surface px-6 text-sm font-semibold hover:bg-canvas" onClick={() => setPaying(null)}>
            Back
          </button>
        )}
      </div>
    );
  }

  return (
    // T-778: any tap here drops a waiting Pay request, including in the phone-request and approval boxes, whose open state lives inside them.
    <div className="space-y-3" onClickCapture={() => payRequest !== null && requestPay?.(null)}>
      {receipt ? <ReceiptScreen printed={receipt.printed} lines={receipt.lines} receiptNo={receipt.receiptNo} notice={receipt.notice} onReprint={() => void reprintFromScreen()} onDone={() => setReceipt(null)} /> : null}
      {problem ? <Banner full tone="error">{problem}</Banner> : null}
      {Object.keys(loadFailed).length > 0 && pos?.online ? (
        <Banner full tone="warning">
          {ORDERS_LOAD_FAILED}{' '}
          <button type="button" data-erp-size="free" className="min-h-12 rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold" onClick={() => setReload((n) => n + 1)}>
            Retry
          </button>
        </Banner>
      ) : null}
      <OutageBanner />
      {notice ? <Banner full tone="warning">{notice}</Banner> : null}
      {access.canWrite && stands === null ? <p className="text-sm text-muted">{WAITING_TABLES}</p> : null}
      {storeId && (pos.held?.has('record_sale') || pos.held?.has('request_pos_refill')) ? <PhoneRequests storeId={storeId} online={pos.online} version={version} /> : null}
      {pos.held?.has('record_sale') && Array.isArray(pos.changeRequests) ? <ApprovalQueue storeId={storeId ?? ''} rows={pos.changeRequests as ChangeRequestRow[]} online={pos.online} /> : null}
      {dialog ? <OrderDialog mode={dialog} menu={dialog.kind === 'add' && dialog.online ? webMenu : menu} stands={snapshot?.stands ?? []} tiles={view.tiles} onClose={() => setDialog(null)} onSend={send} at={menuAt} headsMax={headsMaxOf(snapshot?.partySizeMax)} countLabels={seatingCountLabels(snapshot)} openTables={openTablesOf(pos.online, stands, pos.openStandsFailed)} /> : null}
      <div hidden={dialog !== null}>
        <OrdersView
          readOnly={!access.canWrite}
          tiles={view.tiles}
          sessions={view.sessions}
          selectedSessionId={selected}
          nowMs={now}
          warnMinutes={snapshot?.tableWarnMinutes ?? null}
          onSeat={() => open({ kind: 'seat' })}
          onTakeOut={() => open({ kind: 'take_out' })}
          onSelect={(id) => setSelected((cur) => (cur === id ? null : id))}
          onAddItems={(id) => open({ kind: 'add', sessionId: id, label: labelOf(id), heads: Math.max(view.sessions[id]?.headsCashier ?? 0, view.sessions[id]?.headsServer ?? 0), packageOpen: tileOf(id)?.packageName != null, takeOut: tileOf(id)?.mode === 'take_out', online: tileOf(id)?.online === true })}
          onlinePrices={webMenu !== null}
          onPay={(id) => setPaying(id)}
          onDetails={pos.held?.has('record_sale') ? (id) => setDetailing(id) : undefined}
          canReprint={lastReceipt !== null}
          onReprint={() => void reprint()}
          unlockHeads={{ onUnlock: (id) => setUnlocking({ sessionId: id, label: labelOf(id) }), note: pos.online ? null : HEADS_UNLOCK_OFFLINE }}
          voucher={{ onOpen: (id) => setVoucher({ sessionId: id, label: labelOf(id) }), note: pos.online ? null : VOUCHER_OFFLINE }}
          loyalty={{ onOpen: (id) => setLoyalty({ sessionId: id, label: labelOf(id) }), note: pos.online ? null : LOYALTY_OFFLINE }}
          tableCode={{ onOpen: (id) => setTableCode({ sessionId: id, label: labelOf(id) }), note: pos.online ? null : TABLE_CODE_OFFLINE }}
          voidTable={{ onVoid: (id) => setVoiding({ sessionId: id, label: labelOf(id) }), blockedNote: null }}
          onCancelLine={(lineId, name) => {
            const line = Object.values(view.sessions).flatMap((s) => s.lines).find((l) => l.id === lineId);
            setCancelling({ lineId, name: line ? `${line.qty} × ${line.name}` : (name ?? 'This line') });
          }}
          offline={!kitchenAskable}
          {...(kitchenAskable && storeId && pos.held?.has('serve_pos_ticket') ? { onServe: (lineId: string) => void serve(lineId) } : {})}
          servingLineId={serving}
        />
      </div>
      {unlocking && pos.storeId ? (
        <UnlockHeadsDialog
          label={unlocking.label}
          reasons={reasonsOf(snapshot, 'heads_unlock')}
          needsPin={pos.held?.has('approve_pos_correction') !== true}
          onClose={() => setUnlocking(null)}
          onConfirm={async (reason, pin) => {
            // T-671 S1: online only, judged by the server (record_sale, the reason, the manager's PIN); the lock lifts when the next state read shows the count.
            try {
              const r = await unlockHeadsAction({ storeId: storeId ?? '', sessionId: unlocking.sessionId, reason, ...(pin ? { pin } : {}) });
              if (isNavigating(r)) return null;
              return r.ok ? null : r.error;
            } catch (err) {
              return actionFailureSentence(err, pos.online);
            }
          }}
        />
      ) : null}
      {voucher && pos.storeId ? (
        <VoucherDialog
          label={voucher.label}
          onBill={onBill}
          onClose={() => setVoucher(null)}
          onCheck={async (code) => {
            try {
              const r = await checkVoucherAction({ storeId: storeId ?? '', sessionId: voucher.sessionId, code });
              return isNavigating(r) ? { ok: false as const, error: '' } : r;
            } catch (err) {
              return { ok: false as const, error: actionFailureSentence(err, pos.online) };
            }
          }}
          onRedeem={async (code) => {
            // T-729 S4: online only, judged by the server (record_sale and every voucher rule); the table is read again before the window closes.
            try {
              const r = await redeemVoucherAction({ storeId: storeId ?? '', sessionId: voucher.sessionId, code });
              if (isNavigating(r)) return null;
              if (!r.ok) return r.error;
              await readTable(voucher.sessionId);
              return null;
            } catch (err) {
              return actionFailureSentence(err, pos.online);
            }
          }}
          onRemove={async () => {
            try {
              const r = await removeVoucherAction({ storeId: storeId ?? '', sessionId: voucher.sessionId });
              if (isNavigating(r)) return null;
              if (!r.ok) return r.error;
              await readTable(voucher.sessionId);
              return null;
            } catch (err) {
              return actionFailureSentence(err, pos.online);
            }
          }}
        />
      ) : null}
      {loyalty && pos.storeId ? (
        <LoyaltyDialog
          label={loyalty.label}
          onClose={() => setLoyalty(null)}
          api={{
            // T-734 S4: online only, judged by the server (record_sale and every loyalty rule); a throw (the connection dropped mid-call) is turned into the till's own words.
            read: () => loyaltyCall(() => readLoyaltyBillAction({ storeId: storeId ?? '', sessionId: loyalty.sessionId }), pos.online),
            find: (query) => loyaltyCall(() => findLoyaltyMembersAction({ storeId: storeId ?? '', query }), pos.online),
            link: (memberId) => loyaltyCall(() => linkLoyaltyCardAction({ storeId: storeId ?? '', sessionId: loyalty.sessionId, memberId }), pos.online),
            apply: (code) => loyaltyCall(() => applyLoyaltyCodeAction({ storeId: storeId ?? '', sessionId: loyalty.sessionId, code }), pos.online),
            removeReward: (redemptionId) => loyaltyCall(() => removeLoyaltyRewardAction({ storeId: storeId ?? '', sessionId: loyalty.sessionId, redemptionId }), pos.online),
            removeCard: () => loyaltyCall(() => removeLoyaltyCardAction({ storeId: storeId ?? '', sessionId: loyalty.sessionId }), pos.online),
            cardCode: (phone) => loyaltyCall(() => issueCardCodeAction({ storeId: storeId ?? '', phone }), pos.online),
          }}
        />
      ) : null}
      {tableCode && storeId ? <TableCodeDialog storeId={storeId} sessionId={tableCode.sessionId} label={tableCode.label} online={pos.online} layout={deviceLayout} onClose={() => setTableCode(null)} /> : null}
      {detailing && tileOf(detailing) ? (
        <DetailsDialog
          label={labelOf(detailing)}
          values={{ note: tileOf(detailing)!.seatingNote ?? '', name: tileOf(detailing)!.customerName ?? '', tin: tileOf(detailing)!.customerTin ?? '', address: tileOf(detailing)!.customerAddress ?? '' }}
          onClose={() => setDetailing(null)}
          onConfirm={async (v) => (Object.keys(v).length === 0 ? null : build(() => sessionDetailsEvent({ personId, sessionId: detailing, ...v, now: new Date() })))}
        />
      ) : null}
      {voiding ? <VoidStandDialog label={voiding.label} reasons={reasonsOf(snapshot, 'table_void')} onClose={() => setVoiding(null)} onConfirm={(reason) => confirmVoid(voiding, reason)} /> : null}
      {cancelling ? (
        <CancelLineDialog
          lineName={cancelling.name}
          reasons={reasonsOf(snapshot, 'line_cancel')}
          onClose={() => setCancelling(null)}
          approvalMode={approvalMode}
          onConfirm={async (reason, pin) => {
            // T-576: the manager PIN is checked first; a wrong one is shown in the dialog and the line is NOT cancelled.
            const a = await resolveApproval({ mode: approvalMode, pin, action: 'line.cancelled', targetId: cancelling.lineId, fetch: (...x) => fetch(...x) });
            return 'error' in a ? a.error : build(() => cancelLineEvent({ personId, lineId: cancelling.lineId, reason, now: new Date(), approval: a.fields }));
          }}
        />
      ) : null}
    </div>
  );
}
