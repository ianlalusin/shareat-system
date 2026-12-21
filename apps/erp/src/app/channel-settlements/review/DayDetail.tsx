// busiest-first: exempt (read-only key/value list in columns, not cards). (T-683)
/**
 * T-511 S5b, S7b - one staged day, opened from the review table (?day=<id>). A server component: it prints what `getReviewDayDetail` returned, in plain words, and
 * offers the decisions the person may make. It queries nothing; the only thing it can start is a form post. Approve (which books the day) shows only on a day that is
 * waiting, has nothing stopping it and may be approved by this person; the domain checks all of that again. When the books ask for a reason, a second form with the
 * figure and a reason box shows above it.
 * Order on the screen is the order a manager asks the questions: does the file match what staff recorded, what will the books say, what stops this day, what
 * did the platform take (and the charges of its invoice), what about the loan, then the decision.
 */
import { add, money, ZERO } from '@shareat/core/money';
import type { LoanDockOffer, LoanDockRecorded, PeriodChargeView, ReviewDayDetail } from '@shareat/domain';
import { LOAN_DOCK_STATEMENT_RULES, SETTLEMENT_ADMIN_BYPASS_RULES, SETTLEMENT_DAY_REJECT_RULES, SETTLEMENT_DIFFERENCE_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { ACTION_LINK } from '@/components/action-link';
import { CheckedForm } from '@/components/forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Badge, Banner, DialogActions, Field, FormGrid, FormModal, Input, NumTd, Select, Table, Td, Textarea, Th, EmptyNote } from '@/components/ui';
import { peso } from '@/lib/format';
import type { LoanOption } from '../lib';
import { approveDayAction, bookChargeAction, overrideLoanAllocationAction, recordLoanDockAction, rejectDayAction, reopenDayAction, reverseLoanDockAction } from './actions';
import { RejectReasonHint } from './RejectReasonHint';
import { bookedAsWord, chargeStateWord, differenceWords, earlierChargeWord, isNonZero, printedItemWords, loanLineDetails, loanWord, noteText, ordersHint, otherKindWord, platformWord, shortDate, stateWord, type ReviewFilterValues } from './words';

/** T-705: the offers (one per short loan) and the statements in force for the day, already limited to what the viewer may do. */
export interface LoanDockPanel {
  offers: readonly LoanDockOffer[];
  recorded: readonly LoanDockRecorded[];
}

export interface DayDetailAccess {
  canReject: boolean;
  canReopen: boolean;
  canOverrideLoans: boolean;
  /** T-698: holds `override_period_lock`. Shows the button only; the domain checks it again. */
  canAdminBypass?: boolean;
}

/** The page's filters, posted back by every review form so a refused action returns to the same list (hidden boxes: a closed set of words, never typed text). */
export function FilterFields({ filters }: { readonly filters: ReviewFilterValues }) {
  const { store, platform, period, needs } = filters;
  return (
    <>
      {store ? <input type="hidden" name="store" value={store} /> : null}
      {platform ? <input type="hidden" name="platform" value={platform} /> : null}
      {period ? <input type="hidden" name="period" value={period} /> : null}
      {needs ? <input type="hidden" name="needs" value="1" /> : null}
    </>
  );
}

function Figure({ label, value, note, large = false }: { readonly label: string; readonly value: string; readonly note?: string; readonly large?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold tabular-nums">{value}</dd>
      {note ? <dd className="text-sm">{note}</dd> : null}
      {large ? (
        <dd className="mt-1">
          <Badge tone="warning" label="Large difference" />
        </dd>
      ) : null}
    </div>
  );
}

/**
 * Label and amount pairs (what Grab took, the orders of a day): a plain list, not a table. In a phone card a two-column table put a meaningless initial in a
 * circle beside every row and cut the label short; here the label wraps and the amount stays on the right.
 */
function AmountList({ rows, columns = false }: { readonly rows: readonly { readonly label: string; readonly amount: string }[]; readonly columns?: boolean }) {
  return (
    <dl className={`overflow-hidden rounded-[20px] border border-surface-border ${columns ? 'sm:grid sm:grid-cols-2 sm:gap-x-4 lg:grid-cols-3' : ''}`}>
      {rows.map((r, i) => (
        <div key={`${r.label}-${i}`} className="flex items-baseline justify-between gap-4 border-b border-surface-border px-4 py-2 last:border-b-0">
          <dt className="min-w-0">{r.label}</dt>
          {/* a figure stays whole ("-" never alone on a line); only a sentence in the amount place may wrap */}
          <dd className={`text-right tabular-nums ${r.amount.length <= 16 ? 'shrink-0 whitespace-nowrap' : 'min-w-0'}`}>{r.amount}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One line of the file per item: the name and amount on top, what else is worth knowing below, with the words wrapping instead of being cut. */
function LineItems({ items }: { readonly items: readonly { readonly title: string; readonly amount: string; readonly details: readonly string[] }[] }) {
  return (
    <ul className="space-y-2">
      {items.map((it, i) => (
        <li key={`${it.title}-${it.amount}-${i}`} className="rounded-[20px] border border-surface-border px-4 py-2">
          <div className="flex items-baseline justify-between gap-4">
            <span className="min-w-0 font-medium">{it.title}</span>
            <span className="shrink-0 whitespace-nowrap font-semibold tabular-nums">{it.amount}</span>
          </div>
          {it.details.map((d) => (
            <p key={d} className="text-sm">
              {d}
            </p>
          ))}
        </li>
      ))}
    </ul>
  );
}

/**
 * The staged charges that belong to no sales day, as a list (not a table: a charge has a sentence of its own). A charge that can be booked by this person gets its own
 * "Book this charge" form; `lineId` (the open day, when there is one) brings the person back to it.
 */
export function ChargeList({ charges, filters, lineId }: { readonly charges: readonly PeriodChargeView[]; readonly filters: ReviewFilterValues; readonly lineId?: string }) {
  // Batch §1a/§1f: one table, a row per charge with its own Book button. Booked charges fold away so the ones still to do stay in view.
  const todo = charges.filter((c) => c.state !== 'booked');
  const booked = charges.filter((c) => c.state === 'booked');
  return (
    <div className="space-y-2">
      {todo.length > 0 ? <ChargeTable charges={todo} filters={filters} lineId={lineId} label="Charges to book" /> : <EmptyNote>Every charge here is booked.</EmptyNote>}
      {booked.length > 0 ? (
        <details className="rounded-[20px] border border-surface-border">
          <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-medium">Booked charges ({booked.length})</summary>
          <ChargeTable charges={booked} filters={filters} lineId={lineId} label="Booked charges" />
        </details>
      ) : null}
    </div>
  );
}

function ChargeTable({ charges, filters, lineId, label }: { readonly charges: readonly PeriodChargeView[]; readonly filters: ReviewFilterValues; readonly lineId: string | undefined; readonly label: string }) {
  return (
    <Table label={label} dense card={{ title: 'Charge', keys: ['Total', 'State'] }}>
      <thead>
        <tr>
          <Th>Charge</Th>
          <Th numeric>Net</Th>
          <Th numeric>VAT</Th>
          <Th numeric>Total</Th>
          <Th>State</Th>
          <Th>Why</Th>
          <Th aria-label="Actions" />
        </tr>
      </thead>
      <tbody>
        {charges.map((c) => {
          const st = chargeStateWord(c.state);
          const sub = [c.invoiceNumber ? `invoice ${c.invoiceNumber}` : '', c.chargeDate ? shortDate(c.chargeDate) : ''].filter(Boolean).join(' · ');
          return (
            <tr key={c.otherLineId}>
              <Td>
                <span className="font-medium">{noteText(c.description) || 'Charge'}</span>
                {sub ? <span className="block text-xs text-muted">{sub}</span> : null}
              </Td>
              <NumTd className="whitespace-nowrap">{peso(c.net)}</NumTd>
              <NumTd className="whitespace-nowrap">{c.vat === null ? 'None' : peso(c.vat)}</NumTd>
              <NumTd className="whitespace-nowrap font-semibold">{c.total === null ? 'Not known' : peso(c.total)}</NumTd>
              <Td>
                <Badge tone={st.tone} label={st.label} className="whitespace-nowrap" />
              </Td>
              <Td className="text-sm">
                {[c.why, c.dateNote].filter(Boolean).join(' ')}
              </Td>
              <Td>
                {c.canBook ? (
                  <form action={bookChargeAction}>
                    <input type="hidden" name="otherLineId" value={c.otherLineId} />
                    {lineId ? <input type="hidden" name="lineId" value={lineId} /> : null}
                    <FilterFields filters={filters} />
                    <SubmitButton icon={null} title="Book charge (this charge)" aria-label="Book charge (this charge)" variant="secondary" pendingLabel="Booking…">
                      Book charge
                    </SubmitButton>
                  </form>
                ) : null}
              </Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

export function DayDetail({
  detail,
  access,
  dock = { offers: [], recorded: [] },
  loans,
  backHref,
  filters,
  ack,
}: {
  readonly detail: ReviewDayDetail;
  readonly access: DayDetailAccess;
  /** T-705 */
  readonly dock?: LoanDockPanel;
  readonly loans: readonly LoanOption[];
  readonly backHref: string;
  readonly filters: ReviewFilterValues;
  /** the reason question for THIS day, from the address (only a well-shaped one reaches here) */
  readonly ack: { readonly sign: 'short' | 'over'; readonly difference: string } | null;
}) {
  const state = stateWord(detail.reviewState);
  const differs = isNonZero(detail.difference);
  const deductions = detail.loan.lines.filter((l) => l.kind === 'deduction');
  const deductionTotal = add(ZERO, ...deductions.map((l) => money(l.amount)));
  const grab = detail.platform === 'grab';

  return (
    <section className="space-y-4 rounded-[20px] border border-surface-border p-4 md:p-4" aria-label="Day detail">
      <span className="inline-flex flex-wrap items-center gap-2">
        <Badge tone={state.tone} label={state.label} />
        {detail.changedSinceBooked ? <Badge tone="warning" label="Changed since it was booked" /> : null}
      </span>
      {detail.reviewState === 'rejected' && detail.decisionReason ? <p className="text-sm">Rejected because: {detail.decisionReason}</p> : null}

      <div className="space-y-2">
        <h3 className="font-medium">Does the file match what staff recorded?</h3>
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Figure label="Figure in the file" value={peso(detail.fileFigure)} />
          <Figure label="Staff recorded" value={detail.staffFigure === null ? 'Not recorded yet' : peso(detail.staffFigure)} />
          <Figure label="Difference" value={detail.difference === null ? 'Not known yet' : peso(detail.difference)} note={detail.difference === null ? undefined : differenceWords(detail.difference)} large={detail.differenceLarge} />
        </dl>
        {differs ? (
          detail.orders.length > 0 ? (
            <div className="space-y-1">
              <p className="text-sm">{ordersHint(detail.platform, detail.difference)}</p>
              <AmountList columns rows={detail.orders.map((o) => ({ label: o.time ?? 'Date only', amount: peso(o.amount) }))} />
            </div>
          ) : (
            <p className="text-sm">The orders could not be read again from the stored file.</p>
          )
        ) : null}
      </div>

      {/* both are about booking the day, so only a day still waiting for a decision shows them */}
      {detail.reviewState === 'pending' && detail.salesCorrection ? <Banner tone="info">{detail.salesCorrection.sentence}</Banner> : null}
      {detail.reviewState === 'pending' && detail.postNote ? <p className="text-sm">{detail.postNote}</p> : null}

      {detail.reviewState === 'pending' ? (
        <div className="space-y-1">
          <h3 className="font-medium">What stops this day from being booked</h3>
          {detail.blockers.length === 0 ? (
            <EmptyNote>Nothing. This day is ready.</EmptyNote>
          ) : (
            <ul className="list-disc space-y-1 pl-4 text-sm">
              {detail.blockers.map((b) => (
                <li key={b.sentence}>{b.sentence}</li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <div className="space-y-1">
        <h3 className="font-medium">What {platformWord(detail.platform)} took</h3>
        <AmountList
          rows={[
            { label: 'Commission', amount: peso(detail.charges.commission) },
            { label: 'Advertising', amount: peso(detail.charges.marketing) },
            { label: 'Platform fee and taxes', amount: peso(detail.charges.platformFee) },
            ...(detail.vatOnFees !== null
              ? [{ label: "VAT on this invoice's fees, all days together (already inside the platform fee and taxes of its days)", amount: peso(detail.vatOnFees) }]
              : detail.vatOnFeesUnreadable
                ? [{ label: 'VAT on fees', amount: 'Not shown: the stored invoice could not be read again.' }]
                : []),
            { label: 'Discount given by the store (information only)', amount: peso(detail.charges.vendorDiscount) },
            { label: 'Order value before discounts (information only)', amount: peso(detail.charges.grossInfo) },
          ]}
        />
        {detail.feeMonthNote ? <p className="text-sm">{detail.feeMonthNote}</p> : null}
      </div>

      {detail.invoiceCharges.length > 0 ? (
        <div className="space-y-2">
          <h3 className="font-medium">Charges on this invoice</h3>
          <p className="text-sm">These charges belong to the whole statement, not to one day. Book each one before the last day of the invoice is approved.</p>
          <ChargeList charges={detail.invoiceCharges} filters={filters} lineId={detail.lineId} />
        </div>
      ) : null}
      {detail.carrierNote ? <p className="text-sm">{detail.carrierNote}</p> : null}
      {detail.earlierCharges.length > 0 || detail.priorItems.length > 0 ? (
        <div className="space-y-2">
          <h3 className="font-medium">From earlier invoices</h3>
          <p className="text-sm">The statement lists earlier items as settled in this payout: {detail.priorItems.map((p) => `document ${p.document} (${printedItemWords(p.amount, peso(p.amount.replace(/^-/, '')))})`).join(', ')}. Each is matched to the charge booked when its own invoice was uploaded.</p>
          <ul className="space-y-2">
            {detail.earlierCharges.map((e, i) => {
              const st = earlierChargeWord(e.netted, detail.blockers.length > 0);
              return (
                <li key={i} className="space-y-1 rounded-[20px] border border-surface-border px-4 py-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <span className="min-w-0 font-medium">
                      {e.invoiceNumber ? `Invoice ${e.invoiceNumber}` : 'An earlier invoice'}, document {e.document}
                      {e.chargeDate ? `, ${shortDate(e.chargeDate)}` : ''}
                    </span>
                    <span className="shrink-0 whitespace-nowrap font-semibold tabular-nums">{peso(e.total)}</span>
                  </div>
                  <p>
                    <Badge tone={st.tone} label={st.label} />
                  </p>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {grab && detail.loan.check ? (
        <div className="space-y-2">
          <h3 className="font-medium">Grab loan check</h3>
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone={loanWord(detail.loan.check.status).tone} label={loanWord(detail.loan.check.status).label} />
            <span>{detail.loan.check.sentence}</span>
          </p>
          {detail.loan.lines.length > 0 ? (
            <LineItems
              items={detail.loan.lines.map((l) => ({
                title: l.kind === 'deduction' ? 'Loan payment taken from the payout' : 'Loan paid out to the store',
                amount: peso(l.amount),
                details: loanLineDetails(l),
              }))}
            />
          ) : (
            <EmptyNote>This day has no loan lines.</EmptyNote>
          )}
          {access.canOverrideLoans && detail.reviewState === 'pending' && deductions.length > 0 ? (
            <FormModal trigger={<span>Change</span>} triggerLabel="Change the loan allocation" triggerVariant="secondary" title="Change the loan allocation"
              description={`Choose which loan each part of the loan payment belongs to. The amounts must add up to ${peso(deductionTotal)}. Leave a pair empty to skip it.`}
            >
              <form action={overrideLoanAllocationAction} className="space-y-4">
                <input type="hidden" name="lineId" value={detail.lineId} />
                <FilterFields filters={filters} />
                {[...deductions.map(() => ''), ''].map((_, i) => (
                  <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <Field label="Loan">
                      <Select name="loanId" defaultValue="" className="w-full">
                        <option value="">Choose a loan</option>
                        {loans.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Amount">
                      <Input name="amount" inputMode="decimal" className="w-full" />
                    </Field>
                  </div>
                ))}
                <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
              </form>
            </FormModal>
          ) : null}
          {/* T-705: what the other stores' payouts took of the loan that this day's files do not show, recorded by an administrator; one Reverse per record */}
          {dock.recorded.length > 0 ? (
            <ul className="space-y-2">
              {dock.recorded.map((x) => (
                <li key={x.id} className="space-y-2 rounded-[20px] border border-surface-border px-4 py-2">
                  <div className="space-y-2">
                    <span className="min-w-0 font-medium">
                      {peso(x.amount)} taken from {x.payingStoreName}&apos;s payout{x.recordedByName ? `, recorded by ${x.recordedByName}` : ''}
                    </span>
                    <FormModal trigger="Reverse" triggerVariant="secondary" triggerIcon={null} title="Reverse this record" description={`The ${peso(x.amount)} taken from ${x.payingStoreName}'s payout stops counting toward the loan, and the books move back.`} size="md">
                      <CheckedForm rules={LOAN_DOCK_STATEMENT_RULES} action={reverseLoanDockAction} className="space-y-4 text-sm [&>p[role=status]]:hidden">
                        <input type="hidden" name="lineId" value={detail.lineId} />
                        <input type="hidden" name="statementId" value={x.id} />
                        <FilterFields filters={filters} />
                        <FormGrid>
                          <Field label="Why are you reversing it?" size="L" rule={LOAN_DOCK_STATEMENT_RULES.reason}>
                            <Textarea {...nativeAttrs(LOAN_DOCK_STATEMENT_RULES.reason)} />
                          </Field>
                        </FormGrid>
                        <DialogActions>
                          <SubmitButton pendingLabel="Reversing…" icon={null}>
                            Reverse
                          </SubmitButton>
                        </DialogActions>
                      </CheckedForm>
                    </FormModal>
                  </div>
                  <p className="text-sm text-muted">{x.reason}</p>
                </li>
              ))}
            </ul>
          ) : null}
          {detail.reviewState === 'pending'
            ? dock.offers
                .map((o) => ({ ...o, stores: o.stores.filter(st => st.storeId !== detail.storeId) })) // T-771 S5: the day's own store is the working store; only OTHER stores can pay
                .filter((o) => o.stores.length > 0)
                .map((o) => (
                  <FormModal
                    key={o.loanId}
                    trigger="Other store"
                    triggerLabel="Other store pays the rest"
                    triggerVariant="secondary"
                    triggerIcon={null}
                    title="Rest paid by another store"
                    description={`Record ${peso(o.amount)} of today's loan payment as taken from ${o.stores.length === 1 ? `${o.stores[0]!.storeName}'s` : "another store's"} payout? The amount is what the loan expects less what the files take. It is not typed.`}
                    size="md"
                  >
                    <CheckedForm rules={LOAN_DOCK_STATEMENT_RULES} action={recordLoanDockAction} className="space-y-4 text-sm [&>p[role=status]]:hidden">
                      <input type="hidden" name="lineId" value={detail.lineId} />
                      <input type="hidden" name="loanId" value={o.loanId} />
                      <input type="hidden" name="date" value={detail.salesDate} />
                      <input type="hidden" name="confirmedAmount" value={o.amount} />
                      <FilterFields filters={filters} />
                      <FormGrid>
                        <Field label="Which store's payout took it?" size="L">
                          <Select name="payingStoreId" defaultValue="">
                            <option value="">Choose a store</option>
                            {o.stores.map((st) => (
                              <option key={st.storeId} value={st.storeId}>
                                {st.storeName}
                              </option>
                            ))}
                          </Select>
                        </Field>
                        <Field label="Why is this being recorded?" size="L" rule={LOAN_DOCK_STATEMENT_RULES.reason}>
                          <Textarea {...nativeAttrs(LOAN_DOCK_STATEMENT_RULES.reason)} />
                        </Field>
                      </FormGrid>
                      <p className="text-xs text-muted">It is saved with your name. Only stores with no file for this day are listed.</p>
                      <DialogActions>
                        <SubmitButton pendingLabel="Recording…" icon={null}>
                          Record
                        </SubmitButton>
                      </DialogActions>
                    </CheckedForm>
                  </FormModal>
                ))
            : null}
        </div>
      ) : null}

      {detail.otherLines.length > 0 ? (
        <div className="space-y-1">
          <h3 className="font-medium">Other lines in the file</h3>
          <LineItems
            items={detail.otherLines.map((o) => ({
              title: otherKindWord(o.kind),
              amount: peso(o.amount),
              details: [`Booked as: ${bookedAsWord(o.bookedAs)}`, o.lineDate ? `Date: ${shortDate(o.lineDate)}` : 'No date', ...(noteText(o.description) ? [`Note: ${noteText(o.description)}`] : [])],
            }))}
          />
        </div>
      ) : null}

      {detail.reviewState === 'pending' ? (
        <div className="space-y-2">
          <h3 className="font-medium">Approve this day</h3>
          {detail.blockers.length > 0 ? (
            <>
              <p className="text-sm text-muted">Fix the items above first.</p>
              {/* T-698: only a day held by nothing but the earlier days gets the bypass, and only for an administrator; the domain checks all of it again */}
              {access.canAdminBypass && detail.canApprove && detail.blockers.every((b) => b.code === 'earlier_day_open') ? (
                <FormModal
                  trigger="Admin bypass"
                  triggerVariant="secondary"
                  triggerIcon={null}
                  title="Admin bypass"
                  description="Book this day now, before the earlier days of this channel are decided. The books allow it only when this day balances to exactly ₱0.00 on its own."
                  size="md"
                >
                  <CheckedForm rules={SETTLEMENT_ADMIN_BYPASS_RULES} action={approveDayAction} className="space-y-4 text-sm [&>p[role=status]]:hidden">
                    <input type="hidden" name="lineId" value={detail.lineId} />
                    <input type="hidden" name="adminBypass" value="1" />
                    <FilterFields filters={filters} />
                    <div className="space-y-2">
                      <h4 className="font-medium">Earlier days still waiting</h4>
                      <ul className="list-disc space-y-2 pl-4">
                        {(detail.earlierOpenDays ?? []).map((d) => (
                          <li key={`${d.date}-${d.state}`}>
                            {shortDate(d.date)}: {d.state === 'pending' ? 'a file is waiting for a decision' : 'staff recorded sales but no file is uploaded'}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <p>
                      Difference between the file and what staff recorded: <strong>{detail.difference === null ? 'not known yet' : peso(detail.difference)}</strong>. When you book, the day&apos;s sales are
                      first made to match the file. The books then check that the payout leaves a difference of exactly ₱0.00. If it does not, nothing is booked.
                    </p>
                    <FormGrid>
                      <Field label="Why are you booking this day first?" size="L" rule={SETTLEMENT_ADMIN_BYPASS_RULES.reason}>
                        <Textarea {...nativeAttrs(SETTLEMENT_ADMIN_BYPASS_RULES.reason)} className="w-full" />
                      </Field>
                    </FormGrid>
                    <p className="text-xs text-muted">The reason is saved with the day and shown to the owner.</p>
                    <DialogActions>
                      <SubmitButton title="Book day (this day now)" aria-label="Book day (this day now)" pendingLabel="Booking…" icon={null}>
                        Book day
                      </SubmitButton>
                    </DialogActions>
                  </CheckedForm>
                </FormModal>
              ) : null}
            </>
          ) : !detail.canApprove ? (
            <p className="text-sm">{detail.approveWhy ?? 'You do not have permission to approve settlement days for this store.'}</p>
          ) : (
            <>
              {ack ? (
                <CheckedForm
                  rules={SETTLEMENT_DIFFERENCE_RULES}
                  action={approveDayAction}
                  className="space-y-2 rounded-[20px] border border-warning bg-warning-soft p-4 text-warning-ink [&>p[role=status]]:hidden"
                >
                  <p className="text-sm">
                    {ack.sign === 'short' ? (
                      <>
                        <strong>The payout is {peso(ack.difference)} short of the day.</strong> That is more than the allowed difference. Accept it only if the platform statement is right and
                        the day was over-reported. It is booked as a loss.
                      </>
                    ) : (
                      <>
                        <strong>The payout is {peso(ack.difference)} more than the day.</strong> That is more than the allowed difference. Accept it only if the payout is right and the day
                        was under-reported. It is booked as a gain.
                      </>
                    )}
                  </p>
                  <input type="hidden" name="lineId" value={detail.lineId} />
                  <input type="hidden" name="confirmedDifference" value={ack.difference} />
                  <FilterFields filters={filters} />
                  <Field label="Why do you accept this difference?" rule={SETTLEMENT_DIFFERENCE_RULES.reason}>
                    <Textarea {...nativeAttrs(SETTLEMENT_DIFFERENCE_RULES.reason)} className="w-full" />
                  </Field>
                  <SubmitButton title="Approve and book" aria-label="Approve and book" pendingLabel="Booking…" icon={null}>
                    Approve
                  </SubmitButton>
                </CheckedForm>
              ) : (
                <form action={approveDayAction} className="space-y-1">
                  <input type="hidden" name="lineId" value={detail.lineId} />
                  <FilterFields filters={filters} />
                  <SubmitButton title="Approve and book" aria-label="Approve and book" pendingLabel="Booking…" icon={null}>
                    Approve
                  </SubmitButton>
                  <p className="text-sm">Approving puts this day&apos;s payout on the books. If it is wrong, an administrator can cancel it on the Overview tab.</p>
                </form>
              )}
            </>
          )}
        </div>
      ) : null}

      {detail.reviewState === 'booked' && detail.bookedOn ? (
        <p className="text-sm">
          This day&apos;s payout was booked on {shortDate(detail.bookedOn)}. {detail.undoNote}
        </p>
      ) : null}

      {detail.adminBypass ? (
        <p className="text-xs text-warning-ink">
          Booked before earlier days: {detail.adminBypass.reason} — {detail.adminBypass.byName}
          {detail.adminBypass.on ? `, ${shortDate(detail.adminBypass.on)}` : ''}
        </p>
      ) : null}

      {access.canReject && detail.reviewState === 'pending' ? (
        <CheckedForm rules={SETTLEMENT_DAY_REJECT_RULES} action={rejectDayAction} className="space-y-2 [&>p[role=status]]:hidden">
          <h3 className="font-medium">Reject this day</h3>
          <input type="hidden" name="lineId" value={detail.lineId} />
          <FilterFields filters={filters} />
          <Field label="Why is it being rejected?" rule={SETTLEMENT_DAY_REJECT_RULES.reason}>
            <Textarea {...nativeAttrs(SETTLEMENT_DAY_REJECT_RULES.reason)} className="w-full" />
          </Field>
          <SubmitButton variant="secondary" pendingLabel="Rejecting…">
            Reject
          </SubmitButton>
          <RejectReasonHint />
          <p className="text-sm">Rejecting books nothing. An administrator can reopen the day.</p>
        </CheckedForm>
      ) : null}

      {access.canReopen && detail.reviewState === 'rejected' ? (
        <form action={reopenDayAction} className="space-y-1">
          <input type="hidden" name="lineId" value={detail.lineId} />
          <FilterFields filters={filters} />
          <SubmitButton variant="secondary" pendingLabel="Reopening…">
            Reopen day
          </SubmitButton>
          <p className="text-sm">The day goes back to waiting for a decision.</p>
        </form>
      ) : null}
    </section>
  );
}
