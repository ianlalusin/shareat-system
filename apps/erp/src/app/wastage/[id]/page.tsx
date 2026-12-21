import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can } from '@shareat/auth';
import { asc, eq } from 'drizzle-orm';
import { channelSettlementsRepo, orderWastageDispositionLabel, orderWastageRepo, schema } from '@shareat/db';
import { listPostedSettlementsForStore, matchWastagesToSettlement, type SettleableOrderWastage } from '@shareat/domain';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { peso } from '../../../lib/format';
import { requirePageAccess } from '../../../lib/page-access';
import { canReadAtStore } from '@/lib/can-read-at-store';
import { withOrgPrincipal } from '../../expenses/lib';
import {
  disputeOrderWastageAction,
  resolveOrderWastageAction,
  reverseAutoChargeAction,
} from '../actions';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { ActionGate } from '@/components/ActionGate';
import { canAct } from '@/lib/action-access';
import { Banner, ConfirmDestructive, FlashBanner, Input, Select } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { WASTAGE_REVERSE_RULES } from '@shareat/domain/field-rules';
import { withFlash } from '@/lib/flash';
import { personName } from '@/lib/person-name';

export const metadata = { title: 'Order wastage — Shareat System' };
export const dynamic = 'force-dynamic';

const ALLOCATION_ROWS = [1, 2, 3];

interface SearchParams {
  error?: string;
  ok?: string;
}

export default async function WastageDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/wastage/${id}`);
  if (refusal) return refusal;

  const data = await withOrgPrincipal(actor.orgId, async (tx) => {
    const row = await orderWastageRepo.findById(tx, actor.orgId, id);
    // T-577 (DEF-834): checked BEFORE any further read of this record's store (the settlements loader would refuse with an error, not a not-found).
    if (!row || !(await canReadAtStore(tx, actor, row.storeId, ['record_order_wastage', 'resolve_order_wastage']))) return null;
    const allocations = await orderWastageRepo.listAllocations(tx, row.id);
    const [salesDay] = await tx
      .select({ businessDate: schema.salesDays.businessDate })
      .from(schema.salesDays)
      .where(eq(schema.salesDays.id, row.salesDayId));
    const people = await tx
      .select({ id: schema.persons.id, name: schema.persons.displayName })
      .from(schema.persons)
      .where(eq(schema.persons.orgId, actor.orgId))
      .orderBy(asc(schema.persons.displayName));
    const settlements =
      row.typeMode === 'tracked' && row.status !== 'resolved' && (await can(tx, actor, 'record_ar_collection', { storeId: row.storeId }))
        ? await listPostedSettlementsForStore(tx, actor, { storeId: row.storeId })
        : [];
    // T-716: the settlement that resolved it, to name it. Readable by anyone who can see this record: the reference is not money.
    const settlementRef =
      row.resolvedBySettlement && row.settlementId
        ? ((await channelSettlementsRepo.getById(tx, actor.orgId, row.settlementId))?.reference?.trim() || row.settlementId.slice(0, 8))
        : null;
    const [canResolve, canChargeStaff, canReverseCharge] = await Promise.all([
      canAct(tx, actor, 'wastage/actions.ts:resolveOrderWastageAction', row.storeId),
      can(tx, actor, 'charge_staff_for_wastage', { storeId: row.storeId }),
      canAct(tx, actor, 'wastage/actions.ts:reverseAutoChargeAction', row.storeId),
    ]);
    return { row, allocations, businessDate: salesDay?.businessDate ?? null, people, settlements, settlementRef, canResolve, canChargeStaff, canReverseCharge };
  });

  if (!data) notFound();
  const { row, allocations, businessDate, people, settlements, settlementRef, canResolve, canChargeStaff, canReverseCharge } = data;

  const match =
    businessDate && row.status !== 'resolved'
      ? matchWastagesToSettlement(
          [
            {
              wastageId: row.id, storeId: row.storeId, channelId: row.channelId, channel: row.channel,
              businessDate,
              amount: row.amount, orderRef: row.orderRef, status: row.status as 'open' | 'disputed',
            } satisfies SettleableOrderWastage,
          ],
          settlements,
        )[0]
      : undefined;

  const nameById = new Map(people.map((p) => [p.id, p.name]));
  const canReverse =
    row.autoCharged && row.resolvedAt !== null &&
    (Date.now() - row.resolvedAt.getTime()) / 86_400_000 <= 30;

  return (
    <Page view="detail" sectioned density="table">
      <div>
        <Link data-screen-return href={`/wastage?store=${row.storeId}`} className="text-sm underline underline-offset-4">
          Order wastage
        </Link>
        <h1 className="mt-2 text-2xl font-semibold">
          {row.channel} — {peso(row.amount)}
        </h1>
        <PageDescription className="mt-1">
          {row.typeMode === 'instant' ? 'Instant' : 'Tracked'} · opened {formatBusinessDayLong(toBusinessDate(row.openedAt))}
          {row.orderRef ? ` · order ${row.orderRef}` : ''}
        </PageDescription>
        <p className="mt-1 text-sm">&ldquo;{row.reason}&rdquo;</p>
      </div>

      <FlashBanner flash={sp} />

      <section className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
        <h2 className="font-medium">Status</h2>
        <p className="mt-1">
          {row.status === 'resolved'
            ? row.resolvedBySettlement
              ? `Resolved as ${row.disposition ? orderWastageDispositionLabel(row.disposition) : ''} by channel settlement ${settlementRef ?? ''}.`
              : `Resolved as ${row.disposition ? orderWastageDispositionLabel(row.disposition) : ''}${row.autoCharged ? ' — automatically, after 15 days' : ''}.${row.disposition === 'platform_paid' ? ` Marked by ${personName(nameById, row.resolvedBy)}, before automatic matching.` : ''}`
            : row.status === 'disputed'
              ? 'Disputed — the 15-day clock is unaffected (it runs from opened_at, uniformly).'
              : row.typeMode === 'tracked'
                ? "Waiting for the platform's payout. It is marked paid automatically if the payout file shows the platform paid this order (matched on its order number); otherwise decide it below."
                : 'Open, awaiting a disposition.'}
        </p>
        {allocations.length > 0 && (
          <div className="mt-2">
            <span className="text-neutral-600 dark:text-neutral-400">Responsible party:</span>{' '}
            {allocations.map((a) => `${personName(nameById, a.personId)} ${a.percent}%`).join(', ')}
          </div>
        )}
      </section>

      {match && (
        <Banner tone="warning">
        <section className="text-sm">
          <h2 className="font-medium">The platform&apos;s payout for this day is booked</h2>
          <p className="mt-1">{match.rationale}</p>
        </section>
        </Banner>
      )}

      <ActionGate allowed={row.status !== 'resolved' && canResolve}>
        <section className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="font-medium">Decide</h2>
          <form action={resolveOrderWastageAction} className="mt-4 space-y-4 text-sm">
            <input type="hidden" name="id" value={row.id} />
            <input type="hidden" name="storeId" value={row.storeId} />
            <input type="hidden" name="resolvedOn" value={toBusinessDate()} />
            <label className="flex flex-col gap-1">
              <span className="text-neutral-600 dark:text-neutral-400">Disposition</span>
              <select name="disposition" defaultValue="absorbed" className="min-h-11 rounded-[10px] border border-field-border bg-field px-4 py-2 text-sm text-ink">
                <option value="absorbed">Store absorbs — booked as wastage</option>
                {canChargeStaff && <option value="charged">Charge staff — split by allocation, as staff advances</option>}
              </select>
            </label>
            {canChargeStaff && (
            <div>
              <p className="text-xs text-neutral-500 dark:text-neutral-500">
                For &ldquo;Charge staff&rdquo; — leave blank to reuse the allocation already on
                this wastage, or name one to three people whose percentages sum to exactly 100.
              </p>
              {ALLOCATION_ROWS.map((n) => (
                <div key={n} className="mt-1 grid grid-cols-[1fr_6rem] gap-2">
                  <Select name="personId" defaultValue={allocations[n - 1]?.personId ?? ''}>
                    <option value="">— person {n} (optional) —</option>
                    {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </Select>
                  <Input name="percent" inputMode="decimal" placeholder="%" defaultValue={allocations[n - 1]?.percent ?? ''} className="tabular-nums" />
                </div>
              ))}
            </div>
            )}
            <SubmitButton variant="primary">Resolve</SubmitButton>
          </form>

          {row.status === 'open' && row.typeMode === 'tracked' && (
            <form action={disputeOrderWastageAction} className="mt-4">
              <input type="hidden" name="id" value={row.id} />
              <input type="hidden" name="storeId" value={row.storeId} />
              <SubmitButton variant="secondary" icon={null} title="Dispute — flag for review, does not stop the 15-day clock" aria-label="Dispute — flag for review, does not stop the 15-day clock">Dispute</SubmitButton>
            </form>
          )}
        </section>
      </ActionGate>

      {row.status === 'resolved' && row.autoCharged && canReverseCharge && (
        <section className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="font-medium">Reverse the automatic charge</h2>
          {canReverse ? (
            <CheckedForm rules={WASTAGE_REVERSE_RULES} action={reverseAutoChargeAction} className="mt-4 space-y-2 text-sm">
              <input type="hidden" name="id" value={row.id} />
              <input type="hidden" name="storeId" value={row.storeId} />
              <ConfirmDestructive
                tier="admin-pin"
                label="Reverse auto charge"
                shortLabel="Reverse"
                showLabel
                consequence="Reverses this auto-charge so it can be resolved again. An administrator must approve with their own PIN."
                reason={{ rule: WASTAGE_REVERSE_RULES.reason }}
              />
            </CheckedForm>
          ) : (
            <p className="mt-1 text-sm text-neutral-500">It was charged automatically more than 30 days ago, so it can no longer be reversed here.</p>
          )}
        </section>
      )}
    </Page>
  );
}
