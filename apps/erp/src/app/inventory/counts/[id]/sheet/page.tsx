import Link from 'next/link';
import { notFound } from 'next/navigation';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { getCountSessionDetail } from '../../lib';
import { requirePageAccess } from '../../../../../lib/page-access';
import { recordInScope } from '../../../../../lib/store-scope';
import { Page } from '@/components/shell/Page';
import { NAV_LINK } from '@/components/action-link';
import { PrintButton } from '@/components/PrintButton';
import { CountSheet } from '@/components/stock-count/CountSheet';

export const metadata = { title: 'Count sheet, print — Shareat System' };
export const dynamic = 'force-dynamic';

/** T-783: the everyday count on paper, one pack per room. Blind: no expected or typed quantity is handed to the sheet. */
export default async function CountPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, refusal } = await requirePageAccess(`/inventory/counts/${id}`);
  if (refusal) return refusal;
  const detail = await getCountSessionDetail(actor.orgId, id);
  if (!detail || !(await recordInScope(actor, `/inventory/counts/${id}`, detail.storeId))) notFound();

  return (
    <Page density="table">
      <div className="no-print">
        <Link data-screen-return href={`/inventory/counts/${detail.id}`} className={NAV_LINK}>
          Back to the count
        </Link>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-neutral-600 dark:text-neutral-400">Prints on A4 portrait.</p>
          <PrintButton />
        </div>
      </div>
      <CountSheet
        storeName={detail.storeName}
        date={formatBusinessDayLong(detail.countedOn)}
        packs={detail.rooms.map((r) => ({
          room: { id: r.id, code: r.code, name: r.name },
          items: r.items.map(({ id, code, name, baseUnit, category, purchaseHint }) => ({ id, code, name, baseUnit, category, purchaseHint })),
        }))}
      />
    </Page>
  );
}
