import { formatBusinessDayLong } from '@shareat/core/datetime';
import { viewingStoreFor } from '@/lib/viewing-store-page';
import { actionsAllowed } from '@/lib/action-access';
import { requirePageAccess, StoreNotAvailable } from '../../../lib/page-access';
import { SEPARATION_CAUSES } from '@shareat/db/schema';
import { postSeparationAction, voidSeparationAction } from './actions';
import { cashAccountsFor, payrollStoresFor, peso, preview, separationsFor, worklistFor } from './lib';
import { Page } from '@/components/shell/Page';
import { CheckedForm } from '@/components/forms';
import { PAYROLL_SEPARATION_RULES, PAYROLL_VOID_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Badge, Banner, Button, ConfirmDestructive, Field, FlashBanner, FormGrid, Input, NumTd, Select, Table, Td, Th, EmptyState } from '@/components/ui';
import { PageDescription } from '@/components/shell/PageDescription';
import { PageTitle } from '@/components/shell/PageTitle';
import { withFlash } from '@/lib/flash';

export const metadata = { title: 'Separations — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  employmentId?: string;
  separationDate?: string;
  ok?: string;
  error?: string;
}

const CAUSE_LABELS: Record<string, string> = {
  resignation: 'Resignation',
  just_cause: 'Just cause (employee fault)',
  redundancy: 'Redundancy',
  retrenchment: 'Retrenchment',
  closure: 'Business closure',
  disease: 'Disease',
  other: 'Other',
};

/**
 * `/payroll/separations`. T-192.
 *
 * ⭐ Separation pay is a DECISION, not a calculation — the amount field defaults to 0 and is
 * never pre-filled from `cause`. See `docs/tasks/192-separation-final-pay-clearance.md` §1.
 */
export default async function SeparationsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams, { getKeys: ['separationDate'] });
  const { actor, refusal } = await requirePageAccess('/payroll/separations');
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads."
  if (refusal) return refusal;

  const stores = await payrollStoresFor(actor);
  if (stores.length === 0) return <StoreNotAvailable />;
  // T-435: a requested store the actor does not hold is one sentence — never a fallback to another store.
  if (sp.store && !stores.some((s) => s.id === sp.store)) return <StoreNotAvailable />;
  // T-771 S1: the top-bar store, or one honest sentence when this viewer does not hold this page's word there.
  const vs = await viewingStoreFor(actor, sp.store, stores);
  if ('refusal' in vs) return vs.refusal;
  const storeId = vs.storeId;
  const may = await actionsAllowed(actor, ['payroll/separations/actions.ts:postSeparationAction', 'payroll/separations/actions.ts:voidSeparationAction'], storeId ?? undefined);
  if (!storeId) {
    return (
      <Page density="table" className="space-y-4">
        <h1 className="text-2xl font-semibold">Separations</h1>
        <PageDescription>No store is set up yet.</PageDescription>
      </Page>
    );
  }

  const [worklist, accounts, separations] = await Promise.all([
    worklistFor(actor, storeId),
    cashAccountsFor(actor, storeId),
    separationsFor(actor, storeId),
  ]);

  const selected = sp.employmentId ? worklist.find((w) => w.employmentId === sp.employmentId) : undefined;
  const separationDate = sp.separationDate || selected?.endedOn || '';
  const pvResult = selected && separationDate
    ? await preview(actor.orgId, actor, { storeId, employmentId: selected.employmentId, separationDate })
    : null;

  return (
    <Page density="table">
      <div>
        <PageTitle note={<>
          Final wages are a regular pay run that ends on the last day worked. Use{' '}
          <a href="/payroll" className="inline-flex min-h-6 items-center underline">Payroll</a> for that. This screen works out the pro-rated 13th month and
          holds the payout until clearance is confirmed.{' '}
          <b>Separation pay is your decision.</b> The amount below is never filled in for you, because the law owes it only
          for certain causes.
        </>}>
          Separations
        </PageTitle>
      </div>

      <FlashBanner flash={sp} />

      <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
        <h2 className="text-sm font-medium">Worklist — ended, not yet processed</h2>
        {worklist.length === 0 ? (
          <EmptyState size="sm" illustration="wallet" title="Nobody is waiting on separation processing at this store." />
        ) : (
          <ul className="divide-y divide-neutral-200 dark:divide-neutral-800">
            {worklist.map((w) => (
              <li key={w.employmentId} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span>
                  {w.personName} <span className="text-neutral-500">— {w.employmentStatus.replace(/-/g, ' ')}{w.endedOn ? `, ended ${formatBusinessDayLong(w.endedOn)}` : ''}</span>
                </span>
                <a
                  href={`/payroll/separations?store=${storeId}&employmentId=${w.employmentId}${w.endedOn ? `&separationDate=${w.endedOn}` : ''}`}
                  className="underline"
                >
                  Process
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      {selected && (
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="text-sm font-medium">Processing {selected.personName}</h2>

          <form method="get" className="flex flex-wrap items-end gap-4">
            <input type="hidden" name="store" value={storeId} />
            <input type="hidden" name="employmentId" value={selected.employmentId} />
            <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1">
              <span className={LABEL}>Separation date</span>
              <Input name="separationDate" type="date" defaultValue={separationDate} className="w-full" />
            </label>
            <Button type="submit" variant="secondary">
              Preview
            </Button>
          </form>

          {pvResult?.error && <Banner tone="error">{pvResult.error}</Banner>}

          {pvResult?.preview && may['payroll/separations/actions.ts:postSeparationAction'] && (
            <CheckedForm rules={PAYROLL_SEPARATION_RULES} action={postSeparationAction} className="space-y-4">
              <input type="hidden" name="storeId" value={storeId} />
              <input type="hidden" name="employmentId" value={selected.employmentId} />
              <input type="hidden" name="separationDate" value={separationDate} />

              <p className="text-xs text-neutral-500">
                Pro-rated 13th month: basic pay earned {peso(pvResult.preview.thirteenthMonthBasicPayEarned)}, so
                gross <b className="text-neutral-700 dark:text-neutral-300">{peso(pvResult.preview.thirteenthMonthGross)}</b>.
                Outstanding advance: {peso(pvResult.preview.outstandingAdvance)}.
              </p>

              <FormGrid>
                <Field label="Cause">
                  <Select name="cause" defaultValue="resignation" className="mt-1 w-full">
                    {SEPARATION_CAUSES.map((c) => (
                      <option key={c} value={c}>
                        {CAUSE_LABELS[c] ?? c}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Separation pay (₱)" hint="Your decision. See the note at the top." rule={PAYROLL_SEPARATION_RULES.separationPayAmount}>
                  <Input {...nativeAttrs(PAYROLL_SEPARATION_RULES.separationPayAmount)} defaultValue="0" className="mt-1 w-full" />
                </Field>
                <Field label="Pay from">
                  <Select name="moneyAccountId" className="mt-1 w-full">
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}{a.balance !== null ? ` — ${peso(a.balance)}` : ''}
                      </option>
                    ))}
                  </Select>
                </Field>
              </FormGrid>

              <label className="flex items-start gap-2 rounded border border-neutral-200 px-4 py-2 dark:border-neutral-800">
                <input type="checkbox" name="clearanceConfirmed" className="mt-0.5" />
                <span>
                  <span className="block text-xs font-medium">Clearance confirmed</span>
                  <span className="block text-xs text-neutral-500">
                    No outstanding accountabilities. Required: you cannot post without it.
                  </span>
                </span>
              </label>
              <Input name="clearanceNotes" placeholder="Clearance notes (optional)" className="w-full" />
              <Input name="notes" placeholder="Notes (optional)" className="w-full" />

              <ConfirmDestructive
                tier="admin-pin"
                label="Post separation"
                consequence="Pays out and ends this employment. An administrator must approve with their own PIN."
              />
            </CheckedForm>
          )}
        </section>
      )}

      <section className="space-y-4">
        <h2 className="text-sm font-medium">Processed</h2>
        {separations.length === 0 ? (
          <EmptyState size="sm" illustration="wallet" title="No separation processed yet at this store." />
        ) : (
          <Table label="Processed separations">
            <thead>
              <tr>
                <Th>Person</Th>
                <Th>Cause / date</Th>
                <Th>Status</Th>
                <Th numeric>13th month</Th>
                <Th numeric>Separation pay</Th>
                <Th numeric>Advance recovered</Th>
                <Th numeric>Net</Th>
              </tr>
            </thead>
            {separations.map((s) => (
              <tbody key={s.id}>
                <tr className="align-top">
                  <Td className="font-medium">{s.personName}</Td>
                  <Td className="text-muted">{CAUSE_LABELS[s.cause] ?? s.cause} · {formatBusinessDayLong(s.separationDate)}</Td>
                  <Td>
                    <Badge status={s.status} />
                    {s.voidReason && <p className="mt-2 text-xs text-muted">Voided: {s.voidReason}</p>}
                  </Td>
                  <NumTd>{peso(s.thirteenthMonthGross)}</NumTd>
                  <NumTd>{peso(s.separationPayAmount)}</NumTd>
                  <NumTd>{peso(s.advanceRecovered)}</NumTd>
                  <NumTd className="font-semibold">{peso(s.netPay)}</NumTd>
                </tr>
                {s.status === 'posted' && may['payroll/separations/actions.ts:voidSeparationAction'] && (
                  <tr>
                    <Td colSpan={7} className="bg-canvas">
                      <CheckedForm rules={PAYROLL_VOID_RULES} action={voidSeparationAction} className="flex flex-wrap items-end gap-2">
                        <input type="hidden" name="storeId" value={storeId} />
                        <input type="hidden" name="id" value={s.id} />
                        <ConfirmDestructive
                          tier="admin-pin"
                          label="Void separation"
                          consequence="Voids this separation and reverses its entries. An administrator must approve with their own PIN." reason={{ rule: PAYROLL_VOID_RULES.reason }}
                        />
                      </CheckedForm>
                    </Td>
                  </tr>
                )}
              </tbody>
            ))}
          </Table>
        )}
      </section>
    </Page>
  );
}

const LABEL = 'text-xs font-medium text-neutral-600 dark:text-neutral-400';
