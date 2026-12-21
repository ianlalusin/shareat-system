import { listFeedbackAlerts } from '@shareat/domain';
import { requirePageAccess, StoreNotAvailable } from '@/lib/page-access';
import { Page } from '@/components/shell/Page';
import { Banner } from '@/components/ui';
import { withOrgPrincipal } from '../../expenses/lib';
import { effectiveStore, pairingInOrg, storeRefused } from '../lib';
import { FeedbackAlerts } from '../_feedback/FeedbackAlerts';

export const metadata = { title: 'Feedback — Shareat POS' };
export const dynamic = 'force-dynamic';

const time = (d: Date) => d.toLocaleString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' });

/**
 * T-731 S3: /pos/feedback needs `manage_diner_feedback` (a manager; a cashier never sees the tab). The store's UNACKNOWLEDGED low-star diner feedback, longest-waiting first;
 * a manager acknowledges each one. The list refreshes itself while the page is open.
 */
export default async function PosFeedbackPage({ searchParams }: { searchParams: Promise<{ storeId?: string }> }) {
  const { actor, refusal } = await requirePageAccess('/pos/feedback');
  if (refusal) return refusal;
  const { storeId: requested } = await searchParams;
  if (await storeRefused(actor, requested, 'manage_diner_feedback')) return <StoreNotAvailable />;
  const data = await withOrgPrincipal(actor.orgId, async (tx) => {
    const { storeId } = effectiveStore(await pairingInOrg(tx, actor), requested);
    if (!storeId) return null;
    return { storeId, ...(await listFeedbackAlerts(tx, actor, { storeId })) };
  });
  if (!data) {
    return (
      <Page density="table">
        <Banner full tone="info">Choose a store to see its feedback alerts.</Banner>
      </Page>
    );
  }
  const rows = data.alerts.map((a) => ({ id: a.id, table: a.tableLabel, rating: a.rating, suggestion: a.suggestion, name: a.name, when: time(a.createdAt) }));
  return (
    <Page density="table">
      <div>
        <h1 className="text-2xl font-semibold">Feedback to look at</h1>
        <p className="text-sm text-muted">Low-star feedback from diners that nobody has acknowledged yet. Talk to the table if they are still here, then tap Acknowledge.</p>
      </div>
      <FeedbackAlerts storeId={data.storeId} rows={rows} />
    </Page>
  );
}
