import Link from 'next/link';
import { requirePageAccess } from '../../../../lib/page-access';
import { peso } from '../../../../lib/format';
import { inboundList } from './lib';
import { Page, PageHeader } from '@/components/shell/Page';
import { Badge, DataTable, FlashBanner } from '@/components/ui';
import { NameLink, OpenLink } from '../../ui';
import { withFlash } from '@/lib/flash';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Shipments to receive — Shareat System' };
export const dynamic = 'force-dynamic';

export default async function InboundShipmentsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string; warning?: string; void?: string }>;
}) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/inventory/deliveries/inbound');
  if (refusal) return refusal;
  const showVoid = sp.void === '1';
  const shipments = await inboundList(actor, showVoid);

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        wrapActions
        title="Shipments to receive"
        description={<>
            Goods another company in your group has sent you. Count what arrived, line by line, and receive it: your stock goes up and the
            amount you owe the sender is recorded in your own books.
          </>}
      />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <Link data-screen-return href="/inventory/deliveries" className={NAV_LINK}>
          Deliveries
        </Link>
      </div>

      <FlashBanner flash={sp} />

      <p className="text-sm text-neutral-600 dark:text-neutral-400">
        {showVoid ? (
          <Link href="/inventory/deliveries/inbound" className={NAV_LINK}>
            Hide cancelled shipments
          </Link>
        ) : (
          <Link href="/inventory/deliveries/inbound?void=1" className={NAV_LINK}>
            Show cancelled shipments
          </Link>
        )}
      </p>

      <DataTable
        label="Shipments to receive"
        rows={shipments}
        rowKey={(s) => s.id}
        emptyWords="Nothing has been sent to you yet."
        columns={[
          { key: 'shipped', header: 'Shipped', cell: (s) => <NameLink href={`/inventory/deliveries/inbound/${s.id}`}>{formatBusinessDayLong(s.shippedOn)}</NameLink> },
          { key: 'status', header: 'Status', phoneRight: true, cell: (s) => <Badge status={s.status} /> },
          { key: 'items', header: 'Items', numeric: true, cell: (s) => s.lines.length },
          { key: 'billed', header: 'Billed', numeric: true, cell: (s) => <span className="font-mono">{peso(s.billedTotal)}</span> },
          { key: 'received', header: 'Received', numeric: true, cell: (s) => <span className="font-mono">{s.receivedTotal !== null ? peso(s.receivedTotal) : '—'}</span> },
          { key: 'open', header: 'Open', phoneBare: true, phoneClass: 'max-md:hidden', cell: (s) => <OpenLink href={`/inventory/deliveries/inbound/${s.id}`} label="Open" name={formatBusinessDayLong(s.shippedOn)} /> },
        ]}
      />
    </Page>
  );
}
