import Link from 'next/link';
import { cookies } from 'next/headers';
import { requirePageAccess } from '../../lib/page-access';
import { ACTIVE_STORE_COOKIE } from '@/lib/active-store';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { Button, DataTable, DialogActions, Field, FlashBanner, FormGrid, Input, type DataColumn } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { withFlash } from '@/lib/flash';
import { peso } from '@/lib/format';
import { NAV_LINK } from '@/components/action-link';
import { formatBusinessDateTime, formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import type { DailyReviewViewHit } from '@shareat/domain';
import { DAILY_REVIEW_ACK_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { acknowledgeDailyHitAction } from './actions';
import { canChangeLimits, pickDay, reviewFor } from './lib';

export const metadata = { title: 'Daily review — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  date?: string;
  store?: string;
  ok?: string;
  error?: string;
}

const KIND_LABEL: Record<string, string> = {
  daily_override: 'Went past a limit',
  daily_self_approval: 'Approved their own',
  daily_manual_platform_close: 'Paid by platform, by hand',
  daily_big_wastage: 'Big wastage',
  daily_big_expense: 'Big expense',
  daily_cash_difference: 'Cash short or over',
  daily_refund_void: 'Many refunds or voids',
  daily_late_edit: 'Old record changed today',
  daily_missing: 'Missing',
  daily_advance: 'Salary advance to look at',
};

export default async function DailyReviewPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/daily-review');
  if (refusal) return refusal;

  const day = pickDay(sp.date);
  // "All stores" is allowed here (a consolidated view). The top bar's store narrows it when asked: the one link below sends the top bar's store as `?store=`; there is no second switcher.
  const topBarStore = (await cookies()).get(ACTIVE_STORE_COOKIE)?.value;
  const onlyStore = sp.store && /^[0-9a-f-]{36}$/i.test(sp.store) ? sp.store : undefined;
  const view = await reviewFor(actor, day, onlyStore);
  const mayChangeLimits = await canChangeLimits(actor);
  const dayHref = (store?: string) => `/daily-review?date=${day}${store ? `&store=${store}` : ''}`;

  const columns: DataColumn<DailyReviewViewHit & { rank: number }>[] = [
    { key: 'rank', header: '#', numeric: true, cell: (h) => h.rank, sortValue: (h) => h.rank },
    { key: 'store', header: 'Store', filter: 'values', cell: (h) => h.storeName },
    {
      key: 'what',
      header: 'What happened',
      cell: (h) => (
        <span>
          <span className="block text-xs text-muted">{KIND_LABEL[h.kind] ?? h.kind}</span>
          {h.text}
        </span>
      ),
      searchText: (h) => `${KIND_LABEL[h.kind] ?? ''} ${h.text}`,
      sortable: false,
    },
    { key: 'amount', header: 'Amount', numeric: true, cell: (h) => (h.amount === null ? '' : peso(h.amount)), sortValue: (h) => (h.amount === null ? null : Number(h.amount)) },
    { key: 'who', header: 'Who', cell: (h) => h.who ?? '' },
    {
      key: 'record',
      header: 'Record',
      sortable: false,
      cell: (h) => (
        <Link href={h.recordHref} className={NAV_LINK}>
          Open record
        </Link>
      ),
    },
    {
      key: 'seen',
      header: 'Seen',
      sortable: false,
      searchable: false,
      cell: (h) =>
        h.acknowledgedBy ? (
          <span className="text-xs text-muted">
            Seen{h.acknowledgementNote ? `: ${h.acknowledgementNote}` : ''}
            {h.acknowledgementExpiresAt ? ` (until ${formatBusinessDayLong(toBusinessDate(h.acknowledgementExpiresAt))})` : ''}
          </span>
        ) : (
          <CheckedForm
            rules={DAILY_REVIEW_ACK_RULES}
            action={acknowledgeDailyHitAction}
            className="flex flex-wrap items-end gap-2" // form-grid-ok: a one-line note + button inside a table row, not a page form
          >
            <input type="hidden" name="date" value={day} />
            <input type="hidden" name="key" value={h.key} />
            <Field label="Why is this fine?" rule={DAILY_REVIEW_ACK_RULES.note}>
              <Input {...nativeAttrs(DAILY_REVIEW_ACK_RULES.note)} />
            </Field>
            <SubmitButton variant="secondary">
              Mark seen
            </SubmitButton>
          </CheckedForm>
        ),
    },
  ];
  const rows = view.hits.map((h, i) => ({ ...h, rank: i + 1 }));

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        wrapActions
        title="Daily review"
        description="What the stores recorded on one day that deserves a human look, biggest first. It only reads and reports: nothing here changes, approves or voids a record."
      />
      <FlashBanner flash={sp} />

      <form method="GET" action="/daily-review" className="rounded-lg border border-surface-border bg-surface p-4 text-sm">
        <FormGrid>
          <Field label="Day" width="date">
            <Input type="date" name="date" defaultValue={day} className="w-full" />
          </Field>
          {onlyStore ? <input type="hidden" name="store" value={onlyStore} /> : null}
        </FormGrid>
        <DialogActions>
          <Button type="submit" variant="primary">
            Show
          </Button>
          {onlyStore ? (
            <Link href={dayHref()} className={NAV_LINK}>
              Show all stores
            </Link>
          ) : topBarStore ? (
            <Link href={dayHref(topBarStore)} className={NAV_LINK}>
              Only the top bar’s store
            </Link>
          ) : null}
          {mayChangeLimits ? (
            <Link href="/settings/business-rules" className={NAV_LINK}>
              Change the limits
            </Link>
          ) : null}
        </DialogActions>
      </form>

      <p className="text-sm text-muted">
        {formatBusinessDayLong(day)}
        {view.generatedAt ? ` · reviewed ${formatBusinessDateTime(view.generatedAt, { dateStyle: 'medium', timeStyle: 'short' })} · summary not written yet (rules only)` : ' · this day has not been reviewed yet'}
      </p>

      <DataTable
        label="Daily review"
        noun="lines"
        columns={columns}
        rows={rows}
        rowKey={(h) => h.key}
        emptyWords={view.generatedAt ? 'Nothing to look at for this day.' : 'This day has not been reviewed yet. The nightly review runs after the day import.'}
      />
    </Page>
  );
}
