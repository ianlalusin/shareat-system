import Link from 'next/link';
import { notFound } from 'next/navigation';
import { COUNT_TIME_WARNING_MS, compareQuantity, formatCountTimeLeft, quantity, wasCancelledByTimeLimit, ZERO_QUANTITY } from '@shareat/domain';
import { getCountSessionDetail, type SheetLine } from '../lib';
import { advanceCountAction, cancelCountAction, commitCountAction, recordCountAction } from '../actions';
import { requirePageAccess } from '../../../../lib/page-access';
import { recordInScope } from '../../../../lib/store-scope';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { Banner, DialogActions, FlashBanner, FormGrid, FormModal, Field, Input, Select, EmptyNote } from '@/components/ui';
import { CheckedForm, EditableRecord } from '@/components/forms';
import { INVENTORY_COUNT_LINE_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { PageDescription } from '@/components/shell/PageDescription';
import { withFlash } from '@/lib/flash';
import { formatBusinessDateTime, formatBusinessDayLong } from '@shareat/core/datetime';
import { typedFor, type TypedView } from '@/lib/keep-typing';
import { COUNT_LINE } from '../typed-forms';
import { NAV_LINK } from '@/components/action-link';
import { actionsAllowed } from '@/lib/action-access';

export const metadata = { title: 'Count sheet — Shareat System' };
export const dynamic = 'force-dynamic';

const STATUS_LABEL: Record<string, string> = {
  open: 'Open — no lines counted yet',
  counting: 'Counting',
  reviewing: 'Reviewing',
  closed: 'Closed',
  cancelled: 'Cancelled',
};

function when(d: Date | null): string {
  return d ? formatBusinessDateTime(new Date(d), { dateStyle: 'long', timeStyle: 'short' }) : '—';
}

/** One row of the count sheet — its own `<form>`, per T-172's `LineCard` pattern: the phone-portrait
 *  canvas (a stockroom, held in one hand) cannot host a table cell that is also a form. */
function SheetRow({ line, sessionId, editable, typed }: { line: SheetLine; sessionId: string; editable: boolean; typed: TypedView | null }) {
  // T-371 C4: the variance's sign in scaled bigint on the minted (14,3) value, never `Number(...) < 0`.
  const varianceSign = line.variance !== null ? compareQuantity(quantity(line.variance), ZERO_QUANTITY) : 0;
  return (
    <tr className="border-b border-neutral-200 align-top dark:border-neutral-800">
      <td className="py-2 pr-4">
        <div className="font-medium">{line.itemName}</div>
        <div className="font-mono text-xs text-neutral-500">{line.itemCode}</div>
      </td>
      <td className="py-2 pr-4">{line.locationName}</td>
      <td className="py-2 pr-4 tabular-nums text-neutral-500">
        {line.ledgerQuantity !== null ? `${line.ledgerQuantity} ${line.baseUnit}` : <span className="text-warning-ink">not expected</span>}
      </td>
      <td className="py-2 pr-4">
        {editable ? (
          line.countedQuantity === null ? (
            <CheckedForm rules={INVENTORY_COUNT_LINE_RULES} action={recordCountAction} className="flex items-center gap-2">
              <input type="hidden" name="sessionId" value={sessionId} />
              <input type="hidden" name="itemId" value={line.itemId} />
              <input type="hidden" name="locationId" value={line.locationId} />
              <Field label={<span className="sr-only">Counted quantity</span>} rule={INVENTORY_COUNT_LINE_RULES.countedQuantity}>
                <Input
                  {...nativeAttrs(INVENTORY_COUNT_LINE_RULES.countedQuantity)}
                  placeholder="0.000"
                  defaultValue={line.countedQuantity ?? ''}
                  className="w-24 tabular-nums"
                />
              </Field>
              <span className="text-xs text-neutral-500">{line.baseUnit}</span>
              <SubmitButton variant="secondary">
                Save
              </SubmitButton>
            </CheckedForm>
          ) : (
            <EditableRecord
              key={`${line.itemId}:${line.locationId}:${line.countedQuantity}`}
              action={recordCountAction}
              rules={INVENTORY_COUNT_LINE_RULES}
              label={line.itemName}
              hidden={{ sessionId, itemId: line.itemId, locationId: line.locationId }}
              typed={typed}
            >
              <div className="flex items-center gap-2">
                <Field label={<span className="sr-only">Counted quantity</span>} rule={INVENTORY_COUNT_LINE_RULES.countedQuantity}>
                  <Input
                    {...nativeAttrs(INVENTORY_COUNT_LINE_RULES.countedQuantity)}
                    placeholder="0.000"
                    defaultValue={line.countedQuantity}
                    className="w-24 tabular-nums"
                  />
                </Field>
                <span className="text-xs text-neutral-500">{line.baseUnit}</span>
              </div>
            </EditableRecord>
          )
        ) : (
          <span className="tabular-nums">{line.countedQuantity !== null ? `${line.countedQuantity} ${line.baseUnit}` : '—'}</span>
        )}
      </td>
      <td className="py-2 pr-4 tabular-nums">{line.expectedQuantity ?? '—'}</td>
      <td className="py-2 pr-4 tabular-nums">
        {line.variance !== null ? (
          <span className={varianceSign === -1 ? 'text-danger' : varianceSign === 1 ? 'text-success' : ''}>
            {line.variance}
          </span>
        ) : (
          '—'
        )}
      </td>
      <td className="py-2 font-mono text-xs text-neutral-500">{line.movementId ?? '—'}</td>
    </tr>
  );
}

export default async function CountSessionPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const { id } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/inventory/counts/${id}`);
  if (refusal) return refusal;
  const detail = await getCountSessionDetail(actor.orgId, id);
  if (!detail || !(await recordInScope(actor, `/inventory/counts/${id}`, detail.storeId))) notFound();

  const may = await actionsAllowed(
    actor,
    [
      'inventory/counts/actions.ts:recordCountAction',
      'inventory/counts/actions.ts:advanceCountAction',
      'inventory/counts/actions.ts:commitCountAction',
      'inventory/counts/actions.ts:cancelCountAction',
    ],
    detail.storeId,
  );
  // `detail.expired` is the database's answer (past its limit, not yet swept); a swept one reads the same.
  const timedOut = detail.expired || wasCancelledByTimeLimit(detail);
  const expired = detail.expired;
  const timeLeft = formatCountTimeLeft(detail.expiresAt);
  const msLeft = detail.expiresAt ? new Date(detail.expiresAt).getTime() - Date.now() : null;
  const lowOnTime = !timedOut && msLeft !== null && msLeft < COUNT_TIME_WARNING_MS;
  const editable =
    !expired &&
    (detail.status === 'open' || detail.status === 'counting' || detail.status === 'reviewing') &&
    may['inventory/counts/actions.ts:recordCountAction'];
  const canAdvance = !expired && detail.status === 'counting' && may['inventory/counts/actions.ts:advanceCountAction'];
  const canCommit = !expired && (detail.status === 'counting' || detail.status === 'reviewing') && may['inventory/counts/actions.ts:commitCountAction'];
  const canCancel = detail.status !== 'closed' && detail.status !== 'cancelled' && may['inventory/counts/actions.ts:cancelCountAction'];
  const rows = [...detail.sheet, ...detail.extras];

  return (
    <Page view="detail" sectioned density="table">
      <div>
        <Link data-screen-return href={`/inventory/counts?store=${detail.storeId}`} className={NAV_LINK}>
          Physical counts
        </Link>
        <h1 className="mt-2 text-2xl font-semibold">
          {detail.storeName} — {detail.locations.map((l) => l.name).join(', ')}
        </h1>
        <PageDescription className="mt-1">
          Counted on {formatBusinessDayLong(detail.countedOn)} · <strong>{timedOut ? 'Cancelled (time limit)' : (STATUS_LABEL[detail.status] ?? detail.status)}</strong>
          {detail.note && <> · {detail.note}</>}
        </PageDescription>
        {editable && (
          <p className="mt-1 text-xs text-warning-ink">
            Frozen. No other stock changes can be made in {detail.locations.map((l) => l.name).join(', ')} until
            this count is committed or cancelled.
            {detail.expiresAt && timeLeft && !lowOnTime ? <> · <strong>{timeLeft}</strong>, cancelled automatically at {when(detail.expiresAt)}.</> : null}
          </p>
        )}
        {editable && lowOnTime && detail.expiresAt && (
          <Banner tone="warning" className="mt-2">
            {timeLeft}. This count is cancelled automatically at {when(detail.expiresAt)} unless it is committed.
          </Banner>
        )}
        {timedOut && (
          <p className="mt-2 text-xs text-danger">
            This count ran past its time limit{detail.expiresAt ? ` (${when(detail.expiresAt)})` : ''} and was cancelled. The room is free. Start a new count.
          </p>
        )}
      </div>

      <FlashBanner flash={sp} />

      <section className="relative overflow-x-auto">
        <h2 className="font-medium">
          Count sheet
          <span className="ml-2 text-xs font-normal text-neutral-500 dark:text-neutral-400">
            The expected quantity is shown beside each box, so you count with it in view.
          </span>
        </h2>
        {rows.length === 0 ? (
          <EmptyNote className="mt-2">This room currently holds no tracked stock.</EmptyNote>
        ) : (
          <div className="relative min-w-0 overflow-x-auto">
          <table className="mt-4 w-full min-w-[640px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-neutral-300 text-left dark:border-neutral-700">
                <th className="py-2 pr-2 font-medium">Item</th>
                <th className="py-2 pr-2 font-medium">Room</th>
                <th className="py-2 pr-2 font-medium">Expected now</th>
                <th className="py-2 pr-2 font-medium">Counted</th>
                <th className="py-2 pr-2 font-medium">Expected at commit</th>
                <th className="py-2 pr-2 font-medium">Variance</th>
                <th className="py-2 font-medium">Movement</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((line) => (
                <SheetRow
                  key={`${line.itemId}:${line.locationId}`}
                  line={line}
                  sessionId={detail.id}
                  editable={editable}
                  typed={line.id ? typedFor(sp, COUNT_LINE, line.id, actor.personId) : null}
                />
              ))}
            </tbody>
          </table>
          </div>
        )}
      </section>

      {editable && detail.addableItems.length > 0 && (
        <section className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="font-medium">This is here but wasn&rsquo;t expected</h2>
          <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
            Found something the books have no record of in this room? Add it. It is recorded as extra stock
            when the count is committed.
          </p>
          <div className="mt-4">
          <FormModal trigger="+ Add item" triggerLabel="Add item not on sheet" title="Add an item that is not on the sheet" size="md">
          <CheckedForm rules={INVENTORY_COUNT_LINE_RULES} action={recordCountAction} className="space-y-4">
            <input type="hidden" name="sessionId" value={detail.id} />
            <FormGrid>
              <Field label="Item" rule={INVENTORY_COUNT_LINE_RULES.itemId}>
                <Select {...nativeAttrs(INVENTORY_COUNT_LINE_RULES.itemId)} defaultValue="" className="mt-1 block w-full tabular-nums">
                  <option value="" disabled>
                    — pick —
                  </option>
                  {detail.addableItems.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name} ({i.baseUnit})
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Room" rule={INVENTORY_COUNT_LINE_RULES.locationId}>
                <Select {...nativeAttrs(INVENTORY_COUNT_LINE_RULES.locationId)} defaultValue={detail.locations[0]?.id ?? ''} className="mt-1 block w-full tabular-nums">
                  {detail.locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Quantity" rule={INVENTORY_COUNT_LINE_RULES.countedQuantity}>
                <Input {...nativeAttrs(INVENTORY_COUNT_LINE_RULES.countedQuantity)} placeholder="0.000" className="mt-1 block w-full tabular-nums" />
              </Field>
            </FormGrid>
            <DialogActions>
              <SubmitButton variant="primary">
                Save
              </SubmitButton>
            </DialogActions>
          </CheckedForm>
          </FormModal>
          </div>
        </section>
      )}

      {(canAdvance || canCommit || canCancel) && (
        <section className="flex flex-wrap items-center gap-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          {canAdvance && (
            <form action={advanceCountAction}>
              <input type="hidden" name="sessionId" value={detail.id} />
              <SubmitButton icon={null} title="Review: move this count to reviewing" aria-label="Review: move this count to reviewing" variant="secondary">
                Review
              </SubmitButton>
            </form>
          )}
          {canCommit && (
            <form action={commitCountAction}>
              <input type="hidden" name="sessionId" value={detail.id} />
              <SubmitButton variant="primary">
                Commit
              </SubmitButton>
            </form>
          )}
          {canCommit && (
            <span className="text-xs text-neutral-500 dark:text-neutral-400">
              Manager only. The variance posts to <strong>stock count differences</strong> and the room unfreezes.
            </span>
          )}
          {canCancel && (
            <form action={cancelCountAction} className="ml-auto">
              <input type="hidden" name="sessionId" value={detail.id} />
              <SubmitButton variant="danger" icon={null}>
                Cancel count
              </SubmitButton>
            </form>
          )}
        </section>
      )}

      {(detail.status === 'closed' || detail.status === 'cancelled') && (
        <dl className="grid gap-x-4 gap-y-1 text-xs text-neutral-600 sm:grid-cols-2 dark:text-neutral-400">
          <dt className="text-neutral-500 dark:text-neutral-400">Opened by</dt>
          <dd>
            {detail.openedByName} · {when(detail.openedAt)}
          </dd>
          <dt className="text-neutral-500 dark:text-neutral-400">{detail.status === 'closed' ? 'Committed' : 'Cancelled'}</dt>
          <dd>
            {detail.closedByName} · {when(detail.closedAt)}
          </dd>
          {detail.journalEntryId && (
            <>
              <dt className="text-neutral-500 dark:text-neutral-400">Journal entry</dt>
              <dd className="font-mono">{detail.journalEntryId}</dd>
            </>
          )}
        </dl>
      )}

      {detail.status === 'closed' && (
        <p className="text-sm">
          <Link href={`/inventory?store=${detail.storeId}`} className="underline underline-offset-4">
            See stock on hand
          </Link>
        </p>
      )}
    </Page>
  );
}
