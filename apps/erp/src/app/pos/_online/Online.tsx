'use client';

/**
 * T-778 WO-7a - the Online tab: the website's orders under Waiting / Preparing / Ready, oldest first. Rows on tablet and desktop, cards on a phone.
 * The list comes from the shell's one poller; every tap calls a `/api/pos/online/*` door and re-reads the list. The sale is rung on the Orders tab's Pay screen, by Pay; a paid order has Hand over.
 */
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Badge, Banner, RowActions } from '@/components/ui';
import { peso } from '@/lib/format';
import { usePos } from '../_shell/pos-context';
import { sendOnline } from './actions';
import { ConfirmPaymentDialog, ReasonDialog } from './OnlineDialogs';
import {
  actionsFor, ageText, filledAcceptId, GROUPS, headline, ONLINE_NEEDS_INTERNET, ONLINE_NOT_PAIRED, ordersIn, walletOffNote,
  type Group, type OnlineButton, type OnlineOrder,
} from './online-state';

// Plain literals: the touch-target census reads them.
const FILLED = 'min-h-12 min-w-12 inline-flex items-center justify-center whitespace-nowrap rounded-full border px-4 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50 disabled:cursor-not-allowed border-transparent bg-brand text-white hover:bg-brand-hover';
const OUTLINE = 'min-h-12 min-w-12 inline-flex items-center justify-center whitespace-nowrap rounded-full border px-4 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50 disabled:cursor-not-allowed border-field-border bg-surface text-ink hover:bg-canvas';
const DANGER = 'min-h-12 min-w-12 inline-flex items-center justify-center whitespace-nowrap rounded-full border px-4 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50 disabled:cursor-not-allowed border-danger bg-surface text-danger hover:bg-danger-surface';
const CHOSEN = 'min-h-12 min-w-12 inline-flex items-center justify-center whitespace-nowrap rounded-full border px-4 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50 disabled:cursor-not-allowed border-transparent bg-ink text-canvas';

const DIALOG_OF = { reject: ['Reject the order?', 'Reject'], cancel: ['Cancel the order?', 'Cancel order'], takeBack: ['Take back the payment?', 'Take back'] } as const;
type ReasonKind = keyof typeof DIALOG_OF;
type Open = { kind: 'confirm' | ReasonKind; order: OnlineOrder };

const itemText = (l: OnlineOrder['lines'][number]) => `${l.qty} × ${[l.name, l.variantLabel, ...l.optionNames].filter(Boolean).join(', ')}`;

function PayBadge({ o }: { o: OnlineOrder }) {
  if (o.paid) return <Badge tone="success" label="Paid" />;
  if (o.payMethod === 'cod') return <Badge tone="closed" label="Cash" />;
  return o.paymentConfirmed ? <Badge tone="success" label="Wallet: confirmed" /> : <Badge tone="warning" label="Wallet: not confirmed" className="whitespace-nowrap" />;
}

export function Online() {
  const pos = usePos();
  const router = useRouter();
  const [group, setGroup] = useState<Group>('waiting');
  const [open, setOpen] = useState<Open | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const inFlight = useRef(new Set<string>()); // checked before React redraws, so a double tap sends once
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const queue = pos?.siteOrders;
  const refresh = queue?.refresh;
  useEffect(() => {
    void refresh?.();
  }, [refresh]);
  if (!pos || !queue) return null;

  const orders = queue.orders;
  const shown = ordersIn(orders, group);
  const filledId = filledAcceptId(orders);
  const wallets = pos.ordersSnapshot?.payment ? pos.ordersSnapshot.payment.tenders.filter((t) => t.kind === 'wallet') : null;
  const online = pos.online && !pos.offlineActorPersonId;

  /** One write at a time per order. Answers the server's refusal, or null. The list is read again either way. */
  const write = async (action: Parameters<typeof sendOnline>[0], orderId: string, fields: Record<string, unknown> = {}): Promise<string | null> => {
    if (inFlight.current.has(orderId)) return null;
    inFlight.current.add(orderId);
    setBusy(new Set(inFlight.current));
    setProblem(null);
    const r = await sendOnline(action, { orderId, ...fields });
    inFlight.current.delete(orderId);
    setBusy(new Set(inFlight.current));
    void queue.refresh();
    return r.ok ? null : r.error;
  };
  const tap = async (o: OnlineOrder, b: OnlineButton) => {
    if (b.action === 'confirm' || b.action === 'reject' || b.action === 'cancel' || b.action === 'takeBack') return setOpen({ kind: b.action, order: o });
    if (b.action === 'pay') {
      if (!o.sessionId) return;
      pos.requestPay?.(o.sessionId);
      return router.push('/pos');
    }
    setProblem(await write(b.action === 'handOver' ? 'handed' : b.action, o.orderId));
  };

  const button = (o: OnlineOrder, b: OnlineButton) => (
    <button
      type="button"
      data-erp-size="free"
      className={b.filled ? FILLED : b.action === 'reject' || b.action === 'cancel' ? DANGER : OUTLINE}
      title={b.blocked ?? b.title}
      aria-label={`${b.title}: ${headline(o)}`}
      disabled={b.blocked !== null || busy.has(o.orderId)}
      onClick={() => void tap(o, b)}
    >
      {b.label}
    </button>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-ink">Online orders</h1>
          <p className="text-sm text-muted">From the website, oldest first.</p>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Order stage">
          {GROUPS.map((g) => (
            <button key={g.key} type="button" data-erp-size="free" aria-pressed={group === g.key} className={group === g.key ? CHOSEN : OUTLINE} onClick={() => setGroup(g.key)}>
              {g.label} {ordersIn(orders, g.key).length}
            </button>
          ))}
        </div>
      </div>

      {!pos.paired ? <Banner full tone="info">{ONLINE_NOT_PAIRED}</Banner> : null}
      {pos.paired && !online ? <Banner full tone="warning">{ONLINE_NEEDS_INTERNET}</Banner> : null}
      {online && queue.error ? <p role="status" className="text-sm text-warning-ink">{queue.error}</p> : null}
      {problem ? <Banner full tone="error">{problem}</Banner> : null}
      {pos.paired && online && !queue.loaded ? <p className="text-base text-muted">Loading the orders…</p> : null}
      {queue.loaded && shown.length === 0 ? <p className="text-base text-muted">No orders here.</p> : null}

      {shown.length > 0 ? (
        <div className="relative overflow-x-auto md:rounded-2xl md:border md:border-surface-border">
          <table aria-label="Online orders" data-phone-own className="w-full border-collapse text-sm text-ink max-md:block">
            <thead className="max-md:sr-only">
              <tr className="text-left text-xs font-semibold uppercase tracking-wide text-muted">
                <th scope="col" className="px-4 py-2">Order</th>
                <th scope="col" className="px-4 py-2">Items and total</th>
                <th scope="col" className="px-4 py-2"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="max-md:flex max-md:flex-col max-md:gap-2">
              {shown.map((o) => {
                const { row, more } = actionsFor(o, { online, paired: pos.paired, filledId });
                const why = [...new Set([...row, ...more].map((b) => b.blocked).filter((w): w is string => w !== null && w !== ONLINE_NEEDS_INTERNET && w !== ONLINE_NOT_PAIRED))];
                const note = walletOffNote(o, wallets?.map((t) => t.id) ?? null);
                const expired = o.status === 'expired';
                return (
                  <tr key={o.orderId} data-online-order={o.orderId} className={`border-t border-surface-border align-top max-md:block max-md:!h-auto max-md:rounded-2xl max-md:border max-md:bg-surface max-md:p-4 ${expired ? 'text-muted' : ''}`}>
                    <td className="px-4 py-2 max-md:block max-md:p-0">
                      <p className="text-base font-semibold">{headline(o)}</p>
                      {o.phone ? <p className="text-muted">{o.phone}</p> : null}
                      <p>{[o.fulfilment === 'delivery' ? 'Delivery' : 'Pickup', o.address, o.addressNotes].filter(Boolean).join(' · ')}</p>
                      <p className="text-muted">{ageText(o.createdAtMs, now || o.createdAtMs)}</p>
                    </td>
                    <td className="px-4 py-2 max-md:block max-md:px-0">
                      <ul>
                        {o.lines.map((l, i) => (
                          <li key={i}>{itemText(l)}</li>
                        ))}
                      </ul>
                      {o.notes ? <p className="text-muted">Note: {o.notes}</p> : null}
                      <p className="mt-2 flex flex-wrap items-center gap-2">
                        <span className="text-base font-semibold tabular-nums">{peso(o.total)}</span>
                        <PayBadge o={o} />
                        {expired ? <Badge tone="closed" label="Expired" /> : null}
                        {o.status === 'out_for_delivery' ? <Badge tone="info" label="Out for delivery" /> : null}
                      </p>
                    </td>
                    <td className="px-4 py-2 max-md:block max-md:px-0 max-md:pb-0 md:min-w-72">
                      <div className="flex flex-wrap items-center gap-2 md:justify-end">
                        <RowActions
                          controls={row.map((b) => ({ key: b.action, node: button(o, b) }))}
                          max={4}
                          more={more.length ? { name: headline(o), items: more.map((b) => ({ key: b.action, node: button(o, b) })) } : undefined}
                        />
                      </div>
                      {o.tableVoided && !o.paid ? <p className="mt-2 text-sm font-semibold text-warning-ink">The table was voided.</p> : null}
                      {note ? <p className="mt-2 text-sm font-semibold text-warning-ink">{note}</p> : null}
                      {why.map((w) => (
                        <p key={w} className="mt-2 text-sm text-muted md:text-right">{w}</p>
                      ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {open?.kind === 'confirm' ? (
        <ConfirmPaymentDialog
          total={peso(open.order.total)}
          tenders={wallets ?? []}
          onClose={() => setOpen(null)}
          onConfirm={(v) => write('confirm', open.order.orderId, { ...v, checkedApp: true })}
        />
      ) : open ? (
        <ReasonDialog
          title={DIALOG_OF[open.kind][0]}
          confirmLabel={DIALOG_OF[open.kind][1]}
          onClose={() => setOpen(null)}
          onConfirm={(reason) => write(open.kind as ReasonKind, open.order.orderId, { reason })}
        />
      ) : null}
    </div>
  );
}
