import { requirePageAccess, StoreNotAvailable } from '@/lib/page-access';
import { Page } from '@/components/shell/Page';
import { Online } from '../_online/Online';
import { storeRefused } from '../lib';

export const metadata = { title: 'Online orders — Shareat POS' };
export const dynamic = 'force-dynamic';

/** T-778 WO-7a: /pos/online needs `record_sale` (it rides on '/pos' by prefix). The list and every write go through the `/api/pos/online/*` doors, which check again. */
export default async function PosOnlinePage({ searchParams }: { searchParams: Promise<{ storeId?: string }> }) {
  const { actor, refusal } = await requirePageAccess('/pos/online');
  if (refusal) return refusal;
  const { storeId } = await searchParams;
  if (await storeRefused(actor, storeId, 'record_sale')) return <StoreNotAvailable />;
  return (
    <Page density="table" className="space-y-4 sm:px-0">
      <Online />
    </Page>
  );
}
