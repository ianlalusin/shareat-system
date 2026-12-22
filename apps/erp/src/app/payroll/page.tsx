import { requirePageAccess, StoreNotAvailable } from '../../lib/page-access';
import { viewingStoreFor } from '@/lib/viewing-store-page';
import { compare, money, ZERO } from '@shareat/core/money';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { postPayRunAction, setPayRateAction, voidPayRunAction } from './actions';
import {
  cashAccountsFor,
  chargeRepaymentsFor,
  currentPeriod,
  payrollStoresFor,
  payoutDateFor,
  periodsForMonth,
  periodLabel,
  peso,
  premiumSettingsFor,
  preview,
  rosterFor,
  runsFor,
  slipsFor,
} from './lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';
import { withFlash } from '@/lib/flash';
import { Badge, Banner, Button, ConfirmDestructive, Field, FlashBanner, DialogActions, DisclosureCard, FormGrid, FormModal, HelpTip, Input, NumTd, Select, Table, Td, Th, EmptyState, SignalTip } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { PAYROLL_PAY_RATE_RULES, PAYROLL_VOID_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { chargeRepaymentLabel } from '../staff/deduction-labels';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Payroll — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  /** ⭐ `start|end` from the period picker. Takes precedence over the raw dates below. */
  period?: string;
  start?: string;
  end?: string;
  ok?: string;
  error?: string;
}

/**
 * Payroll. T-189, Phase 5 slice 1.
 *
 * ⭐ The point of this screen is that it produces a **payslip** — the thing v1's payroll never
 * managed once across seven stores, despite three shipped slices and a verified tax engine.
 */
/** T-636: an agency in words. */
function agencyLabel(a: string): string {
  return a === 'sss' ? 'SSS' : a === 'philhealth' ? 'PhilHealth' : 'Pag-IBIG';
}

export default async function PayrollPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  // T-678 R7: the amount boxes ride on the address as adv_<personId>=<amount> (the preview is a GET, so Update preview and a bookmark both work).
  const advanceAmounts: Record<string, string> = {};
  for (const [k, v] of Object.entries(sp as Record<string, unknown>)) {
    if (k.startsWith('adv_') && typeof v === 'string' && v.trim() !== '') advanceAmounts[k.slice(4)] = v.trim();
  }
  const { actor, refusal } = await requirePageAccess('/payroll');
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
  if (!storeId) {
    return (
      <Page density="table" className="space-y-4">
        <h1 className="text-2xl font-semibold">Payroll</h1>
        <PageDescription>No store is set up yet.</PageDescription>
      </Page>
    );
  }

  // ⭐ The period comes from the STORE'S configuration, not from a hardcoded 1st-to-15th.
  const cfg = await premiumSettingsFor(actor, storeId);
  const periodOptions = cfg ? periodsForMonth(cfg) : [];
  const fallback = cfg ? currentPeriod(cfg) : { start: '', end: '', label: '' };
  // ⚠️ The picker and the two date inputs BOTH submit, so precedence has to be explicit: the
  // picker wins when it changed, otherwise the typed dates, otherwise the store's current period.
  // Without this the select looked like it worked and silently did nothing.
  const picked = sp.period?.split('|') ?? [];
  const periodStart = (picked[0] || sp.start || fallback.start) as string;
  const periodEnd = (picked[1] || sp.end || fallback.end) as string;

  const [{ preview: pv, error: previewError }, roster, runs, accounts, may] = await Promise.all([
    preview(actor.orgId, actor, { storeId, periodStart, periodEnd, advanceAmounts }),
    rosterFor(actor, storeId),
    runsFor(actor, storeId),
    cashAccountsFor(actor, storeId),
    actionsAllowed(actor, ['payroll/actions.ts:setPayRateAction', 'payroll/actions.ts:voidPayRunAction'], storeId),
  ]);

  const latest = runs[0];
  const latestSlips = latest ? await slipsFor(actor, latest.id) : [];
  const repayments = latest ? await chargeRepaymentsFor(actor, latest.id) : {};

  return (
    <Page
      density="table"
      title="Payroll"
      description={
        <>
          Pay worked out from attendance: gross pay, minus advances and agreed repayments already taken. Posting <strong>locks</strong> the days it paid. After that,
          fix a mistake through payroll, not by changing the day.
        </>
      }
      actions={
        <>
          <a href="/payroll/thirteenth-month" className={SECONDARY_LINK}>
            13th-month pay
          </a>
          <a href="/payroll/separations" className={SECONDARY_LINK}>
            Separations
          </a>
          <a href={`/inventory/production/slicer-pay?store=${storeId}`} className={SECONDARY_LINK}>
            Slicer pay
          </a>
        </>
      }
    >
      {/* T-448: one compact filter row; widths by kind of value. */}
      <form method="get">
        <input type="hidden" name="store" value={storeId} />
        <FormGrid layout="fields">
          {/* ⭐ The store's OWN periods. ⚠️ The dates stay editable underneath — a late correction
              has to be payable even when it does not line up with a configured window. */}
          {periodOptions.length > 0 && (
            <Field label="Period" width="name">
              <Select name="period" defaultValue={`${periodStart}|${periodEnd}`} className="w-full">
                {periodOptions.map((p) => (
                  <option key={p.start} value={`${p.start}|${p.end}`}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <div className="!flex-none self-end">
            <Button type="submit" variant="secondary" icon={null}>
              Preview
            </Button>
          </div>
        </FormGrid>
        {/* T-599 S8: the dates stay inside this same GET form, so the request is identical. Open when no periods exist or the dates match none. */}
        <details className="mt-2" open={periodOptions.length === 0 || !periodOptions.some((p) => p.start === periodStart && p.end === periodEnd)}>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm text-neutral-600 dark:text-neutral-400">Other dates</summary>
          <FormGrid layout="fields">
            <Field label="From" width="date">
              <Input name="start" type="date" defaultValue={periodStart} className="w-full" />
            </Field>
            <Field label="To" width="date">
              <Input name="end" type="date" defaultValue={periodEnd} className="w-full" />
            </Field>
          </FormGrid>
        </details>
      </form>

      {/* ⭐ The premium settings this run is computed under. ⚠️ These were constants in code until
          T-189b; a number that decides somebody's pay belongs on the screen that spends it. */}
      {cfg && (
        <DisclosureCard
          id="pay-settings"
          title="Pay settings for this store"
          action={null}
          meta={`Shift ${cfg.requiredHoursPerShift}h · overtime ${cfg.overtimeMode === 'fixed' ? `${peso(Number(cfg.overtimeFixedHourly ?? 0))} / hour, flat` : `×${cfg.overtimeMultiplier}`} · ${cfg.payrollPeriodType === 'semi_monthly' ? 'twice a month' : cfg.payrollPeriodType}`}
        >
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
            <dt className="text-neutral-500">Shift</dt>
            <dd><b className="text-neutral-700 dark:text-neutral-300">{cfg.requiredHoursPerShift}h</b></dd>
            <dt className="text-neutral-500">Overtime</dt>
            <dd>
              <b className="text-neutral-700 dark:text-neutral-300">
                {cfg.overtimeMode === 'fixed'
                  ? `${peso(Number(cfg.overtimeFixedHourly ?? 0))} / hour, flat`
                  : `×${cfg.overtimeMultiplier}`}
              </b>
            </dd>
            <dt className="text-neutral-500">Night diff</dt>
            <dd><b className="text-neutral-700 dark:text-neutral-300">&times;{cfg.nightDiffMultiplier}</b></dd>
            <dt className="text-neutral-500">Holiday</dt>
            <dd>
              <b className="text-neutral-700 dark:text-neutral-300">
                regular &times;{cfg.holidayRegularMultiplier} · special non-working &times;
                {cfg.holidaySpecialNonWorkingMultiplier} · special working &times;
                {cfg.holidaySpecialWorkingMultiplier}
              </b>
            </dd>
            <dt className="text-neutral-500">Periods</dt>
            <dd>
              <b className="text-neutral-700 dark:text-neutral-300">
                {cfg.payrollPeriodType === 'semi_monthly' ? 'twice a month' : cfg.payrollPeriodType}
                {cfg.payrollPeriodType === 'semi_monthly' && `, cut on the ${cfg.semiMonthlyCutoffDay}th`}
              </b>
              {cfg.payoutMode === 'fixed_days'
                ? `, paid on the ${cfg.payoutDays.join(' & ')}`
                : cfg.payoutLagDays > 0
                  ? `, paid ${cfg.payoutLagDays}d after`
                  : ''}
            </dd>
          </dl>
          <SignalTip kind="help" label="Hours counted">Hours count in half-hour steps. Anything under half an hour is not paid. Late time is counted exactly.</SignalTip>
          <a href={`/settings/attendance?store=${storeId}`} className={NAV_LINK}>
            Change pay settings
          </a>
        </DisclosureCard>
      )}

      <FlashBanner flash={sp} />
      {previewError && <Banner tone="error">{previewError}</Banner>}

      {/* ------------------------------------------------------------------ the preview */}
      {pv && (
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-medium">
              {formatBusinessDayLong(periodStart)} to {formatBusinessDayLong(periodEnd)}
            </h2>
            <span className="text-xs text-neutral-500">
              {pv.slips.length} {pv.slips.length === 1 ? 'payslip' : 'payslips'} · gross {peso(Number(pv.totalGross))} · net{' '}
              {peso(Number(pv.totalNet))}
              {cfg && (
                <>
                  {' '}
                  · payable{' '}
                  {formatBusinessDayLong(
                    payoutDateFor(
                      { start: periodStart, end: periodEnd, label: '' },
                      cfg,
                      Math.max(0, periodOptions.findIndex((o) => o.start === periodStart)),
                    ),
                  )}
                </>
              )}
            </span>
          </div>

          {pv.needsReviewDays > 0 && (
            <Banner tone="warning">
              <strong>{pv.needsReviewDays} {pv.needsReviewDays === 1 ? 'day still needs' : 'days still need'} a manager&rsquo;s review</strong> and
              {pv.needsReviewDays === 1 ? ' is' : ' are'} left out of this run.
            </Banner>
          )}

          {pv.heldZeroCreditDays > 0 && (
            <Banner tone="warning">
              <strong>
                {pv.heldZeroCreditDays} {pv.heldZeroCreditDays === 1 ? 'day was' : 'days were'} too short to count as a day
              </strong>{' '}
              and {pv.heldZeroCreditDays === 1 ? 'is' : 'are'} <strong>held</strong>: not paid in this run and not locked. The time is waiting as overtime for a
              manager&rsquo;s decision, and the next run pays it once decided.
            </Banner>
          )}

          {pv.unapprovedOtMinutes > 0 && (
            <Banner tone="warning">
              <strong>
                {Math.floor(pv.unapprovedOtMinutes / 60)}h {pv.unapprovedOtMinutes % 60}m of
                overtime on the clock has not been filed by a manager
              </strong>{' '}
              and is <strong>not</strong> in these figures. Only overtime filed on the attendance day, with a reason, is paid.
            </Banner>
          )}

          {pv.unratedEmployments.length > 0 && (
            <Banner tone="error">
              <strong>No pay rate in force</strong> for{' '}
              {pv.unratedEmployments.map((u) => `${u.personName} (${u.days}d)`).join(', ')}. Set a
              rate below before you post this run.
            </Banner>
          )}

          {pv.slicerProblems.length > 0 && (
            <Banner tone="warning">
              <strong>Some slicing was left out of this run:</strong> {pv.slicerProblems.join(' ')} It stays unpaid and is picked up by a later run once fixed. The run can still be posted.
            </Banner>
          )}

          {pv.unconfirmedRates.length > 0 && (
            <Banner tone="warning">
              <strong>Rates not confirmed:</strong> {pv.unconfirmedRates.join('; ')}. The figures below use them, but the run
              cannot be posted until the accountant approves them under
              Payroll rates (in the menu).
            </Banner>
          )}

          {pv.missingGovernmentIds.length > 0 && (
            <Banner tone="warning">
              <strong>Missing government numbers — not deducted:</strong>{' '}
              {pv.missingGovernmentIds
                .map((m) => `${m.personName} (${agencyLabel(m.agency)})`)
                .join(', ')}
              . Nothing is deducted for an agency with no number on file, and it is not made up later. Add the number on the
              staff page.
            </Banner>
          )}

          {pv.slips.length === 0 ? (
            <EmptyState size="sm" illustration="wallet" title="Nothing is payable in this period." body="No attendance or leave in these dates produced a payslip." />
          ) : (
            <Table dense card={{ title: 'Person', keys: ['Net', 'Gross'] }}>
              <thead>
                <tr>
                  <Th>Person</Th>
                  <Th numeric>Regular days</Th>
                  <Th numeric>Slicer days</Th>
                  <Th numeric>Basic</Th>
                  <Th numeric>OT + ND + Hol</Th>
                  <Th numeric>Leave + SIL payout</Th>
                  <Th numeric>Slicer pay</Th>
                  <Th numeric>Gross</Th>
                  <Th numeric>SSS / PhilHealth / Pag-IBIG</Th>
                  <Th numeric>Tax</Th>
                  <Th numeric>Repayments</Th>
                  <Th numeric>Net</Th>
                </tr>
              </thead>
              <tbody>
                {pv.slips.map((s) => (
                  <tr key={s.employmentId}>
                    <Td>{s.personName}</Td>
                    <NumTd>{s.daysWorked}</NumTd>
                    <NumTd>{s.slicerDays > 0 ? s.slicerDays : '—'}</NumTd>
                    <NumTd className="font-mono">{peso(Number(s.basicPay))}</NumTd>
                    <NumTd className="font-mono text-muted">
                      {peso(Number(s.otPay) + Number(s.nightDiffPay) + Number(s.holidayPay))}
                    </NumTd>
                    <NumTd className="font-mono text-muted">
                      {peso(Number(s.leavePay) + Number(s.silConversionPay))}
                    </NumTd>
                    <NumTd className="font-mono text-muted">
                      {s.slicerRecords > 0 ? (
                        <>
                          {peso(Number(s.slicerPay))}
                          <div className="font-sans text-xs">
                            {s.slicerKg} kg · {s.slicerRecords} {s.slicerRecords === 1 ? 'record' : 'records'}
                            {s.slicerEarlierRecords > 0 && ` (${s.slicerEarlierRecords} from an earlier period)`}
                          </div>
                        </>
                      ) : (
                        '—'
                      )}
                    </NumTd>
                    <NumTd className="font-mono">{peso(Number(s.grossPay))}</NumTd>
                    <NumTd className="font-mono text-xs">
                      {peso(Number(s.sssEe))} / {peso(Number(s.philhealthEe))} / {peso(Number(s.pagibigEe))}
                      {/* T-636: a missing number is a warning; an UNTICKED agency is a deliberate choice, shown as a quiet note */}
                      {s.skippedAgencies.some((a) => !s.untickedAgencies.includes(a)) && (
                        <div className="font-sans text-warning-ink">
                          not deducted: no {s.skippedAgencies.filter((a) => !s.untickedAgencies.includes(a)).map(agencyLabel).join(', ')} no.
                        </div>
                      )}
                      {s.untickedAgencies.length > 0 && (
                        <div data-unticked className="font-sans text-muted">
                          Not deducted (unticked): {s.untickedAgencies.map(agencyLabel).join(', ')}
                        </div>
                      )}
                    </NumTd>
                    <NumTd className="font-mono">
                      {s.isMwe ? 'MWE' : peso(Number(s.withholding))}
                    </NumTd>
                    <NumTd className="font-mono text-warning-ink">
                      {compare(money(s.advanceRecovered), ZERO) > 0 ? `−${peso(Number(s.advanceRecovered))}` : '—'}
                    </NumTd>
                    <NumTd className="font-mono font-semibold">{peso(Number(s.netPay))}</NumTd>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}

          {/* M4: the amount boxes are INSIDE the Post form whenever Post is offered, so what the manager typed is what posts (typing 0 and pressing Post without
              "Update preview" posts 0, audited typed:true). Update preview is the same form sent as a GET (it only reads). When Post is not offered the boxes stand in their own GET form. */}
          {(() => {
            const postable = pv.slips.length > 0 && pv.unratedEmployments.length === 0;
            const boxes =
              pv.advanceBoxes.length > 0 ? (
                <div className="space-y-2 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800" data-advance-boxes>
                  <h3 className="flex items-center text-sm font-medium">Salary advances to take from this pay
                    <SignalTip kind="help" label="Salary advances">Each box starts at the lower of what the person owes and 20% of their pay. Type any amount from 0 up to what they owe. What is in the box when you press Post is what is taken and saved with this run. A payslip never goes below zero: if the pay is smaller, less is taken and the rest stays owed.</SignalTip>
                  </h3>
                  <ul className="space-y-2">
                    {pv.advanceBoxes.map((b) => (
                      <li key={b.personId} className="flex flex-wrap items-end gap-4">
                        <span className="min-w-0 flex-1 basis-40 text-sm">
                          {b.personName}
                          <span className="block text-xs text-muted">
                            owes {peso(Number(b.owedHere))} here · taking {peso(Number(b.taken))} now
                            {b.elsewhere.map((e, i) => (
                              <span key={i} className="block">
                                {e.amount === null ? 'Also owes at another store' : `Also owes ${peso(Number(e.amount))} at ${e.storeName}`}
                              </span>
                            ))}
                          </span>
                        </span>
                        <label className="flex flex-col gap-2">
                          <span className={LABEL}>Amount to take</span>
                          <input
                            name={`adv_${b.personId}`}
                            inputMode="decimal"
                            defaultValue={String(b.typed ?? b.suggested)}
                            aria-label={`Advance to take from ${b.personName}`}
                            className="w-full sm:min-w-32 sm:flex-1 rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink"
                          />
                        </label>
                      </li>
                    ))}
                  </ul>
                  <Button type="submit" variant="secondary" icon={null} formMethod="get" formAction="/payroll" formNoValidate>
                    Update preview
                  </Button>
                </div>
              ) : null;
            const previewKeys = (
              <>
                <input type="hidden" name="store" value={storeId} />
                <input type="hidden" name="start" value={periodStart} />
                <input type="hidden" name="end" value={periodEnd} />
              </>
            );
            if (!postable) {
              return boxes ? (
                <form method="get">
                  {previewKeys}
                  {boxes}
                </form>
              ) : null;
            }
            return (
              <form action={postPayRunAction} className="space-y-4 border-t border-neutral-200 pt-4 dark:border-neutral-800">
                <input type="hidden" name="storeId" value={storeId} />
                <input type="hidden" name="periodStart" value={periodStart} />
                <input type="hidden" name="periodEnd" value={periodEnd} />
                {previewKeys}
                {boxes}
                <div className="flex flex-wrap items-end gap-4">
                  <label className="flex min-w-0 flex-1 basis-48 flex-col gap-2">
                    <span className={LABEL}>Pay from</span>
                    <Select name="moneyAccountId" className="w-full">
                      {accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}{a.balance !== null ? ` — ${peso(a.balance)}` : ''}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <Input name="notes" placeholder="Notes (optional)" className="min-w-0 flex-1 basis-48" />
                  <SubmitButton variant="primary">Post {pv.slips.length} {pv.slips.length === 1 ? 'payslip' : 'payslips'}</SubmitButton>
                </div>
              </form>
            );
          })()}
        </section>
      )}

      {/* ------------------------------------------------------------------ history */}
      <section className="space-y-4">
        <h2 className="text-sm font-medium">Runs</h2>
        {runs.length === 0 ? (
          <EmptyState size="sm" illustration="wallet" title="No pay run yet at this store." body="Posting a preview creates the first run." />
        ) : (
          <Table label="Pay runs">
            <thead>
              <tr>
                <Th>Period</Th>
                <Th>Status</Th>
                <Th>Notes</Th>
              </tr>
            </thead>
            {runs.map((run) => (
              <tbody key={run.id}>
                <tr>
                  <Td className="font-medium">{periodLabel(run)}</Td>
                  <Td>
                    <Badge status={run.status} />
                  </Td>
                  <Td className="text-xs text-muted">{run.voidReason ? `Voided: ${run.voidReason}` : ''}</Td>
                </tr>
                {((run.id === latest?.id && latestSlips.length > 0) || run.status === 'posted') && (
                  <tr>
                    <Td colSpan={3} className="!border-t-0 !pt-0 space-y-2">
              {run.id === latest?.id && latestSlips.length > 0 && (
                <ul className="text-xs text-neutral-600 dark:text-neutral-400">
                  {latestSlips.map((s) => (
                    <li key={s.id}>
                      {s.personName} — regular days {s.daysWorked}{s.slicerDays > 0 ? `, slicer days ${s.slicerDays}` : ''}, net{' '}
                      <span className="font-mono">{peso(Number(s.netPay))}</span>
                      {s.slicerRecords > 0 && ` · slicer pay ${peso(Number(s.slicerPay))} (${s.slicerKg} kg, ${s.slicerRecords} ${s.slicerRecords === 1 ? 'record' : 'records'}${s.slicerEarlierRecords > 0 ? `, ${s.slicerEarlierRecords} from an earlier period` : ''})`}
                      {compare(money(s.advanceRecovered), ZERO) > 0 &&
                        (repayments[s.journalEntryId ?? ''] ?? [{ amount: s.advanceRecovered, signedOn: '' }])
                          .map((r) => ` · ${chargeRepaymentLabel(r.signedOn)} −${peso(Number(r.amount))}`)
                          .join('')}
                      {` · SSS ${peso(Number(s.sssEe))}, PhilHealth ${peso(Number(s.philhealthEe))}, Pag-IBIG ${peso(Number(s.pagibigEe))}, tax ${peso(Number(s.withholding))}`}
                      {/* T-636: a posted slip stores which agencies were skipped, not why (no number, or unticked), so this says only which */}
                      {s.skippedAgencies.length > 0 && ` · not deducted: ${s.skippedAgencies.map(agencyLabel).join(', ')}`}
                    </li>
                  ))}
                </ul>
              )}

              {run.status === 'posted' && may['payroll/actions.ts:voidPayRunAction'] && (
                <CheckedForm rules={PAYROLL_VOID_RULES} action={voidPayRunAction} className="flex flex-wrap items-end gap-2">
                  <input type="hidden" name="storeId" value={storeId} />
                  <input type="hidden" name="runId" value={run.id} />
                  <ConfirmDestructive
                    tier="admin-pin"
                    label="Void pay run"
                    shortLabel="Void"
                    showLabel
                    consequence="Voids this pay run and reverses its entries. An administrator must approve with their own PIN." reason={{ rule: PAYROLL_VOID_RULES.reason }}
                  />
                  <span className="text-xs text-neutral-500">
                    Reverses the entries and unfreezes the days, so the period is payable again.
                  </span>
                </CheckedForm>
              )}
                    </Td>
                  </tr>
                )}
              </tbody>
            ))}
          </Table>
        )}
      </section>

      {/* ------------------------------------------------------------------ rates */}
      <section className="space-y-4">
        <div className="flex items-center gap-1">
          <h2 className="text-sm font-medium">Pay rates</h2>
          <HelpTip label="Pay rates">
            A rate is never edited. A new one takes over from its start date, so a payslip already posted still
            matches the rate it used.
          </HelpTip>
        </div>
        <Table card={{ title: 'Person', keys: ['Rate in force today'] }}>
          <thead>
            <tr>
              <Th>Person</Th>
              <Th>Rate in force today</Th>
              <Th className="w-24">
                <span className="sr-only">Set a new rate</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {roster.map((r) => (
              <tr key={r.id}>
                <Td>{r.personName}</Td>
                <Td className="font-mono tabular-nums">
                  {r.rate ? `${peso(Number(r.rate.amount))} / ${r.rate.basis}` : <span className="font-sans text-muted italic">Not set</span>}
                  {r.rate && (
                    <span className="ml-2 font-sans text-xs text-muted">
                      from {formatBusinessDayLong(r.rate.effectiveFrom)}
                    </span>
                  )}
                </Td>
                <Td className="text-right">
                    {/* T-448: the per-row inline form is now a modal opened by "Set rate". */}
                    <ActionGate allowed={may['payroll/actions.ts:setPayRateAction']}>
                    <FormModal
                      trigger="Set rate"
                      triggerVariant="secondary"
                      triggerLabel={`Set a new rate for ${r.personName}`}
                      title={`Set a new rate — ${r.personName}`}
                      description="Takes effect from the date below; the current rate stays on past payslips."
                      size="sm"
                    >
                      <CheckedForm rules={PAYROLL_PAY_RATE_RULES} action={setPayRateAction}>
                        <input type="hidden" name="storeId" value={storeId} />
                        <input type="hidden" name="employmentId" value={r.id} />
                        <FormGrid layout="fields">
                          <Field label="Basis" width="short">
                            <Select name="basis" defaultValue="daily" className="w-full">
                              <option value="daily">daily</option>
                              <option value="hourly">hourly</option>
                            </Select>
                          </Field>
                          <Field label="Rate" width="short" rule={PAYROLL_PAY_RATE_RULES.amount}>
                            <Input {...nativeAttrs(PAYROLL_PAY_RATE_RULES.amount)} placeholder="0.00" className="w-full" />
                          </Field>
                          <Field label="From" width="date" rule={PAYROLL_PAY_RATE_RULES.effectiveFrom}>
                            <Input type="date" {...nativeAttrs(PAYROLL_PAY_RATE_RULES.effectiveFrom)} defaultValue={periodStart} className="w-full" />
                          </Field>
                        </FormGrid>
                        <DialogActions>
                          <SubmitButton variant="primary">
                            Save
                          </SubmitButton>
                        </DialogActions>
                      </CheckedForm>
                    </FormModal>
                    </ActionGate>
                  </Td>
                </tr>
              ))}
          </tbody>
        </Table>
      </section>
    </Page>
  );
}

/** T-599 S8: a sub-page link drawn as a quiet secondary button (44 px) in the page header. */
const SECONDARY_LINK = 'inline-flex min-h-11 items-center rounded-[12px] border border-field-border px-4 text-sm font-medium';
const LABEL = 'text-xs font-medium text-neutral-600 dark:text-neutral-400';
