import { listSalaryAdvanceHistory, type AdvanceHistoryRow } from '@shareat/domain';
import { requirePageAccess } from '@/lib/page-access';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { Badge, DataTable, type DataColumn } from '@/components/ui';
import { peso, withOrgPrincipal } from '../lib';

export const metadata = { title: 'My salary advances - Shareat System' };
export const dynamic = 'force-dynamic';

/**
 * `/salary-advances/mine`. T-678 R6/L8: any signed-in staff member may read their OWN advances, repayments and what payroll took, with no capability at all.
 * It reads one person only (the signed-in one): nobody else's list can be reached from here, and the domain refuses it again.
 */
export default async function MySalaryAdvancesPage() {
  const { actor, refusal } = await requirePageAccess('/salary-advances/mine');
  if (refusal) return refusal;
  const history = await withOrgPrincipal(actor.orgId, (tx) => listSalaryAdvanceHistory(tx, actor, { personId: actor.personId, storeId: '' }));
  const columns: DataColumn<AdvanceHistoryRow>[] = [
    { key: 'date', header: 'Date', cell: (r) => r.date, sortValue: (r) => r.date },
    { key: 'what', header: 'What happened', cell: (r) => r.label },
    { key: 'amount', header: 'Amount', numeric: true, cell: (r) => peso(Number(r.amount)), sortValue: (r) => Number(r.amount) },
    { key: 'status', header: 'Status', phoneRight: true, cell: (r) => (r.status ? <Badge tone={r.status === 'Repaid' ? 'success' : r.status === 'Voided' ? 'closed' : 'info'} label={r.status} /> : ''), searchText: (r) => r.status ?? '' },
    { key: 'left', header: 'Still owed', numeric: true, cell: (r) => (r.left ? peso(Number(r.left)) : ''), sortable: false },
    { key: 'reason', header: 'Reason', cell: (r) => r.reason ?? '' },
  ];
  return (
    <Page density="table">
      <div>
        <h1 className="text-2xl font-semibold">My salary advances</h1>
        <PageDescription>The cash advances you were given, what you paid back, and what was taken from your pay. Only you can see this list.</PageDescription>
      </div>
      <p className="text-sm" data-my-advances-owed>
        Still owed on advances: <strong>{peso(Number(history.owed))}</strong>
      </p>
      <DataTable label="My advance history" columns={columns} rows={history.rows} rowKey={(r) => `${r.kind}-${r.date}-${r.amount}-${r.advanceId ?? ''}-${r.label}`} emptyWords="You have no salary advances." noun="entries" pagePrefix="mine" />
    </Page>
  );
}
