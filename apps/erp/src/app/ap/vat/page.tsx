import Link from 'next/link';
import { viewingStoreId } from '@/lib/viewing-store';
import { authorize } from '@shareat/auth';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { apRepo } from '@shareat/db';
import { requirePageAccess } from '@/lib/page-access';
import { listStores, peso, withOrgPrincipal } from '../lib';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { Button, Input, LinkRow, RowLink, EmptyNote, Table, Th, Td, NumTd } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Invoices by VAT type and official receipt — Shareat System' };
export const dynamic = 'force-dynamic';

/** T-408 R4. The rows of the grid, in reading order; `null` is "not recorded". */
const TYPES = [
  { key: 'vatable', label: 'Vatable' },
  { key: 'zero_rated', label: 'Zero-rated' },
  { key: 'exempt', label: 'Exempt' },
  { key: 'non_vat', label: 'Non-VAT' },
  { key: null, label: 'Not recorded' },
] as const;
const TYPE_LABEL = new Map<string | null, string>(TYPES.map((t) => [t.key, t.label]));

export default async function VatListPage({ searchParams }: { searchParams: Promise<{ store?: string; month?: string }> }) {
  const sp = await searchParams;
  const { actor, refusal } = await requirePageAccess('/ap/vat');
  if (refusal) return refusal;
  const stores = await listStores(actor.orgId);
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month ?? '') ? sp.month! : toBusinessDate().slice(0, 7);
  // Only a store of this org is ever queried: a garbage or foreign id is treated as "no store chosen" (T-408 audit #2).
  const storeId = (await viewingStoreId(sp.store, stores)) ?? ''; // T-711: ?store= or the top bar's store

  // The gate is the verifier's capability at the chosen store: the manager who checks bills against the paper.
  const data = storeId
    ? await withOrgPrincipal(actor.orgId, async (tx) => {
        await authorize(tx, actor, 'verify_supplier_invoice', { storeId });
        return apRepo.invoicesByVatAndOr(tx, actor.orgId, storeId, month);
      })
    : null;
  const cell = (type: string | null, or: boolean) => data?.groups.find((g) => g.vatType === type && g.isOfficialReceipt === or);

  return (
    <Page density="table">
      <div>
        <Link data-screen-return href="/ap" className={NAV_LINK}>
          Accounts payable
        </Link>
        <h1 className="mt-1 text-2xl font-semibold">Invoices by VAT type and official receipt</h1>
        <PageDescription>
          Supplier invoices for one store and month, by invoice date. Voided invoices are left out. Use it to match the
          paper receipt file.
        </PageDescription>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-4">
        <input type="hidden" name="store" value={storeId} />
        <label className="flex flex-col gap-1 text-xs font-medium text-neutral-600 dark:text-neutral-400">
          Month
          <Input type="month" name="month" defaultValue={month} />
        </label>
        <Button type="submit" variant="secondary">Show</Button>
      </form>

      {!data ? (
        <p className="text-sm text-neutral-500 dark:text-neutral-400">Choose a store to see its invoices.</p>
      ) : (
        <>
          <section className="space-y-2">
            <h2 className="font-medium">Summary</h2>
            <Table label="VAT summary" className="min-w-[600px]">
              <thead>
                <tr>
                  <Th>VAT type</Th>
                  <Th>Official receipt</Th>
                  <Th>Not an official receipt</Th>
                </tr>
              </thead>
              <tbody>
                {TYPES.map((t) => (
                  <tr key={t.label}>
                    <Td>{t.label}</Td>
                    {[true, false].map((or) => {
                      const c = cell(t.key, or);
                      return (
                        <Td key={String(or)} className="font-mono text-xs tabular-nums">
                          {c ? (
                            <>
                              {c.count} {c.count === 1 ? 'invoice' : 'invoices'} · total {peso(c.total)}
                              {c.vat != null && <> · VAT {peso(c.vat)}</>}
                            </>
                          ) : (
                            '—'
                          )}
                        </Td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </Table>
          </section>

          <section className="space-y-2">
            <h2 className="font-medium">Invoices</h2>
            {data.invoices.length > 0 ? (
              <Table label="Invoices" className="min-w-[720px]">
                <thead>
                  <tr>
                    <Th>Date</Th>
                    <Th>Supplier</Th>
                    <Th>Invoice no.</Th>
                    <Th numeric>Total</Th>
                    <Th numeric>VAT</Th>
                    <Th>VAT type</Th>
                    <Th>Official receipt</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.invoices.map((i) => (
                    <LinkRow key={i.id}>
                      <Td>{formatBusinessDayLong(i.invoiceDate)}</Td>
                      <Td>{i.supplierName}</Td>
                      <Td>
                        <RowLink href={`/ap/invoices/${i.id}`}>
                          {i.invoiceNo ?? i.id.slice(0, 8)}
                        </RowLink>
                      </Td>
                      <NumTd className="font-mono">{peso(i.totalAmount)}</NumTd>
                      <NumTd className="font-mono">{i.vatAmount != null ? peso(i.vatAmount) : '—'}</NumTd>
                      <Td>{TYPE_LABEL.get(i.vatType)}</Td>
                      <Td>{i.isOfficialReceipt ? 'Yes' : 'No'}</Td>
                    </LinkRow>
                  ))}
                </tbody>
              </Table>
            ) : (
              <EmptyNote>No invoices for this store and month.</EmptyNote>
            )}
          </section>
        </>
      )}
    </Page>
  );
}
