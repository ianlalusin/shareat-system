import Link from 'next/link';
import { notFound } from 'next/navigation';
import { compare, fromCentavos, money, subtract, ZERO } from '@shareat/core/money';
import { leftToPay, loanSchedule } from '@shareat/domain';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { requirePageAccess } from '../../../lib/page-access';
import { recordInScope } from '@/lib/store-scope';
import { disburseLoanAction, recordPaymentAction, reverseEntryAction, updateLoanRepaymentAmountAction } from '../actions';
import { METHOD_LABEL, getDetail, moneyAccounts, peso, repaymentAmountFor, today } from '../lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { DetailLayout } from '@/components/shell/DetailLayout';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';
import { withFlash } from '@/lib/flash';
import { ConfirmDestructive, FlashBanner, FormModal, Input, Select, statusLabel, DialogActions } from '@/components/ui';
import { CheckedForm, FieldCheck } from '@/components/forms';
import { LOAN_DRAW_RULES, LOAN_PAYMENT_RULES, LOAN_REPAYMENT_RULES, LOAN_REVERSE_RULES, nativeAttrs, type FieldRule } from '@shareat/domain/field-rules';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Loan — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
}

export default async function LoanPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/loans/${id}`);
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads."
  if (refusal) return refusal;

  const loan = await getDetail(actor.orgId, id);
  if (!loan || !(await recordInScope(actor, '/loans', loan.storeId))) notFound();
  // T-488: minted per render and submitted back, so a double click is a replay of ONE posting and a second genuine
  // transaction on the same day carries its own id (the entry is keyed on it, never on the figures).
  const requestId = crypto.randomUUID();

  const [accounts, repayment, may] = await Promise.all([
    moneyAccounts(actor.orgId, loan.storeId),
    // T-511 S2b: the loaders above hand over NO repayment amount; only someone who may edit it is given it (and the form).
    repaymentAmountFor(actor, loan),
    actionsAllowed(actor, ['loans/actions.ts:recordPaymentAction', 'loans/actions.ts:disburseLoanAction', 'loans/actions.ts:reverseEntryAction'], loan.storeId),
  ]);
  // T-371 R4/C4: re-minted database values, ordered in exact centavos — no float tolerance needed.
  const undrawn = subtract(money(loan.principalAmount), money(loan.position.disbursed));
  const owes = compare(money(loan.position.outstanding), ZERO) > 0;
  // T-608: a scheduled loan's "left to pay" (principal + interest). It is worked from the repayment amount, so it is shown only to someone who may see that figure.
  const schedule = repayment.amount === null ? null : loanSchedule({ principalAmount: loan.principalAmount, repaymentAmount: repayment.amount, termPeriods: loan.termPeriods });
  const leftToPayNow = schedule ? fromCentavos(leftToPay(schedule, loan.position)) : null;

  return (
    <Page view="detail" density="table">
      <div>
        <Link data-screen-return href="/loans" className={NAV_LINK}>
          Loans
        </Link>
        <h1 className="mt-2 text-2xl font-semibold">{loan.name}</h1>
        <PageDescription>
          {loan.lenderName} · {statusLabel(loan.status)} · {Number(loan.interestRate)}% per{' '}
          {loan.ratePeriod} · {METHOD_LABEL[loan.interestMethod]}
        </PageDescription>
      </div>

      <FlashBanner flash={sp} />

      <DetailLayout
        summary={
          /* ── The figures ────────────────────────────────────────────────────────────── */
          <section className="space-y-4">
            {/* ⚠️ `min-[1440px]:grid-cols-1`: `sm` is a VIEWPORT query, so without it these four
                tiles stay four-across inside a 320px rail — 74px each, nothing overflowing, every
                DOM assertion green. T-240 §3.5. */}
            <div className="grid gap-4 sm:grid-cols-4 min-[1440px]:grid-cols-1">
              <Figure label="Agreed" value={peso(loan.principalAmount)} />
              <Figure label="Drawn" value={peso(loan.position.disbursed)} />
              <Figure label="Principal repaid" value={peso(loan.position.principalPaid)} />
              <Figure label="Outstanding" value={peso(loan.position.outstanding)} emphasis />
            </div>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Interest paid so far: <strong>{peso(loan.position.interestPaid)}</strong>.
              {leftToPayNow !== null && (
                <> Left to pay, principal and interest together: <strong>{peso(leftToPayNow)}</strong>.</>
              )}
            </p>
          </section>
        }
      >
      {/* busiest-first: Record a payment, then Payments; Draw the money and Expected repayment are one-off setup (T-683). */}
      {/* ── Pay it ───────────────────────────────────────────────────────────────────── */}
      <ActionGate allowed={owes && accounts.length > 0 && may['loans/actions.ts:recordPaymentAction']}>
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <div>
            <h2 className="font-medium">Record a payment</h2>
            {/*
              ⭐ THE SPLIT IS NOT AN INPUT, AND THAT IS THE POINT.

              v1 asks the person to type how much of the payment is interest and how much is
              principal — the number deciding how fast the debt retires, hand-entered. Here you say
              what was paid, and the split follows from the loan's own terms.
            */}
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              Enter what was paid. Interest is taken first, then the rest reduces what is owed. You do
              not split it yourself.
            </p>
          </div>

          <div className="rounded border border-neutral-200 p-4 text-sm dark:border-neutral-800">
            <span className="text-neutral-600 dark:text-neutral-400">
              Interest owed since {formatBusinessDayLong(loan.runStart)}
            </span>{' '}
            <span className="font-mono font-medium tabular-nums">{peso(loan.accruedNow)}</span>
            {compare(money(loan.interestPaidInRun), ZERO) > 0 && (
              <span className="text-neutral-600 dark:text-neutral-400"> ({peso(loan.interestPaidInRun)} of it already paid)</span>
            )}
            <div className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              Unpaid interest carries to the next payment; it never earns interest itself.
            </div>
            <div className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              A payment of {peso(loan.instalment)} is one scheduled instalment. Paying less is
              fine; it just reduces what is owed by less.
            </div>
          </div>

          <FormModal trigger="Record payment" title="Record a payment on this loan" size="md">
            <CheckedForm rules={LOAN_PAYMENT_RULES} action={recordPaymentAction} className="grid gap-4 sm:grid-cols-3">
              <input type="hidden" name="loanId" value={loan.id} />
              <input type="hidden" name="requestId" value={requestId} />
              <Field label="Amount paid" rule={LOAN_PAYMENT_RULES.amount}>
                <input
                  {...nativeAttrs(LOAN_PAYMENT_RULES.amount)}
                  name="amount"
                  inputMode="decimal"
                  placeholder={loan.instalment}
                  className={INPUT}
                />
              </Field>
              <Field label="From" rule={LOAN_PAYMENT_RULES.fromMoneyAccountId}>
                <Select {...nativeAttrs(LOAN_PAYMENT_RULES.fromMoneyAccountId)} defaultValue={accounts[0]?.id} className="w-full">
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} — {peso(a.balance)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="On" rule={LOAN_PAYMENT_RULES.on}>
                <Input type="date" {...nativeAttrs(LOAN_PAYMENT_RULES.on)} defaultValue={today()} className="w-full" />
              </Field>
              <DialogActions className="sm:col-span-3">
                <SubmitButton variant="primary">
                  Record payment
                </SubmitButton>
              </DialogActions>
            </CheckedForm>
          </FormModal>
        </section>
      </ActionGate>

      {/* ── History ──────────────────────────────────────────────────────────────────── */}
      {loan.payments.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-medium">Payments</h2>
          <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
            <table className="w-full min-w-[640px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                  <th className="px-4 py-2 font-medium">Date</th>
                  <th className="px-4 py-2 text-right font-medium">Interest</th>
                  <th className="px-4 py-2 text-right font-medium">Principal</th>
                  <th className="px-4 py-2 text-right font-medium">Total</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {loan.payments.map((p) => (
                  <tr
                    key={p.entryId}
                    className="border-b border-neutral-100 last:border-0 dark:border-neutral-900"
                  >
                    <td className="px-4 py-2 whitespace-nowrap">{formatBusinessDayLong(p.paidOn)}</td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">
                      {peso(p.interest)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">
                      {peso(p.principal)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">{peso(p.total)}</td>
                    <td className="px-4 py-2 text-right">
                      <ActionGate allowed={may['loans/actions.ts:reverseEntryAction']}>
<CheckedForm rules={LOAN_REVERSE_RULES} action={reverseEntryAction} className="flex justify-end gap-1">
                        <input type="hidden" name="loanId" value={loan.id} />
                        <input type="hidden" name="entryId" value={p.entryId} />
                        <ConfirmDestructive
                          tier="admin-pin"
                          label="Reverse loan entry"
                          reason={{ rule: LOAN_REVERSE_RULES.reason }}
                          shortLabel="Reverse"
                          showLabel
                          consequence="Reverses this entry; the debt goes back to what it was. An administrator must approve with their own PIN."
                        />
                      </CheckedForm>
</ActionGate>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* ⚠️ A reversed payment disappears from this list rather than sitting beside its own
              undo — netting is right for a figure and wrong for a history. */}
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Reversing cancels a payment and the debt goes back to what it was. A reversed payment
            leaves this list, but both entries stay in the books.
          </p>
        </section>
      )}

      {/* ── Draw it ──────────────────────────────────────────────────────────────────── */}
      <ActionGate allowed={compare(undrawn, ZERO) > 0 && accounts.length > 0 && may['loans/actions.ts:disburseLoanAction']}>
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <div>
            <h2 className="font-medium">Draw the money</h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              {peso(undrawn)} of this agreement is still waiting to be drawn. Anything more is a
              separate loan.
            </p>
          </div>
          <FormModal trigger="Draw money" title="Draw the money from this loan" size="md">
            <CheckedForm rules={LOAN_DRAW_RULES} action={disburseLoanAction} className="grid gap-4 sm:grid-cols-3">
              <input type="hidden" name="loanId" value={loan.id} />
              <input type="hidden" name="requestId" value={requestId} />
              <Field label="Amount" rule={LOAN_DRAW_RULES.amount}>
                <input
                  {...nativeAttrs(LOAN_DRAW_RULES.amount)}
                  name="amount"
                  inputMode="decimal"
                  defaultValue={undrawn}
                  className={INPUT}
                />
              </Field>
              <Field label="Into" rule={LOAN_DRAW_RULES.intoMoneyAccountId}>
                <Select {...nativeAttrs(LOAN_DRAW_RULES.intoMoneyAccountId)} defaultValue={accounts[0]?.id} className="w-full">
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="On" rule={LOAN_DRAW_RULES.on}>
                <Input type="date" {...nativeAttrs(LOAN_DRAW_RULES.on)} defaultValue={today()} className="w-full" />
              </Field>
              <DialogActions className="sm:col-span-3">
                <SubmitButton variant="primary">
                  Record draw
                </SubmitButton>
              </DialogActions>
            </CheckedForm>
          </FormModal>
        </section>
      </ActionGate>

      {/* ── Expected daily repayment (admin only) ─────────────────────────────────────── */}
      {repayment.canEdit && (
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <div>
            <h2 className="font-medium">Expected repayment per day</h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              {repayment.amount === null ? (
                <>Not recorded yet.</>
              ) : (
                <>
                  Recorded: <span className="font-mono font-medium tabular-nums">{peso(repayment.amount)}</span>.
                </>
              )}{' '}
              Used to check what a delivery platform takes off its payouts against this loan. Empty clears it.
            </p>
          </div>
          <CheckedForm rules={LOAN_REPAYMENT_RULES} action={updateLoanRepaymentAmountAction} className="flex flex-wrap items-end gap-4">
            <input type="hidden" name="loanId" value={loan.id} />
            <Field label="Amount per day" rule={LOAN_REPAYMENT_RULES.repaymentAmount}>
              <input
                {...nativeAttrs(LOAN_REPAYMENT_RULES.repaymentAmount)}
                name="repaymentAmount"
                inputMode="decimal"
                defaultValue={repayment.amount ?? ''}
                placeholder="0.00"
                className={INPUT}
              />
            </Field>
            <SubmitButton variant="secondary">
              Save
            </SubmitButton>
          </CheckedForm>
        </section>
      )}
      </DetailLayout>
    </Page>
  );
}

const INPUT =
  'w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink';

function Figure({ label, value, emphasis }: { label: string; value: string; emphasis?: boolean }) {
  return (
    <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
      <div className="text-xs text-neutral-500 dark:text-neutral-400">{label}</div>
      <div className={`font-mono tabular-nums ${emphasis ? 'text-lg font-medium' : 'text-lg'}`}>
        {value}
      </div>
    </div>
  );
}

function Field({
  label,
  hint,
  rule,
  children,
}: {
  label: React.ReactNode;
  hint?: string;
  rule?: FieldRule;
  children: React.ReactNode;
}) {
  const body = (
    <>
      <span className="text-xs font-medium text-neutral-600 dark:text-neutral-400">{label}</span>
      {children}
      {hint && <span className="text-xs text-neutral-500 dark:text-neutral-500">{hint}</span>}
    </>
  );
  // T-440: a ruled field puts its live helper line OUTSIDE the label, so the line never joins the accessible name.
  if (!rule) return <label className="flex flex-col gap-1">{body}</label>;
  return (
    <div>
      <label className="flex flex-col gap-1">{body}</label>
      <FieldCheck rule={rule} />
    </div>
  );
}
