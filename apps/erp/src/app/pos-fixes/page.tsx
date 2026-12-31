import { compare, money, ZERO } from '@shareat/core/money';
import { formatBusinessDateTime, toBusinessDate } from '@shareat/core/datetime';
import { findSalesReceiptByNo, listDayCloses, listPendingApprovals, listPosQuarantine, listWalletPaymentsToCheck } from '@shareat/domain';
import { viewingStoreFor } from '@/lib/viewing-store-page';
import { withOrgPrincipal } from '../expenses/lib';
import { heldStoresFor } from '../../lib/held-stores';
import { plainRefusalReason, REFUSED_KIND_NOUN } from '../../lib/refusal-text';
import { requirePageAccess, StoreNotAvailable } from '../../lib/page-access';
import { Page } from '@/components/shell/Page';
import { Banner } from '@/components/ui';
import { WalletChecks } from '../pos/receipts/WalletChecks';
import { checkWalletPaymentFixAction } from './actions';
import { DaysNotSent, type UnsentDay } from './DaysNotSent';
import { SetAside, type SetAsideEvent } from './SetAside';
import { WaitingApprovals, type WaitingApproval } from './WaitingApprovals';
import { WrongPaymentMethod, type FixableReceipt } from './WrongPaymentMethod';

export const metadata = { title: 'POS fixes — Shareat System' };
export const dynamic = 'force-dynamic';

/** The tablet's own total of a sale, and only when it reads as an amount: the rest of the payload never leaves the server. */
function saleAmount(kind: string, payload: unknown): string | null {
  const total = kind === 'sale.completed' ? (payload as { device?: { total?: unknown } } | null)?.device?.total : null;
  return typeof total === 'string' && /^\d+(\.\d{1,2})?$/.test(total) ? total : null;
}

/**
 * W-01 S1: the office's doors for the post-sale fixes a manager used to make only on the POS tablet - check a wallet payment, settle a set-aside sale, resend a day to v1, fix a wrong payment method.
 * `approve_pos_correction` at the store; the store is the top bar's (or `?store=`). Every judgement is the domain's; this page only lists and asks.
 */
export default async function PosFixesPage({ searchParams }: { searchParams: Promise<{ store?: string; find?: string }> }) {
  const { actor, refusal } = await requirePageAccess('/pos-fixes');
  if (refusal) return refusal;
  const sp = await searchParams;
  const find = (sp.find ?? '').trim().slice(0, 40);
  // T-742 audit N3: only the stores where this person can approve a correction - a store they cannot act at is not offered. None at all: the normal no-access card.
  const stores = await withOrgPrincipal(actor.orgId, (tx) => heldStoresFor(tx, actor, ['approve_pos_correction']));
  if (stores.length === 0) return <StoreNotAvailable />;
  // T-771 S1: the top-bar store, or one honest sentence when this viewer does not hold this page's word there.
  const vs = await viewingStoreFor(actor, sp.store, stores);
  if ('refusal' in vs) return vs.refusal;
  const viewing = vs.storeId;
  const store = stores.find((s) => s.id === viewing);
  const data = store
    ? await withOrgPrincipal(actor.orgId, async (tx) => {
        const storeId = store.id;
        const waiting = await listPendingApprovals(tx, actor, { storeId });
        const setAside = await listPosQuarantine(tx, actor, { storeId });
        const checks = await listWalletPaymentsToCheck(tx, actor, { storeId });
        const closes = (await listDayCloses(tx, actor, { storeId, limit: 31 })).closes;
        const found = find === '' ? null : await findSalesReceiptByNo(tx, actor, { storeId, receiptNo: find });
        return { waiting, setAside, checks, closes, found };
      })
    : null;
  // busiest-first: the waiting approvals (a cashier is standing at the till for each one).
  const waiting: WaitingApproval[] = (data?.waiting ?? []).map((w) => ({
    id: w.id, kind: w.kind, subject: w.summary.receiptNo ?? (w.summary.reservedFor ? `Booked for ${formatBusinessDateTime(new Date(w.summary.reservedFor), { dateStyle: 'medium', timeStyle: 'short' })}${w.summary.partySize ? ` · ${w.summary.partySize} ${w.summary.partySize === 1 ? 'guest' : 'guests'}` : ''}` : ''), amount: w.summary.amount, reason: w.summary.reason, askedAt: formatBusinessDateTime(w.requestedAt, { dateStyle: 'medium', timeStyle: 'short' }),
  }));
  const setAside: SetAsideEvent[] = [...(data?.setAside ?? [])]
    .sort((a, b) => a.occurredAtDevice.getTime() - b.occurredAtDevice.getTime())
    .map((e) => {
      const noun = REFUSED_KIND_NOUN[e.kind] ?? 'change';
      return {
        id: e.id, when: formatBusinessDateTime(e.occurredAtDevice, { dateStyle: 'medium', timeStyle: 'short' }), what: noun.charAt(0).toUpperCase() + noun.slice(1),
        who: e.personName ?? 'Not on the staff list', amount: saleAmount(e.kind, e.payload), why: e.error ? plainRefusalReason(e.error).replace(/ \([0-9a-f-]{36}\)/i, '') : '',
      };
    });
  const today = toBusinessDate();
  const unsent: UnsentDay[] = (data?.closes ?? []).flatMap((c): UnsentDay[] =>
    c.v1Status === 'failed' ? [{ businessDate: c.businessDate, zNo: c.zNo, grossTotal: c.grossTotal, status: 'failed' }]
    : c.v1Status === 'pending' && c.businessDate < today ? [{ businessDate: c.businessDate, zNo: c.zNo, grossTotal: c.grossTotal, status: 'pending' }]
    : [],
  );
  const fixable: FixableReceipt[] | null = data?.found
    ? data.found.receipts
        .filter((r) => r.canCorrect && r.payments.some((p) => compare(money(p.left), ZERO) > 0))
        .map((r) => ({ receiptId: r.receiptId, receiptNo: r.receiptNo, when: formatBusinessDateTime(r.issuedAtDevice, { dateStyle: 'medium', timeStyle: 'short' }), total: r.total, paidBy: r.tenders, payments: r.payments }))
    : null;
  return (
    <Page density="table" title="POS fixes" description="What a manager can put right from the office: check a wallet payment, settle a set-aside sale, resend a closed day to v1, fix a payment method. Each fix is recorded under your name.">
      {!store || !data ? (
        <Banner tone="info">Choose a store in the top bar.</Banner>
      ) : (
        <>
          <WaitingApprovals storeId={store.id} items={waiting} />
          <SetAside storeId={store.id} items={setAside} />
          <WalletChecks
            storeId={store.id}
            payments={data.checks.payments.map((p) => ({ paymentId: p.paymentId, receiptNo: p.receiptNo, when: formatBusinessDateTime(p.issuedAtDevice, { dateStyle: 'medium', timeStyle: 'short' }), tenderName: p.tenderName, amount: p.amount, referenceNo: p.referenceNo }))}
            check={checkWalletPaymentFixAction}
          />
          <DaysNotSent storeId={store.id} days={unsent} />
          <WrongPaymentMethod storeId={store.id} find={find} receipts={fixable} tenders={data.found?.tenders ?? []} />
        </>
      )}
    </Page>
  );
}
