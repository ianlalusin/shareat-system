'use client';
// busiest-first: exempt (POS workflow screen, not a card page). (T-683)

/**
 * T-528 R2-R4 - the Payment screen (payment.png, payment-offline.png): the itemized bill on the left, the payments on the right. Tap a line to discount it;
 * tap a tender to add a payment with the remaining balance filled in; Finish saves the sale to the outbox, prints the receipt and closes. Online or offline
 * it is the same path. Every figure comes from `priceBill` (the server's own function) and `logic.ts`; this file only draws them and forwards taps.
 * Tokens only. Every control is 3rem or taller (`min-h-12`) and opts out of the compact-control rule (`data-erp-size="free"`).
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { PAYMENT_CHANGED, type PendingCheck } from '../_orders/pending';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { add, fromCentavos, money, toCentavos } from '@shareat/core/money';
import { nativeAttrs, POS_STATUTORY_HOLDER_RULES, rulesOf } from '@shareat/domain/field-rules';
import { chargeLabel, payBelowMinimumSentence, type PricedSession } from '@shareat/domain/pos/price';
import { Banner } from '@/components/ui';
import { peso } from '@/lib/format';
import { billAskedBanner } from '../_orders/bill-asked';
import type { NewPosEvent } from '@/lib/pos-device';
import { receiptHeaderOf } from '@/lib/pos-print/header';
import { printAmount } from '@/lib/pos-print/layout';
import type { PrintLayout, ReceiptView } from '@/lib/pos-print/types';
import { claimHint, type ApprovedClaimView } from '../_lobby/claims';
import { AmountPad } from './AmountPad';
import { onlinePay, type OnlinePayment } from './online-pay';
import { lookupSeniorRepeat, repeatWarning, SENIOR_CHECK_FAILED } from './senior-repeat';
import { receiptLinesOf, statutoryDiners, toPriceCharges, toPriceLines, toPriceLoyalty, type BillLineRow, type ChargePresetLike, type PresetLike, type ProjectedBill } from './bill';
import { ChargeSheet, type ChargeAdd } from './ChargeSheet';
import { DiscountSheet, type SheetTarget } from './DiscountSheet';
import { ManagerPinDialog } from '../_shell/LineApprovalField';
import { usePaymentScreenOpen } from '../_shell/use-update-gate';
import { REVIEW_NOTE, resolveApproval, type ApprovalFields, type LineActionKind, type LineApprovalMode } from '../_shell/line-approval';
import {
  CHARGE_MAX_PER_TABLE, CHARGE_SENTENCES, addSplitRow, amountCents, appendAmountKey, applyToAllEvent, canAddPayment, chargeAddedEvent, chargeRemovedEvent, chooseTender, discountAddedEvent, discountRemovedEvent, finishLabel, paySale, payBlockerDetail, paymentSummary, priceBill, rateLabel, rewardExcessCents, scPwdDiscountOf,
  type BlockerTarget, type DiscountAdd, type PayDeps, type PayRow, type PrintOutcome, type Tender,
} from './logic';

// Plain literals: the touch-target census reads them.
const TENDER = 'min-h-14 flex flex-1 flex-col items-center justify-center rounded-2xl border px-3 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:opacity-50';
const SECONDARY = 'min-h-12 min-w-12 inline-flex items-center justify-center gap-2 rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const FINISH = 'min-h-14 w-full inline-flex items-center justify-center rounded-full border border-transparent bg-brand px-6 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:bg-surface-border disabled:text-muted disabled:cursor-not-allowed';
const REASON = 'min-h-12 w-full rounded-2xl bg-warning-soft px-4 py-2 text-left text-base font-semibold text-warning-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const ICON_BUTTON = 'min-h-12 min-w-12 shrink-0 inline-flex items-center justify-center rounded-full text-muted hover:bg-canvas hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const LINE_BUTTON = 'min-h-12 w-full rounded-2xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink hover:bg-canvas';
const BILLS = [50, 100, 200, 500, 1000] as const; // T-677: ascending, as Ian listed them
const BILL_BUTTON = 'min-h-12 min-w-12 flex-1 rounded-2xl border border-field-border bg-surface px-2 text-base font-semibold tabular-nums text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const FIELD = 'min-h-12 w-full rounded-2xl border border-field-border bg-field px-4 text-base text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const REF_FIELD = 'min-h-12 min-w-0 flex-1 scroll-mt-8 rounded-2xl border border-field-border bg-field px-4 text-base text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const ROW = 'flex min-h-12 w-full items-center justify-between gap-3 rounded-2xl border px-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const chosen = 'border-surface-border bg-warning-soft text-ink';
const idle = 'border-surface-border bg-surface text-ink hover:bg-canvas';
const HOLDER_ATTRS = Object.fromEntries(rulesOf(POS_STATUTORY_HOLDER_RULES).map((r) => [r.name, nativeAttrs(r)]));

/** C-08/C-09: said when this table's lines could not be read; never "nothing on this table". */
export const BILL_LOAD_FAILED = "This table's bill could not be loaded. Tap Retry; if it keeps happening, tell a manager.";

/** C-09: the manager-approved lobby claims could not be read; the cashier is told (and can Retry) instead of seeing no offers. */
export const CLAIMS_LOAD_FAILED = "The discounts a manager approved at the lobby could not be loaded. Tap Retry; if it keeps happening, tell a manager.";

export interface PaymentPanelProps {
  sessionId: string;
  /** "Stand 7" or "Take-out". */
  label: string;
  /** The billed heads: the larger of the cashier's and the server's count. */
  heads: number;
  isTakeOut: boolean;
  /** T-778: set only for a website order's table; null = this tablet never read the order. */
  onlineOrder?: OnlinePayment | null;
  /** T-738 S3: when this table's diner asked for the bill (ISO); the banner "Bill requested HH:MM" shows while it is set. */
  billRequestedAt?: string | null;
  /** T-775: the table's business customer, printed on the receipt. */
  customer?: { name: string | null; tin: string | null; address: string | null };
  bill: ProjectedBill;
  /** C-08/C-09: this table's bill could not be read from the server. An empty bill then means "not loaded", never "nothing on this table". */
  loadFailed?: boolean;
  onRetryLoad?: () => void;
  presets: readonly PresetLike[];
  /** T-627: the store's charges from the snapshot (empty in an old cached one: a custom charge still works). */
  chargePresets?: readonly ChargePresetLike[];
  /** T-628: the deposit held for the reservation seated at this table (from the snapshot and the outbox), if any. */
  deposit?: { reservationId: string; held: string; customerName: string };
  tenders: readonly Tender[];
  rules: { vatPercentBasisPoints: number; scPwdPercentBasisPoints: number };
  vatRegistered: boolean;
  terminalNo: number;
  /** T-601 S5: the store code of the receipt number, from the snapshot; absent in an old cached one. */
  storeCode?: string;
  storeName: string;
  /** T-585: the issuer identity from the snapshot; absent in an old cached one. */
  identity?: unknown;
  /** T-601 S4: the POS mode of the store from the snapshot; `test` puts TEST - NOT A SALE on the receipt. */
  storeMode?: string;
  cashierName: string;
  personId: string;
  online: boolean;
  /** T-787: asked at Finish, BEFORE anything is saved or a receipt number is used. Absent: nothing to ask (offline or take-out). */
  checkPending?: () => Promise<PendingCheck>;
  /** T-576: the store asks for a manager PIN on a custom or preset discount, and on removing one (pin), or flags it for review while offline (review). */
  approvalMode?: LineApprovalMode;
  /** T-644 S4 (ruling 6): asks the server for the senior / PWD claims approved at the lobby for this table. Absent = none are offered. It never applies a discount. */
  loadLobbyClaims?: (sessionId: string) => Promise<ApprovedClaimView[]>;
  layout: PrintLayout;
  /** Customer copies per receipt, from the till's settings (T-546). */
  copies: number;
  /** T-671 S3: the register prints at payment (default off). */
  autoPrint: boolean;
  deps: PayDeps;
  /** Saves one discount event to the outbox (and asks for a send); resolves to a sentence when that failed. */
  sendEvent: (event: NewPosEvent) => Promise<string | null>;
  newId: () => string;
  onBack: () => void;
  /** The sale is saved (and sent to the printer). Orders now owns the receipt screen, so it outlives this panel and the table leaving the open list. */
  onPaid: (done: { receiptNo: string; print: PrintOutcome | 'skipped'; notice: string | null; view: ReceiptView; layout: PrintLayout; lines: string[] }) => void;
}

/** A row's amount: a finished figure is a peso figure (₱1,600.00); what the cashier is still typing keeps its own decimals but never loses its comma (₱1,600). */
const rowAmount = (raw: string, typing: boolean): string => (typing ? `₱${printAmount(raw === '' ? '0' : raw)}` : peso(fromCentavos(amountCents(raw))));
const FOCUS_SELECTORS = {
  holder: (t: Extract<BlockerTarget, { kind: 'holder' }>) => `[data-holder="${t.dinerNo}-${t.field}"]`,
  row: (t: Extract<BlockerTarget, { kind: 'row' }>) => (t.field === 'tender' ? '[data-tender]:not(:disabled)' : `[data-row="${t.index}"] [data-focus="${t.field}"]`),
  tenders: () => '[data-tender]:not(:disabled)',
} as const;

function BillLineView({ line, priced, scLabel, holders, onOpen, onRemove }: { line: BillLineRow; priced: PricedSession; scLabel: string; holders: Record<number, { holderName: string }>; onOpen: () => void; onRemove: (id: string) => void }) {
  const pl = priced.lines.find((x) => x.lineId === line.lineId)!;
  const hasDiscount = line.discounts.length > 0;
  return (
    <li className="border-b border-dashed border-surface-border py-1">
      <button type="button" data-erp-size="free" className={`${LINE_BUTTON} px-2 py-2`} aria-label={`Discount ${line.name}`} onClick={onOpen}>
        <span className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 text-base font-semibold">
            {line.qty} × {line.name} <span className="font-normal text-muted">@ {printAmount(line.unitPrice)}</span>
          </span>
          <span className="shrink-0 text-base font-semibold tabular-nums">{printAmount(pl.gross)}</span>
        </span>
      </button>
      {line.discounts.map((d) => {
        const pd = pl.discounts.find((x) => x.discountId === d.id);
        const statutory = d.kind === 'senior' || d.kind === 'pwd';
        const holder = statutory && d.dinerNo !== null ? holders[d.dinerNo]?.holderName?.trim() : '';
        const share = pd ? fromCentavos(toCentavos(pd.vatRemoved) + toCentavos(pd.discountAmount)) : null;
        const detail = [
          statutory && d.dinerNo !== null ? `diner ${d.dinerNo}${holder ? ` (${holder})` : ''}` : '',
          statutory && pd && toCentavos(pd.vatRemoved) > 0n ? `VAT off ${printAmount(pd.vatRemoved)} + ${scLabel} ${printAmount(pd.discountAmount)}` : '',
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <div key={d.id} className="flex items-center justify-between gap-2 px-2 text-sm text-success">
            <div className="min-w-0 flex-1">
              <p className="flex min-w-0 items-baseline gap-1">
                <span className="truncate" title={d.label}>{d.label}</span>
                <span className="shrink-0">
                  · {d.qty} {d.qty === 1 ? 'unit' : 'units'}
                  {d.pending ? ' · sending' : ''}
                </span>
              </p>
              {detail ? <p className="text-xs">{detail}</p> : null}
            </div>
            <span className="shrink-0 tabular-nums">{share ? `−${printAmount(share)}` : ''}</span>
            {d.removable ? (
              <button type="button" data-erp-size="free" className={ICON_BUTTON} aria-label={`Remove ${d.label}`} onClick={() => onRemove(d.id)}>
                <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden="true" focusable="false">
                  <path d="M6 6l12 12M18 6 6 18" />
                </svg>
              </button>
            ) : null}
          </div>
        );
      })}
      {hasDiscount ? (
        <p className="flex justify-between gap-3 px-2 text-sm text-muted">
          <span>Line net</span>
          <span className="tabular-nums">{printAmount(pl.net)}</span>
        </p>
      ) : null}
    </li>
  );
}

export function PaymentPanel(p: PaymentPanelProps) {
  usePaymentScreenOpen(); // T-621 S1: a deploy's new code never takes over while a payment is on screen
  const [rows, setRows] = useState<PayRow[]>([]);
  const [useDeposit, setUseDeposit] = useState(false); // T-628
  const [active, setActive] = useState<number | null>(null);
  const [fresh, setFresh] = useState(false); // the next digit replaces the pre-filled amount
  const [holders, setHolders] = useState<Record<number, { holderName: string; idNumber: string }>>({});
  // T-575: the repeat-card warning under a diner's ID box, filled when the box loses focus. `id` is the number it was asked about, so a warning never outlives an edit of the box.
  const [repeats, setRepeats] = useState<Record<number, { id: string; text: string }>>({});
  const [sheet, setSheet] = useState<SheetTarget | null>(null);
  const [lobbyClaims, setLobbyClaims] = useState<readonly ApprovedClaimView[]>([]);
  const [claimsFailed, setClaimsFailed] = useState(false); // C-09
  const [claimsTry, setClaimsTry] = useState(0);
  const [chargeSheet, setChargeSheet] = useState(false); // T-627
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null); // a discount waiting for its manager PIN (T-576)
  const approvalMode = p.approvalMode ?? 'none';
  const [sent, setSent] = useState(false);
  const [focusNew, setFocusNew] = useState<number | null>(null);
  const [filledRows, setFilledRows] = useState<readonly number[]>([]); // T-677: PER ROW, the lines holding a filled-in balance (not something the cashier built); the first bill replaces it. Cleared only when that row's amount is edited, never by opening the keypad.
  const markFilled = (i: number) => setFilledRows((f) => (f.includes(i) ? f : [...f, i]));
  const unmarkFilled = (i: number) => setFilledRows((f) => f.filter((x) => x !== i));
  const padRef = useRef<HTMLDivElement>(null);
  const [padOpen, setPadOpen] = useState(false); // T-677: the keypad shows only once the amount box is tapped
  // Hide the keypad on a press outside the amount box and the pad (Android tablets: no reliance on button focus/blur). A bill tap hides it too (addBill).
  useEffect(() => {
    if (!padOpen) return;
    const down = (e: Event) => {
      const t = e.target as Element | null;
      if (t?.closest?.('[data-focus="amount"]') || padRef.current?.contains(t)) return;
      setPadOpen(false);
    };
    document.addEventListener('pointerdown', down);
    return () => document.removeEventListener('pointerdown', down);
  }, [padOpen]);
  const billScrollRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  // A second tap in the same moment sees the old `busy`, so the guard is a ref: one sale per Finish.
  const finishing = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [fitPx, setFitPx] = useState<number | null>(null);
  const fitRef = useRef<number | null>(null);
  const uid = useId();

  // The panel is exactly one screen tall from where it starts (whatever the top bar and notices above it are): the bill and the payment rows scroll inside it, the totals and Finish do not.
  // It measures again whenever the page changes size (a font arriving, a banner), and trims whatever still overflows the window, so the page itself never scrolls.
  useLayoutEffect(() => {
    const fit = () => {
      const el = sectionRef.current;
      if (!el) return;
      // Under the panel sit the bottom padding and border of every box around it (the page wrapper AND <main>): that is the gap, so all of it comes off the room.
      // (T-528e: it used to take off one rem, but two 1rem paddings sit there, so the page ran one rem over.)
      let below = 0;
      for (let box = el.parentElement; box && box !== document.documentElement; box = box.parentElement) {
        const css = getComputedStyle(box);
        below += (Number.parseFloat(css.paddingBottom) || 0) + (Number.parseFloat(css.borderBottomWidth) || 0);
      }
      const room = Math.floor(window.innerHeight - (el.getBoundingClientRect().top + window.scrollY) - below);
      const overflow = document.documentElement.scrollHeight - window.innerHeight;
      const next = Math.max(0, overflow > 0 && fitRef.current !== null ? Math.min(room, fitRef.current - overflow) : room);
      fitRef.current = next;
      setFitPx((cur) => (cur === next ? cur : next));
    };
    fit();
    window.addEventListener('resize', fit);
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    watch?.observe(document.body);
    void document.fonts?.ready.then(fit);
    return () => {
      window.removeEventListener('resize', fit);
      watch?.disconnect();
    };
  }, []);

  // The bill box always opens at its first line, whatever the browser remembers: on mount, for a different table, and when the table's lines first arrive.
  const billLoaded = p.bill.lines.length > 0;
  useLayoutEffect(() => {
    if (billScrollRef.current) billScrollRef.current.scrollTop = 0;
  }, [p.sessionId, billLoaded]);

  // Split: bring the new row into view inside the payments box and put focus on the first way to pay (the new row has none yet).
  useEffect(() => {
    if (focusNew === null) return;
    const root = sectionRef.current;
    root?.querySelector(`[data-row="${focusNew}"]`)?.scrollIntoView?.({ block: 'nearest' });
    root?.querySelector<HTMLElement>('[data-tender]:not(:disabled)')?.focus();
    setFocusNew(null);
  }, [focusNew]);

  // T-644 S4: the claims approved at the lobby for this table are OFFERED on the discount sheet and noted under the diner's ID box; nothing is added until the cashier confirms.
  const { loadLobbyClaims, sessionId: claimSession, online: claimOnline } = p;
  useEffect(() => {
    if (!loadLobbyClaims || !claimOnline) return;
    let live = true;
    void loadLobbyClaims(claimSession).then(
      (c) => {
        if (!live) return;
        setLobbyClaims(c);
        setClaimsFailed(false);
      },
      (err) => {
        console.error('[pos pay] could not load the lobby claims', err);
        if (live) setClaimsFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [loadLobbyClaims, claimSession, claimOnline, claimsTry]);

  const askRepeat = async (dinerNo: number, raw: string) => {
    const id = raw.trim();
    let failed = false;
    const check = await lookupSeniorRepeat({ idNumber: id, online: p.online, fetch: (...a) => fetch(...a), onFailed: () => (failed = true) });
    const text = check ? repeatWarning(check, Date.now()) : failed ? SENIOR_CHECK_FAILED : null;
    setRepeats((r) => ({ ...r, [dinerNo]: { id, text: text ?? '' } }));
  };

  const billCharges = useMemo(() => p.bill.charges ?? [], [p.bill.charges]); // T-627: a bill built without charges has none
  const billLoyalty = useMemo(() => p.bill.loyalty ?? [], [p.bill.loyalty]); // T-734: nor rewards
  const priced = useMemo<PricedSession | null>(() => {
    try {
      return priceBill({ lines: toPriceLines(p.bill.lines), charges: toPriceCharges(billCharges), loyalty: toPriceLoyalty(billLoyalty), voucher: p.bill.voucher, rules: p.rules, vatRegistered: p.vatRegistered });
    } catch (err) {
      console.error('[pos pay] could not price the bill', err);
      return null;
    }
  }, [p.bill.lines, billCharges, billLoyalty, p.bill.voucher, p.rules, p.vatRegistered]);

  const rewardExcess = useMemo(() => (priced ? rewardExcessCents(toPriceLoyalty(billLoyalty), priced) : 0n), [priced, billLoyalty]);
  const diners = useMemo(() => statutoryDiners(p.bill.lines), [p.bill.lines]);
  const scPwdDiscount = useMemo(() => (priced ? scPwdDiscountOf(toPriceLines(p.bill.lines), priced) : null), [priced, p.bill.lines]);
  // T-627: what the customer pays is the goods plus the store charges (charges sit outside the VAT base).
  const fullDue = priced?.amountDue ?? '0.00';
  // T-628: a held deposit the cashier chose to use pays first (never more than is held or than the bill); the payment rows pay the rest.
  const depositCents = useDeposit && p.deposit ? (amountCents(p.deposit.held) < amountCents(fullDue) ? amountCents(p.deposit.held) : amountCents(fullDue)) : 0n;
  const deposit = p.deposit && depositCents > 0n ? { reservationId: p.deposit.reservationId, amount: fromCentavos(depositCents) } : undefined;
  const total = fromCentavos(amountCents(fullDue) - depositCents);
  // `rows` are the cashier's; `allRows` puts the diner's locked row in front of them
  const diner = onlinePay(p.onlineOrder, total, p.tenders);
  const locked = diner.row ? 1 : 0;
  const allRows = diner.row ? [diner.row, ...rows] : rows;
  const summary = paymentSummary({ total, rows: allRows, tenders: p.tenders });
  const notLoaded = p.loadFailed === true && p.bill.lines.length === 0;
  const billProblem = notLoaded ? BILL_LOAD_FAILED : p.bill.problem ?? (priced === null ? 'This bill could not be priced. Check the lines and try again.' : p.bill.lines.length === 0 ? 'There is nothing on this table to pay for.' : priced.voucherBelowMinimum ? payBelowMinimumSentence(p.bill.voucher!.minBill!) : null);
  const stop = billProblem ?? diner.problem;
  const detail = stop ? null : payBlockerDetail({ total, rows: allRows, tenders: p.tenders, diners, holders });
  const blocker = stop ?? detail?.message ?? null;
  const scLabel = rateLabel(p.rules.scPwdPercentBasisPoints);
  // Only cash and wallet tenders take a payment here (those are the tender kinds there are, T-524 ruling 5); both work offline, so `online` never switches one off.
  const cashEnabled = (t: Tender) => t.kind === 'cash' || t.kind === 'wallet';
  const hasOpenRow = rows.some((r) => r.tenderId === '');

  const addRow = (tender: Tender) => {
    if (!hasOpenRow && !canAddPayment(allRows)) return;
    const out = chooseTender(rows, tender, summary.balance);
    setRows(out.rows);
    setActive(out.index);
    setFresh(true);
    markFilled(out.index);
  };
  const split = () => {
    if (!canAddPayment(allRows) || hasOpenRow) return;
    setRows((r) => addSplitRow(r, summary.balance));
    setActive(rows.length);
    setFresh(true);
    markFilled(rows.length);
    setFocusNew(rows.length + locked);
  };
  const setRow = (i: number, patch: Partial<PayRow>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const removeRow = (i: number) => {
    setRows((r) => r.filter((_, j) => j !== i));
    setActive((a) => (a === null || a === i ? null : a > i ? a - 1 : a));
    setFilledRows((f) => f.filter((x) => x !== i).map((x) => (x > i ? x - 1 : x)));
  };
  const key = (k: string) => {
    if (active === null) return;
    const current = rows[active];
    if (!current) return;
    setRow(active, { amount: appendAmountKey(fresh ? '' : current.amount, k) });
    setFresh(false);
    unmarkFilled(active);
  };
  /** T-677: a bill button ADDS to the cash line (100 then 50 = 150); a fresh line (the filled-in balance) starts from 0, like a keypad digit does. */
  const addBill = (bill: number) => {
    if (active === null) return;
    const current = rows[active];
    if (!current) return;
    const base = filledRows.includes(active) ? 0n : amountCents(current.amount);
    const cents = base + BigInt(bill) * 100n;
    // Whole pesos are stored without ".00" so a keypad digit after a bill appends (100 then 5 = 1005) instead of being swallowed by two decimals.
    setRow(active, { amount: cents % 100n === 0n ? String(cents / 100n) : fromCentavos(cents) });
    setFresh(false);
    unmarkFilled(active);
    setPadOpen(false);
  };
  const clearBill = () => {
    if (active === null) return;
    setRow(active, { amount: '' });
    setFresh(false);
    unmarkFilled(active);
  };
  const cashActive = active !== null && p.tenders.find((t) => t.id === rows[active]?.tenderId)?.kind === 'cash';
  const exact = () => {
    if (active === null) return;
    const others = allRows.reduce((a, r, j) => (j === active + locked ? a : a + amountCents(r.amount)), 0n);
    const due = toCentavos(money(total));
    setRow(active, { amount: fromCentavos(due > others ? due - others : 0n) });
    setFresh(false);
    markFilled(active);
  };

  /** The reason beside Finish takes the cashier to the field that needs fixing and scrolls it into view. */
  const goToBlocker = () => {
    const t = detail?.target;
    const root = sectionRef.current;
    if (!t || !root) return;
    // the diner's row has nothing to fix: go to the tender buttons instead
    const sel = t.kind === 'holder' ? FOCUS_SELECTORS.holder(t) : t.kind === 'row' && t.index >= locked ? FOCUS_SELECTORS.row(t) : FOCUS_SELECTORS.tenders();
    const el = root.querySelector<HTMLElement>(sel);
    if (t.kind === 'row' && t.field === 'amount' && t.index >= locked) {
      setActive(t.index - locked);
      setFresh(true);
    }
    if (!el) return;
    el.focus();
    el.scrollIntoView?.({ block: 'center' });
  };

  const sendDiscount = async (event: NewPosEvent): Promise<string | null> => {
    try {
      return await p.sendEvent(event);
    } catch (e) {
      return e instanceof Error ? e.message : 'That could not be saved.';
    }
  };
  /** T-576: the manager PIN is checked FIRST (online); a wrong one comes back as the dialog's sentence and nothing is saved. */
  const approved = async (mode: LineApprovalMode, pin: string, action: LineActionKind, targetId: string, detail: Record<string, string | number | undefined>, send: (approval: ApprovalFields) => Promise<string | null>): Promise<string | null> => {
    const a = await resolveApproval({ mode, pin, action, targetId, detail, fetch: (...x) => fetch(...x) });
    return 'error' in a ? a.error : send(a.fields);
  };
  const addDiscount = (add: DiscountAdd & { presetId?: string }, pin: string) => {
    // T-576: the approval is for THIS new discount id (single-use) and for exactly this kind / preset / value / units.
    const discountId = p.newId();
    return approved(add.kind === 'senior' || add.kind === 'pwd' ? 'none' : approvalMode, pin, 'discount.added', discountId, { kind: add.kind, presetId: add.presetId, valueType: add.valueType, value: add.value, qty: add.qty, lineId: add.lineId }, (approval) =>
      sendDiscount(
        discountAddedEvent({
          personId: p.personId,
          now: new Date(),
          discountId,
          lineId: add.lineId,
          kind: add.kind,
          qty: add.qty,
          ...(add.presetId !== undefined ? { presetId: add.presetId } : {}),
          ...(add.valueType !== undefined ? { valueType: add.valueType } : {}),
          ...(add.value !== undefined ? { value: add.value } : {}),
          ...(add.dinerNo !== undefined ? { dinerNo: add.dinerNo } : {}),
          approval,
        }),
      ),
    );
  };
  // T-627: any cashier adds or removes a charge, no PIN; the server audits it.
  const addCharge = (add: ChargeAdd) => sendDiscount(chargeAddedEvent({ personId: p.personId, now: new Date(), chargeId: p.newId(), sessionId: p.sessionId, ...add }));
  const removeCharge = (chargeId: string) => void sendDiscount(chargeRemovedEvent({ personId: p.personId, now: new Date(), chargeId })).then((m) => setNote(m));
  const removeDiscount = (id: string, pin: string) => approved(approvalMode, pin, 'discount.removed', id, {}, (approval) => sendDiscount(discountRemovedEvent({ personId: p.personId, now: new Date(), discountId: id, approval })));
  const applyAll = (presetId: string, pin: string) =>
    approved(approvalMode, pin, 'discount.applied_to_all', p.sessionId, { presetId }, (approval) => sendDiscount(applyToAllEvent({ personId: p.personId, now: new Date(), sessionId: p.sessionId, presetId, applyId: p.newId(), approval })));

  const finish = async () => {
    if (blocker !== null || priced === null || scPwdDiscount === null || busy || sent || finishing.current) return;
    finishing.current = true;
    setBusy(true);
    setProblem(null);
    if (p.checkPending) {
      const checked = await p.checkPending();
      if (!mounted.current) return; // the cashier left this screen while it asked: nothing is saved
      if (checked.kind === 'stopped') {
        finishing.current = false;
        setBusy(false);
        setProblem(checked.sentence);
        return;
      }
    }
    const now = new Date();
    const result = await paySale(p.deps, {
      personId: p.personId,
      sessionId: p.sessionId,
      online: p.online,
      storeCode: p.storeCode,
      terminalNo: p.terminalNo,
      now,
      priced,
      rows: allRows,
      tenders: p.tenders,
      ...(deposit ? { deposit } : {}),
      seniors: diners.map((d) => ({ dinerNo: d.dinerNo, kind: d.kind, holderName: holders[d.dinerNo]!.holderName, idNumber: holders[d.dinerNo]!.idNumber })),
      vatRateLabel: rateLabel(p.rules.vatPercentBasisPoints),
      layout: p.layout,
      copies: p.copies,
      autoPrint: p.autoPrint,
      receipt: {
        header: receiptHeaderOf({ name: p.storeName, vatRegistered: p.vatRegistered, identity: p.identity, mode: p.storeMode }),
        tableLabel: p.isTakeOut ? null : p.label,
        heads: p.isTakeOut ? null : p.heads,
        cashierName: p.cashierName,
        ...(p.customer ? { customer: p.customer } : {}),
        issuedAtLocal: formatBusinessDateTime(now, { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', ''),
        footerLines: [],
        lines: receiptLinesOf(p.bill.lines, priced),
        ...(p.bill.voucher ? { voucherLabel: p.bill.voucher.label } : {}),
        scPwdDiscount,
        charges: billCharges.map((c, n) => ({ name: chargeLabel(c.name, c.percent), qty: c.qty, amount: priced.charges[n]!.amount })),
        ...(billLoyalty.length > 0 || p.bill.loyaltyCard
          ? { loyalty: { rewards: billLoyalty.map((l) => ({ redemptionId: l.redemptionId, name: l.name })), ...(p.bill.loyaltyCard ? { maskedPhone: p.bill.loyaltyCard.maskedPhone, points: { balance: p.bill.loyaltyCard.balance, pesosPerPoint: p.bill.loyaltyCard.pesosPerPoint, earning: p.bill.loyaltyCard.earning, spends: p.bill.loyaltyCard.spends } } : {}) } }
          : {}),
      },
    });
    setBusy(false);
    if (!result.ok) {
      finishing.current = false; // nothing was saved: Finish may be tried again
      setProblem(result.message);
    } else {
      setSent(true);
      p.onPaid({ receiptNo: result.receiptNo, print: result.print, notice: result.notice, view: result.view, layout: p.layout, lines: result.lines });
    }
  };

  const changeCents = amountCents(summary.change);
  const balanceCents = amountCents(summary.balance);
  const vat = priced?.vat;
  const vatRow = (label: string, amount: string) => (
    <p key={label} className="flex justify-between gap-3">
      <span>{label}</span>
      <span className="tabular-nums">{amount}</span>
    </p>
  );

  return (
    <section
      ref={sectionRef}
      inert={busy} // T-787: no edits and no Back while Finish asks the server
      aria-label={`Payment · ${p.label}`}
      style={fitPx === null ? undefined : ({ '--pay-h': `${fitPx}px` } as CSSProperties)}
      className="grid grid-cols-1 gap-4 lg:h-[var(--pay-h,calc(100dvh-8rem))] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:grid-rows-[minmax(0,1fr)] lg:overflow-hidden"
    >
      {/* Left: the bill. The lines scroll on their own; the totals stay in view under them. */}
      <div className="flex min-h-0 flex-col rounded-2xl border border-surface-border bg-surface">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 pb-1 pt-3">
          <h2 className="min-w-0 truncate font-display text-2xl font-bold">Bill · {p.label}</h2>
          <span className="flex shrink-0 gap-2">
            <button type="button" data-erp-size="free" className={SECONDARY} onClick={() => setSheet({ kind: 'all' })} disabled={p.bill.lines.length === 0}>
              Discount every line
            </button>
            <button type="button" data-erp-size="free" className={SECONDARY} onClick={p.onBack}>
              Back
            </button>
          </span>
        </div>
        {billAskedBanner(p.billRequestedAt) ? (
          <div className="shrink-0 px-4 pb-2">
            <Banner full tone="info">{billAskedBanner(p.billRequestedAt)}</Banner>
          </div>
        ) : null}
        <div ref={billScrollRef} data-region="bill-scroll" className="min-h-0 flex-1 px-4 pb-2 [overflow-anchor:none] lg:overflow-y-auto">
          {note ? (
            <p role="status" className="mb-2 rounded-2xl bg-warning-soft px-4 py-3 text-sm font-semibold text-warning-ink">
              {note}
            </p>
          ) : null}
          {priced ? (
            <ul aria-label="Bill lines">
              {p.bill.lines.map((l) => (
                <BillLineView key={l.lineId} line={l} priced={priced} scLabel={scLabel} holders={holders} onOpen={() => (setNote(null), setSheet({ kind: 'line', line: l }))} onRemove={(id) => (approvalMode === 'pin' ? setRemoving(id) : (setNote(approvalMode === 'review' ? REVIEW_NOTE : null), void removeDiscount(id, '')))} />
              ))}
            </ul>
          ) : null}
          {p.bill.voucher || billLoyalty.length > 0 ? (
            <div className="mt-4 border-t border-dashed border-surface-border pt-2" role="group" aria-label="Discounts">
              <h3 className="text-base font-semibold">Discounts</h3>
              {p.bill.voucher ? (
                <p aria-label="Voucher on this bill" className="flex items-center justify-between gap-2 px-2 text-base">
                  <span className="min-w-0 truncate">{p.bill.voucher.label}</span>
                  <span className="font-semibold tabular-nums">-{printAmount(priced?.voucherDiscount ?? '0.00')}</span>
                </p>
              ) : null}
              {billLoyalty.length > 0 ? (
                <ul aria-label="Loyalty rewards on this bill">
                  {billLoyalty.map((l, n) => (
                    <li key={l.redemptionId} className="flex items-center justify-between gap-2 px-2 text-base">
                      <span className="min-w-0 truncate" title={l.name}>Loyalty: {l.name}</span>
                      <span className="font-semibold tabular-nums">-{printAmount(priced?.loyalty[n]?.amount ?? '0.00')}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          <div className="mt-4 border-t border-dashed border-surface-border pt-2" role="group" aria-label="Charges">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold">Charges</h3>
              <button type="button" data-erp-size="free" className={SECONDARY} disabled={p.bill.lines.length === 0 || billCharges.length >= CHARGE_MAX_PER_TABLE} title={billCharges.length >= CHARGE_MAX_PER_TABLE ? CHARGE_SENTENCES.tooMany : undefined} onClick={() => setChargeSheet(true)}>
                + Add charge
              </button>
            </div>
            <ul aria-label="Charges on this bill">
              {billCharges.map((c, n) => (
                <li key={c.id} className="flex items-center justify-between gap-2 px-2 text-base">
                  <span className="min-w-0 truncate" title={chargeLabel(c.name, c.percent)}>
                    {c.qty > 1 ? `${c.qty} × ` : ''}
                    {chargeLabel(c.name, c.percent)}
                    {c.pending ? <span className="ml-2 text-sm text-muted">sending</span> : null}
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    <span className="font-semibold tabular-nums">+{printAmount(priced?.charges[n]?.amount ?? '0.00')}</span>
                    <button type="button" data-erp-size="free" className={ICON_BUTTON} aria-label={`Remove ${c.name}`} onClick={() => removeCharge(c.id)}>
                      <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden="true" focusable="false">
                        <path d="M6 6l12 12M18 6 6 18" />
                      </svg>
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
          {diners.length > 0 ? (
            <div className="mt-4 space-y-3" role="group" aria-label="Senior and PWD card details">
              {diners.map((d) => (
                <fieldset key={d.dinerNo} className="space-y-2">
                  <legend className="text-sm font-semibold">
                    {d.kind === 'pwd' ? 'PWD' : 'Senior'} #{d.dinerNo}
                  </legend>
                  <input type="text" data-erp-size="free" data-holder={`${d.dinerNo}-holderName`} className={FIELD} {...HOLDER_ATTRS.holderName} placeholder="Name on the card" aria-label={`Name for ${d.kind === 'pwd' ? 'PWD' : 'Senior'} #${d.dinerNo}`} value={holders[d.dinerNo]?.holderName ?? ''} onChange={(e) => setHolders((h) => ({ ...h, [d.dinerNo]: { holderName: e.target.value, idNumber: h[d.dinerNo]?.idNumber ?? '' } }))} />
                  <input type="text" data-erp-size="free" data-holder={`${d.dinerNo}-idNumber`} className={FIELD} {...HOLDER_ATTRS.idNumber} placeholder="ID number" aria-label={`ID number for ${d.kind === 'pwd' ? 'PWD' : 'Senior'} #${d.dinerNo}`} value={holders[d.dinerNo]?.idNumber ?? ''} onChange={(e) => setHolders((h) => ({ ...h, [d.dinerNo]: { holderName: h[d.dinerNo]?.holderName ?? '', idNumber: e.target.value } }))} onBlur={(e) => void askRepeat(d.dinerNo, e.target.value)} />
                  {claimHint(lobbyClaims, d) ? <p className="text-sm text-muted">{claimHint(lobbyClaims, d)}</p> : null}
                  {repeats[d.dinerNo]?.text && repeats[d.dinerNo]!.id === (holders[d.dinerNo]?.idNumber ?? '').trim() ? (
                    <p role="status" className="rounded-2xl bg-warning-soft px-4 py-2 text-sm font-semibold text-warning-ink">
                      {repeats[d.dinerNo]!.text}
                    </p>
                  ) : null}
                </fieldset>
              ))}
            </div>
          ) : null}
        </div>
        {priced ? (
          <div data-region="bill-totals" className="shrink-0 border-t-2 border-ink px-4 py-3">
            <p className="flex justify-between gap-3 text-base font-semibold">
              <span>Subtotal {printAmount(priced.subtotal)} · discounts</span>
              <span className="tabular-nums">−{printAmount(add(add(money(priced.discountTotal), money(priced.voucherDiscount)), money(priced.loyaltyDiscount)))}</span>
            </p>
            {priced.charges.length > 0 ? (
              <p className="flex justify-between gap-3 text-base font-semibold">
                <span>Charges (after VAT)</span>
                <span className="tabular-nums">+{printAmount(priced.chargeTotal)}</span>
              </p>
            ) : null}
            <p className="flex items-baseline justify-between gap-3">
              <span className="font-display text-3xl font-bold">Due</span>
              <span className="font-display text-3xl font-bold tabular-nums">{peso(priced.amountDue)}</span>
            </p>
            <details className="text-sm">
              <summary className="flex min-h-12 cursor-pointer items-center font-semibold text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink">VAT details</summary>
              {vat ? (
            <div role="group" aria-label="VAT breakdown" className="space-y-0.5 pb-2 text-sm text-muted">
              {p.vatRegistered ? (
                <>
                  {vatRow('VATable', printAmount(vat.vatableSales))}
                  {vatRow(`VAT (${rateLabel(p.rules.vatPercentBasisPoints)})`, printAmount(vat.vatAmount))}
                  {vatRow('VAT-exempt', printAmount(vat.vatExemptSales))}
                  {scPwdDiscount !== null && amountCents(scPwdDiscount) > 0n ? vatRow('Less: SC/PWD discount', `−${printAmount(scPwdDiscount)}`) : null}
                  {vatRow('VAT removed for SC/PWD', printAmount(vat.vatRemovedForScPwd))}
                </>
              ) : (
                vatRow('SC/PWD sales', printAmount(vat.vatExemptSales))
              )}
            </div>
          ) : null}
            </details>
          </div>
        ) : null}
      </div>

      {/* Right: the payments. Only the payment rows scroll; the pad, the change line and Finish stay where the thumb is. */}
      <div className="flex min-h-0 flex-col gap-3">
        <div className="flex shrink-0 flex-wrap gap-2" role="group" aria-label="Pay with">
          {p.tenders.map((t) => (
            <button key={t.id} type="button" data-erp-size="free" data-tender className={`${TENDER} ${rows[active ?? -1]?.tenderId === t.id ? chosen : idle}`} disabled={(!canAddPayment(allRows) && !hasOpenRow) || !cashEnabled(t) || stop !== null} onClick={() => addRow(t)}>
              <span className="text-base font-semibold">{t.name}</span>
              <span className="text-xs text-muted">{t.kind === 'cash' ? 'gives change' : p.online ? 'ref no.' : '"to check"'}</span>
            </button>
          ))}
        </div>

        <div className="flex min-h-0 flex-1 flex-col rounded-2xl border border-surface-border bg-surface p-2">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
            <span className="text-base font-semibold">Payments on this bill</span>
            <span className="flex gap-2">
              {p.deposit && amountCents(p.deposit.held) > 0n ? (
                <button type="button" data-erp-size="free" aria-pressed={useDeposit} className={SECONDARY} disabled={billProblem !== null} onClick={() => setUseDeposit((v) => !v)}>
                  {useDeposit ? `Deposit −₱${printAmount(fromCentavos(depositCents))} · remove` : `Use deposit ₱${printAmount(p.deposit.held)}`}
                </button>
              ) : null}
              <button type="button" data-erp-size="free" className={SECONDARY} disabled={!canAddPayment(allRows) || hasOpenRow || balanceCents === 0n || p.tenders.length === 0 || stop !== null} onClick={split}>
                + Split: add another payment
              </button>
              <button type="button" data-erp-size="free" className={SECONDARY} disabled={active === null} onClick={exact}>
                Exact
              </button>
            </span>
          </div>
          <div data-region="payments-scroll" className="mt-2 min-h-0 flex-1 scroll-pt-2 pt-1 lg:overflow-y-auto">
            {allRows.length === 0 ? <p className="text-sm text-muted">Tap a way to pay.</p> : null}
            {diner.line ? <p className="mb-2 break-words text-base font-semibold">{diner.line}</p> : null}
            <ul className="space-y-1" aria-label="Payments">
              {diner.row ? (
                <li data-row={0} className="flex min-h-12 items-center justify-between gap-4 rounded-2xl border border-surface-border bg-canvas px-4">
                  <span className="text-base font-semibold">{p.onlineOrder?.tenderName}</span>
                  <span data-amount className="font-display text-2xl font-bold tabular-nums">{peso(diner.row.amount)}</span>
                </li>
              ) : null}
              {rows.map((r, i) => {
                const tender = p.tenders.find((t) => t.id === r.tenderId);
                const wallet = tender?.kind === 'wallet';
                const refId = `${uid}-ref-${i}`;
                return (
                  <li key={i} data-row={i + locked} className="space-y-1 border-b border-dashed border-surface-border pb-2">
                    <div className="flex items-center gap-2">
                      <button type="button" data-erp-size="free" data-focus="amount" aria-pressed={i === active} aria-label={`${tender?.name ?? 'Payment'} amount`} className={`${ROW} flex-1 ${i === active ? chosen : idle}`} onClick={() => (setActive(i), setFresh(true), setPadOpen(true))}>
                        <span className="text-base font-semibold">
                          {tender?.name ?? 'Pick a way to pay'}
                          {wallet && !p.online ? <span className="ml-2 rounded-full bg-warning-soft px-2 py-1 text-xs font-semibold text-warning-ink">to check</span> : null}
                        </span>
                        <span data-amount className="font-display text-2xl font-bold tabular-nums">
                          {rowAmount(r.amount, i === active && !fresh)}
                        </span>
                      </button>
                      <button type="button" data-erp-size="free" className={SECONDARY} aria-label={`Remove ${tender?.name ?? 'payment'} payment`} onClick={() => removeRow(i)}>
                        Remove
                      </button>
                    </div>
                    {wallet ? (
                      <div className="flex items-center gap-2">
                        <label htmlFor={refId} className="shrink-0 text-sm font-semibold text-ink">
                          Reference no.
                        </label>
                        <input id={refId} type="text" data-erp-size="free" data-focus="reference" className={REF_FIELD} aria-label={`${tender?.name ?? 'Wallet'} Reference no.`} value={r.referenceNo ?? ''} onChange={(e) => setRow(i, { referenceNo: e.target.value.slice(0, 40) })} onFocus={(e) => e.currentTarget.closest('[data-row]')?.scrollIntoView?.({ block: 'nearest' })} />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        </div>

        {cashActive ? (
          <div className="flex shrink-0 gap-2" role="group" aria-label="Cash bills">
            {BILLS.map((b) => (
              <button key={b} type="button" data-erp-size="free" data-bill={b} className={BILL_BUTTON} onClick={() => addBill(b)}>
                {`₱${b.toLocaleString('en-US')}`}
              </button>
            ))}
            <button type="button" data-erp-size="free" data-bill-clear className={BILL_BUTTON} aria-label="Clear cash amount" onClick={clearBill}>
              Clear
            </button>
          </div>
        ) : null}

        <div
          className="shrink-0"
          data-region="amount-pad"
          ref={padRef}
          hidden={!padOpen || active === null}
        >
          <AmountPad
            disabled={active === null}
            onKey={key}
            onBack={() => active !== null && (setRow(active, { amount: (fresh ? '' : (rows[active]?.amount ?? '')).slice(0, -1) }), setFresh(false), unmarkFilled(active))}
            hideClear={cashActive}
            onClear={() => active !== null && (setRow(active, { amount: '' }), setFresh(false), unmarkFilled(active))}
          />
        </div>

        <div data-region="pay-footer" className="shrink-0 space-y-2">
          <p className={`flex items-baseline justify-between gap-3 rounded-2xl px-4 py-1.5 text-lg font-semibold ${changeCents > 0n ? 'bg-success-soft text-success' : 'bg-closed-soft text-ink'}`} role="status">
            <span>{changeCents > 0n ? 'Change to give (cash)' : 'Balance'}</span>
            <span className="tabular-nums">{peso(changeCents > 0n ? summary.change : summary.balance)}</span>
          </p>
          {claimsFailed ? (
            <div role="alert" data-region="claims-load-failed" className="flex items-center justify-between gap-4 rounded-2xl bg-warning-soft px-4 py-2 text-sm font-semibold text-warning-ink">
              <span>{CLAIMS_LOAD_FAILED}</span>
              <button type="button" data-erp-size="free" className={SECONDARY} onClick={() => setClaimsTry((n) => n + 1)}>
                Retry
              </button>
            </div>
          ) : null}
          {rewardExcess > 0n ? <p role="status" className="rounded-2xl bg-warning-soft px-4 py-2 text-base font-semibold text-warning-ink">This reward is worth {peso(fromCentavos(rewardExcess))} more than the bill. The rest is not kept.</p> : null}
          <div data-region="pay-reason-slot" className="min-h-12">
            {/* T-778: the new state's own reason would hide why Finish just stopped */}
            {blocker && problem === PAYMENT_CHANGED ? <p role="alert" className="py-2 text-base font-semibold text-danger">{problem}</p> : null}
            {notLoaded ? (
              <div role="alert" className="flex min-h-12 items-center justify-between gap-4 rounded-2xl bg-warning-soft px-4 py-2 text-base font-semibold text-warning-ink">
                <span>{BILL_LOAD_FAILED}</span>
                {p.onRetryLoad ? (
                  <button type="button" data-erp-size="free" className={SECONDARY} onClick={p.onRetryLoad}>
                    Retry
                  </button>
                ) : null}
              </div>
            ) : blocker && allRows.length + diners.length + p.bill.lines.length > 0 ? (
              detail ? (
                <button type="button" data-erp-size="free" className={REASON} onClick={goToBlocker}>
                  {blocker}
                </button>
              ) : (
                <p role="status" className="flex min-h-12 items-center rounded-2xl bg-warning-soft px-4 py-2 text-base font-semibold text-warning-ink">{blocker}</p>
              )
            ) : problem ? (
              <p role="alert" className="flex min-h-12 items-center text-base font-semibold text-danger">{problem}</p>
            ) : null}
          </div>
          <button type="button" data-erp-size="free" className={FINISH} disabled={blocker !== null || busy || sent} aria-disabled={blocker !== null || busy || sent} onClick={finish}>
            {busy ? 'Saving…' : hasOpenRow ? 'Pick a way to pay' : `Finish${allRows.length > 0 ? ` · ${finishLabel(allRows, p.tenders)}` : ''} · print`}
          </button>
        </div>
      </div>

      {sheet ? (
        <DiscountSheet
          target={sheet}
          bill={p.bill.lines}
          carries={p.bill}
          heads={p.heads}
          presets={p.presets}
          approvalMode={approvalMode}
          lobbyClaims={lobbyClaims}
          onClose={() => setSheet(null)}
          onAdd={addDiscount}
          onApplyAll={applyAll}
        />
      ) : null}

      {chargeSheet ? <ChargeSheet presets={p.chargePresets ?? []} onBill={billCharges} billTotal={priced?.total} tableLabel={p.isTakeOut ? null : p.label} onClose={() => setChargeSheet(false)} onAdd={addCharge} /> : null}

      {removing ? <ManagerPinDialog title="Remove this discount?" description="A manager PIN is needed to remove a discount." confirmLabel="Remove discount" onClose={() => setRemoving(null)} onConfirm={(pin) => removeDiscount(removing, pin)} /> : null}

    </section>
  );
}
