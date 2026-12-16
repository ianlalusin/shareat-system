import { can } from '@shareat/auth';
import { loadLoyaltyMember } from '@shareat/domain';
import { toBusinessDate } from '@shareat/core/datetime';
import { notFound } from 'next/navigation';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { Badge, ConfirmDestructive, DataTable, FlashBanner, type DataColumn } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { withActorPrincipal } from '../../../expenses/lib';
import { AdjustForm } from '../AdjustForm';
import { ResetPassword } from '../ResetPassword';
import { deleteMemberAction } from '../actions';

export const dynamic = 'force-dynamic';

type Ledger = { id: string; kind: string; points: number; storeId: string | null; reason: string | null; createdAt: Date };
type Live = { id: string; rewardName: string; pointsCost: number; status: string; expiresAt: Date };

const KIND: Record<string, string> = {
  earn: 'Earned on a bill',
  redeem: 'Spent on a reward',
  reverse_earn: 'Taken back after a refund',
  return_redeem: 'Returned after a void or refund',
  adjust: 'Changed by hand',
  transfer_in: 'Moved in',
  transfer_out: 'Moved out',
  v1_opening: 'Brought from the old system',
};

/** One member (T-734 S2): profile, points history, live codes (never the code text), and the owner's and manager's actions. */
export default async function LoyaltyMemberPage({ params, searchParams }: { params: Promise<{ memberId: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const sp = await withFlash(searchParams);
  const { memberId } = await params;
  const { actor, refusal } = await requirePageAccess('/loyalty/members');
  if (refusal) return refusal;
  const { member, mayAdjust, mayManage } = await withActorPrincipal(actor.orgId, actor.personId, async (tx) => ({
    member: await loadLoyaltyMember(tx, actor, memberId),
    mayAdjust: await can(tx, actor, 'adjust_loyalty_points', {}),
    mayManage: await can(tx, actor, 'manage_loyalty', {}),
  }));
  if (!member) notFound();

  const ledgerColumns: DataColumn<Ledger>[] = [
    { key: 'when', header: 'Date', cell: (r) => toBusinessDate(new Date(r.createdAt)), sortValue: (r) => new Date(r.createdAt).getTime() },
    { key: 'kind', header: 'What', filter: 'values', cell: (r) => KIND[r.kind] ?? r.kind, filterValue: (r) => KIND[r.kind] ?? r.kind },
    { key: 'points', header: 'Points', numeric: true, cell: (r) => (r.points > 0 ? `+${r.points}` : String(r.points)), sortValue: (r) => r.points },
    { key: 'why', header: 'Note', cell: (r) => r.reason ?? '' },
  ];
  const liveColumns: DataColumn<Live>[] = [
    { key: 'reward', header: 'Reward', cell: (c) => c.rewardName },
    { key: 'points', header: 'Points held', numeric: true, cell: (c) => String(c.pointsCost), sortValue: (c) => c.pointsCost },
    { key: 'status', header: 'State', cell: (c) => <Badge tone={c.status === 'applied' ? 'progress' : 'info'} label={c.status === 'applied' ? 'On a bill' : 'Waiting'} /> },
    { key: 'ends', header: 'Runs out', cell: (c) => new Date(c.expiresAt).toLocaleTimeString('en-PH', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Manila' }) },
  ];

  return (
    <Page density="table" view="detail" sectioned>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">{member.name}</h1>
          <PageDescription>
            {member.phone}. {member.balance.toLocaleString('en-PH')} points, {member.held.toLocaleString('en-PH')} held for a code.{' '}
            <a className={NAV_LINK} href="/loyalty/members">
              All members
            </a>
          </PageDescription>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          {mayAdjust ? <AdjustForm memberId={member.id} /> : null}
          {mayManage ? <ResetPassword memberId={member.id} /> : null}
          {mayManage ? (
            <form action={deleteMemberAction}>
              <input type="hidden" name="memberId" value={member.id} />
              <ConfirmDestructive tier="retype" label="Delete member" expectedName={member.name} consequence="Delete this member? Their name, phone and sign-in are removed. The points history stays as numbers only. This cannot be undone." />
            </form>
          ) : null}
        </div>
      </div>
      <FlashBanner flash={sp} />
      <section className="space-y-4">
        <h2 className="text-lg font-medium">Live codes</h2>
        <DataTable label="Live codes" columns={liveColumns} rows={[...member.liveCodes]} rowKey={(c) => c.id} emptyWords="No live codes." noun="codes" pagePrefix="lc" />
      </section>
      <section className="space-y-4">
        <h2 className="text-lg font-medium">Points history</h2>
        <DataTable label="Points history" columns={ledgerColumns} rows={[...member.ledger]} rowKey={(r) => r.id} emptyWords="No points yet." noun="entries" pagePrefix="ll" />
      </section>
    </Page>
  );
}
