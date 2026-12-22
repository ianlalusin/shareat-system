import { formatBusinessDayLong, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { listStatutoryDiscounts, summariseStatutoryDiscounts } from '@shareat/domain';
// ⛔ `peso()` and NOT `₱${formatMoney(...)}` — formatMoney already emits the symbol, and
// prefixing another rendered every figure on this page as ₱₱0.00. See lib/format.ts's header:
// five screens each grew their own broken copy, which is why there is one helper.
import { peso } from '../../lib/format';
import { listStores, withOrgPrincipal } from '../expenses/lib';
import { storeListScope } from '@/lib/store-scope';
import { recordStatutoryDiscountAction, voidStatutoryDiscountAction } from './actions';
import { CheckedForm, FieldCheck } from '@/components/forms';
import { STATUTORY_DISCOUNT_RECORD_RULES, STATUTORY_DISCOUNT_VOID_RULES, nativeAttrs, type FieldRule } from '@shareat/domain/field-rules';
import { Page, PageHeader } from '@/components/shell/Page';
import { actionsAllowed, canAct } from '@/lib/action-access';
import { withFlash } from '@/lib/flash';
import { Banner, Button, ConfirmDestructive, FlashBanner, FormGrid, FormModal, Input, Select, FormSection, type FieldProps, DialogActions, Field, SwitchField, EmptyState } from '@/components/ui';
import { SubmitButton } from '@/components/feedback/SubmitButton';

export const metadata = { title: 'SC/PWD register — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  from?: string;
  to?: string;
  error?: string;
  showVoided?: string;
}

/** First and last day of the month a date falls in — the register is read by month in practice. */
function monthBounds(businessDate: string): { from: string; to: string } {
  const y = Number(businessDate.slice(0, 4));
  const m = Number(businessDate.slice(5, 7)) - 1;
  const pad = (n: number) => String(n).padStart(2, '0');
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return { from: `${y}-${pad(m + 1)}-01`, to: `${y}-${pad(m + 1)}-${pad(last)}` };
}

/** DEF-514: a real calendar date (the core parser), so 2026-02-30 falls back like any other bad value. */
function isRealDate(v: string | undefined): v is string {
  if (!v) return false;
  try {
    parseBusinessDate(v);
    return true;
  } catch {
    return false;
  }
}

export default async function StatutoryDiscountsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);

  // ⭐ The org comes from the SESSION, not the URL — and RLS refuses cross-org reads underneath
  // even if someone edits the query string. That matters more here than on most screens: this
  // table holds customers' names and government ID numbers.
  // T-771 S3: the list's store is the top bar's (`?store=` wins for one load). The Add form below keeps its own store field until S4.
  const scope = await storeListScope('/statutory-discounts', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor } = scope;
  const stores = await listStores(actor.orgId);

  const storeId = scope.storeId;
  const defaults = monthBounds(toBusinessDate());
  const from = isRealDate(sp.from) ? sp.from : defaults.from;
  const to = isRealDate(sp.to) ? sp.to : defaults.to;
  const includeVoided = sp.showVoided === '1';

  const query = { storeId, from, to, includeVoided };
  const [{ rows, summary }, may] = await Promise.all([
    withOrgPrincipal(actor.orgId, async (tx) => ({
      rows: await listStatutoryDiscounts(tx, actor, query),
      summary: await summariseStatutoryDiscounts(tx, actor, query),
    })),
    actionsAllowed(actor, ['statutory-discounts/actions.ts:recordStatutoryDiscountAction'], storeId),
  ]);

  // Void is shown per row, at that row's store (the domain checks void_statutory_discount there before the PIN).
  const mayVoidAt = new Set<string>();
  await withOrgPrincipal(actor.orgId, async (tx) => {
    for (const sid of new Set(rows.map((r) => r.storeId))) {
      if (await canAct(tx, actor, 'statutory-discounts/actions.ts:voidStatutoryDiscountAction', sid)) mayVoidAt.add(sid);
    }
  });

  const storeName = (id: string) => stores.find((s) => s.id === id)?.name ?? id;
  const carry = { storeId: storeId ?? '', from, to };

  return (
    <Page density="table">
      <PageHeader
        title="Senior citizen / PWD register"
        description={
          <>
            The per-transaction record required by <strong>RR 5-2017 §5.9</strong> (PWD) and{' '}
            <strong>RR 7-2010</strong> (senior citizen): name, ID number, gross, discount, date and
            invoice number, for every discounted sale.
          </>
        }
        actions={!storeId || may['statutory-discounts/actions.ts:recordStatutoryDiscountAction'] ? (
        <FormModal trigger="+ Add record" title="Add a record" size="lg">
        <CheckedForm rules={STATUTORY_DISCOUNT_RECORD_RULES} action={recordStatutoryDiscountAction} className="space-y-4">
          <input type="hidden" name="from" value={carry.from} />
          <input type="hidden" name="to" value={carry.to} />
          <FormGrid>
            <FormSection title="Sale document">
              {storeId ? (
                <input type="hidden" name="storeId" value={storeId} />
              ) : (
                <p className="text-sm text-muted">Pick one store in the top bar to add.</p>
              )}
              <Field size="S" label="Date of sale" rule={STATUTORY_DISCOUNT_RECORD_RULES.businessDate}>
                <Input {...nativeAttrs(STATUTORY_DISCOUNT_RECORD_RULES.businessDate)} type="date" defaultValue={to} />
              </Field>
              <Field size="S" label="Invoice / OR number" rule={STATUTORY_DISCOUNT_RECORD_RULES.invoiceNumber}>
                <Input {...nativeAttrs(STATUTORY_DISCOUNT_RECORD_RULES.invoiceNumber)} />
              </Field>
            </FormSection>
            <FormSection title="Beneficiary">
              <Field label="Discount kind" size="S" hint="One only: a PWD who is also a senior claims one 20%, not both." rule={STATUTORY_DISCOUNT_RECORD_RULES.kind}>
                <Select {...nativeAttrs(STATUTORY_DISCOUNT_RECORD_RULES.kind)} defaultValue="senior">
                  <option value="senior">Senior citizen (OSCA ID)</option>
                  <option value="pwd">PWD (PWD ID)</option>
                </Select>
              </Field>
              <Field size="M" label="Holder&apos;s name" rule={STATUTORY_DISCOUNT_RECORD_RULES.holderName}>
                <Input {...nativeAttrs(STATUTORY_DISCOUNT_RECORD_RULES.holderName)} />
              </Field>
              <Field size="S" label="ID number" rule={STATUTORY_DISCOUNT_RECORD_RULES.idNumber}>
                <Input {...nativeAttrs(STATUTORY_DISCOUNT_RECORD_RULES.idNumber)} />
              </Field>
            </FormSection>
            <FormSection title="Amounts">
              <Field label="Gross amount" size="S" rule={STATUTORY_DISCOUNT_RECORD_RULES.grossAmount}>
                <Input {...nativeAttrs(STATUTORY_DISCOUNT_RECORD_RULES.grossAmount)} placeholder="0.00" className="tabular-nums" />
              </Field>
              <Field label="Discount granted" size="S" rule={STATUTORY_DISCOUNT_RECORD_RULES.discountAmount}>
                <Input {...nativeAttrs(STATUTORY_DISCOUNT_RECORD_RULES.discountAmount)} placeholder="0.00" className="tabular-nums" />
              </Field>
            </FormSection>
            <FormSection title="Sign-off and notes">
              <Field label="Signatory" size="M" hint="Optional. Not required by the regulations: kept if your store's logbook has the column.">
                <Input name="signatory" />
              </Field>
              <Field label="Notes" size="L" hint="Optional.">
                <Input name="notes" />
              </Field>
            </FormSection>
          </FormGrid>
          <DialogActions>
            <SubmitButton pendingLabel="Saving…" disabled={!storeId} title={storeId ? undefined : 'Pick one store in the top bar to add.'}>Save</SubmitButton>
          </DialogActions>
        </CheckedForm>
        </FormModal>
        ) : undefined}
      />

      {/* ⛔ Bible row 75, on the face of the screen rather than buried in a doc. The disclaimer in
          POSTING-PATTERNS.md is doing real work and must not be quietly dropped; this is the same
          sentence where a reader will actually meet it. */}
      <Banner tone="warning">
        <strong>This is a business record, not a BIR return.</strong> The system does not work out
        VAT. Amounts are recorded as the till calculated them, and nothing on this page is posted
        to the books. The daily senior and PWD totals on the sales day are the only figures that
        reach the books.
      </Banner>

      {/* ⛔ The honest caveat, and it is the important one on this screen. There is no paper
          logbook to copy from (bible row 164) — so a missing record cannot be recovered later, and
          a reader who assumes this register is complete will assume wrong. */}
      <div className="rounded border border-neutral-300 bg-neutral-50 p-4 text-sm text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
        <strong>Enter a record while the customer is still at the counter.</strong> The till does not
        capture the holder&apos;s name or ID number and no paper logbook is kept, so a sale that
        was not written down here cannot be reconstructed. The POS will capture this itself after
        January.
      </div>

      <FlashBanner flash={sp} />

      {/* ── Filters ──────────────────────────────────────────────────────────────────── */}
      <form method="GET" className="rounded border border-neutral-200 p-4 dark:border-neutral-800">
        <FormGrid>
        <Field label="From" size="S">
          <Input type="date" name="from" defaultValue={from} className="w-full" />
        </Field>
        <Field label="To" size="S">
          <Input type="date" name="to" defaultValue={to} className="w-full" />
        </Field>
        <div className="erp-form-field erp-fs-S min-w-0">
          <span className="erp-field-label block text-sm font-medium leading-5 text-ink">Voided records</span>
          <div className="erp-field-control mt-1">
            <SwitchField name="showVoided" value="1" defaultOn={includeVoided} label="Show voided" />
          </div>
        </div>
        </FormGrid>
        <DialogActions>
          <Button type="submit" variant="primary">Apply</Button>
        </DialogActions>
      </form>

      {/* ── Summary ──────────────────────────────────────────────────────────────────── */}
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {[
          { k: 'Records', v: String(summary.count), sub: `${summary.seniorCount} senior · ${summary.pwdCount} PWD` },
          { k: 'Gross', v: peso(summary.grossAmount) },
          { k: 'Discount granted', v: peso(summary.discountAmount) },
          { k: 'Net', v: peso(summary.netAmount) },
        ].map((c) => (
          <div key={c.k} className="rounded border border-neutral-200 p-4 dark:border-neutral-800">
            <dt className="text-xs uppercase tracking-wide text-neutral-500">{c.k}</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums">{c.v}</dd>
            {c.sub && <dd className="text-xs text-neutral-500">{c.sub}</dd>}
          </div>
        ))}
      </dl>

      {/* ── The register ─────────────────────────────────────────────────────────────── */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold">Records</h2>
        {rows.length === 0 ? (
          <EmptyState size="sm" illustration="magnifier" title="No records for this range." body="Every senior or PWD discount given in this period should have one row here." />
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[56rem] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-300 text-left dark:border-neutral-700">
                  <th className="p-2 font-medium">Date</th>
                  <th className="p-2 font-medium">Invoice</th>
                  <th className="p-2 font-medium">Kind</th>
                  <th className="p-2 font-medium">Name</th>
                  <th className="p-2 font-medium">ID number</th>
                  <th className="p-2 text-right font-medium">Gross</th>
                  <th className="p-2 text-right font-medium">Discount</th>
                  <th className="p-2 text-right font-medium">Net</th>
                  <th className="p-2 font-medium">Store</th>
                  <th className="p-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr
                    key={r.id}
                    className={`border-b border-neutral-200 dark:border-neutral-800 ${r.voidedAt ? 'text-neutral-500 line-through dark:text-neutral-400' : ''}`}
                  >
                    <td className="p-2">{formatBusinessDayLong(r.businessDate)}</td>
                    <td className="p-2">{r.invoiceNumber}</td>
                    <td className="p-2">{r.kind === 'pwd' ? 'PWD' : 'Senior'}</td>
                    <td className="p-2">{r.holderName}</td>
                    <td className="p-2 tabular-nums">{r.idNumber}</td>
                    <td className="p-2 text-right tabular-nums">{peso(r.grossAmount)}</td>
                    <td className="p-2 text-right tabular-nums">{peso(r.discountAmount)}</td>
                    <td className="p-2 text-right tabular-nums">{peso(r.netAmount)}</td>
                    <td className="p-2">{storeName(r.storeId)}</td>
                    <td className="p-2 text-right">
                      {r.voidedAt ? (
                        <span title={r.voidReason ?? ''} className="text-xs">voided</span>
                      ) : !mayVoidAt.has(r.storeId) ? null : (
                        <CheckedForm rules={STATUTORY_DISCOUNT_VOID_RULES} action={voidStatutoryDiscountAction} className="flex items-center justify-end gap-1">
                          <input type="hidden" name="id" value={r.id} />
                          <input type="hidden" name="storeId" value={carry.storeId} />
                          <input type="hidden" name="from" value={carry.from} />
                          <input type="hidden" name="to" value={carry.to} />
                          <ConfirmDestructive
                            tier="admin-pin"
                            label="Void statutory discount"
                            shortLabel="Void"
                            showLabel
                            consequence="Voids this statutory discount. An administrator must approve with their own PIN."
                            reason={{ rule: STATUTORY_DISCOUNT_VOID_RULES.voidReason }}
                          />
                        </CheckedForm>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </Page>
  );
}

