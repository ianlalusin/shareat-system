import { posV2Repo } from '@shareat/db';
import { addDays, formatBusinessDateTime, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { formatMoney, money, add } from '@shareat/core/money';
import { reportScope } from '../../reports/lib';
import { withOrgPrincipal } from '../../expenses/lib';
import { Page, PageHeader } from '@/components/shell/Page';
import { FilterRow } from '@/components/FilterRow';
import { Banner, Input, Select } from '@/components/ui';
import { ListPager } from '@/components/ListPager';
import { readQ } from '@/lib/search';
import { listHref, monthRange, readListParams } from '@/lib/list-params';
import { manilaDayStart, parseReceiptNo } from './receipt-no';

export const metadata = { title: 'POS receipts — Shareat System' };
export const dynamic = 'force-dynamic';

const pad = (n: number, w: number) => String(n).padStart(w, '0');

/**
 * T-737 S3: every POS receipt of the stores this person reads, a page of 50 at a time from the database, newest first.
 * Store + date range (default: this month) and an exact receipt-number lookup (`find`, e.g. LIP-01-000123 or 01-000123). A receipt number looked up is found
 * whatever month it is in, unless the person also set a date range. Same gate as the sales days list.
 */
export default async function PosReceiptsListPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const sp = readListParams(raw, ['store']);
  const scope = await reportScope('/sales-days/receipts', 'submit_sales_day', sp.filters.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores } = scope;
  const storeId = sp.filters.store && stores.some((s) => s.id === sp.filters.store) ? sp.filters.store : undefined;

  const find = readQ(raw.find).slice(0, 40);
  const parsed = find ? parseReceiptNo(find) : null;
  const rangeAsked = Boolean(sp.from || sp.to);
  const month = monthRange(toBusinessDate());
  // A number looked up searches every month, unless the person set a range too.
  const useRange = !find || rangeAsked;
  const from = useRange ? (sp.from ?? (find ? undefined : month.from)) : undefined;
  const to = useRange ? (sp.to ?? (find ? undefined : month.to)) : undefined;

  const codeStore = parsed?.storeCode ? stores.find((s) => s.code.toUpperCase() === parsed.storeCode) : undefined;
  const noMatch = find !== '' && (parsed === null || (parsed.storeCode !== '' && !codeStore));
  const result = noMatch
    ? { rows: [], total: 0, page: 1, pageSize: 50 }
    : await withOrgPrincipal(actor.orgId, (tx) =>
        posV2Repo.listReceiptsPage(tx, actor.orgId, {
          storeIds: stores.map((s) => s.id),
          storeId: storeId ?? codeStore?.id,
          fromAt: from ? manilaDayStart(from) : undefined,
          toAt: to ? manilaDayStart(addDays(parseBusinessDate(to), 1)) : undefined,
          match: parsed ? { terminalNo: parsed.terminalNo, terminalSeq: parsed.terminalSeq } : undefined,
          page: sp.page,
        }),
      );
  const storeById = new Map(stores.map((s) => [s.id, s]));
  const keep = { store: storeId, find: find || undefined, from: sp.from, to: sp.to };

  return (
    <Page density="table">
      <PageHeader
        title="POS receipts"
        description="Every till receipt at your stores, newest first. Opens on this month; type a receipt number to find one from any month."
      />
      <FilterRow submitLabel="Show">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Store</span>
          <Select name="store" defaultValue={storeId ?? ''}>
            <option value="">All stores</option>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>{`${s.name} (${s.code})`}</option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">From</span>
          <Input type="date" name="from" defaultValue={from ?? ''} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">To</span>
          <Input type="date" name="to" defaultValue={to ?? ''} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Receipt number</span>
          <Input type="text" name="find" defaultValue={find} maxLength={40} placeholder="LIP-01-000123" autoComplete="off" />
        </label>
      </FilterRow>
      {noMatch ? <Banner tone="info">That is not a receipt number at your stores. It looks like STORE-01-000123 (the store code may be left off).</Banner> : null}
      {result.total === 0 ? (
        <p className="text-sm text-muted">No receipts match.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-surface-border">
          <table className="w-full min-w-[640px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-surface-border bg-canvas text-left">
                <th className="px-4 py-2 font-medium">Receipt</th>
                <th className="px-4 py-2 font-medium">Issued</th>
                <th className="px-4 py-2 text-right font-medium">Total</th>
                <th className="px-4 py-2 font-medium">Note</th>
              </tr>
            </thead>
            <tbody>
              {result.rows.map((r) => (
                <tr key={r.receiptId} className="border-b border-surface-border last:border-0">
                  <td className="px-4 py-2 font-mono">{`${storeById.get(r.storeId)?.code ?? ''}-${pad(r.terminalNo, 2)}-${pad(r.terminalSeq, 6)}`}</td>
                  <td className="px-4 py-2">{formatBusinessDateTime(r.issuedAtDevice, { dateStyle: 'medium', timeStyle: 'short' })}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{formatMoney(add(money(r.total), money(r.chargeTotal)))}</td>
                  <td className="px-4 py-2 text-xs text-muted">{r.offline ? 'Rang offline' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ListPager label="Receipts" page={result.page} pageSize={result.pageSize} total={result.total} hrefFor={(p) => listHref('/sales-days/receipts', keep, p)} />
    </Page>
  );
}
