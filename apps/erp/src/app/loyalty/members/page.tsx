import { searchLoyaltyMembers, type MemberListItem } from '@shareat/domain';
import { toBusinessDate } from '@shareat/core/datetime';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { Button, DataTable, Field, FlashBanner, FormGrid, Input, type DataColumn } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { withActorPrincipal } from '../../expenses/lib';

export const metadata = { title: 'Loyalty members - Shareat System' };
export const dynamic = 'force-dynamic';

/** `/loyalty/members` (T-734 S2): find a member by phone or name. Staff with `view_loyalty_members` see the full phone. */
export default async function LoyaltyMembersPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; q?: string }> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/loyalty/members');
  if (refusal) return refusal;
  const q = (sp.q ?? '').slice(0, 80);
  const rows = await withActorPrincipal(actor.orgId, actor.personId, (tx) => searchLoyaltyMembers(tx, actor, q));
  const columns: DataColumn<MemberListItem>[] = [
    {
      key: 'name',
      header: 'Member',
      cell: (m) => (
        <a className={NAV_LINK} href={`/loyalty/members/${m.id}`}>
          {m.name}
        </a>
      ),
      sortValue: (m) => m.name,
    },
    { key: 'phone', header: 'Phone', cell: (m) => m.phone, sortValue: (m) => m.phone },
    { key: 'balance', header: 'Points', numeric: true, cell: (m) => m.balance.toLocaleString('en-PH'), sortValue: (m) => m.balance },
    { key: 'held', header: 'Held', numeric: true, cell: (m) => m.held.toLocaleString('en-PH'), sortValue: (m) => m.held },
    { key: 'last', header: 'Last active', cell: (m) => toBusinessDate(new Date(m.lastActivityAt)), sortValue: (m) => new Date(m.lastActivityAt).getTime() },
  ];
  return (
    <Page density="table">
      <div>
        <h1 className="text-2xl font-semibold">Loyalty members</h1>
        <PageDescription>Find a member by phone number or name. Leave it empty to see the most recently active. Open a member to see their points history.</PageDescription>
      </div>
      <FlashBanner flash={sp} />
      <form method="get" className="space-y-4">
        <FormGrid>
          <Field label="Phone or name" width="name">
            <Input name="q" defaultValue={q} autoComplete="off" />
          </Field>
        </FormGrid>
        <Button type="submit" variant="secondary" icon={null}>
          Search
        </Button>
      </form>
      <DataTable label="Loyalty members" columns={columns} rows={rows} rowKey={(m) => m.id} emptyWords="No members match." noun="members" pagePrefix="lmb" />
    </Page>
  );
}
