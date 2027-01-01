// busiest-first: exempt (one line-entry form row, not a split of cards). (T-683)
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SHORTAGE_REASONS } from '@shareat/db/schema';
import { compareQuantity, quantity, ZERO_QUANTITY } from '@shareat/domain';
import { requirePageAccess } from '../../../../lib/page-access';
import { recordInScope } from '../../../../lib/store-scope';
import {
  acceptOrderAction,
  addLineAction,
  decideLineAction,
  dispatchOrderAction,
  fulfilLineAction,
  markReadyAction,
  postMessageAction,
  proposeLineAction,
  receiveOrderAction,
  rejectOrderAction,
  removeLineAction,
  submitOrderAction,
  updateLineAction,
  withdrawOrderAction,
} from './actions';
import { actorStoreIds, orderView, peso, today, withOrgPrincipal, type OrderView } from '../lib';
import { can } from '@shareat/auth';
import { ActionGate } from '@/components/ActionGate';
import { canAct } from '@/lib/action-access';
import { orderDetail } from '../../../trade/orders/lib';
import { WRONG_LIST_MESSAGE, wrongListHref } from './wrong-list';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { PendingFormMirror } from '@/components/feedback/PendingControls';
import { Page } from '@/components/shell/Page';
import { CheckedForm, EditableRecord } from '@/components/forms';
import {
  COMMISSARY_LINE_EDIT_RULES,
  COMMISSARY_ORDER_LINE_RULES,
  COMMISSARY_RECEIVE_RULES,
  COMMISSARY_REJECT_RULES,
  COMMISSARY_WITHDRAW_RULES,
  nativeAttrs,
} from '@shareat/domain/field-rules';
import { branchOrderSteps, Button, ConfirmDestructive, DialogActions, exitStepFromTimestamps, Field, FlashBanner, FormGrid, FormModal, Input, isExitStage, nextLineFor, Select, SignalTip, StatusHero, type StatusIconKind, stepIndexFor, type Tone, EmptyNote } from '@/components/ui';
import { PageDescription } from '@/components/shell/PageDescription';
import { withFlash } from '@/lib/flash';
import { formatBusinessDateTime, formatBusinessDayLong } from '@shareat/core/datetime';
import { typedFor, type TypedView } from '@/lib/keep-typing';
import { COMMISSARY_LINE_FULFIL, COMMISSARY_LINE_UPDATE } from './typed-forms';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Branch order — Shareat System' };
export const dynamic = 'force-dynamic';

const LABEL = 'flex flex-col gap-1 text-xs text-neutral-600 dark:text-neutral-400';
const PANEL = 'space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800';

const REASON_LABEL: Record<string, string> = {
  not_received: 'Not received',
  supplier_short: 'Packed short',
  damaged_in_transit: 'Damaged in transit',
  damaged_on_arrival: 'Damaged on arrival',
  quality_reject: 'Quality reject',
  count_correction: 'Count correction',
  other: 'Other',
};

/** The hero's icon, word and tone per derived stage. An exit stage is `danger` (greyed chevrons, red word). */
const STAGE_HERO: Record<string, { kind: StatusIconKind; word: string; tone: Tone }> = {
  draft: { kind: 'draft', word: 'Draft', tone: 'info' },
  submitted: { kind: 'submitted', word: 'Submitted', tone: 'warning' },
  accepted: { kind: 'preparing', word: 'Being packed', tone: 'progress' },
  ready: { kind: 'ready', word: 'Ready to dispatch', tone: 'progress' },
  dispatched: { kind: 'dispatched', word: 'In transit', tone: 'progress' },
  received: { kind: 'received', word: 'Received', tone: 'success' },
  rejected: { kind: 'rejected', word: 'Rejected', tone: 'danger' },
  cancelled: { kind: 'cancelled', word: 'Cancelled', tone: 'danger' },
};

function when(d: Date | null): string {
  return d ? formatBusinessDateTime(new Date(d), { dateStyle: 'long', timeStyle: 'short' }) : '—';
}

export default async function BranchOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; ok?: string }>;
}) {
  const { id } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/commissary/orders/${id}`);
  if (refusal) return refusal;
  const [view, scope] = await Promise.all([orderView(actor.orgId, id), actorStoreIds(actor)]);
  // T-617: an order is opened only by someone holding one of the route's words at its branch or its commissary; anyone else gets the same page as a forged id.
  if (view && !(await recordInScope(actor, `/commissary/orders/${id}`, view.order.requestedByStoreId)) && !(await recordInScope(actor, `/commissary/orders/${id}`, view.order.storeId))) notFound();
  if (!view) {
    // T-589 B4b: a trade (customer) order opened here gets a pointer to where it lives, only for someone who may open it
    // there. A missing id, another org's order or a branch order that cannot be shown stays a 404.
    const other = await orderDetail(actor, id);
    if (!other || other.order.requestedByStoreId) notFound();
    return (
      <Page view="detail" density="table">
        <Link data-screen-return href="/commissary/orders" className={NAV_LINK}>
          Branch orders
        </Link>
        <h1 className="mt-1 text-xl font-semibold">This is not a branch order</h1>
        <p className="mt-2 text-sm" role="status">{WRONG_LIST_MESSAGE}</p>
        <Link href={wrongListHref(other.order.id)} className={NAV_LINK}>
          Open it under Trade orders
        </Link>
      </Page>
    );
  }
  const { order, stage, lines, commissary, branch, rooms, catalogue, items, messages, authors, pendingCount } = view;

  // ⚠️ Which SIDE(S) this person may act for decides what is shown — the domain decides what is
  // allowed, against the same scope rows, on every action. An admin holding both sees both.
  const branchSide = scope.includes(order.requestedByStoreId);
  const commissarySide = scope.includes(order.storeId);

  const may = await withOrgPrincipal(actor.orgId, async (tx) => {
    const [canPlace, canFulfil, canDispatch, canPlaceAtOrderStore, canReceive, branchMsg, commMsg] = await Promise.all([
      order.requestedByStoreId ? canAct(tx, actor, 'commissary/orders/[id]/actions.ts:submitOrderAction', order.requestedByStoreId) : Promise.resolve(false),
      canAct(tx, actor, 'commissary/orders/[id]/actions.ts:acceptOrderAction', order.storeId),
      canAct(tx, actor, 'commissary/orders/[id]/actions.ts:dispatchOrderAction', order.storeId),
      // withdrawOrderAction's own pre-check probes place/fulfil/dispatch at the ORDER's (commissary) store, so that is what shows the control.
      canAct(tx, actor, 'commissary/orders/[id]/actions.ts:submitOrderAction', order.storeId),
      order.requestedByStoreId
        ? Promise.all([
            can(tx, actor, 'confirm_receipt', { storeId: order.requestedByStoreId }),
            can(tx, actor, 'confirm_receipt', { storeId: order.storeId }),
          ]).then(([a, b]) => a || b)
        : can(tx, actor, 'approve_buyer', { storeId: order.storeId }),
      branchSide && order.requestedByStoreId ? canAct(tx, actor, 'commissary/orders/[id]/actions.ts:postMessageAction', order.requestedByStoreId) : Promise.resolve(false),
      commissarySide ? canAct(tx, actor, 'commissary/orders/[id]/actions.ts:postMessageAction', order.storeId) : Promise.resolve(false),
    ]);
    return { canPlace, canFulfil, canDispatch, canPlaceAtOrderStore, canReceive, canPostMessage: branchMsg || commMsg };
  });
  const canBranchAct = branchSide && may.canPlace;
  const canCommissaryPack = commissarySide && may.canFulfil;
  const canCommissaryDispatch = commissarySide && may.canDispatch;
  const canWithdraw = (branchSide || commissarySide) && (may.canPlaceAtOrderStore || may.canFulfil || may.canDispatch);

  const draft = stage === 'draft';
  const packing = stage === 'accepted' || stage === 'ready';
  const receiving = stage === 'dispatched' && branchSide && may.canReceive;
  const goods = lines.filter((l) => l.approval === 'not_required' || l.approval === 'approved');

  // The big state. The side is the page's own: a person who holds both stores reads the commissary line.
  const hero = STAGE_HERO[stage];
  if (!hero) throw new Error(`BranchOrderPage: no hero for stage ${stage}`);
  const heroStep = isExitStage(stage)
    ? exitStepFromTimestamps(
        'branch',
        { acceptedAt: order.acceptedAt, readyAt: order.readyAt, dispatchedAt: order.dispatchedAt, receivedAt: order.receivedAt },
        stepIndexFor(stage),
      )
    : stepIndexFor(stage);
  const heroLine = nextLineFor(stage, commissarySide ? 'commissary' : 'branch');

  return (
    <Page view="detail" sectioned density="table">
      <div>
        <Link data-screen-return href={`/commissary/orders?store=${branchSide ? branch.id : commissary.id}`} className={NAV_LINK}>
          Branch orders
        </Link>
        <h1 className="mt-2 text-2xl font-semibold">
          {commissary.name} to {branch.name}
        </h1>
        <PageDescription className="mt-1">
          {formatBusinessDayLong(order.orderDate)} · {peso(order.totalAmount)}
          {order.referenceNo && <> · ref {order.referenceNo}</>}
        </PageDescription>
        {order.notes && <p className="mt-1 text-xs text-neutral-500">{order.notes}</p>}
        <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
          You are on this order as{' '}
          {branchSide && commissarySide
            ? 'both stores'
            : branchSide
              ? `the ordering store (${branch.name})`
              : commissarySide
                ? `the commissary (${commissary.name})`
                : 'neither store — read-only'}
          .
        </p>
      </div>

      <FlashBanner flash={sp} />

      <StatusHero kind={hero.kind} word={hero.word} step={heroStep} steps={branchOrderSteps} line={heroLine} tone={hero.tone}>
        {draft && canBranchAct && (
          <form action={submitOrderAction}>
            <input type="hidden" name="orderId" value={order.id} />
            <SubmitButton variant="primary">Submit to {commissary.name}</SubmitButton>
          </form>
        )}
        {stage === 'submitted' && canCommissaryPack && (
          <form action={acceptOrderAction}>
            <input type="hidden" name="orderId" value={order.id} />
            <SubmitButton variant="primary">
              Accept
            </SubmitButton>
          </form>
        )}
        {stage === 'accepted' && canCommissaryPack && (
          <form action={markReadyAction}>
            <input type="hidden" name="orderId" value={order.id} />
            <SubmitButton variant="primary">
              Mark ready
            </SubmitButton>
          </form>
        )}
        {stage === 'ready' && canCommissaryDispatch && (
          <form action={dispatchOrderAction}>
            <input type="hidden" name="orderId" value={order.id} />
            <SubmitButton variant="primary">
              Dispatch
            </SubmitButton>
          </form>
        )}
        {receiving && (
          <Button type="submit" form="receive-order-form" variant="primary">
            Receive
          </Button>
        )}
      </StatusHero>

      {/* ---- The lines ------------------------------------------------------------------------ */}
      <section className="space-y-4">
        <div className="flex items-baseline justify-between">
          <h2 className="font-medium">Lines</h2>
          <span className="text-xs text-neutral-500 dark:text-neutral-400">
            Asked, then packed, then signed for. A gap between asked and packed is the commissary&rsquo;s call. A gap between packed and
            signed for becomes a transit discrepancy.
          </span>
        </div>
        {lines.length === 0 && <EmptyNote>Nothing on this order yet.</EmptyNote>}

        {receiving ? (
          <CheckedForm id="receive-order-form" rules={COMMISSARY_RECEIVE_RULES} action={receiveOrderAction} className="space-y-4">
            <PendingFormMirror forId="receive-order-form" />
            <input type="hidden" name="orderId" value={order.id} />
            {lines.map((l) => (
              <LineCard key={l.id} line={l} view={view} branchSide={canBranchAct} commissarySide={canCommissaryPack} receiving typedUpdate={typedFor(sp, COMMISSARY_LINE_UPDATE, l.id, actor.personId)} typedFulfil={typedFor(sp, COMMISSARY_LINE_FULFIL, l.id, actor.personId)} />
            ))}
            <div className="flex flex-wrap items-end gap-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
              <div className="grow">
                <h3 className="font-medium">
                  Confirm receipt
                  <SignalTip kind="note" label="Confirm receipt">
                    <span className="block">Sign for what actually arrived, line by line.</span>
                    <span className="block">Receiving puts the stock in your store and takes it off the commissary&rsquo;s goods on the way.</span>
                    <span className="block">Any shortfall goes to the commissary as a transit discrepancy.</span>
                  </SignalTip>
                </h3>
              </div>
              <Field label="Received on" className={LABEL} rule={COMMISSARY_RECEIVE_RULES.receivedOn}>
                <Input {...nativeAttrs(COMMISSARY_RECEIVE_RULES.receivedOn)} type="date" defaultValue={today()} />
              </Field>
            </div>
          </CheckedForm>
        ) : (
          lines.map((l) => (
            <LineCard key={l.id} line={l} view={view} branchSide={canBranchAct} commissarySide={canCommissaryPack} receiving={false} typedUpdate={typedFor(sp, COMMISSARY_LINE_UPDATE, l.id, actor.personId)} typedFulfil={typedFor(sp, COMMISSARY_LINE_FULFIL, l.id, actor.personId)} />
          ))
        )}

        {lines.length > 0 && (
          <p className="text-right text-sm">
            <span className="text-neutral-500">Total (counted lines only)</span>{' '}
            <span className="font-mono tabular-nums">{peso(order.totalAmount)}</span>
            {pendingCount > 0 && (
              <span className="ml-2 text-xs text-warning-ink">
                {pendingCount} proposed line{pendingCount === 1 ? '' : 's'} not counted until the store answers
              </span>
            )}
          </p>
        )}
      </section>

      {/* ---- The ordering store's controls ------------------------------------------------------------ */}
      {draft && canBranchAct && (
        <section className={PANEL}>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h2 className="font-medium">Add a line</h2>
            <FormModal trigger="+ Add line" title="Add a line to this order" size="lg">
          <CheckedForm rules={COMMISSARY_ORDER_LINE_RULES} action={addLineAction} className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_7rem_auto] sm:items-end">
            <input type="hidden" name="orderId" value={order.id} />
            <Field label="Item (the commissary&rsquo;s catalogue)" className={`${LABEL} col-span-2 sm:col-span-1`} rule={COMMISSARY_ORDER_LINE_RULES.itemId}>
              <Select {...nativeAttrs(COMMISSARY_ORDER_LINE_RULES.itemId)} defaultValue="">
                <option value="">— pick —</option>
                {catalogue.map((c) => (
                  <option key={c.commissaryItemId} value={c.commissaryItemId}>
                    {c.name} ({c.baseUnit}){c.priced ? ` — ₱${c.price}` : ' — no price yet'}
                    {c.blocker ? ` — not ready: ${c.blocker}` : ''}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Quantity" className={LABEL} rule={COMMISSARY_ORDER_LINE_RULES.quantity}>
              <Input {...nativeAttrs(COMMISSARY_ORDER_LINE_RULES.quantity)} placeholder="0.000" className="tabular-nums" />
            </Field>
            <DialogActions className="col-span-full">
              <SubmitButton variant="primary">
                Save
              </SubmitButton>
            </DialogActions>
          </CheckedForm>
            </FormModal>
          </div>
          <div className="flex flex-wrap items-end gap-4 border-t border-neutral-200 pt-4 dark:border-neutral-800">
            <span className="text-xs text-neutral-500 dark:text-neutral-400">
              A line that is not mapped, or has no expense category, blocks submitting. Fix those under{' '}
              <Link href={`/commissary/catalogue?commissary=${commissary.id}&branch=${branch.id}`} className="underline underline-offset-4">
                Commissary catalogue
              </Link>
              . After submit the ask is frozen.
            </span>
          </div>
        </section>
      )}

      {/* ---- The commissary's controls -------------------------------------------------------- */}
      {stage === 'submitted' && canCommissaryPack && (
        <section className={PANEL}>
          <h2 className="font-medium">
            Accept this order?
            <SignalTip kind="note" label="Accept this order?">
              <span className="block">Accepting copies every asked quantity into the packing list; you adjust from there.</span>
              <span className="block">Nothing posts.</span>
            </SignalTip>
          </h2>
          <div className="flex flex-wrap items-end gap-4">
            <RejectForm orderId={order.id} />
          </div>
        </section>
      )}

      {stage === 'accepted' && canCommissaryPack && (
        <section className={PANEL}>
          <h2 className="font-medium">
            Propose a substitution or an addition
            <SignalTip kind="note" label="Propose a substitution or an addition">
              <span className="block">Out of something? Set that line to 0 (or pick it as &ldquo;replaces&rdquo; here) and propose what you can send.</span>
              <span className="block">A proposed line does not count until the ordering store approves it, and the order cannot be marked ready until they answer.</span>
              <span className="block">The reason goes on the thread.</span>
            </SignalTip>
          </h2>
          <FormModal trigger="Propose substitution" title="Propose a substitution or an addition" size="lg">
          <CheckedForm rules={COMMISSARY_ORDER_LINE_RULES} action={proposeLineAction} className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6 sm:items-end">
            <input type="hidden" name="orderId" value={order.id} />
            <Field label="Item" className={`${LABEL} col-span-2 sm:col-span-1`} rule={COMMISSARY_ORDER_LINE_RULES.itemId}>
              <Select {...nativeAttrs(COMMISSARY_ORDER_LINE_RULES.itemId)} defaultValue="">
                <option value="">— pick —</option>
                {items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name} ({i.baseUnit})
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Quantity" className={LABEL} rule={COMMISSARY_ORDER_LINE_RULES.quantity}>
              <Input {...nativeAttrs(COMMISSARY_ORDER_LINE_RULES.quantity)} className="tabular-nums" />
            </Field>
            <Field label="Rate ₱ (blank = default)" className={LABEL} rule={COMMISSARY_ORDER_LINE_RULES.rate}>
              <Input {...nativeAttrs(COMMISSARY_ORDER_LINE_RULES.rate)} className="tabular-nums" />
            </Field>
            <label className={LABEL}>
              From room
              <Select name="sourceLocationId" defaultValue="">
                <option value="">default room</option>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </label>
            <label className={LABEL}>
              Replaces (optional)
              <Select name="replacesLineId" defaultValue="">
                <option value="">nothing — an addition</option>
                {lines
                  .filter((l) => l.origin === 'requested')
                  .map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.itemName}
                    </option>
                  ))}
              </Select>
            </label>
            <label className={`${LABEL} col-span-2 sm:col-span-1`}>
              Why (goes on the thread)
              <Input name="note" />
            </label>
            <DialogActions className="col-span-full">
              <SubmitButton variant="primary">
                Propose
              </SubmitButton>
            </DialogActions>
          </CheckedForm>
          </FormModal>
        </section>
      )}

      {packing && canCommissaryPack && (
        <section className={PANEL}>
          <div className="flex flex-wrap items-end gap-4">
            <span className="text-xs text-neutral-500 dark:text-neutral-400">
              {stage === 'accepted'
                ? 'Ready means the list is final — after it the order can only be dispatched or rejected.'
                : 'Dispatching takes the stock out of the commissary at its real cost. Manager or admin only. It is refused if the commissary holds less than a line says, or has never tracked the item.'}
            </span>
            <RejectForm orderId={order.id} />
          </div>
        </section>
      )}

      {/* ---- Withdraw / void ------------------------------------------------------------------ */}
      <ActionGate allowed={(draft || stage === 'submitted' || packing) && canWithdraw}>
        <CheckedForm rules={COMMISSARY_WITHDRAW_RULES} action={withdrawOrderAction} className="flex flex-wrap items-end gap-4">
          <input type="hidden" name="orderId" value={order.id} />
          <Field label={branchSide ? 'Withdraw this order — say why' : 'Cancel this order — say why'} className={`${LABEL} min-w-[14rem] flex-1`} rule={COMMISSARY_WITHDRAW_RULES.reason}>
            <Input {...nativeAttrs(COMMISSARY_WITHDRAW_RULES.reason)} placeholder="reason" className="w-full" />
          </Field>
          <SubmitButton variant="danger">
            {branchSide ? 'Withdraw' : 'Cancel order'}
          </SubmitButton>
          <span className="text-xs text-neutral-500 dark:text-neutral-400">Nothing has moved; nothing posts.</span>
        </CheckedForm>
      </ActionGate>
      {stage === 'dispatched' && canCommissaryDispatch && !receiving && (
        <CheckedForm rules={COMMISSARY_WITHDRAW_RULES} action={withdrawOrderAction} className="flex flex-wrap items-end gap-4">
          <input type="hidden" name="orderId" value={order.id} />
          <ConfirmDestructive
            tier="admin-pin"
            label="Void dispatch"
            reason={{ rule: COMMISSARY_WITHDRAW_RULES.reason, label: 'Void the dispatch, say why' }}
            consequence="Reverses the dispatch posting and puts the stock back. An administrator must approve with their own PIN."
          />
          <span className="text-xs text-neutral-500 dark:text-neutral-400">
            The dispatch is <strong>reversed</strong>, not deleted, and the stock goes back.
          </span>
        </CheckedForm>
      )}

      {/* ---- The facts ------------------------------------------------------------------------ */}
      {(stage === 'dispatched' || stage === 'received' || stage === 'rejected' || stage === 'cancelled' || order.acceptedAt) && (
        <dl className="grid gap-x-4 gap-y-1 text-xs text-neutral-600 sm:grid-cols-2 dark:text-neutral-400">
          <dt className="text-neutral-500 dark:text-neutral-400">Accepted</dt>
          <dd>{when(order.acceptedAt)}</dd>
          <dt className="text-neutral-500 dark:text-neutral-400">Ready</dt>
          <dd>{when(order.readyAt)}</dd>
          <dt className="text-neutral-500 dark:text-neutral-400">Dispatched</dt>
          <dd>{when(order.dispatchedAt)}</dd>
          <dt className="text-neutral-500 dark:text-neutral-400">Received</dt>
          <dd>{when(order.receivedAt)}</dd>
          {order.journalEntryId && (
            <>
              <dt className="text-neutral-500 dark:text-neutral-400">Dispatch entry</dt>
              <dd className="font-mono">{order.journalEntryId}</dd>
            </>
          )}
          {stage === 'rejected' && (
            <>
              <dt className="text-neutral-500 dark:text-neutral-400">Rejected</dt>
              <dd>
                {when(order.rejectedAt)} — {order.rejectReason}
              </dd>
            </>
          )}
          {stage === 'cancelled' && (
            <>
              <dt className="text-neutral-500 dark:text-neutral-400">Cancelled</dt>
              <dd>
                {when(order.voidedAt)} — {order.voidReason}
              </dd>
            </>
          )}
        </dl>
      )}

      {/* ---- The thread (T-175) --------------------------------------------------------------- */}
      <section>
        <h2 className="text-lg font-medium">
          Thread
          <SignalTip kind="note" label="Thread">
            <span className="block">Proposals, decisions and rejections are written here automatically.</span>
            <span className="block">Nothing on the thread can be edited.</span>
          </SignalTip>
        </h2>
        <ul className="mt-4 space-y-2">
          {messages.length === 0 && <li><EmptyNote>Nothing said about this order yet.</EmptyNote></li>}
          {messages.map((m) => (
            <li key={m.id} className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
              <div className="text-xs text-neutral-500">
                {authors.get(m.authorId) ?? 'Someone'} · {when(m.createdAt)}
              </div>
              <p className="mt-1 whitespace-pre-wrap">{m.body}</p>
            </li>
          ))}
        </ul>
        <ActionGate allowed={may.canPostMessage}>
          <form action={postMessageAction} className="mt-4 flex gap-2">
            <input type="hidden" name="orderId" value={order.id} />
            <Input name="body" placeholder="Say something about this order…" className="flex-1" />
            <SubmitButton variant="secondary">
              Post
            </SubmitButton>
          </form>
        </ActionGate>
      </section>

      {goods.length === 0 && lines.length > 0 && (
        <p className="text-xs text-warning-ink">Nothing on this order counts yet.</p>
      )}
    </Page>
  );
}

function RejectForm({ orderId }: { orderId: string }) {
  return (
    <CheckedForm rules={COMMISSARY_REJECT_RULES} action={rejectOrderAction} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="orderId" value={orderId} />
      <Field label="Reject — say why" className={`${LABEL} min-w-[14rem] flex-1`} rule={COMMISSARY_REJECT_RULES.reason}>
        <Input {...nativeAttrs(COMMISSARY_REJECT_RULES.reason)} placeholder="the ordering store reads this" className="w-full" />
      </Field>
      <SubmitButton variant="danger">
        Reject
      </SubmitButton>
    </CheckedForm>
  );
}

/**
 * One line, as a card — phone-portrait first (memory: the APK canvas), and because each editable
 * line is its own <form>, which a table cell cannot legally hold.
 */
function LineCard({
  line: l,
  view,
  branchSide,
  commissarySide,
  receiving,
  typedUpdate,
  typedFulfil,
}: {
  line: OrderView['lines'][number];
  view: OrderView;
  branchSide: boolean;
  commissarySide: boolean;
  receiving: boolean;
  typedUpdate: TypedView | null;
  typedFulfil: TypedView | null;
}) {
  const { order, stage, rooms } = view;
  const packed = l.fulfilledQuantity ?? null;
  const declined = l.approval === 'rejected';
  const pending = l.approval === 'pending';
  const editAsk = stage === 'draft' && branchSide;
  const editPack = stage === 'accepted' && commissarySide && !declined;

  return (
    <div
      className={`rounded-lg border p-4 text-sm ${
        declined
          ? 'border-neutral-200 opacity-60 dark:border-neutral-800'
          : pending
            ? 'border-warning'
            : 'border-neutral-200 dark:border-neutral-800'
      }`}
    >
      <div className="flex flex-wrap items-baseline gap-2">
        <Link href={`/items/${l.itemId}`} className="font-medium underline underline-offset-4">
          {l.itemName}
        </Link>
        <span className="font-mono text-xs text-neutral-500">{l.itemCode}</span>
        {l.origin === 'commissary_added' && (
          <span className="rounded bg-warning-soft px-2 py-0.5 text-xs text-warning-ink">
            proposed by the commissary ·{' '}
            {pending ? 'awaiting the ordering store' : l.approval === 'approved' ? 'approved' : 'declined'}
          </span>
        )}
        {l.isLedgerOnly && <span className="text-xs text-neutral-500">books only — moves no stock at the store</span>}
        {l.suggestedQuantity && <span className="text-xs text-neutral-500">auto-suggested {l.suggestedQuantity}</span>}
        {packed !== null && Number(packed) === 0 && !declined && (
          <span className="text-xs text-danger">none of this will be sent</span>
        )}
      </div>

      {/* THREE quantities, and collapsing any two loses the story. */}
      <dl className="mt-2 grid grid-cols-3 gap-x-4 gap-y-1 text-xs sm:grid-cols-6">
        <dt className="text-neutral-500 dark:text-neutral-400">Asked</dt>
        <dd className="tabular-nums">{l.requestedQuantity ? `${l.requestedQuantity} ${l.unit}` : '—'}</dd>
        <dt className="text-neutral-500 dark:text-neutral-400">Packed</dt>
        <dd className="tabular-nums">{packed !== null ? `${packed} ${l.unit}` : '—'}</dd>
        <dt className="text-neutral-500 dark:text-neutral-400">Signed for</dt>
        <dd className="tabular-nums">{l.receivedQuantity ? `${l.receivedQuantity} ${l.unit}` : '—'}</dd>
        <dt className="text-neutral-500 dark:text-neutral-400">Rate</dt>
        <dd className="font-mono tabular-nums">{peso(l.rate)}</dd>
        <dt className="text-neutral-500 dark:text-neutral-400">Room</dt>
        <dd>{l.roomName ?? (l.sourceLocationId ? l.sourceLocationId : 'default')}</dd>
        <dt className="text-neutral-500 dark:text-neutral-400">Total</dt>
        <dd className="font-mono tabular-nums">{peso(l.lineTotal)}</dd>
        {l.dispatchCost && (
          <>
            <dt className="text-neutral-500 dark:text-neutral-400">At cost</dt>
            <dd className="font-mono tabular-nums text-neutral-500">{peso(l.dispatchCost)}</dd>
          </>
        )}
      </dl>

      {editAsk && (
        <div className="mt-4 flex flex-wrap items-end gap-2">
          <div className="min-w-[14rem] flex-1">
            <EditableRecord action={updateLineAction} rules={COMMISSARY_LINE_EDIT_RULES} label={`${l.itemName} line`} hidden={{ orderId: order.id, lineId: l.id }} typed={typedUpdate}>
              <FormGrid>
                <Field label={`Quantity (${l.unit})`} className={`${LABEL} min-w-0`} rule={COMMISSARY_LINE_EDIT_RULES.quantity}>
                  <Input {...nativeAttrs(COMMISSARY_LINE_EDIT_RULES.quantity)} defaultValue={l.requestedQuantity ?? l.quantity} className="w-full tabular-nums" />
                </Field>
              </FormGrid>
            </EditableRecord>
          </div>
          <form action={removeLineAction}>
            <input type="hidden" name="orderId" value={order.id} />
            <input type="hidden" name="lineId" value={l.id} />
            <SubmitButton variant="danger">
              Remove
            </SubmitButton>
          </form>
        </div>
      )}

      {editPack && (
        <div className="mt-4">
          {packed !== null ? (
            <EditableRecord action={fulfilLineAction} rules={COMMISSARY_LINE_EDIT_RULES} label={`${l.itemName} packing`} hidden={{ orderId: order.id, lineId: l.id }} typed={typedFulfil}>
              <FormGrid>
              <Field label={`Send (${l.unit}) — 0 means none`} className={`${LABEL} min-w-0`} rule={COMMISSARY_LINE_EDIT_RULES.quantity}>
                <Input {...nativeAttrs(COMMISSARY_LINE_EDIT_RULES.quantity)} defaultValue={packed ?? l.quantity} className="w-full tabular-nums" />
              </Field>
              <Field label="Rate ₱" className={`${LABEL} min-w-0`} rule={COMMISSARY_LINE_EDIT_RULES.rate}>
                <Input {...nativeAttrs(COMMISSARY_LINE_EDIT_RULES.rate)} defaultValue={l.rate} className="w-full tabular-nums" />
              </Field>
              <label className={`${LABEL} min-w-0`}>
                From room
                <Select name="sourceLocationId" defaultValue={l.sourceLocationId ?? ''} className="w-full">
                  <option value="">default room</option>
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </Select>
              </label>
            </FormGrid>
            </EditableRecord>
          ) : (
            <CheckedForm rules={COMMISSARY_LINE_EDIT_RULES} action={fulfilLineAction}>
              <input type="hidden" name="orderId" value={order.id} />
              <input type="hidden" name="lineId" value={l.id} />
              <FormGrid>
              <Field label={`Send (${l.unit}) — 0 means none`} className={`${LABEL} min-w-0`} rule={COMMISSARY_LINE_EDIT_RULES.quantity}>
                <Input {...nativeAttrs(COMMISSARY_LINE_EDIT_RULES.quantity)} defaultValue={packed ?? l.quantity} className="w-full tabular-nums" />
              </Field>
              <Field label="Rate ₱" className={`${LABEL} min-w-0`} rule={COMMISSARY_LINE_EDIT_RULES.rate}>
                <Input {...nativeAttrs(COMMISSARY_LINE_EDIT_RULES.rate)} defaultValue={l.rate} className="w-full tabular-nums" />
              </Field>
              <label className={`${LABEL} min-w-0`}>
                From room
                <Select name="sourceLocationId" defaultValue={l.sourceLocationId ?? ''} className="w-full">
                  <option value="">default room</option>
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </Select>
              </label>
            </FormGrid>
              <SubmitButton variant="secondary" className="mt-4">
                Save
              </SubmitButton>
            </CheckedForm>
          )}
        </div>
      )}

      {pending && (stage === 'accepted' || stage === 'ready') && branchSide && (
        <form action={decideLineAction} className="mt-4 flex flex-wrap items-center gap-2">
          <input type="hidden" name="orderId" value={order.id} />
          <input type="hidden" name="lineId" value={l.id} />
          <span className="text-xs text-neutral-600 dark:text-neutral-400">The commissary proposes this. Your answer:</span>
          <SubmitButton variant="secondary" name="decision" value="approved">
            Approve
          </SubmitButton>
          <SubmitButton variant="danger" name="decision" value="rejected">
            Decline
          </SubmitButton>
        </form>
      )}

      {receiving && !declined && packed !== null && compareQuantity(quantity(packed), ZERO_QUANTITY) > 0 && !l.isLedgerOnly && (
        <div className="mt-4 flex flex-wrap items-end gap-2">
          <input type="hidden" name="lineId" value={l.id} />
          <label className={`${LABEL} min-w-[7rem] flex-1`}>
            Signed for ({l.unit})
            <Input name="receivedQuantity" inputMode="decimal" defaultValue={packed} className="w-full tabular-nums" />
          </label>
          <label className={LABEL}>
            If short: why?
            <Select name="shortageReason" defaultValue="">
              <option value="">—</option>
              {SHORTAGE_REASONS.map((r) => (
                <option key={r} value={r}>
                  {REASON_LABEL[r] ?? r}
                </option>
              ))}
            </Select>
          </label>
        </div>
      )}
    </div>
  );
}
