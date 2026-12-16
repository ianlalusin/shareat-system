import { loadLoyaltyAdmin, type RewardView } from '@shareat/domain';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { peso } from '@/lib/format';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { Badge, DataTable, FlashBanner, Select, type DataColumn } from '@/components/ui';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { NAV_LINK } from '@/components/action-link';
import { withActorPrincipal } from '../expenses/lib';
import { RewardForm } from './RewardForm';
import { storeSwitchAction } from './actions';

export const metadata = { title: 'Loyalty - Shareat System' };
export const dynamic = 'force-dynamic';

interface StoreRow {
  id: string;
  name: string;
  enabled: boolean;
}
interface RuleRow {
  key: string;
  label: string;
  value: string;
}

/**
 * `/loyalty` (T-734 S2): the points programme. The rewards diners can claim, which stores run it, the month's numbers, and the rule values in force. The earn rate, the code
 * minutes, the master switch and the sign-in limits are Business rules (Settings > Business rules > Loyalty) so each change is dated and audited; this page shows them.
 */
export default async function LoyaltyPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/loyalty');
  if (refusal) return refusal;
  const view = await withActorPrincipal(actor.orgId, actor.personId, (tx) => loadLoyaltyAdmin(tx, actor));
  const storesById = new Map(view.stores.map((s) => [s.id, s.name]));
  const where = (r: RewardView): string => {
    if (r.onlyAtStoreIds.length === 0 && r.optedOutStoreIds.length === 0) return 'Every store';
    const only = r.onlyAtStoreIds.length > 0 ? `Only ${r.onlyAtStoreIds.map((s) => storesById.get(s) ?? '?').join(', ')}` : 'Every store';
    return r.optedOutStoreIds.length > 0 ? `${only}; not ${r.optedOutStoreIds.map((s) => storesById.get(s) ?? '?').join(', ')}` : only;
  };

  const rewardColumns: DataColumn<RewardView>[] = [
    { key: 'name', header: 'Reward', cell: (r) => r.name, sortValue: (r) => r.name },
    { key: 'takes', header: 'Takes off', numeric: true, cell: (r) => (r.kind === 'fixed' ? peso(r.value) : `${Number(r.value)}%`), sortValue: (r) => Number(r.value) },
    { key: 'points', header: 'Points', numeric: true, cell: (r) => r.pointsCost.toLocaleString('en-PH'), sortValue: (r) => r.pointsCost },
    { key: 'visit', header: 'Per visit', numeric: true, cell: (r) => String(r.maxPerVisit), sortValue: (r) => r.maxPerVisit },
    { key: 'cap', header: 'Store limit', numeric: true, cell: (r) => (r.maxClaimsPerStore == null ? 'None' : String(r.maxClaimsPerStore)), sortValue: (r) => r.maxClaimsPerStore ?? 0 },
    { key: 'where', header: 'Where', cell: where, sortValue: where },
    { key: 'status', header: 'Status', filter: 'values', cell: (r) => <Badge tone={r.active ? 'success' : 'closed'} label={r.active ? 'On' : 'Off'} />, filterValue: (r) => (r.active ? 'On' : 'Off') },
    { key: 'edit', header: '', cell: (r) => <RewardForm reward={r} stores={view.stores} /> },
  ];
  const storeColumns: DataColumn<StoreRow>[] = [
    { key: 'store', header: 'Store', cell: (s) => s.name, sortValue: (s) => s.name },
    { key: 'status', header: 'Loyalty', cell: (s) => <Badge tone={s.enabled ? 'success' : 'closed'} label={s.enabled ? 'On' : 'Off'} />, sortValue: (s) => (s.enabled ? 1 : 0) },
    {
      key: 'switch',
      header: '',
      cell: (s) => (
        <form action={storeSwitchAction} className="flex items-center gap-2">
          <input type="hidden" name="store" value={s.id} />
          <Select name="enabled" defaultValue={s.enabled ? 'on' : 'off'} aria-label={`Loyalty at ${s.name}`}>
            <option value="on">On</option>
            <option value="off">Off</option>
          </Select>
          <SubmitButton variant="secondary" icon={null}>
            Save
          </SubmitButton>
        </form>
      ),
    },
  ];
  const r = view.rules;
  const ruleRows: RuleRow[] = [
    { key: 'enabled', label: 'Loyalty programme', value: r.enabled ? 'On' : 'Off' },
    { key: 'earn', label: 'Pesos spent for 1 point', value: peso(r.pesosPerPoint) },
    { key: 'minutes', label: 'A code holds the points for', value: `${r.codeMinutes} minutes` },
    { key: 'delete', label: 'Delete members who stay inactive', value: r.inactiveDeleteEnabled ? 'On' : 'Off' },
    { key: 'tries', label: 'Wrong sign-in tries allowed', value: `${r.loginMaxTries} in ${r.loginWindowMinutes} minutes, then a ${r.loginPauseMinutes} minute pause` },
  ];
  const ruleColumns: DataColumn<RuleRow>[] = [
    { key: 'label', header: 'Rule', cell: (x) => x.label },
    { key: 'value', header: 'Now', cell: (x) => x.value },
  ];
  const s = view.summary;
  const summaryRows = [
    { key: 'members', label: 'Members', value: s.members.toLocaleString('en-PH') },
    { key: 'out', label: 'Points outstanding', value: s.pointsOutstanding.toLocaleString('en-PH') },
    { key: 'earned', label: 'Points earned this month', value: s.earnedThisMonth.toLocaleString('en-PH') },
    { key: 'redeemed', label: 'Points spent this month', value: s.redeemedThisMonth.toLocaleString('en-PH') },
    { key: 'discount', label: 'Discount given this month', value: peso(s.discountCentavosThisMonth / 100) },
  ];

  return (
    <Page density="table">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Loyalty</h1>
          <PageDescription>
            Diners earn points on what they pay and spend them on the rewards below. One balance works at every store that has loyalty on. The earn rate and the other rules are in{' '}
            <a className={NAV_LINK} href="/settings/business-rules">
              Business rules
            </a>
            . The members are on{' '}
            <a className={NAV_LINK} href="/loyalty/members">
              Members
            </a>
            . Linking a loyalty member to a customer account is not part of this yet.
          </PageDescription>
        </div>
        <RewardForm stores={view.stores} />
      </div>

      <FlashBanner flash={sp} />

      <DataTable label="Rewards" columns={rewardColumns} rows={[...view.rewards]} rowKey={(x) => x.id} emptyWords="No rewards yet. Use Add reward." noun="rewards" pagePrefix="lr" />

      <section className="space-y-4">
        <h2 className="text-lg font-medium">Stores</h2>
        <DataTable label="Loyalty by store" columns={storeColumns} rows={[...view.stores]} rowKey={(x) => x.id} emptyWords="No stores." noun="stores" pagePrefix="ls" />
      </section>

      <section className="space-y-4">
        <h2 className="text-lg font-medium">This month and the rules</h2>
        <DataTable label="Programme numbers" columns={[{ key: 'label', header: 'Figure', cell: (x: { label: string; value: string }) => x.label }, { key: 'value', header: 'Now', numeric: true, cell: (x: { label: string; value: string }) => x.value }]} rows={summaryRows} rowKey={(x) => x.key} emptyWords="Nothing yet." noun="figures" pagePrefix="lm" />
        <DataTable label="Loyalty rules" columns={ruleColumns} rows={ruleRows} rowKey={(x) => x.key} emptyWords="No rules." noun="rules" pagePrefix="lu" />
      </section>
    </Page>
  );
}
