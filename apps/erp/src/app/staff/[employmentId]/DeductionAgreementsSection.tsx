import { formatBusinessDayLong } from '@shareat/core/datetime';
import { PAYROLL_DEDUCTION_AGREEMENT_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm } from '@/components/forms';
import { PhotoThumb } from '@/components/upload/PhotoThumb';
import { PhotoUpload } from '@/components/upload/PhotoUpload';
import { Badge, Banner, Field, FormGrid, FormModal, HelpTip, Input, Select, EmptyNote } from '@/components/ui';
import { cancelDeductionAgreementAction, recordDeductionAgreementAction } from '../actions';
import { chargeSourceLabel } from '../deduction-labels';
import type { DeductionAgreementsView } from '../lib';
import { peso } from '../lib';

/**
 * T-519 R7 - "Charges and repayment agreements". The caller passes `null` (nothing is drawn) to anyone without `run_payroll` at the store.
 * A charge stays owed; payroll takes it only under a signed agreement, at most the cap's share of that run's wages.
 */
export function DeductionAgreementsSection({ view, employmentId, storeId, scanKinds = new Map() }: { view: DeductionAgreementsView | null; employmentId: string; storeId: string; scanKinds?: ReadonlyMap<string, 'image' | 'pdf'> }) {
  if (!view) return null;
  const active = view.agreements.filter((a) => a.status === 'active');
  const history = view.agreements.filter((a) => a.status !== 'active');
  return (
    <section className="space-y-3 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">
          Charges and repayment agreements
          <HelpTip label="Charges and repayment agreements">
            A charge against this person is repaid from pay only under an agreement they signed after being told and given a chance to explain.
            Without one it stays owed and payroll leaves it alone. Payroll takes at most {view.capPercent}% of a run&rsquo;s wages (set by law; read-only here).
          </HelpTip>
        </h2>
        {view.canAct && view.waiting.length > 0 && (
          <FormModal trigger="Record agreement" triggerIcon={null} title="Record signed agreement" size="lg">
            <CheckedForm rules={PAYROLL_DEDUCTION_AGREEMENT_RULES} action={recordDeductionAgreementAction} className="space-y-3">
              <input type="hidden" name="employmentId" value={employmentId} />
              <FormGrid layout="fields">
                <Field label="Charge" width="full" span="full">
                  <Select name="sourceEntryId" className="w-full">
                    {view.waiting.map((w) => (
                      <option key={w.entryId} value={w.entryId}>
                        {chargeSourceLabel(w.sourceType)} · {formatBusinessDayLong(w.entryDate)} · {peso(Number(w.left))} left
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Agreed amount" width="code" rule={PAYROLL_DEDUCTION_AGREEMENT_RULES.amount}>
                  <Input {...nativeAttrs(PAYROLL_DEDUCTION_AGREEMENT_RULES.amount)} className="w-full font-mono" />
                </Field>
                <Field label="Limit per payroll" width="code" rule={PAYROLL_DEDUCTION_AGREEMENT_RULES.perPayrollLimit}>
                  <Input {...nativeAttrs(PAYROLL_DEDUCTION_AGREEMENT_RULES.perPayrollLimit)} className="w-full font-mono" />
                </Field>
                <Field label="Notice given" width="date" rule={PAYROLL_DEDUCTION_AGREEMENT_RULES.noticeGivenAt}>
                  <Input type="date" {...nativeAttrs(PAYROLL_DEDUCTION_AGREEMENT_RULES.noticeGivenAt)} className="w-full" />
                </Field>
                <Field label="Signed on" width="date" rule={PAYROLL_DEDUCTION_AGREEMENT_RULES.signedOn}>
                  <Input type="date" {...nativeAttrs(PAYROLL_DEDUCTION_AGREEMENT_RULES.signedOn)} className="w-full" />
                </Field>
              </FormGrid>
              <Field label={'What the employee said (write "none given" if nothing)'} rule={PAYROLL_DEDUCTION_AGREEMENT_RULES.employeeExplanation}>
                <Input {...nativeAttrs(PAYROLL_DEDUCTION_AGREEMENT_RULES.employeeExplanation)} className="w-full" />
              </Field>
              <PhotoUpload name="scan" purpose="staff_deduction_agreement" label="Scan of the signed agreement" storeId={storeId} />
              <SubmitButton variant="primary" icon={null}>Record agreement</SubmitButton>
            </CheckedForm>
          </FormModal>
        )}
      </div>

      <div className="space-y-1 text-sm">
        <h3 className="font-medium">Waiting for the employee&rsquo;s signed agreement</h3>
        {view.waiting.length === 0 ? (
          <EmptyNote>No charge is waiting.</EmptyNote>
        ) : (
          <ul className="divide-y divide-neutral-200 dark:divide-neutral-800">
            {view.waiting.map((w) => (
              <li key={w.entryId} className="flex flex-wrap justify-between gap-2 py-1.5">
                <span>{chargeSourceLabel(w.sourceType)} · {formatBusinessDayLong(w.entryDate)}</span>
                <span className="font-mono tabular-nums">{peso(Number(w.amount))} · left {peso(Number(w.left))}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {!view.canAct && <Banner full tone="info">You cannot record or cancel an agreement for a charge against yourself. Ask another payroll user.</Banner>}

      <div className="space-y-1 text-sm">
        <h3 className="font-medium">Active agreements</h3>
        {active.length === 0 ? (
          <EmptyNote>None.</EmptyNote>
        ) : (
          <ul className="divide-y divide-neutral-200 dark:divide-neutral-800">
            {active.map((a) => (
              <li key={a.id} className="space-y-1 py-2">
                <AgreementSummary a={a} scanKinds={scanKinds} />
                <div className="flex flex-wrap justify-between gap-2 font-mono tabular-nums">
                  <span>agreed {peso(Number(a.amount))} · repaid {peso(Number(a.recovered))} · {peso(Number(a.left))} left</span>
                  <span>max {peso(Number(a.perPayrollLimit))} per payroll</span>
                </div>
                {view.canAct && (
                  <details>
                    <summary className="inline-block cursor-pointer py-1 text-sm underline underline-offset-4">Cancel agreement</summary>
                    <form action={cancelDeductionAgreementAction} className="mt-1 flex flex-wrap items-end gap-2">
                      <input type="hidden" name="employmentId" value={employmentId} />
                      <input type="hidden" name="agreementId" value={a.id} />
                      <Input
                        name="reason"
                        aria-label={`Reason for cancelling the ${chargeSourceLabel(a.sourceType)} agreement of ${formatBusinessDayLong(a.signedOn)}`}
                        placeholder="Why cancel this agreement?"
                        className="min-w-0 flex-1 basis-48 placeholder:text-neutral-500 dark:placeholder:text-neutral-400"
                      />
                      <SubmitButton variant="secondary" icon={null}>Cancel agreement</SubmitButton>
                    </form>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {history.length > 0 && (
        <div className="space-y-1 text-sm">
          <h3 className="font-medium">History</h3>
          <ul className="divide-y divide-neutral-200 dark:divide-neutral-800">
            {history.map((a) => (
              <li key={a.id} className="space-y-1 py-2">
                <AgreementSummary a={a} scanKinds={scanKinds} />
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono tabular-nums">
                  <span>agreed {peso(Number(a.amount))} · repaid {peso(Number(a.recovered))}</span>
                  <Badge status={a.status} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

type AgreementRow = DeductionAgreementsView['agreements'][number];

/** Who and what an agreement is: charge, charge date, signed date, what the employee said (cut short, full text on hover) and the signed scan. */
function AgreementSummary({ a, scanKinds }: { a: AgreementRow; scanKinds: ReadonlyMap<string, 'image' | 'pdf'> }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
      <span className="font-medium">{chargeSourceLabel(a.sourceType)} · {formatBusinessDayLong(a.chargeDate)}</span>
      <span>signed {formatBusinessDayLong(a.signedOn)}</span>
      <span className="min-w-0 max-w-full truncate text-neutral-500 dark:text-neutral-400" title={a.explanation}>&ldquo;{a.explanation}&rdquo;</span>
      {a.evidenceFileId && (
        <PhotoThumb purpose="staff_deduction_agreement" label="Signed scan" existing={{ fileId: a.evidenceFileId, kind: scanKinds.get(a.evidenceFileId) ?? 'image' }} size="sm" />
      )}
    </div>
  );
}
