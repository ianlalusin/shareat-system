'use client';

/**
 * W-01 S1 - "Wrong payment method" from the office: look a receipt up by its printed number, then the POS dialog (`CorrectPayment`) opens with the office submit instead of the
 * tablet's fetch. The dialog makes one request id per opening, so a retry after a lost answer is the same correction. No PIN: the page is for a person who already holds the
 * right (`canApprove` is always true here) and the server refuses anyone else.
 */
import { Table, Td, Th } from '@/components/ui';
import { peso } from '@/lib/format';
import { CorrectPayment, type CorrectionPayment, type CorrectionTender, type PostCorrection } from '../pos/receipts/CorrectPayment';
import { recordTenderCorrectionFixAction } from './actions';

export interface FixableReceipt {
  receiptId: string;
  receiptNo: string;
  when: string;
  total: string;
  paidBy: string;
  payments: CorrectionPayment[];
}

export function WrongPaymentMethod({ storeId, find, receipts, tenders, post }: { storeId: string; find: string; receipts: readonly FixableReceipt[] | null; tenders: readonly CorrectionTender[]; post?: PostCorrection }) {
  const submit: PostCorrection =
    post ??
    (async (b) => {
      const answer = await recordTenderCorrectionFixAction({ storeId, requestId: b.requestId, receiptId: b.receiptId, paymentId: b.paymentId, toTenderId: b.toTenderId, amount: b.amount, referenceNo: b.referenceNo, reason: b.reason });
      return answer.ok ? { ok: true } : { ok: false, error: answer.error };
    });
  return (
    <section className="space-y-2" aria-label="Wrong payment method">
      <h2 className="text-lg font-semibold">Wrong payment method</h2>
      <p className="text-sm text-muted">For a receipt that is not in a closed day yet. Type the number printed on it. After the Z, refund it and ring it again.</p>
      <form method="get" role="search" aria-label="Find a receipt" className="flex flex-wrap items-end gap-2">
        <label className="space-y-2">
          <span className="block text-sm font-semibold">Receipt number</span>
          <input type="text" name="find" defaultValue={find} maxLength={40} autoComplete="off" className="min-h-11 w-full max-w-xs rounded-2xl border border-field-border bg-field px-4 font-mono text-base text-ink" />
        </label>
        <button type="submit" className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface px-4 text-base font-semibold text-ink hover:bg-canvas">
          Find
        </button>
      </form>
      {receipts === null ? null : receipts.length === 0 ? (
        <p className="text-sm text-muted">No receipt numbered {find} at this store that is still open for a fix. Check the number; it may already be in a closed day.</p>
      ) : (
        <Table dense label="Receipt found">
          <thead>
            <tr>
              <Th>Receipt no</Th>
              <Th>Time</Th>
              <Th>Paid by</Th>
              <Th numeric>Total</Th>
              <Th>Fix</Th>
            </tr>
          </thead>
          <tbody>
            {receipts.map((r) => (
              <tr key={r.receiptId}>
                <Td className="font-mono">{r.receiptNo}</Td>
                <Td>{r.when}</Td>
                <Td>{r.paidBy}</Td>
                <Td className="text-right tabular-nums">{peso(r.total)}</Td>
                <Td>
                  <CorrectPayment receiptId={r.receiptId} receiptNo={r.receiptNo} payments={r.payments} tenders={tenders} canApprove post={submit} />
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </section>
  );
}
