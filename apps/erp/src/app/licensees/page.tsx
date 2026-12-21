import { loadLicenceOverview, type LicenceInvoiceRow, type LicenceRateRow } from '@shareat/domain';
import { toBusinessDate } from '@shareat/core/datetime';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { peso } from '@/lib/format';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { Badge, ConfirmDestructive, DataTable, Field, FlashBanner, FormGrid, Input, Select, type DataColumn, SignalTip } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { LICENSEE_FEE_VOID_RULES } from '@shareat/domain/field-rules';
import { NAV_LINK } from '@/components/action-link';
import { withActorPrincipal } from '../expenses/lib';
import { prepareFeeAction, setBillingDayAction, setRateAction, voidFeeAction } from './actions';

export const metadata = { title: 'Licensees - Shareat System' };
export const dynamic = 'force-dynamic';

const CARD = 'space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;

/** 'YYYY-MM-01' -> 'December 2026'. */
function monthName(first: string): string {
  const [y, m] = first.split('-');
  return `${MONTHS[Number(m) - 1] ?? m} ${y}`;
}

/** The first-of-month dates from `back` months ago to `ahead` months from now, oldest first. */
function monthsAround(today: string, back: number, ahead: number): string[] {
  const total = Number(today.slice(0, 4)) * 12 + (Number(today.slice(5, 7)) - 1);
  const out: string[] = [];
  for (let i = -back; i <= ahead; i++) {
    const at = total + i;
    out.push(`${String(Math.floor(at / 12)).padStart(4, '0')}-${String((at % 12) + 1).padStart(2, '0')}-01`);
  }
  return out;
}

/**
 * `/licensees` (T-693, Ian 10 Dec 2026: "gross monthly i must be able to set it like 3% of gross, create a screen for this"). One card per licensee company: the percentage and when each
 * started (history kept, every change audited), the billing day, and the monthly fee: prepared as a DRAFT from the licensee's verified days, no VAT, nothing posted to the books.
 */
export default async function LicenseesPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/licensees');
  if (refusal) return refusal;

  const overview = await withActorPrincipal(actor.orgId, actor.personId, (tx) => loadLicenceOverview(tx, actor));
  const today = toBusinessDate();
  const startOptions = monthsAround(today, 0, 12);
  const doneMonths = monthsAround(today, 12, -1).reverse();

  const rateColumns: DataColumn<LicenceRateRow>[] = [
    { key: 'from', header: 'From', cell: (r) => monthName(r.effectiveFrom), sortValue: (r) => r.effectiveFrom },
    { key: 'rate', header: 'Percentage of gross', numeric: true, cell: (r) => `${r.ratePercent}%`, sortValue: (r) => Number(r.ratePercent) },
    { key: 'set', header: 'Saved on', cell: (r) => toBusinessDate(new Date(r.setAt)), sortValue: (r) => new Date(r.setAt).getTime() },
  ];

  return (
    <Page density="table">
      <div>
        <h1 className="text-2xl font-semibold">Licensees</h1>
        <PageDescription>
          Companies that use our system and pay us a percentage of their gross sales. Set the percentage here; it never changes a month that has already started. The monthly fee is a draft until it is booked.
        </PageDescription>
      </div>

      <FlashBanner flash={sp} />

      {overview.length === 0 && (
        <p className="text-sm text-muted">
          No licensee yet. <a className={NAV_LINK} href="/partners/setup">Set one up</a>.
        </p>
      )}

      {overview.map(({ agreement, rates, invoices }) => {
        const current = rates.find((r) => r.effectiveFrom.localeCompare(today) <= 0);
        const invoiceColumns: DataColumn<LicenceInvoiceRow>[] = [
          { key: 'month', header: 'Month', cell: (r) => monthName(r.periodMonth), sortValue: (r) => r.periodMonth },
          { key: 'days', header: 'Verified days', numeric: true, cell: (r) => String(r.daysCounted), sortValue: (r) => r.daysCounted },
          { key: 'gross', header: 'Gross sales', numeric: true, cell: (r) => peso(r.grossSales), sortValue: (r) => Number(r.grossSales) },
          { key: 'rate', header: 'Percentage', numeric: true, cell: (r) => `${r.ratePercent}%`, sortValue: (r) => Number(r.ratePercent) },
          { key: 'fee', header: 'Fee', numeric: true, cell: (r) => peso(r.feeAmount), sortValue: (r) => Number(r.feeAmount) },
          {
            key: 'status',
            header: 'Status',
            phoneRight: true,
            filter: 'values',
            cell: (r) => (r.status === 'voided' ? <Badge key="voided" tone="closed" label="Voided" /> : <Badge key="draft" tone="info" label="Draft" />),
            filterValue: (r) => (r.status === 'voided' ? 'Voided' : 'Draft'),
          },
          {
            key: 'void',
            header: '',
            phoneBare: true,
            sortable: false,
            searchable: false,
            cell: (r) =>
              r.status === 'draft' ? (
                <CheckedForm rules={LICENSEE_FEE_VOID_RULES} action={voidFeeAction} className="space-y-2">
                  <input type="hidden" name="invoiceId" value={r.id} />
                  <ConfirmDestructive tier="confirm" label="Void draft" consequence="This voids the draft. That month can then be prepared again." reason={{ rule: LICENSEE_FEE_VOID_RULES.reason }} />
                </CheckedForm>
              ) : (
                r.voidReason
              ),
          },
        ];
        return (
          <section key={agreement.id} className={CARD} data-licensee={agreement.licenseeOrgId}>
            <h2 className="text-lg font-medium">{agreement.customerName}</h2>
            <p className="text-sm">
              {current ? (
                <>
                  Now <strong>{current.ratePercent}%</strong> of gross sales, since {monthName(current.effectiveFrom)}.
                </>
              ) : (
                'No percentage has started yet.'
              )}{' '}
              Billed to the customer on our books; due on day {agreement.billingDay} of the month. Gross is the sales before discounts and refunds; no VAT. {agreement.endedOn ? `Ended on ${agreement.endedOn}.` : ''}
            </p>

            <form action={setRateAction} className="space-y-4">
              <input type="hidden" name="agreementId" value={agreement.id} />
              <h3 className="text-sm font-medium">Change the percentage</h3>
              <FormGrid>
                <Field label="Percentage of gross" hint="For example 3 or 3.25. It applies to the whole of the month you pick and every month after, until you change it again. It cannot start before this month: a month that has begun is never re-priced.">
                  <Input name="ratePercent" placeholder="3" />
                </Field>
                <Field label="Starts from">
                  <Select name="effectiveFrom" defaultValue={startOptions.find((d) => d.localeCompare(today) > 0) ?? startOptions[0]}>
                    {startOptions.map((d) => (
                      <option key={d} value={d}>
                        {monthName(d)}
                      </option>
                    ))}
                  </Select>
                </Field>
              </FormGrid>
              <SubmitButton variant="primary">
                Save percentage
              </SubmitButton>
            </form>

            <DataTable label={`Percentage history, ${agreement.customerName}`} columns={rateColumns} rows={rates} rowKey={(r) => r.id} emptyWords="No percentage set yet." noun="percentages" pagePrefix={`rt${agreement.id.slice(0, 4)}`} />

            <form action={setBillingDayAction} className="space-y-4">
              <input type="hidden" name="agreementId" value={agreement.id} />
              <FormGrid>
                <Field label="Billing day" hint="The day of the month the fee falls due, from 1 to 28.">
                  <Select name="billingDay" defaultValue={String(agreement.billingDay)}>
                    {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </Select>
                </Field>
              </FormGrid>
              <SubmitButton title="Save day (the billing day)" aria-label="Save day (the billing day)" variant="secondary" icon={null}>
                Save day
              </SubmitButton>
            </form>

            <form action={prepareFeeAction} className="space-y-4">
              <input type="hidden" name="agreementId" value={agreement.id} />
              <h3 className="text-sm font-medium">Prepare a month’s fee</h3>
              <FormGrid>
                <Field label="Month" hint="Only the days the licensee has verified are counted. A month must be over before its fee is prepared.">
                  <Select name="month" defaultValue={doneMonths[0]}>
                    {doneMonths.map((d) => (
                      <option key={d} value={d}>
                        {monthName(d)}
                      </option>
                    ))}
                  </Select>
                </Field>
              </FormGrid>
              <SubmitButton variant="primary">
                Prepare fee
              </SubmitButton>
            </form>

            <DataTable label={`Monthly fees, ${agreement.customerName}`} columns={invoiceColumns} rows={invoices} rowKey={(r) => r.id} emptyWords="No fee prepared yet." noun="fees" pagePrefix={`fe${agreement.id.slice(0, 4)}`} />
            <SignalTip kind="warning" label="Draft fees">A draft is not in the books. Booking it needs an income account and a posting rule that are not set up yet.</SignalTip>
          </section>
        );
      })}
    </Page>
  );
}
