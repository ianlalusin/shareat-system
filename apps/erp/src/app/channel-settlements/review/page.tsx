import { can } from '@shareat/auth';
import { getReviewDayDetail, listActiveReviewDays, listBookedReviewDays, listPeriodCharges, loanDockPanel, type PeriodChargeView, type ReviewDayDetail, type SettlementReviewRow } from '@shareat/domain';
import { requirePageAccess } from '../../../lib/page-access';
import { ACTION_LINK } from '@/components/action-link';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { Badge, Banner, Button, Field, FlashBanner, Input, LinkRow, NumTd, RowAction, RowLink, Select, SwitchField, Table, Td, Th } from '@/components/ui';
import { withFlash } from '@/lib/flash';
import { peso } from '@/lib/format';
import { listActiveLoans, withOrgPrincipal, type LoanOption } from '../lib';
import { ChargeList, DayDetail, FilterFields, type DayDetailAccess, type LoanDockPanel } from './DayDetail';
import { DayModal } from './DayModal';
import { reopenDayAction } from './actions';
import { listMissingFileDays, listReviewStores } from './lib';
import { BOOKED_PAGE_SIZE, attentionWords, differenceShort, isNonZero, listLoanWord, listStateWord, pageNumber, pageSlice, paidWord, parseAck, platformWord, reviewHref, shortDate, type ReviewFilterValues } from './words';

export const metadata = { title: 'Review settlement days — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
  day?: string;
  store?: string;
  platform?: string;
  period?: string;
  needs?: string;
  page?: string;
  ack?: string;
  booked?: string;
  bpage?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERIOD = /^\d{4}-\d{2}$/;

const one = (v: string | string[] | undefined): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/**
 * T-511 S5b, S7b - the review screen: every staged Grab and Foodpanda day with what the file says, what staff recorded, the difference and what stops it. A manager reads
 * it on a phone or a desktop. The decisions are approve (which books the day), reject and, for an administrator, reopen; a charge that belongs to no day is booked from the
 * section below the list. The route is gated by `record_ar_collection` (ROUTE_CAPABILITY) and the domain narrows every list and every day to the stores the person may review.
 */
export default async function ReviewSettlementDaysPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/channel-settlements/review');
  if (refusal) return refusal;

  const storeParam = one(sp.store);
  const platformParam = one(sp.platform);
  const periodParam = one(sp.period);
  const filters: { store?: string; platform?: 'grab' | 'foodpanda'; period?: string; needs: boolean } = {
    store: storeParam && UUID.test(storeParam) ? storeParam : undefined,
    platform: platformParam === 'grab' || platformParam === 'foodpanda' ? platformParam : undefined,
    period: periodParam && PERIOD.test(periodParam) ? periodParam : undefined,
    needs: sp.needs === '1',
  };
  const dayParam = one(sp.day);
  const bookedOpen = sp.booked === 'open';

  const stores = await listReviewStores(actor);
  const missing = await listMissingFileDays(actor);
  const data = await withOrgPrincipal(actor.orgId, async (tx) => {
    const list = await listActiveReviewDays(tx, actor, { needsAttention: filters.needs, storeId: filters.store, platform: filters.platform, period: filters.period });
    // T-699: folded = the count only; the rows are read when the section is opened, one page at a time
    const booked = await listBookedReviewDays(tx, actor, { storeId: filters.store, platform: filters.platform, period: filters.period }, { limit: bookedOpen ? BOOKED_PAGE_SIZE : 0, page: pageNumber(one(sp.bpage)) });
    const isAdminReopen = await can(tx, actor, 'override_period_lock');
    const charges: PeriodChargeView[] = await listPeriodCharges(tx, actor);
    let detail: ReviewDayDetail | null = null;
    // T-705: the Grab loan section's "Rest paid by another store" offer and the statements in force (empty for anyone who may not record or reverse one)
    let dock: LoanDockPanel = { offers: [], recorded: [] };
    let access: DayDetailAccess = { canReject: false, canReopen: false, canOverrideLoans: false, canAdminBypass: false };
    if (dayParam && UUID.test(dayParam)) {
      detail = await getReviewDayDetail(tx, actor, { lineId: dayParam });
      if (detail) {
        access = {
          canReject: await can(tx, actor, 'record_ar_collection', { storeId: detail.storeId }),
          canReopen: isAdminReopen,
          canAdminBypass: isAdminReopen,
          canOverrideLoans: await can(tx, actor, 'edit_loan_repayment_amount', { storeId: detail.storeId }),
        };
        if (detail.platform === 'grab') dock = await loanDockPanel(tx, actor, detail.salesDate);
      }
    }
    return { list, booked, isAdminReopen, detail, access, charges, dock };
  });
  const loans: LoanOption[] = data.access.canOverrideLoans ? await listActiveLoans(actor.orgId) : [];

  // Batch §1c, T-699: the main table keeps the days that need work (pending, rejected, changed since booked); the quiet booked days fold into their own section below it.
  const activeDays = data.list.days;
  const bookedTotal = data.booked.total;
  const chargesToBook = data.charges.filter((c) => c.state === 'not_booked').length;
  const slice = pageSlice(activeDays, pageNumber(one(sp.page)));
  const pageFilters: ReviewFilterValues = { ...filters, page: slice.page, booked: bookedOpen, bpage: data.booked.page };
  const listHref = reviewHref(pageFilters);
  // The Actions column exists only when someone can use it: an administrator, and a rejected day somewhere in the list (an empty column costs every row width). A booked day is never rejected.
  const showActions = data.isAdminReopen && data.list.days.some((r) => r.reviewState === 'rejected');
  const columnCount = showActions ? 9 : 8;
  const filtered = filters.store !== undefined || filters.platform !== undefined || filters.period !== undefined || filters.needs;

  return (
    <Page
      density="table"
      title="Review settlement days"
      description={
        'Each row is one store, one platform and one sales day, read from the Grab and Foodpanda files. ' +
        'Check the file against what staff recorded, then approve each day.'
      }
    >
      <FlashBanner flash={sp} />

      {dayParam && !data.detail ? <Banner tone="warning">That day was not found, or it belongs to a store you cannot review. Pick a day from the list.</Banner> : null}
      {data.detail ? (
        <DayModal backHref={listHref} title={`${data.detail.storeName}, ${platformWord(data.detail.platform)}, ${shortDate(data.detail.salesDate)}`}>
          <DayDetail detail={data.detail} access={data.access} dock={data.dock} loans={loans} backHref={listHref} filters={filters} ack={data.detail.reviewState === 'pending' ? parseAck(sp.ack) : null} />
        </DayModal>
      ) : null}

      <form method="get" className="flex flex-wrap items-end gap-4" aria-label="Filter the days">
        <Field label="Store">
          <Select name="store" defaultValue={filters.store ?? ''} className="w-full">
            <option value="">All stores</option>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Platform">
          <Select name="platform" defaultValue={filters.platform ?? ''} className="w-full">
            <option value="">Grab and Foodpanda</option>
            <option value="grab">Grab</option>
            <option value="foodpanda">Foodpanda</option>
          </Select>
        </Field>
        <Field label="Month of the sales day">
          <Input name="period" type="month" defaultValue={filters.period ?? ''} className="w-full" />
        </Field>
        <SwitchField name="needs" value="1" defaultOn={filters.needs} label="Only days that need attention" />
        <Button type="submit" variant="secondary">
          Show
        </Button>
        {filtered ? (
          <a href="/channel-settlements/review" className={ACTION_LINK}>
            Clear the filters
          </a>
        ) : null}
      </form>

      <section className="space-y-2" aria-label="Settlement days">
        <h2 className="text-lg font-semibold">Days from the files</h2>
        {activeDays.length === 0 && bookedTotal === 0 ? (
          <p className="text-sm">{filtered ? 'No day matches these filters.' : 'No file has been uploaded yet. Upload the Grab and Foodpanda files first.'}</p>
        ) : activeDays.length === 0 ? (
          <p className="text-sm">{filters.needs ? 'No day needs attention.' : 'Every day here is booked. Open “Booked days” below to look back.'}</p>
        ) : (
          <>
            <p className="text-sm">
              Showing {slice.from} to {slice.to} of {slice.total} days.
            </p>
            {/* md:px-2 on every cell: 8 columns must fit the 895px of a 1024 screen without a scroll box of their own (phone cards keep their own spacing) */}
            <Table dense card={{ title: 'Store', subtitle: 'Sales day', keys: ['Difference', 'State'] }} className="md:[&_td]:px-2 md:[&_th]:px-2">
              <thead>
                <tr>
                  <Th>Store</Th>
                  <Th>Sales day</Th>
                  <Th numeric>File figure</Th>
                  <Th numeric>Staff figure</Th>
                  <Th numeric>Difference</Th>
                  <Th>State</Th>
                  <Th>Loan check</Th>
                  <Th>What needs attention</Th>
                  {showActions ? <Th aria-label="Actions" /> : null}
                </tr>
              </thead>
              <tbody>
                {slice.items.map((r, i) => (
                  <DayRows key={r.lineId} row={r} previous={slice.items[i - 1]} filters={pageFilters} canReopen={data.isAdminReopen} showActions={showActions} columnCount={columnCount} loanChecked />
                ))}
              </tbody>
            </Table>
            {slice.pages > 1 ? (
              <nav className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm" aria-label="Pages of days">
                {slice.page > 1 ? (
                  <a href={reviewHref({ ...filters, page: slice.page - 1 })} className={ACTION_LINK}>
                    Previous page
                  </a>
                ) : null}
                <span>
                  Page {slice.page} of {slice.pages}
                </span>
                {slice.page < slice.pages ? (
                  <a href={reviewHref({ ...filters, page: slice.page + 1 })} className={ACTION_LINK}>
                    Next page
                  </a>
                ) : null}
              </nav>
            ) : null}
          </>
        )}
      </section>

      {bookedTotal > 0 ? (
        <section className="rounded-[20px] border border-surface-border" aria-label="Booked days">
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-4 text-sm font-medium">
            <h2 className="text-sm font-medium">Booked days ({bookedTotal})</h2>
            {bookedOpen ? (
              <a href={reviewHref({ ...filters, page: slice.page })} className={ACTION_LINK}>
                Hide booked days
              </a>
            ) : (
              <a href={reviewHref({ ...filters, page: slice.page, booked: true })} className={ACTION_LINK}>
                Show booked days
              </a>
            )}
          </div>
          {bookedOpen ? (
            <>
              <Table dense label="Booked days" card={{ title: 'Store', subtitle: 'Sales day', keys: ['Difference', 'State'] }} className="md:[&_td]:px-2 md:[&_th]:px-2">
                <thead>
                  <tr>
                    <Th>Store</Th>
                    <Th>Sales day</Th>
                    <Th numeric>File figure</Th>
                    <Th numeric>Staff figure</Th>
                    <Th numeric>Difference</Th>
                    <Th>State</Th>
                    <Th>Loan check</Th>
                    <Th>What needs attention</Th>
                    {showActions ? <Th aria-label="Actions" /> : null}
                  </tr>
                </thead>
                <tbody>
                  {data.booked.days.map((r, i) => (
                    <DayRows key={r.lineId} row={r} previous={data.booked.days[i - 1]} filters={pageFilters} canReopen={data.isAdminReopen} showActions={showActions} columnCount={columnCount} loanChecked={false} />
                  ))}
                </tbody>
              </Table>
              {data.booked.pages > 1 ? (
                <nav className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 pb-2 text-sm" aria-label="Pages of booked days">
                  {data.booked.page > 1 ? (
                    <a href={reviewHref({ ...filters, page: slice.page, booked: true, bpage: data.booked.page - 1 })} className={ACTION_LINK}>
                      Previous page
                    </a>
                  ) : null}
                  <span>
                    Page {data.booked.page} of {data.booked.pages}
                  </span>
                  {data.booked.page < data.booked.pages ? (
                    <a href={reviewHref({ ...filters, page: slice.page, booked: true, bpage: data.booked.page + 1 })} className={ACTION_LINK}>
                      Next page
                    </a>
                  ) : null}
                </nav>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}

      {data.charges.length > 0 ? (
        <section className="space-y-2" aria-label="Charges not tied to a day">
          <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">
            Charges not tied to a day
            {chargesToBook > 0 ? <Badge tone="danger" label={`${chargesToBook} to book`} /> : null}
          </h2>
          <p className="text-sm">Foodpanda takes these from a payout, but they belong to the whole statement, not to one sales day. Book each one on its own.</p>
          <ChargeList charges={data.charges} filters={pageFilters} />
        </section>
      ) : null}

      {data.list.pandagoOnly.length > 0 ? (
        <section className="space-y-2" aria-label="PandaGO only invoices">
          <h2 className="text-lg font-semibold">Foodpanda invoices with PandaGO only</h2>
          <Table label="Foodpanda invoices with PandaGO only">
            <thead>
              <tr>
                <Th>Store and invoice</Th>
                <Th>What happened</Th>
                <Th>Dates</Th>
              </tr>
            </thead>
            <tbody>
              {data.list.pandagoOnly.map((p) => (
                <tr key={p.uploadId}>
                  <Td className="font-medium">{p.unreadable ? p.storeName : `${p.storeName}, invoice ${p.invoiceNumber ?? 'with no number'}`}</Td>
                  <Td>{p.sentence}</Td>
                  <Td>{p.unreadable ? null : p.dateNote}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </section>
      ) : null}

      <section className="space-y-2" aria-label="Days with sales and no file yet">
        <h2 className="text-lg font-semibold">Days with sales and no file yet</h2>
        {missing.days.length === 0 ? (
          <p className="text-sm">Every day with recorded sales has a file.</p>
        ) : (
          <>
            <Table card={{ title: 'Store', subtitle: 'Sales day', keys: ['Channel'] }}>
              <thead>
                <tr>
                  <Th>Store</Th>
                  <Th>Channel</Th>
                  <Th>Sales day</Th>
                  <Th>What is missing</Th>
                </tr>
              </thead>
              <tbody>
                {missing.days.map((d) => (
                  <tr key={`${d.storeName}-${d.channelName}-${d.salesDate}`}>
                    <Td>{d.storeName}</Td>
                    <Td>{d.channelName}</Td>
                    <Td className="whitespace-nowrap">{shortDate(d.salesDate)}</Td>
                    <Td>{d.sentence}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            {missing.more > 0 ? <p className="text-sm">{missing.more} more days have no file. Upload the files to clear the oldest first.</p> : null}
          </>
        )}
      </section>
    </Page>
  );
}

/** One day's row; a Foodpanda day that opens a new invoice gets a heading row first, so the days of one invoice read together. */
function DayRows({
  row,
  previous,
  filters,
  canReopen,
  showActions,
  columnCount,
  loanChecked,
}: {
  readonly row: SettlementReviewRow;
  readonly previous: SettlementReviewRow | undefined;
  readonly filters: ReviewFilterValues;
  readonly canReopen: boolean;
  readonly showActions: boolean;
  readonly columnCount: number;
  /** false for a booked day: the loan check is not computed for it, so a missing check there is "not looked at", never "no loan used". */
  readonly loanChecked: boolean;
}) {
  const newInvoice = row.invoiceNumber !== null && (previous === undefined || previous.invoiceNumber !== row.invoiceNumber || previous.storeId !== row.storeId);
  const state = listStateWord(row.reviewState);
  const loan = row.loanCheck ? listLoanWord(row.loanCheck.status) : null;
  const differs = isNonZero(row.difference);
  const attention = attentionWords(row);
  return (
    <>
      {newInvoice ? (
        <tr>
          <td colSpan={columnCount} data-card-span="full" className="border-t border-surface-border bg-canvas px-4 py-2 text-xs font-semibold">
            Foodpanda invoice {row.invoiceNumber}, {row.storeName}
          </td>
        </tr>
      ) : null}
      <LinkRow>
        <Td>
          {/* whitespace-normal: the phone card's title cell is nowrap, and a long store name must wrap instead of being clipped */}
          <RowLink
            href={reviewHref(filters, row.lineId)}
            className="inline-flex min-h-11 items-center whitespace-normal"
            aria-label={`Open ${row.storeName}, ${platformWord(row.platform)}, ${shortDate(row.salesDate)}`}
          >
            {row.storeName}
          </RowLink>
        </Td>
        <Td className="whitespace-nowrap">
          <span className="block">{shortDate(row.salesDate)}</span>
          <span className="block text-xs text-muted">{platformWord(row.platform)}</span>
        </Td>
        <NumTd className="whitespace-nowrap">{peso(row.fileFigure)}</NumTd>
        <NumTd className="whitespace-nowrap">{row.staffFigure === null ? 'Not recorded' : peso(row.staffFigure)}</NumTd>
        <NumTd className="whitespace-nowrap">
          {row.difference === null ? 'Unknown' : peso(row.difference)}
          {differs ? <div className="text-xs">{differenceShort(row.difference)}</div> : null}
          {/* phone card: a zero-width box that fills the cell, so the badge wraps under the amount instead of widening the key column and squeezing the date */}
          {row.differenceLarge ? (
            <>
              <div className="mt-1 w-0 min-w-full whitespace-normal text-xs font-medium leading-tight text-warning-ink md:hidden">Large difference</div>
              <div className="mt-1 max-md:hidden">
                <Badge tone="warning" label="Large difference" className="whitespace-nowrap" />
              </div>
            </>
          ) : null}
        </NumTd>
        <Td>
          <Badge tone={state.tone} label={state.label} className="whitespace-nowrap" />
          <div className="mt-1 whitespace-nowrap text-xs text-muted">{paidWord(row.paidState)}</div>
          {row.bookedEarly ? (
            <div className="mt-2 max-w-64 whitespace-normal text-xs text-warning-ink">
              Booked before earlier days: {row.bookedEarly.reason} — {row.bookedEarly.byName}
            </div>
          ) : null}
        </Td>
        <Td>
          {loan ? (
            <Badge tone={loan.tone} label={loan.label} />
          ) : loanChecked ? (
            'Not used'
          ) : (
            <span title="Open the day to see">
              <span aria-hidden="true">—</span>
              <span className="sr-only">Open the day to see</span>
            </span>
          )}
        </Td>
        <Td>
          {attention.length === 0 ? (
            'Nothing'
          ) : (
            <ul className="space-y-0.5">
              {attention.slice(0, 2).map((w) => (
                <li key={w} className="whitespace-nowrap">
                  {w}
                </li>
              ))}
              {attention.length > 2 ? <li className="whitespace-nowrap text-xs text-muted">and {attention.length - 2} more</li> : null}
            </ul>
          )}
        </Td>
        {showActions ? (
          canReopen && row.reviewState === 'rejected' ? (
            <Td>
              <RowAction>
                <form action={reopenDayAction}>
                  <input type="hidden" name="lineId" value={row.lineId} />
                  <FilterFields filters={filters} />
                  <SubmitButton variant="secondary" pendingLabel="Reopening…">
                    Reopen day
                  </SubmitButton>
                </form>
              </RowAction>
            </Td>
          ) : (
            // an empty cell would open as a lone "Actions" label in a phone card
            <Td className="max-md:hidden" />
          )
        ) : null}
      </LinkRow>
    </>
  );
}
