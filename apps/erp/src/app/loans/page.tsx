import { LOAN_ADD_RULES, nativeAttrs, type FieldRule } from '@shareat/domain/field-rules';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm, FieldCheck } from '@/components/forms';
import { INTEREST_METHODS, PAYMENT_FREQUENCIES, RATE_PERIODS } from '@shareat/db';
import { storeListScope } from '@/lib/store-scope';
import { createLoanAction } from './actions';
import { METHOD_LABEL, listRegister, listStores, peso, today } from './lib';
import { Page, PageHeader } from '@/components/shell/Page';
import { withFlash } from '@/lib/flash';
import { Badge, FlashBanner, Input, LinkRow, NumTd, RowLink, Select, FormModal, FormGrid, FormSection, Table, Td, Th, type FieldProps, DialogActions, Field } from '@/components/ui';

export const metadata = { title: 'Loans — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  error?: string;
}

export default async function LoansPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  // T-764: the top bar's choice (one store, or "All stores") decides which stores' rows show; the route gate and the viewer's stores are inside `storeListScope`.
  const scope = await storeListScope('/loans', sp.store);
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads."
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeIds } = scope;

  const [stores, loans] = await Promise.all([listStores(actor.orgId), listRegister(actor.orgId, storeIds)]);
  const storeById = new Map(stores.map((s) => [s.id, s]));

  const owed = loans
    .filter((l) => l.status === 'active')
    .reduce((sum, l) => sum + Number(l.position.outstanding), 0);

  return (
    <Page density="table">
      <PageHeader title="Loans" description={<>
            What the business has borrowed, what it has repaid, and what is left.
          </>} actions={
        <FormModal trigger="+ Record loan" title="Record a loan" size="lg"
          description="This records the agreement. No money moves until the loan is drawn.">
            <CheckedForm rules={LOAN_ADD_RULES} action={createLoanAction} className="space-y-4">
              <FormGrid>
                <FormSection title="Loan and lender">
                                          <Field size="M" rule={LOAN_ADD_RULES.name} label="What it is called">
                        <Input {...nativeAttrs(LOAN_ADD_RULES.name)}    placeholder="Grab cash advance" className="w-full" />
                      </Field>
                                          <Field size="M" rule={LOAN_ADD_RULES.lenderName} label="Lender">
                        <Input {...nativeAttrs(LOAN_ADD_RULES.lenderName)}    placeholder="Grab" className="w-full" />
                      </Field>
                    <Field rule={LOAN_ADD_RULES.storeId} label="Store">
                        <Select {...nativeAttrs(LOAN_ADD_RULES.storeId)}   defaultValue="" className="w-full">
                          <option value="">Choose a store…</option>
                          {stores.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name} ({s.code})
                            </option>
                          ))}
                        </Select>
                      </Field>
                    <Field rule={LOAN_ADD_RULES.principalAmount} label="Amount agreed">
                        <input {...nativeAttrs(LOAN_ADD_RULES.principalAmount)}



                          placeholder="0.00"
                          className={INPUT}
                        />
                      </Field>
                  </FormSection>
                <FormSection title="Interest">
                    <Field rule={LOAN_ADD_RULES.interestRate} label="Interest rate (%)">
                        <input {...nativeAttrs(LOAN_ADD_RULES.interestRate)} inputMode="decimal"



                          className={INPUT}
                        />
                      </Field>
                    {/* ⛔ No default, deliberately. In v1 an absent rate period meant ANNUAL on old rows and
                    MONTHLY on new ones, with nothing on the row to tell them apart — so the same "2"
                    described two very different debts. */}
                                          <Field size="S" rule={LOAN_ADD_RULES.ratePeriod} label="…per" hint="A month is 30 days and a year is 365. Say which.">
                        <Select {...nativeAttrs(LOAN_ADD_RULES.ratePeriod)}   defaultValue="" className="w-full">
                          <option value="">Choose…</option>
                          {RATE_PERIODS.map((p) => (
                            <option key={p} value={p}>
                              {p}
                            </option>
                          ))}
                        </Select>
                      </Field>
                    <Field label="How interest is charged">
                        <Select name="interestMethod" defaultValue="straight" className="w-full">
                          {INTEREST_METHODS.map((m) => (
                            <option key={m} value={m}>
                              {METHOD_LABEL[m] ?? m}
                            </option>
                          ))}
                        </Select>
                      </Field>
                  </FormSection>
                <FormSection title="Repayment schedule">
                                          <Field size="S" label="Repaid">
                        <Select name="paymentFrequency" defaultValue="monthly" className="w-full">
                          {PAYMENT_FREQUENCIES.map((f) => (
                            <option key={f} value={f}>
                              {f}
                            </option>
                          ))}
                        </Select>
                      </Field>
                                          <Field size="S" rule={LOAN_ADD_RULES.termPeriods} label="Number of payments">
                        <input {...nativeAttrs(LOAN_ADD_RULES.termPeriods)}    defaultValue={12} className={INPUT} />
                      </Field>
                                          <Field size="S" rule={LOAN_ADD_RULES.startDate} label="Starts">
                        <Input {...nativeAttrs(LOAN_ADD_RULES.startDate)}  type="date"  defaultValue={today()} className="w-full" />
                      </Field>
                  </FormSection>
                <FormSection title="Notes">
                  <Field label="Notes" size="L" hint="Optional.">
                    <Input name="notes" className="w-full" />
                  </Field>
                </FormSection>
              </FormGrid>

              <DialogActions>
                <SubmitButton variant="primary">
                  Record loan
                </SubmitButton>
              </DialogActions>
            </CheckedForm>
        </FormModal>
      } />

      <FlashBanner flash={sp} />

      {loans.length > 0 && (
        <div className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
          <span className="text-neutral-600 dark:text-neutral-400">Still owed, across active loans</span>{' '}
          <span className="font-mono font-medium tabular-nums">{peso(owed)}</span>
        </div>
      )}

      {/* ── The register ─────────────────────────────────────────────────────────────── */}
      {loans.length > 0 ? (
        <Table dense card={{ title: 'Loan', subtitle: 'Store', keys: ['Outstanding', 'State'] }}>
            <thead>
              <tr>
                <Th>Loan</Th>
                <Th>Store</Th>
                <Th>Terms</Th>
                <Th numeric>Drawn</Th>
                <Th numeric>Repaid</Th>
                <Th numeric>Interest paid</Th>
                <Th numeric>Outstanding</Th>
                <Th>State</Th>
              </tr>
            </thead>
            <tbody>
              {loans.map((l) => (
                <LinkRow
                  key={l.id}
                  className={l.status === 'active' ? undefined : 'opacity-60'}
                >
                  <Td>
                    <RowLink href={`/loans/${l.id}`}>
                      {l.name}
                    </RowLink>
                    <div className="text-xs text-muted">{l.lenderName}</div>
                  </Td>
                  <Td>{storeById.get(l.storeId)?.code ?? '—'}</Td>
                  <Td className="text-xs whitespace-nowrap">
                    {/* ⚠️ The rate is meaningless without its period — "2%" is twelve times more
                        per year when it is monthly, and v1 had rows where nobody had said which. */}
                    {Number(l.interestRate)}% per {l.ratePeriod} · {l.termPeriods}{' '}
                    {l.paymentFrequency}
                  </Td>
                  <NumTd className="font-mono">{peso(l.position.disbursed)}</NumTd>
                  <NumTd className="font-mono">{peso(l.position.principalPaid)}</NumTd>
                  <NumTd className="font-mono">{peso(l.position.interestPaid)}</NumTd>
                  <NumTd className="font-mono">{peso(l.position.outstanding)}</NumTd>
                  <Td className="text-xs"><Badge status={l.status} /></Td>
                </LinkRow>
              ))}
            </tbody>
          </Table>
      ) : (
        <p className="text-sm text-neutral-500 dark:text-neutral-400">No loans recorded.</p>
      )}
    </Page>
  );
}

const INPUT =
  'w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink';

