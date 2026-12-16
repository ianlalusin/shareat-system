import { searchLoyaltyMembers } from '@shareat/domain';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { FlashBanner } from '@/components/ui';
import { withActorPrincipal } from '../../expenses/lib';
import { MemberSearch } from './MemberSearch';

export const metadata = { title: 'Loyalty members - Shareat System' };
export const dynamic = 'force-dynamic';

/**
 * `/loyalty/members` (T-734 S2): find a member by phone or name. Staff with `view_loyalty_members` see the full phone. The search itself is a POST (a server action in
 * MemberSearch): a phone number is never put in the address, so it stays out of history and logs. This page only lists the most recently active.
 */
export default async function LoyaltyMembersPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/loyalty/members');
  if (refusal) return refusal;
  const rows = await withActorPrincipal(actor.orgId, actor.personId, (tx) => searchLoyaltyMembers(tx, actor, ''));
  return (
    <Page density="table">
      <div>
        <h1 className="text-2xl font-semibold">Loyalty members</h1>
        <PageDescription>Find a member by phone number or name. Leave it empty to see the most recently active. Open a member to see their points history.</PageDescription>
      </div>
      <FlashBanner flash={sp} />
      <MemberSearch initial={rows} />
    </Page>
  );
}
