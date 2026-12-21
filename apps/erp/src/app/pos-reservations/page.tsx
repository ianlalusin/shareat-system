import { formatBusinessDateTime } from '@shareat/core/datetime';
import { storePageScope } from '@/lib/store-scope';
import { add, money } from '@shareat/core/money';
import { listReservationsForOffice } from '@shareat/domain';
import { peso } from '../../lib/format';
import { listStores, withOrgPrincipal } from '../expenses/lib';
import { requirePageAccess } from '../../lib/page-access';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { Banner, NumTd, Table, Td, Th } from '@/components/ui';

export const metadata = { title: 'POS reservations — Shareat System' };
export const dynamic = 'force-dynamic';

/** T-628: the office's read-only view of the POS table reservations and the deposits held per store. Editing stays on the POS (Reservations tab). `approve_pos_correction` at the store. */
export default async function PosReservationsPage({ searchParams }: { searchParams: Promise<{ store?: string }> }) {
  const sp = await searchParams;
  // T-771 S1: the top-bar store, or one honest sentence; the stores are where this viewer holds approve_pos_correction.
  const scope = await storePageScope('/pos-reservations', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores, storeId: viewing } = scope;
  const store = stores.find((s) => s.id === viewing);
  const rows = store ? (await withOrgPrincipal(actor.orgId, (tx) => listReservationsForOffice(tx, actor, { storeId: store.id }))).reservations : [];
  const held = rows.reduce((a, r) => add(a, money(r.held)), money('0'));
  return (
    <Page density="table">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold">POS reservations</h1>
        <PageDescription>Tables held for customers and the deposits held for them, per store. Read-only: reservations are taken, seated and settled on the POS tablet.</PageDescription>
      </header>
      {rows.length === 0 ? <Banner tone="info">No reservations in the last 30 days or coming up.</Banner> : null}
      {rows.length > 0 ? (
        <>
          <p className="text-sm text-muted">Deposits held now: <strong>{peso(held)}</strong></p>
          <Table dense>
            <thead>
              <tr>
                <Th>Customer</Th>
                <Th>Guests</Th>
                <Th>When</Th>
                <Th>Status</Th>
                <Th align="right">Deposit held</Th>
                <Th>Booked by</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <Td>{r.customerName}</Td>
                  <Td>{r.partySize}</Td>
                  <Td>{formatBusinessDateTime(new Date(r.reservedFor))}</Td>
                  <Td>{r.status.replace('_', '-')}</Td>
                  <NumTd>{peso(r.held)}</NumTd>
                  <Td>{r.createdByName}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      ) : null}
    </Page>
  );
}
