import { can } from '@shareat/auth';
import { organizationsRepo, posV2Repo, storesRepo } from '@shareat/db';
import { RECEIPT_REVIEW_CAPABILITIES, receiptIdentityOf } from '@shareat/domain';
import { addDays, formatBusinessDateTime, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { formatMoney, money, add } from '@shareat/core/money';
import { storeListScope } from '@/lib/store-scope';
import { StoreNotAvailable } from '@/lib/page-access';
import { withOrgPrincipal } from '../../expenses/lib';
import { Page, PageHeader } from '@/components/shell/Page';
import { FilterRow } from '@/components/FilterRow';
import { Banner, Input, EmptyNote } from '@/components/ui';
import { ListPager } from '@/components/ListPager';
import { readQ } from '@/lib/search';
import { listHref, lookupRange, monthRange, readListParams } from '@/lib/list-params';
import { manilaDayStart, parseReceiptNo } from './receipt-no';
import { PosReceiptsTable, type PosReceiptListRow, type PosReceiptStoreMeta } from './PosReceiptsTable';

export const metadata = { title: 'POS receipts — Shareat System' };
export const dynamic = 'force-dynamic';

const pad = (n: number, w: number) => String(n).padStart(w, '0');

/**
 * T-737 S3: every POS receipt of the stores this person reads, a page of 50 at a time from the database, newest first.
 * Store (from the top bar) + date range (default: this month) and an exact receipt-number lookup (`find`, e.g. LIP-01-000123 or 01-000123). A receipt number looked up is found
 * whatever month it is in, unless the person also set a date range. Same gate as the sales days list.
 */
export default async function PosReceiptsListPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const month = monthRange(toBusinessDate());
  const sp = readListParams(raw, ['store'], month);
  const scope = await storeListScope('/sales-days/receipts', sp.filters.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores } = scope;
  const storeId = scope.storeId;

  const find = readQ(raw.find).slice(0, 40);
  const parsed = find ? parseReceiptNo(find) : null;
  // A number looked up searches every month unless the person narrowed the dates themselves (the form's pre-filled month is not narrowing).
  const { from, to } = lookupRange({ q: find, from: sp.from, to: sp.to, rangeDefaulted: sp.rangeDefaulted }, month);

  // T-771 S3: a store code typed in the number is a store the viewer holds (it then wins over the top bar's store) or the one-sentence refusal; never a quiet other store.
  const codeStore = parsed?.storeCode ? stores.find((s) => s.code.toUpperCase() === parsed.storeCode) : undefined;
  if (parsed?.storeCode && !codeStore) return <StoreNotAvailable />;
  const noMatch = find !== '' && parsed === null;
  const data = noMatch
    ? { result: { rows: [], total: 0, page: 1, pageSize: 50 }, storeMetaById: {} as Record<string, PosReceiptStoreMeta> }
    : await withOrgPrincipal(actor.orgId, async (tx) => {
        const result = await posV2Repo.listReceiptsPage(tx, actor.orgId, {
          storeIds: stores.map((s) => s.id),
          storeId: codeStore?.id ?? storeId,
          fromAt: from ? manilaDayStart(from) : undefined,
          toAt: to ? manilaDayStart(addDays(parseBusinessDate(to), 1)) : undefined,
          match: parsed ? { terminalNo: parsed.terminalNo, terminalSeq: parsed.terminalSeq } : undefined,
          page: sp.page,
        });
        const storeMetaById: Record<string, PosReceiptStoreMeta> = {};
        if (result.rows.length > 0) {
          const vatRegistered = (await posV2Repo.getOrgTaxType(tx, actor.orgId)) === 'vat';
          const org = await organizationsRepo.identityOf(tx, actor.orgId);
          const uniqueStoreIds = [...new Set(result.rows.map((r) => r.storeId))];
          for (const sid of uniqueStoreIds) {
            const store = await storesRepo.getById(tx, actor.orgId, sid);
            const posStore = await posV2Repo.getPosStore(tx, actor.orgId, sid);
            const canReprint = await can(tx, actor, 'record_sale', { storeId: sid });
            // Reading the paper: any of record_sale / submit_sales_day / verify_sales_day (the page itself opens for the last two).
            let canPreview = false;
            for (const cap of RECEIPT_REVIEW_CAPABILITIES) if (!canPreview && (await can(tx, actor, cap, { storeId: sid }))) canPreview = true;
            const canFix = await can(tx, actor, 'approve_pos_correction', { storeId: sid });
            storeMetaById[sid] = {
              context: {
                storeName: store?.name ?? 'Store',
                vatRegistered,
                identity: org && store ? receiptIdentityOf(org, store) : undefined,
                mode: posStore?.mode,
              },
              canPreview,
              canReprint,
              canFix,
            };
          }
        }
        return { result, storeMetaById };
      });
  const { result, storeMetaById } = data;
  const storeById = new Map(stores.map((s) => [s.id, s]));
  const rows: PosReceiptListRow[] = result.rows.map((r) => ({
    receiptId: r.receiptId,
    storeId: r.storeId,
    receiptNo: `${storeById.get(r.storeId)?.code ?? ''}-${pad(r.terminalNo, 2)}-${pad(r.terminalSeq, 6)}`,
    issuedLabel: formatBusinessDateTime(r.issuedAtDevice, { dateStyle: 'medium', timeStyle: 'short' }),
    totalLabel: formatMoney(add(money(r.total), money(r.chargeTotal))),
    offline: r.offline,
  }));
  const keep = { store: storeId, find: find || undefined, from: sp.from ?? '', to: sp.to ?? '' };

  return (
    <Page density="table">
      <PageHeader
        title="POS receipts"
        description="Every till receipt at your stores, newest first. Opens on this month; type a receipt number to find one from any month."
      />
      <FilterRow submitLabel="Show">
        {/* T-711: the store comes from the top bar (?store=); this form only carries it. */}
        {storeId ? <input type="hidden" name="store" value={storeId} /> : null}
        <label className="flex flex-col gap-2">
          <span className="text-xs font-medium text-muted">From</span>
          <Input type="date" name="from" defaultValue={sp.from ?? ''} />
        </label>
        <label className="flex flex-col gap-2">
          <span className="text-xs font-medium text-muted">To</span>
          <Input type="date" name="to" defaultValue={sp.to ?? ''} />
        </label>
        <label className="flex flex-col gap-2">
          <span className="text-xs font-medium text-muted">Receipt number</span>
          <Input type="text" name="find" defaultValue={find} maxLength={40} placeholder="LIP-01-000123" autoComplete="off" />
        </label>
      </FilterRow>
      {noMatch ? <Banner tone="info">That is not a receipt number at your stores. It looks like STORE-01-000123 (the store code may be left off).</Banner> : null}
      {result.total === 0 ? (
        <EmptyNote>No receipts match.</EmptyNote>
      ) : (
        <PosReceiptsTable rows={rows} storeMetaById={storeMetaById} />
      )}
      <ListPager label="Receipts" page={result.page} pageSize={result.pageSize} total={result.total} hrefFor={(p) => listHref('/sales-days/receipts', keep, p, ['from', 'to'])} />
    </Page>
  );
}
