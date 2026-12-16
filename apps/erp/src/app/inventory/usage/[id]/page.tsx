import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requirePageAccess } from '../../../../lib/page-access';
import { recordInScope } from '../../../../lib/store-scope';
import { deleteUsageDraftAction, postUsageAction, voidUsageAction } from '../actions';
import { usageRecordDetail } from '../lib';
import { wastageReasonLabel } from '@shareat/domain';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { withFlash } from '@/lib/flash';
import { formatBusinessDateTime, formatBusinessDayLong } from '@shareat/core/datetime';
import { ConfirmDestructive, Field, FlashBanner, Input, LinkRow, RowLink, statusLabel } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { INVENTORY_USAGE_VOID_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Usage record — Shareat System' };
export const dynamic = 'force-dynamic';

const KIND_LABEL: Record<string, string> = { usage: 'Usage', wastage: 'Wastage', adjustment: 'Adjustment', opening: 'Opening' };

function when(d: Date | null): string {
  return d ? formatBusinessDateTime(new Date(d), { dateStyle: 'long', timeStyle: 'short' }) : '—';
}

/** The post form's optional reason. A refusal sends back what was typed (the signed flash), so the box comes back filled. */
function ReasonField({ kept }: { kept: string }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs text-neutral-600 dark:text-neutral-400">
      Reason, only if a line is outside the tolerance
      <Input name="reason" defaultValue={kept} placeholder="e.g. counted twice" className="w-full sm:w-auto sm:min-w-48 sm:flex-1" />
    </label>
  );
}

export default async function UsageRecordPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; ok?: string; reason?: string }>;
}) {
  const { id } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/inventory/usage/${id}`);
  if (refusal) return refusal;
  const detail = await usageRecordDetail(actor.orgId, id);
  if (!detail || !(await recordInScope(actor, `/inventory/usage/${id}`, detail.record.storeId))) notFound();
  const { record, locationName, lines } = detail;

  const canPost = record.status === 'draft';
  const canDeleteDraft = record.status === 'draft';
  const canVoid = record.status === 'posted';

  return (
    <Page view="detail" sectioned density="table">
      <div>
        <Link data-screen-return href={`/inventory/usage?store=${record.storeId}`} className={NAV_LINK}>
          Usage &amp; wastage
        </Link>
        <h1 className="mt-2 text-2xl font-semibold">
          {KIND_LABEL[record.kind] ?? record.kind} — {locationName}
        </h1>
        <PageDescription className="mt-1">
          {formatBusinessDayLong(record.usedOn)} · <strong>{statusLabel(record.status)}</strong>
          {record.reasonCode && <> · {wastageReasonLabel(record.reasonCode)}</>}
        </PageDescription>
      </div>

      <FlashBanner flash={sp} />

      <div className="overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
        <table className="w-full min-w-[480px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
              <th className="px-4 py-2 font-medium">Item</th>
              <th className="px-4 py-2 text-right font-medium">Quantity</th>
              <th className="px-4 py-2 text-right font-medium">On hand in {locationName}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <LinkRow key={l.id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                <td className="px-4 py-2">
                  <RowLink href={`/items/${l.itemId}`}>
                    {l.itemName}
                  </RowLink>
                  <span className="ml-2 font-mono text-xs text-neutral-500">{l.itemCode}</span>
                </td>
                <td className="px-4 py-2 text-right tabular-nums">
                  {l.quantity} {l.baseUnit}
                </td>
                <td className="px-4 py-2 text-right tabular-nums text-neutral-500">
                  {l.onHand} {l.baseUnit}
                </td>
              </LinkRow>
            ))}
          </tbody>
        </table>
      </div>

      {canPost && (
        <form
          action={postUsageAction}
          className="flex flex-wrap items-end gap-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800"
        >
          <input type="hidden" name="recordId" value={record.id} />
          <div className="grow">
            <h2 className="font-medium">Post</h2>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Manager or admin only. Posting takes the stock out at its real cost. Nothing moves until you post.
            </p>
          </div>
          <ReasonField kept={sp.reason ?? ''} />
          <SubmitButton variant="primary">
            Post
          </SubmitButton>
        </form>
      )}

      {canDeleteDraft && (
        <form action={deleteUsageDraftAction} className="flex items-center gap-2">
          <input type="hidden" name="recordId" value={record.id} />
          <input type="hidden" name="storeId" value={record.storeId} />
          <SubmitButton icon={null} title="Delete draft (the usage draft)" aria-label="Delete draft (the usage draft)" variant="danger">
            Delete draft
          </SubmitButton>
          <span className="text-xs text-neutral-500">Deletes this draft. Nothing was posted.</span>
        </form>
      )}

      {(record.status === 'posted' || record.status === 'void') && (
        <dl className="grid gap-x-4 gap-y-1 text-xs text-neutral-600 sm:grid-cols-2 dark:text-neutral-400">
          <dt className="text-neutral-500 dark:text-neutral-400">Posted</dt>
          <dd>{when(record.postedAt)}</dd>
          {record.status === 'void' && (
            <>
              <dt className="text-neutral-500 dark:text-neutral-400">Voided</dt>
              <dd>
                {when(record.voidedAt)} — {record.voidReason}
              </dd>
            </>
          )}
        </dl>
      )}

      {canVoid && (
        <CheckedForm rules={INVENTORY_USAGE_VOID_RULES} action={voidUsageAction} className="flex flex-wrap items-end gap-4">
          <input type="hidden" name="recordId" value={record.id} />
          <Field label="Void — say why" className="flex min-w-0 grow flex-col gap-1 text-xs text-neutral-600 dark:text-neutral-400" rule={INVENTORY_USAGE_VOID_RULES.reason}>
            <Input {...nativeAttrs(INVENTORY_USAGE_VOID_RULES.reason)} placeholder="reason" className="w-full" />
          </Field>
          <ConfirmDestructive
            tier="admin-pin"
            label="Void usage"
            consequence="Reverses this usage record and restores the stock. An administrator must approve with their own PIN."
          />
          <span className="max-w-xs text-xs text-neutral-500 dark:text-neutral-400">
            The stock and the original entry on the books are reversed together.
          </span>
        </CheckedForm>
      )}

      <Link href={`/inventory?store=${record.storeId}`} className={NAV_LINK}>
        View stock on hand
      </Link>
    </Page>
  );
}
